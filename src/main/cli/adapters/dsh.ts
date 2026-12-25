import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SandboxMode } from '../../../shared/types';
import { syncHarnessProfiles } from '../harness-service';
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

export interface DshCredentialInspection {
  hasApiKeyEnv: boolean;
  hasCredentialsFile: boolean;
  hasAccountPlatformToken: boolean;
  hasOfficialApiKeyRecord: boolean;
  desktopDefaultProvider: string | null;
  desktopDefaultModel: string | null;
  desktopDefaultReasoningEffort?: string | null;
}

/**
 * Safely inspects DSH credential & profile metadata WITHOUT ever returning or logging secret values.
 */
export function inspectDshCredentialMetadata(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): DshCredentialInspection {
  const hasApiKeyEnv = Boolean(env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY.trim().length > 0);
  const dshHome = env.DSH_HOME?.trim() || join(home, '.dsh');
  const credsFile = join(dshHome, '.credentials.yaml');

  let hasCredentialsFile = false;
  let hasAccountPlatformToken = false;
  let hasOfficialApiKeyRecord = false;

  try {
    if (existsSync(credsFile)) {
      const raw = readFileSync(credsFile, 'utf8');
      if (raw.trim().length > 0) {
        hasCredentialsFile = true;
        // Inspect ONLY YAML key identifiers — never read or expose token/secret values
        hasAccountPlatformToken = /^\s*deepseek-account-platform\/default\s*:/m.test(raw);
        hasOfficialApiKeyRecord = /^\s*(?:deepseek-official|llm-deepseek)\b[^:\n]*:/m.test(raw);
      }
    }
  } catch {
    // Ignore unreadable credentials file
  }

  let desktopDefaultProvider: string | null = null;
  let desktopDefaultModel: string | null = null;
  let desktopDefaultReasoningEffort: string | null = null;

  try {
    const desktopPatch = join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml');
    if (existsSync(desktopPatch)) {
      const patchText = readFileSync(desktopPatch, 'utf8');
      const sectionMatch = /id:\s*agent-default-model[\s\S]*?(?=\r?\n-\s+id:|$)/.exec(patchText);
      if (sectionMatch) {
        const providerMatch = /^\s*provider:\s*['"]?([a-zA-Z0-9._-]+)['"]?/m.exec(sectionMatch[0]);
        const modelMatch = /^\s*model:\s*['"]?([a-zA-Z0-9._-]+)['"]?/m.exec(sectionMatch[0]);
        const effortMatch = /^\s*reasoningEffort:\s*['"]?([a-zA-Z0-9._-]+)['"]?/m.exec(
          sectionMatch[0]
        );
        desktopDefaultProvider = providerMatch ? providerMatch[1] : null;
        desktopDefaultModel = modelMatch ? modelMatch[1] : null;
        desktopDefaultReasoningEffort = effortMatch ? effortMatch[1] : null;
      }
    }
  } catch {
    // Ignore unreadable desktop profile patch
  }

  return {
    hasApiKeyEnv,
    hasCredentialsFile,
    hasAccountPlatformToken,
    hasOfficialApiKeyRecord,
    desktopDefaultProvider,
    desktopDefaultModel,
    desktopDefaultReasoningEffort
  };
}

export interface DshPatchConfig {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export function resolveDshPatchConfig(
  options: Pick<AdapterRunOptions, 'model' | 'reasoningEffort'>,
  meta: DshCredentialInspection
): DshPatchConfig | null {
  const needsAccountRoute =
    !meta.hasApiKeyEnv &&
    !meta.hasOfficialApiKeyRecord &&
    (meta.hasAccountPlatformToken || meta.desktopDefaultProvider === 'deepseek-account');

  const hasCustomOverride = Boolean(options.model || options.reasoningEffort);
  if (!needsAccountRoute && !hasCustomOverride) {
    return null;
  }

  const provider = needsAccountRoute
    ? 'deepseek-account'
    : meta.hasApiKeyEnv || meta.hasOfficialApiKeyRecord
      ? 'deepseek-official'
      : meta.desktopDefaultProvider || 'deepseek-official';

  const model = options.model?.trim() || meta.desktopDefaultModel || 'deepseek-flash';
  const reasoningEffort =
    options.reasoningEffort?.trim() || meta.desktopDefaultReasoningEffort?.trim() || undefined;

  return { provider, model, reasoningEffort };
}

export function supportsDshV03Flags(cliVersion?: string | null): boolean {
  if (!cliVersion) return false;
  const m = /(\d+)\.(\d+)/.exec(cliVersion);
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 0 || minor >= 3;
}

export interface BuildDshArgsExtra {
  profile?: string;
  sandboxMode?: SandboxMode;
  cliVersion?: string | null;
  addDirs?: string[];
}

export function formatDshPatchYaml(config: DshPatchConfig): string {
  const lines = [
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    `    provider: ${JSON.stringify(config.provider)}`,
    `    model: ${JSON.stringify(config.model)}`
  ];
  if (config.reasoningEffort) {
    lines.push(`    reasoningEffort: ${JSON.stringify(config.reasoningEffort)}`);
  }
  return `${lines.join('\n')}\n`;
}

export function buildDshArgs(
  options: Pick<AdapterRunOptions, 'sessionId'>,
  patchFilePath: string | null = null,
  extra: BuildDshArgsExtra = {}
): string[] {
  const profile = extra.profile?.trim() || 'headless';
  const args: string[] = ['--profile', profile];
  if (patchFilePath) {
    args.push('--patch', patchFilePath);
  }
  args.push('--json');
  if (options.sessionId) {
    args.push('--session-id', options.sessionId);
  }
  if (supportsDshV03Flags(extra.cliVersion)) {
    const preset: SandboxMode = extra.sandboxMode ?? 'read-only';
    args.push('--permission-mode', preset);
    args.push('--approval-policy', 'never');
    if (preset === 'workspace-write' && Array.isArray(extra.addDirs)) {
      const seen = new Set<string>();
      for (const dir of extra.addDirs) {
        const cleaned = dir?.trim();
        if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
        seen.add(cleaned.toLowerCase());
        args.push('--add-dir', cleaned);
      }
    }
  }
  args.push('-');
  return args;
}

/**
 * Stateful streaming NDJSON parser for `dsh --profile headless --json -`.
 * Verified against real dsh v0.2.0-rc.2 output:
 *   - {"type":"session","sessionId":"session-...","cwd":"..."}
 *   - {"type":"status","phase":"turn_start"|"step_start"|"step_end"|"turn_end", ...}
 *   - {"type":"thinking","text":"..."}
 *   - {"type":"text","text":"..."}
 *   - {"type":"final","text":"..."}
 */
export class DshStreamParser {
  sessionId: string | null = null;
  text = '';
  thinkingText = '';
  toolEvents: ToolEvent[] = [];
  protocolError: string | null = null;

  private structuredEventCount = 0;
  private hasStreamedText = false;

  constructor(private readonly onEvent: (event: AdapterStreamEvent) => void) {}

  feedLine(rawLine: string): void {
    const cleanLine = stripAnsi(rawLine);
    const trimmed = cleanLine.trim();
    if (!trimmed) return;

    const obj = safeJsonParse(trimmed);
    if (!obj || typeof obj.type !== 'string') {
      if (this.structuredEventCount === 0) {
        const delta = (this.text.length > 0 ? '\n' : '') + cleanLine;
        this.text += delta;
        this.hasStreamedText = true;
        this.onEvent({ type: 'text_delta', text: delta });
      }
      return;
    }

    this.structuredEventCount += 1;
    const type = obj.type;

    if (type === 'session') {
      const sid = typeof obj.sessionId === 'string' ? obj.sessionId : null;
      if (sid) {
        this.sessionId = sid;
        this.onEvent({ type: 'session_id', sessionId: sid });
      }
      return;
    }

    if (type === 'thinking') {
      const chunk = typeof obj.text === 'string' ? obj.text : '';
      if (chunk) {
        this.thinkingText += chunk;
        this.onEvent({ type: 'thinking', text: chunk });
      }
      return;
    }

    if (type === 'text' || type === 'text_delta') {
      const chunk =
        (typeof obj.text === 'string' && obj.text) ||
        (typeof obj.delta === 'string' && obj.delta) ||
        '';
      if (chunk) {
        this.hasStreamedText = true;
        this.text += chunk;
        this.onEvent({ type: 'text_delta', text: chunk });
      }
      return;
    }

    if (type === 'final') {
      const finalText = typeof obj.text === 'string' ? obj.text : '';
      // Avoid duplicating text when `type: "text"` events already streamed the response
      if (finalText && !this.hasStreamedText) {
        this.hasStreamedText = true;
        this.text = finalText;
        this.onEvent({ type: 'text_delta', text: finalText });
      }
      return;
    }

    if (type === 'status') {
      const phase = String(obj.phase ?? '');
      if (phase === 'turn_end') {
        const reason = obj.reason as Record<string, unknown> | undefined;
        if (reason?.kind === 'error') {
          const errObj = reason.error as Record<string, unknown> | undefined;
          const code = typeof errObj?.code === 'string' ? `${errObj.code}: ` : '';
          const msg =
            (typeof errObj?.message === 'string' && errObj.message) ||
            'DSH turn failed';
          const fullMsg = `${code}${msg}`;
          this.protocolError = fullMsg;
          this.onEvent({ type: 'error', message: fullMsg });
        }
      }
      return;
    }

    if (type === 'error') {
      const errObj = obj.error as Record<string, unknown> | undefined;
      const msg =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof obj.message === 'string' && obj.message) ||
        'DSH execution error';
      this.protocolError = msg;
      this.onEvent({ type: 'error', message: msg });
      return;
    }

    // Tool call / result events (covers tool_call, tool_use, tool_start, tool_result, tool_end)
    if (
      type === 'tool_call' ||
      type === 'tool_use' ||
      type === 'tool_start' ||
      type === 'tool_result' ||
      type === 'tool_end' ||
      type === 'tool'
    ) {
      const id = String(
        obj.callId ?? obj.toolCallId ?? obj.id ?? `dsh-tool-${this.toolEvents.length}`
      );
      const name = String(obj.name ?? obj.toolName ?? obj.tool ?? 'tool');
      const isEnd = type === 'tool_result' || type === 'tool_end' || obj.status === 'done';
      const isErr = Boolean(obj.isError || obj.error || obj.status === 'error');
      const status: ToolEvent['status'] = isErr ? 'error' : isEnd ? 'done' : 'running';
      const now = new Date().toISOString();

      const inputVal = obj.input ?? obj.arguments ?? obj.args;
      const outputVal = obj.output ?? obj.result ?? obj.content;

      const { event } = upsertToolEvent(this.toolEvents, {
        id,
        name,
        status,
        summary: `调用工具: ${name}`,
        input:
          typeof inputVal === 'string'
            ? inputVal.slice(0, 500)
            : inputVal !== undefined
              ? JSON.stringify(inputVal).slice(0, 500)
              : undefined,
        output:
          typeof outputVal === 'string'
            ? outputVal.slice(0, 1000)
            : outputVal !== undefined
              ? JSON.stringify(outputVal).slice(0, 1000)
              : undefined,
        startedAt: now,
        finishedAt: status !== 'running' ? now : undefined
      });
      this.onEvent({ type: 'tool_call', tool: event });
    }
  }
}

export const dshAdapter: CliAdapter = {
  providerId: 'dsh',

  async run(
    options: AdapterRunOptions,
    onEvent: (event: AdapterStreamEvent) => void
  ): Promise<AdapterRunResult> {
    const credMeta = inspectDshCredentialMetadata();
    const patchConfig = resolveDshPatchConfig(options, credMeta);
    let patchFilePath: string | null = null;

    if (patchConfig) {
      patchFilePath = join(tmpdir(), `agentschat-dsh-patch-${randomUUID()}.yml`);
      writeFileSync(patchFilePath, formatDshPatchYaml(patchConfig), 'utf8');
    }

    try {
      const isV03 = supportsDshV03Flags(options.cliVersion);
      let effectiveProfile = 'headless';
      if (isV03) {
        try {
          const synced = syncHarnessProfiles();
          effectiveProfile = synced.headlessProfile || 'headless';
        } catch {
          effectiveProfile = 'headless';
        }
      }

      const permissionMode: SandboxMode =
        options.sandboxMode === 'danger-full-access'
          ? 'danger-full-access'
          : options.sandboxMode === 'workspace-write'
            ? 'workspace-write'
            : 'read-only';

      const addDirs: string[] = [];
      const wsLower = options.workspacePath?.trim().toLowerCase() ?? '';
      if (Array.isArray(options.attachments)) {
        for (const att of options.attachments) {
          if (!att?.path) continue;
          const parent = dirname(att.path);
          if (parent && existsSync(parent) && (!wsLower || !parent.toLowerCase().startsWith(wsLower))) {
            addDirs.push(parent);
          }
        }
      }

      let promptText = options.prompt;
      if (Array.isArray(options.attachments) && options.attachments.length > 0) {
        const missingAtts = options.attachments.filter((a) => a.path && !promptText.includes(a.path));
        if (missingAtts.length > 0) {
          const attLines = missingAtts.map((a) => `[附件: ${a.name} (${a.path})]`).join('\n');
          promptText = `${promptText}${promptText ? '\n\n' : ''}${attLines}`;
        }
      }

      const cliArgs = buildDshArgs(options, patchFilePath, {
        profile: effectiveProfile,
        sandboxMode: permissionMode,
        cliVersion: options.cliVersion,
        addDirs
      });
      const spec = resolveSpawnSpec(options.runtime, cliArgs, {
        ...(options.extraEnv ?? {}),
        DSH_PERMISSION_MODE: permissionMode
      });
      const parser = new DshStreamParser(onEvent);

      const result = await runProcess({
        command: spec.command,
        args: spec.args,
        cwd: options.workspacePath,
        env: spec.env,
        shell: spec.shell,
        stdinText: promptText,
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
        const msg = `无法启动 DSH CLI: ${result.spawnError}`;
        onEvent({ type: 'error', message: msg, exitCode: null, rawStderr });
        throw new AdapterError('dsh', msg, { exitCode: null, rawStderr, partialText: parser.text });
      }

      if (result.timedOut) {
        const msg = `DSH 执行超时 (${Math.round((options.timeoutMs ?? 120_000) / 1000)}s)`;
        onEvent({ type: 'error', message: msg, exitCode: result.exitCode, rawStderr });
        throw new AdapterError('dsh', msg, {
          exitCode: result.exitCode,
          rawStderr,
          partialText: parser.text
        });
      }

      const finalText = parser.text.trim();
      const exitCode = result.exitCode ?? 0;

      if (parser.protocolError && !finalText) {
        throw new AdapterError('dsh', parser.protocolError, {
          exitCode,
          rawStderr,
          partialText: finalText
        });
      }

      if (exitCode !== 0 && !finalText) {
        const msg =
          parser.protocolError ||
          `DSH 执行失败 (exit=${exitCode}): ${rawStderr.slice(0, 500) || '无输出'}`;
        onEvent({ type: 'error', message: msg, exitCode, rawStderr });
        throw new AdapterError('dsh', msg, { exitCode, rawStderr, partialText: finalText });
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
    } finally {
      if (patchFilePath) {
        try {
          unlinkSync(patchFilePath);
        } catch {
          // Ignore temp cleanup errors
        }
      }
    }
  }
};
