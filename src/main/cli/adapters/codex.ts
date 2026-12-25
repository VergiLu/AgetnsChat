import { existsSync } from 'node:fs';
import { resolveSpawnSpec, runProcess, stripAnsi } from '../process-runner';
import {
  AdapterError,
  extractTextFromContentField,
  safeJsonParse,
  upsertToolEvent,
  type AdapterRunOptions,
  type AdapterRunResult,
  type AdapterStreamEvent,
  type CliAdapter,
  type ToolEvent
} from './types';

/**
 * Builds argument list for `codex exec --json` and `codex exec resume --json`.
 * Prompt is ALWAYS delivered via stdin (and closed immediately) to prevent Windows cmd quoting/length limits.
 */
export function buildCodexArgs(
  options: AdapterRunOptions,
  pathExists: (p: string) => boolean = existsSync
): string[] {
  const sandbox = options.sandboxMode === 'workspace-write' ? 'workspace-write' : 'read-only';
  const hasWorkspace = Boolean(options.workspacePath && pathExists(options.workspacePath));

  if (options.sessionId) {
    // Verified on codex-cli 0.174.0:
    // codex exec -s <sandbox> resume --json --skip-git-repo-check [-m <m>] [-c ...] <sessionId> -
    const args: string[] = ['exec', '-s', sandbox, 'resume', '--json', '--skip-git-repo-check'];
    if (options.model) {
      args.push('-m', options.model);
    }
    if (options.reasoningEffort) {
      args.push('-c', `model_reasoning_effort="${options.reasoningEffort}"`);
    }
    if (sandbox === 'workspace-write') {
      args.push('-c', 'approval_policy="never"');
    }
    args.push(options.sessionId, '-');
    return args;
  }

  // Fresh turn: codex exec --json -s <sandbox> --skip-git-repo-check [-C <workspace>] [-m <m>] [-c ...]
  const args: string[] = ['exec', '--json', '-s', sandbox, '--skip-git-repo-check'];
  if (hasWorkspace && options.workspacePath) {
    args.push('-C', options.workspacePath);
  }
  if (options.model) {
    args.push('-m', options.model);
  }
  if (options.reasoningEffort) {
    args.push('-c', `model_reasoning_effort="${options.reasoningEffort}"`);
  }
  if (sandbox === 'workspace-write') {
    args.push('-c', 'approval_policy="never"');
  }
  return args;
}

