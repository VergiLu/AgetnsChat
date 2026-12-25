import { existsSync } from 'node:fs';
import { resolveSpawnSpec, runProcess, stripAnsi } from '../process-runner';
import {
  AdapterError,
  safeJsonParse,
  upsertToolEvent,
  type AdapterRunOptions,
  type AdapterRunResult,
  type AdapterStreamEvent,
  type CliAdapter,
  type ToolEvent
} from './types';

export interface AgyInvocation {
  args: string[];
  stdinText: string | null;
}

/**
 * Builds invocation for `agy.exe --output-format stream-json`.
 * Uses `--input-format stream-json` + NDJSON user message on stdin so arbitrary multi-KB
 * prompts with Chinese/quotes/newlines bypass Windows command-line length and escaping limits.
 */
export function buildAgyInvocation(
  options: AdapterRunOptions,
  pathExists: (p: string) => boolean = existsSync
): AgyInvocation {
  const args: string[] = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json'
  ];

  if (options.sandboxMode === 'workspace-write') {
    args.push('--mode', 'accept-edits');
  } else {
    args.push('--mode', 'plan', '--sandbox');
  }

  if (options.workspacePath && pathExists(options.workspacePath)) {
    args.push('--add-dir', options.workspacePath);
  }

  if (options.sessionId) {
    args.push('--conversation', options.sessionId);
  }

  if (options.model) {
    args.push('--model', options.model);
  }

  if (options.reasoningEffort) {
    args.push('--effort', options.reasoningEffort);
  }

  const stdinPayload =
    JSON.stringify({
      event: 'user',
      message: {
        role: 'user',
        content: options.prompt
      }
    }) + '\n';

  return { args, stdinText: stdinPayload };
}

export function extractAgyStderrError(rawStderr: string): string | null {
  const clean = stripAnsi(rawStderr);
  const agyErrMatch = /AGY_ERROR:\s*(\{[^\n]+\})/.exec(clean);
  if (agyErrMatch) {
    const parsed = safeJsonParse(agyErrMatch[1]);
    if (parsed && typeof parsed.short_error === 'string' && parsed.short_error.trim()) {
      return parsed.short_error.trim();
    }
  }
  const errLine = /^error:\s*(.+)$/im.exec(clean);
  if (errLine) {
    return errLine[1].trim();
  }
  return null;
}

const IGNORED_STEP_TYPES = new Set(['user_input', 'system_message', 'error_message']);
const THINKING_STEP_TYPES = new Set(['thinking', 'thought', 'reasoning', 'planner_thought']);

/**
 * Stateful streaming NDJSON parser for `agy --output-format stream-json`.
 * Verified against real agy v1.6.4 output:
 *   - {"event":"init","conversation_id":"...","init":{...}}
 *   - {"event":"step_update","step_update":{"conversation_id":"...","step_index":1,"state":"ACTIVE"|"DONE","step_type":"agent_response","text_delta":"..."}}
 *   - {"event":"result","result":{"conversation_id":"...","status":"SUCCESS"|"ERROR","response":"...","error":"..."}}
 */
export class AgyStreamParser {
  sessionId: string | null = null;
  text = '';
  thinkingText = '';
  toolEvents: ToolEvent[] = [];
  protocolError: string | null = null;

  private structuredEventCount = 0;
  private hasStreamedTextDelta = false;

  constructor(private readonly onEvent: (event: AdapterStreamEvent) => void) {}

  private recordSessionId(candidate: unknown): void {
    if (typeof candidate === 'string' && candidate.trim() && candidate !== this.sessionId) {
      this.sessionId = candidate.trim();
      this.onEvent({ type: 'session_id', sessionId: this.sessionId });
    }
  }

  feedLine(rawLine: string): void {
    const cleanLine = stripAnsi(rawLine);
    const trimmed = cleanLine.trim();
    if (!trimmed) return;

    const obj = safeJsonParse(trimmed);
    if (!obj || typeof obj.event !== 'string') {
      if (this.structuredEventCount === 0) {
        const delta = (this.text.length > 0 ? '\n' : '') + cleanLine;
        this.text += delta;
        this.hasStreamedTextDelta = true;
        this.onEvent({ type: 'text_delta', text: delta });
      }
      return;
    }

    this.structuredEventCount += 1;
    const eventName = obj.event;

    if (eventName === 'init') {
      this.recordSessionId(obj.conversation_id);
      return;
    }

    if (eventName === 'step_update') {
      const step = obj.step_update as Record<string, unknown> | undefined;
      if (!step || typeof step !== 'object') return;
      this.handleStepUpdate(step);
      return;
    }

    if (eventName === 'result') {
      const res = obj.result as Record<string, unknown> | undefined;
      if (!res || typeof res !== 'object') return;
      this.recordSessionId(res.conversation_id);

      const status = String(res.status ?? '').toUpperCase();
      if (status === 'ERROR') {
        const msg =
          (typeof res.error === 'string' && res.error.trim()) ||
          'AGY execution failed';
        this.protocolError = msg;
        this.onEvent({ type: 'error', message: msg });
        return;
      }

      if (typeof res.response === 'string' && res.response.length > 0 && !this.hasStreamedTextDelta) {
        this.text = res.response;
        this.hasStreamedTextDelta = true;
        this.onEvent({ type: 'text_delta', text: res.response });
      }
    }
  }

  private handleStepUpdate(step: Record<string, unknown>): void {
    this.recordSessionId(step.conversation_id);

    const stepType = String(step.step_type ?? '');
    const state = String(step.state ?? '').toUpperCase();
    const stepIndex =
      typeof step.step_index === 'number' ? step.step_index : this.toolEvents.length;

    // Thinking deltas may appear either on a dedicated thinking step or alongside agent_response
    const thinkingDelta =
      (typeof step.thinking_delta === 'string' && step.thinking_delta) ||
      (typeof step.thought_delta === 'string' && step.thought_delta) ||
      (THINKING_STEP_TYPES.has(stepType)
        ? (typeof step.text_delta === 'string' && step.text_delta) ||
          (typeof step.text === 'string' && step.text) ||
          ''
        : '');

    if (thinkingDelta) {
      this.thinkingText += thinkingDelta;
      this.onEvent({ type: 'thinking', text: thinkingDelta });
    }

    if (THINKING_STEP_TYPES.has(stepType)) {
      return;
    }

    if (stepType === 'agent_response') {
      const textDelta = typeof step.text_delta === 'string' ? step.text_delta : '';
      if (textDelta) {
        this.hasStreamedTextDelta = true;
        this.text += textDelta;
        this.onEvent({ type: 'text_delta', text: textDelta });
      }
      return;
    }

    if (IGNORED_STEP_TYPES.has(stepType)) {
      return;
    }

    // Tool call / execution step
    const toolName =
      (typeof step.tool_name === 'string' && step.tool_name) ||
      (typeof step.name === 'string' && step.name) ||
      stepType ||
      'tool';
    const now = new Date().toISOString();
    const status: ToolEvent['status'] =
      state === 'DONE' || state === 'COMPLETED'
        ? 'done'
        : state === 'ERROR' || state === 'FAILED'
          ? 'error'
          : 'running';

    const explicitSummary =
      (typeof step.summary === 'string' && step.summary) ||
      (typeof step.description === 'string' && step.description) ||
      undefined;

    const { event } = upsertToolEvent(this.toolEvents, {
      id: `agy-step-${stepIndex}`,
      name: toolName,
      status,
      summary: explicitSummary,
      input:
        typeof step.input === 'string'
          ? step.input.slice(0, 500)
          : step.tool_input
            ? JSON.stringify(step.tool_input).slice(0, 500)
            : undefined,
      output:
        typeof step.output === 'string'
          ? step.output.slice(0, 1000)
          : undefined,
      startedAt: now,
      finishedAt: status !== 'running' ? now : undefined
    });
    if (!event.summary) {
      event.summary = `调用工具: ${toolName}`;
    }
    this.onEvent({ type: 'tool_call', tool: event });
  }
}

export const agyAdapter: CliAdapter = {
  providerId: 'agy',

  async run(
    options: AdapterRunOptions,
    onEvent: (event: AdapterStreamEvent) => void
  ): Promise<AdapterRunResult> {
    const invocation = buildAgyInvocation(options);
    const spec = resolveSpawnSpec(options.runtime, invocation.args, options.extraEnv);
    const parser = new AgyStreamParser(onEvent);

    const result = await runProcess({
      command: spec.command,
      args: spec.args,
      cwd: options.workspacePath,
      env: spec.env,
      shell: spec.shell,
      stdinText: invocation.stdinText,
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
    const sessionId = parser.sessionId ?? options.sessionId ?? null;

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
      const msg = `无法启动 AGY CLI: ${result.spawnError}`;
      onEvent({ type: 'error', message: msg, exitCode: null, rawStderr });
      throw new AdapterError('agy', msg, { exitCode: null, rawStderr, partialText: parser.text });
    }

    if (result.timedOut) {
      const msg = `AGY 执行超时 (${Math.round((options.timeoutMs ?? 120_000) / 1000)}s)`;
      onEvent({ type: 'error', message: msg, exitCode: result.exitCode, rawStderr });
      throw new AdapterError('agy', msg, {
        exitCode: result.exitCode,
        rawStderr,
        partialText: parser.text
      });
    }

    const finalText = parser.text.trim();
    const exitCode = result.exitCode ?? 0;

    if (parser.protocolError && !finalText) {
      throw new AdapterError('agy', parser.protocolError, {
        exitCode,
        rawStderr,
        partialText: finalText
      });
    }

    if (exitCode !== 0 && !finalText) {
      const stderrError = extractAgyStderrError(rawStderr);
      const msg =
        parser.protocolError ||
        stderrError ||
        `AGY 执行失败 (exit=${exitCode}): ${rawStderr.slice(0, 500) || '无输出'}`;
      onEvent({ type: 'error', message: msg, exitCode, rawStderr });
      throw new AdapterError('agy', msg, { exitCode, rawStderr, partialText: finalText });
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