export function extractCodexSessionIdFromText(text: string): string | null {
  const clean = stripAnsi(text);
  const match =
    /thread_id["']?\s*[:=]\s*["']?([a-zA-Z0-9_-]{8,})/i.exec(clean) ||
    /session\s*id\s*[:=]\s*([a-zA-Z0-9_-]{8,})/i.exec(clean);
  return match ? match[1] : null;
}

/**
 * Stateful streaming NDJSON parser for `codex exec --json`.
 * Handles structured events + safe delta deduplication + plain-text fallback.
 */
export class CodexStreamParser {
  sessionId: string | null = null;
  text = '';
  thinkingText = '';
  toolEvents: ToolEvent[] = [];
  protocolError: string | null = null;

  private structuredEventCount = 0;
  private itemEmittedText = new Map<string, string>();
  private itemEmittedThinking = new Map<string, string>();
  private fallbackLines: string[] = [];

  constructor(private readonly onEvent: (event: AdapterStreamEvent) => void) {}

  feedLine(rawLine: string): void {
    const cleanLine = stripAnsi(rawLine);
    const trimmed = cleanLine.trim();
    if (!trimmed) return;

    const obj = safeJsonParse(trimmed);
    if (!obj || typeof obj.type !== 'string') {
      // Plain-text fallback when stdout is non-JSON
      if (this.structuredEventCount === 0) {
        this.fallbackLines.push(cleanLine);
        const delta = (this.text.length > 0 ? '\n' : '') + cleanLine;
        this.text += delta;
        this.onEvent({ type: 'text_delta', text: delta });
      }
      return;
    }

    this.structuredEventCount += 1;
    const type = obj.type;

    if (type === 'thread.started' && typeof obj.thread_id === 'string' && obj.thread_id) {
      this.sessionId = obj.thread_id;
      this.onEvent({ type: 'session_id', sessionId: obj.thread_id });
      return;
    }

    if (type === 'error' || type === 'turn.failed') {
      const errObj = obj.error as Record<string, unknown> | undefined;
      const msg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof obj.message === 'string' && obj.message) ||
        'Codex execution failed';
      this.protocolError = msg;
      this.onEvent({ type: 'error', message: msg });
      return;
    }

    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = obj.item as Record<string, unknown> | undefined;
      if (!item || typeof item !== 'object') return;
      this.handleItemEvent(type, item);
    }
  }

  private handleItemEvent(
    eventType: 'item.started' | 'item.updated' | 'item.completed',
    item: Record<string, unknown>
  ): void {
    const itemType = String(item.type ?? '');
    const itemId = String(item.id ?? `${itemType}-${this.toolEvents.length}`);
    const now = new Date().toISOString();

    if (itemType === 'agent_message' || itemType === 'message') {
      const fullText =
        typeof item.text === 'string'
          ? item.text
          : extractTextFromContentField(item.content);
      if (!fullText) return;

      const prev = this.itemEmittedText.get(itemId) ?? '';
      if (fullText === prev) return;

      let delta: string;
      if (prev && fullText.startsWith(prev)) {
        delta = fullText.slice(prev.length);
      } else if (!prev) {
        // Add paragraph separator if multiple distinct agent_message items occur in one turn
        delta = this.text.length > 0 && !this.text.endsWith('\n') ? `\n${fullText}` : fullText;
      } else {
        delta = fullText;
      }

      this.itemEmittedText.set(itemId, fullText);
      if (delta) {
        this.text += delta;
        this.onEvent({ type: 'text_delta', text: delta });
      }
      return;
    }

    if (itemType === 'reasoning') {
      const fullThinking =
        typeof item.text === 'string'
          ? item.text
          : extractTextFromContentField(item.summary ?? item.content);
      if (!fullThinking) return;

      const prev = this.itemEmittedThinking.get(itemId) ?? '';
      if (fullThinking === prev) return;

      const delta = prev && fullThinking.startsWith(prev)
        ? fullThinking.slice(prev.length)
        : (this.thinkingText.length > 0 && !prev ? `\n${fullThinking}` : fullThinking);

      this.itemEmittedThinking.set(itemId, fullThinking);
      if (delta) {
        this.thinkingText += delta;
        this.onEvent({ type: 'thinking', text: delta });
      }
      return;
    }

    if (itemType === 'command_execution') {
      const command = typeof item.command === 'string' ? item.command : '';
      const output =
        typeof item.aggregated_output === 'string'
          ? item.aggregated_output
          : typeof item.output === 'string'
            ? item.output
            : undefined;
      const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
      const itemStatus = String(item.status ?? '');
      const status: ToolEvent['status'] =
        eventType === 'item.completed' || itemStatus === 'completed'
          ? exitCode !== undefined && exitCode !== 0
            ? 'error'
            : 'done'
          : itemStatus === 'failed'
            ? 'error'
            : 'running';

      const { event } = upsertToolEvent(this.toolEvents, {
        id: itemId,
        name: 'shell',
        status,
        summary: command ? `执行命令: ${command.slice(0, 120)}` : '执行终端命令',
        input: command || undefined,
        output: output ? output.slice(0, 2000) : undefined,
        startedAt: now,
        finishedAt: status !== 'running' ? now : undefined
      });
      this.onEvent({ type: 'tool_call', tool: event });
      return;
    }

    if (itemType === 'mcp_tool_call') {
      const toolName =
        (typeof item.tool === 'string' && item.tool) ||
        (typeof item.name === 'string' && item.name) ||
        'mcp_tool';
      const server = typeof item.server === 'string' ? `${item.server}:` : '';
      const itemStatus = String(item.status ?? '');
      const status: ToolEvent['status'] =
        itemStatus === 'failed' || item.error
          ? 'error'
          : eventType === 'item.completed' || itemStatus === 'completed'
            ? 'done'
            : 'running';
      const { event } = upsertToolEvent(this.toolEvents, {
        id: itemId,
        name: `${server}${toolName}`,
        status,
        summary: `MCP 工具: ${server}${toolName}`,
        input: item.arguments ? JSON.stringify(item.arguments).slice(0, 500) : undefined,
        output: item.result ? JSON.stringify(item.result).slice(0, 1000) : undefined,
        startedAt: now,
        finishedAt: status !== 'running' ? now : undefined
      });
      this.onEvent({ type: 'tool_call', tool: event });
      return;
    }

    if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const files = changes
        .map((c) => (c && typeof c === 'object' ? String((c as Record<string, unknown>).path ?? '') : ''))
        .filter(Boolean);
      const status: ToolEvent['status'] =
        eventType === 'item.completed' ? 'done' : 'running';
      const { event } = upsertToolEvent(this.toolEvents, {
        id: itemId,
        name: 'file_change',
        status,
        summary: files.length > 0 ? `修改文件: ${files.slice(0, 3).join(', ')}` : '修改工作区文件',
        startedAt: now,
        finishedAt: status !== 'running' ? now : undefined
      });
      this.onEvent({ type: 'tool_call', tool: event });
      return;
    }

    if (itemType === 'web_search') {
      const query = typeof item.query === 'string' ? item.query : '';
      const status: ToolEvent['status'] =
        eventType === 'item.completed' ? 'done' : 'running';
      const { event } = upsertToolEvent(this.toolEvents, {
        id: itemId,
        name: 'web_search',
        status,
        summary: query ? `联网搜索: ${query.slice(0, 100)}` : '联网搜索',
        input: query || undefined,
        startedAt: now,
        finishedAt: status !== 'running' ? now : undefined
      });
      this.onEvent({ type: 'tool_call', tool: event });
    }
  }
}

export const codexAdapter: CliAdapter = {
  providerId: 'codex',

  async run(
    options: AdapterRunOptions,
    onEvent: (event: AdapterStreamEvent) => void
  ): Promise<AdapterRunResult> {
    const cliArgs = buildCodexArgs(options);
    const spec = resolveSpawnSpec(options.runtime, cliArgs, options.extraEnv);
    const parser = new CodexStreamParser(onEvent);

    const result = await runProcess({
      command: spec.command,
      args: spec.args,
      cwd: options.workspacePath,
      env: spec.env,
      shell: spec.shell,
      stdinText: options.prompt,
      timeoutMs: options.timeoutMs ?? 120_000,
      signal: options.signal,
      onStdoutLine: (line) => parser.feedLine(line),
      onStderrLine: (line) => {
        const clean = stripAnsi(line).trim();
        if (clean) {
          onEvent({ type: 'stderr', text: clean });
        }
      }
    });

    const rawStderr = stripAnsi(result.stderr).trim();
    const sessionId =
      parser.sessionId ??
      extractCodexSessionIdFromText(rawStderr) ??
      extractCodexSessionIdFromText(result.stdout) ??
      options.sessionId ??
      null;

    if (result.aborted) {
      return {
        text: parser.text.trim(),
        thinkingText: parser.thinkingText.trim(),
        toolEvents: parser.toolEvents,
        sessionId,
        exitCode: result.exitCode ?? -1,
        latencyMs: result.latencyMs,
        rawStderr,
        commandSummary: spec.commandSummary,
        aborted: true
      };
    }

    if (result.spawnError) {
      const msg = `无法启动 Codex CLI: ${result.spawnError}`;
      onEvent({ type: 'error', message: msg, exitCode: null, rawStderr });
      throw new AdapterError('codex', msg, { exitCode: null, rawStderr, partialText: parser.text });
    }

    if (result.timedOut) {
      const msg = `Codex 执行超时 (${Math.round((options.timeoutMs ?? 120_000) / 1000)}s)`;
      onEvent({ type: 'error', message: msg, exitCode: result.exitCode, rawStderr });
      throw new AdapterError('codex', msg, {
        exitCode: result.exitCode,
        rawStderr,
        partialText: parser.text
      });
    }

    const finalText = parser.text.trim();
    const exitCode = result.exitCode ?? 0;

    if (parser.protocolError && !finalText) {
      throw new AdapterError('codex', parser.protocolError, {
        exitCode,
        rawStderr,
        partialText: finalText
      });
    }

    if (exitCode !== 0 && !finalText) {
      const msg =
        parser.protocolError ||
        `Codex 执行失败 (exit=${exitCode}): ${rawStderr.slice(0, 500) || '无输出'}`;
      onEvent({ type: 'error', message: msg, exitCode, rawStderr });
      throw new AdapterError('codex', msg, { exitCode, rawStderr, partialText: finalText });
    }

    onEvent({
      type: 'done',
      finalText,
      sessionId,
      exitCode,
      latencyMs: result.latencyMs,
      commandSummary: spec.commandSummary
    });

    return {
      text: finalText,
      thinkingText: parser.thinkingText.trim(),
      toolEvents: parser.toolEvents,
      sessionId,
      exitCode,
      latencyMs: result.latencyMs,
      rawStderr,
      commandSummary: spec.commandSummary,
      aborted: false
    };
  }
};
