/**
 * BridgeRelayEngine — dedicated relay engine for Bridge Mode when a Primary DeepSeek Harness
 * consults other local CLIs (Codex, AGY, or custom persona agents) via AgentsChat.
 *
 * Responsibilities:
 *  - Validate bridge-enabled targets & CLI readiness
 *  - Enforce sandbox policy (read-only default; workspace-write requires allowlist + valid dir)
 *  - Optional human Approval Gate (pending_approval -> approve / reject / abort)
 *  - Per-(sessionKey, targetAgentId) serialization + native CLI session reuse via bridge_sessions
 *  - Live streaming events (bridge.relay_created / bridge.relay_stream / bridge.relay_updated / bridge.status_updated)
 *  - Extract and persist referencedFiles for Explorer click-to-trace
 *  - Single-relay abort and global Stop-All kill switch
 */
import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type {
  AdapterRunResult,
  AdapterStreamEvent,
  AgentRecord,
  AppSettings,
  AppStreamEvent,
  BridgeAskInput,
  BridgeRelayRecord,
  BridgeRelayStatus,
  BridgeServerInfo,
  CliAdapter,
  CliModelInfo,
  CliProviderId,
  CliProviderRecord,
  CliStatus,
  SandboxMode,
  ToolEvent
} from '../../shared/types';
import { GuardAbortError, isAbortError, killProcessTree } from '../chat/guard';

/* ------------------------------------------------------------------ */
/* Referenced File Path Extraction (shared with ChatOrchestrator)     */
/* ------------------------------------------------------------------ */

const URL_SCHEME_RE = /^(?:https?|mailto|ftp|ws|wss|data|tel|javascript):/i;
const WINDOWS_ABS_RE = /^[A-Za-z]:[\\/]/;
const FILE_URI_RE = /^file:\/\/\//i;
const VERSION_LIKE_RE = /^v?\d+(?:\.\d+){1,3}$/i;
const EMAIL_LIKE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LINE_ANCHOR_RE = /(?:#L(\d+)(?:-L?(\d+))?|:(\d+)(?::(\d+)|-(\d+))?|\((\d+)(?:,(\d+))?\))$/i;

const TOOL_PATH_KEYS = [
  'path',
  'file_path',
  'filePath',
  'target_file',
  'targetFile',
  'targetPath',
  'filename',
  'file',
  'dir',
  'directory',
  'paths',
  'files'
];

const SYSTEM_DIR_RE = /(?:^|[\\/])windows[\\/](?:system32|syswow64|winsxs)(?:[\\/]|$)/i;
const SHELL_BINARY_NAMES = new Set([
  'powershell.exe',
  'pwsh.exe',
  'cmd.exe',
  'bash.exe',
  'sh.exe',
  'conhost.exe',
  'wsl.exe',
  'sh',
  'bash',
  'zsh',
  'pwsh'
]);

function isSystemShellBinaryPath(filePath: string): boolean {
  const norm = filePath.replace(/\//g, '\\').toLowerCase();
  if (SYSTEM_DIR_RE.test(norm)) return true;
  if (/^\/(?:usr\/)?bin\/(?:sh|bash|zsh|dash|env)$/.test(filePath.replace(/\\/g, '/').toLowerCase())) {
    return true;
  }
  const base = basename(norm);
  return SHELL_BINARY_NAMES.has(base);
}

function stripEdgePunctuation(raw: string): string {
  return raw
    .trim()
    .replace(/^[`'"([{<《「『【]+/, '')
    .replace(/[`'"\]})>》」』】,，。；;!！?？]+$/, '')
    .trim();
}

function decodeFileUri(uri: string): string {
  let body = uri.replace(/^file:\/\//i, '');
  // Windows file:///D:/foo -> D:/foo
  if (/^\/[A-Za-z]:[\\/]/.test(body)) {
    body = body.slice(1);
  }
  try {
    return decodeURIComponent(body);
  } catch {
    return body;
  }
}

function cleanCandidateToPath(raw: string, workspacePath?: string | null): string | null {
  let s = stripEdgePunctuation(raw);
  if (!s || s.length < 2 || s.length > 512) return null;
  if (URL_SCHEME_RE.test(s) || EMAIL_LIKE_RE.test(s) || VERSION_LIKE_RE.test(s)) return null;

  // Strip line/range anchor first (preserving drive colon like C:\...)
  const anchorMatch = LINE_ANCHOR_RE.exec(s);
  if (anchorMatch && anchorMatch.index > 2) {
    s = s.slice(0, anchorMatch.index);
  }
  s = stripEdgePunctuation(s);
  if (!s) return null;

  if (FILE_URI_RE.test(s)) {
    const decoded = decodeFileUri(s);
    if (!decoded) return null;
    try {
      return resolve(decoded);
    } catch {
      return null;
    }
  }

  if (WINDOWS_ABS_RE.test(s) || s.startsWith('\\\\')) {
    try {
      return resolve(s);
    } catch {
      return null;
    }
  }

  // Relative path: only resolve when workspacePath is bound and candidate looks path-like
  const ws = workspacePath?.trim();
  if (!ws) return null;
  const looksLikeRelativePath =
    s.includes('/') ||
    s.includes('\\') ||
    /^[A-Za-z0-9._-]+\.[A-Za-z0-9]{1,10}$/.test(s);
  if (!looksLikeRelativePath) return null;
  if (/^[0-9.]+$/.test(s)) return null;
  try {
    return resolve(ws, s);
  } catch {
    return null;
  }
}

function collectRawCandidatesFromText(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];

  // 1) file:/// URIs (including inside markdown links)
  const fileUriMatches = text.matchAll(/file:\/\/\/[^\s"'`<>)\]]+/gi);
  for (const m of fileUriMatches) out.push(m[0]);

  // 2) Inline code spans `...` (single-line)
  const inlineCodeMatches = text.matchAll(/`([^`\r\n]{2,260})`/g);
  for (const m of inlineCodeMatches) {
    const inner = m[1].trim();
    if (!inner.includes(' ') || WINDOWS_ABS_RE.test(inner) || FILE_URI_RE.test(inner)) {
      out.push(inner);
    }
  }

  // 3) Explicit Windows absolute paths in plain text
  const winAbsMatches = text.matchAll(
    /(?<![A-Za-z0-9_])([A-Za-z]:[\\/][^\s"'`<>|()[\]{},，。；;!?！？]+)/g
  );
  for (const m of winAbsMatches) out.push(m[1]);

  // 4) Explicit relative slash-separated paths (e.g. src/main/ipc.ts:42 or ./package.json)
  const relMatches = text.matchAll(
    /(?<![A-Za-z0-9_:/\\])((?:\.{1,2}[\\/])?[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)?)/g
  );
  for (const m of relMatches) out.push(m[1]);

  return out;
}

function collectRawCandidatesFromTools(toolEvents: ToolEvent[]): string[] {
  if (!Array.isArray(toolEvents) || toolEvents.length === 0) return [];
  const out: string[] = [];

  const inspectObject = (obj: unknown, depth = 0): void => {
    if (!obj || typeof obj !== 'object' || depth > 4) return;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (typeof item === 'string') out.push(item);
        else inspectObject(item, depth + 1);
      }
      return;
    }
    const rec = obj as Record<string, unknown>;
    for (const key of TOOL_PATH_KEYS) {
      const val = rec[key];
      if (typeof val === 'string') out.push(val);
      else if (Array.isArray(val)) {
        for (const v of val) if (typeof v === 'string') out.push(v);
      }
    }
  };

  for (const tool of toolEvents) {
    if (tool.input) {
      try {
        const parsed = JSON.parse(tool.input);
        inspectObject(parsed);
      } catch {
        // Not JSON; fall through to text regex extraction
      }
      out.push(...collectRawCandidatesFromText(tool.input));
    }
    if (tool.summary) out.push(...collectRawCandidatesFromText(tool.summary));
    if (tool.output) out.push(...collectRawCandidatesFromText(tool.output.slice(0, 4000)));
  }
  return out;
}

export interface ExtractReferencedFilesInput {
  text?: string | null;
  toolEvents?: ToolEvent[] | null;
  workspacePath?: string | null;
  explicitFiles?: string[] | null;
  /** Injectable existence checker for deterministic tests (defaults to fs.existsSync). */
  existsFn?: (p: string) => boolean;
  maxFiles?: number;
}

/**
 * Extract real disk file paths referenced in agent reply text, tool events, and explicit inputs.
 * Auto-extracted candidates are verified with `existsSync` so non-existent tokens are never indexed.
 */
export function extractReferencedFiles(input: ExtractReferencedFilesInput): string[] {
  const exists = input.existsFn ?? safeExists;
  const maxFiles = Math.max(1, input.maxFiles ?? 50);
  const ws = input.workspacePath?.trim() || null;
  const seen = new Set<string>();
  const result: string[] = [];

  const pushUnique = (p: string): void => {
    if (result.length >= maxFiles) return;
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(p);
  };

  // Explicit user/Harness-supplied file paths are always preserved (normalized when possible)
  for (const raw of input.explicitFiles ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const resolved = cleanCandidateToPath(raw, ws);
    pushUnique(resolved ?? raw.trim());
  }

  // Auto-extracted candidates from tools & response text must actually exist on disk
  const autoCandidates = [
    ...collectRawCandidatesFromTools(input.toolEvents ?? []),
    ...collectRawCandidatesFromText(input.text ?? '')
  ];
  for (const raw of autoCandidates) {
    if (result.length >= maxFiles) break;
    const resolved = cleanCandidateToPath(raw, ws);
    if (!resolved) continue;
    if (isSystemShellBinaryPath(resolved)) continue;
    if (exists(resolved)) {
      pushUnique(resolved);
    }
  }

  return result;
}

/* ------------------------------------------------------------------ */
/* Ports & Public Interfaces                                          */
/* ------------------------------------------------------------------ */

export interface BridgeStore {
  createBridgeRelay(input: {
    id?: string;
    sessionKey: string;
    fromAgent: string;
    targetProvider: CliProviderId;
    targetAgentId: string;
    prompt: string;
    responseText?: string;
    thinkingText?: string;
    toolEvents?: ToolEvent[];
    workspacePath?: string | null;
    sandboxMode?: SandboxMode;
    referencedFiles?: string[];
    status?: BridgeRelayStatus;
    latencyMs?: number | null;
    exitCode?: number | null;
    error?: string | null;
    createdAt?: string;
    finishedAt?: string | null;
  }): BridgeRelayRecord;
  updateBridgeRelay(
    id: string,
    patch: Partial<
      Pick<
        BridgeRelayRecord,
        | 'responseText'
        | 'thinkingText'
        | 'toolEvents'
        | 'workspacePath'
        | 'sandboxMode'
        | 'referencedFiles'
        | 'status'
        | 'latencyMs'
        | 'exitCode'
        | 'error'
        | 'finishedAt'
      >
    >
  ): BridgeRelayRecord | null;
  getBridgeRelay(id: string): BridgeRelayRecord | null;
  listBridgeRelays(limit?: number): BridgeRelayRecord[];
  clearBridgeRelays(): void;
  getBridgeSession(sessionKey: string, targetAgentId: string): string | null;
  setBridgeSession(
    sessionKey: string,
    targetAgentId: string,
    externalSessionId: string | null
  ): void;
  clearBridgeSessions(sessionKey?: string): void;
  listAgents(): AgentRecord[];
  getAgent(id: string): AgentRecord | null;
  listCliProviders(): CliProviderRecord[];
  getCliProvider(id: CliProviderId): CliProviderRecord | null;
  getSettings(): AppSettings;
  updateSettings(patch: Partial<AppSettings>): AppSettings;
}

export interface BridgeAvailableCli {
  providerId: CliProviderId;
  displayName: string;
  defaultAgentId: string;
  status: CliStatus;
  ready: boolean;
  enabled: boolean;
  enabledForBridge: boolean;
  allowWrite: boolean;
  version: string | null;
  quotaSummary: string | null;
  models: CliModelInfo[];
  agents: Array<{
    id: string;
    name: string;
    model: string | null;
    isBuiltin: boolean;
  }>;
}

export interface BridgeBroadcastInput {
  targets: CliProviderId[];
  prompt: string;
  sessionKey?: string;
  workspacePath?: string | null;
  sandboxMode?: SandboxMode;
  files?: string[];
  fromAgent?: string;
  skipApproval?: boolean;
}

export interface BridgeNotifyPayload {
  title?: string | null;
  message: string;
  priority?: 'normal' | 'urgent';
  fromAgent?: string;
}

export interface BridgeNotifyResult {
  ok: boolean;
  groupId?: string;
  messageId?: string;
  error?: string;
}

export interface BridgeServerStatusSnapshot {
  running: boolean;
  url: string | null;
  port: number | null;
  mcpScriptPath?: string;
  cliScriptPath?: string;
}

export interface BridgeRelayDeps {
  store: BridgeStore;
  getAdapter: (providerId: CliProviderId) => CliAdapter | null | undefined;
  getProvider?: (providerId: CliProviderId) => CliProviderRecord | null;
  emit: (event: AppStreamEvent) => void;
  onRelayFinished?: (providerId: CliProviderId, relay: BridgeRelayRecord) => void;
  onNotifyUser?: (
    payload: BridgeNotifyPayload
  ) => Promise<BridgeNotifyResult> | BridgeNotifyResult;
  getExtraEnv?: (ctx: {
    relayId: string;
    targetProvider: CliProviderId;
    targetAgentId: string;
  }) => Record<string, string> | undefined;
  isGlobalDshRegistered?: () => boolean;
  getServerStatus?: () => BridgeServerStatusSnapshot;
  mcpScriptPath?: string;
  cliScriptPath?: string;
  timeoutMs?: number;
  persistThrottleMs?: number;
  pathExists?: (p: string) => boolean;
  killProcessTree?: (pid: number) => void;
  now?: () => number;
}

interface ActiveBridgeRun {
  relayId: string;
  targetProvider: CliProviderId;
  targetAgentId: string;
  sessionKey: string;
  controller: AbortController;
  pids: Set<number>;
  startedAt: number;
}

type ApprovalOutcome =
  | { decision: 'approved' }
  | { decision: 'rejected'; reason?: string }
  | { decision: 'aborted' };

interface PendingApproval {
  relayId: string;
  targetProvider: CliProviderId;
  requestedWrite: boolean;
  resolve: (outcome: ApprovalOutcome) => void;
}

interface LockTail {
  tail: Promise<void>;
  pending: number;
}

const VALID_PROVIDERS = new Set<CliProviderId>(['codex', 'agy', 'dsh']);
const PROVIDER_LABELS: Record<CliProviderId, string> = {
  codex: 'Codex',
  agy: 'AGY',
  dsh: 'DSH'
};

function defaultDirExists(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeExists(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* BridgeRelayEngine                                                  */
/* ------------------------------------------------------------------ */

export class BridgeRelayEngine {
  private readonly store: BridgeStore;
  private readonly getAdapter: BridgeRelayDeps['getAdapter'];
  private readonly getProviderFn: (providerId: CliProviderId) => CliProviderRecord | null;
  private readonly emitEvent: BridgeRelayDeps['emit'];
  private readonly onRelayFinished?: BridgeRelayDeps['onRelayFinished'];
  private readonly onNotifyUser?: BridgeRelayDeps['onNotifyUser'];
  private readonly getExtraEnv?: BridgeRelayDeps['getExtraEnv'];
  private readonly isGlobalDshRegisteredFn?: BridgeRelayDeps['isGlobalDshRegistered'];
  private readonly fixedTimeoutMs?: number;
  private readonly persistThrottleMs: number;
  private readonly dirExists: (p: string) => boolean;
  private readonly killTree: (pid: number) => void;
  private readonly now: () => number;

  private serverStatusProvider?: () => BridgeServerStatusSnapshot;
  private mcpScriptPath: string;
  private cliScriptPath: string;

  private readonly activeRuns = new Map<string, ActiveBridgeRun>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly sessionLocks = new Map<string, LockTail>();
  private readonly sessionAutoApprovedTargets = new Set<CliProviderId>();
  private stopGeneration = 0;

  constructor(deps: BridgeRelayDeps) {
    this.store = deps.store;
    this.getAdapter = deps.getAdapter;
    this.getProviderFn = deps.getProvider ?? ((id) => deps.store.getCliProvider(id));
    this.emitEvent = deps.emit;
    this.onRelayFinished = deps.onRelayFinished;
    this.onNotifyUser = deps.onNotifyUser;
    this.getExtraEnv = deps.getExtraEnv;
    this.isGlobalDshRegisteredFn = deps.isGlobalDshRegistered;
    this.serverStatusProvider = deps.getServerStatus;
    this.mcpScriptPath = deps.mcpScriptPath ?? '';
    this.cliScriptPath = deps.cliScriptPath ?? '';
    this.fixedTimeoutMs = deps.timeoutMs;
    this.persistThrottleMs = Math.max(0, deps.persistThrottleMs ?? 400);
    this.dirExists = deps.pathExists ?? defaultDirExists;
    this.killTree = deps.killProcessTree ?? killProcessTree;
    this.now = deps.now ?? Date.now;
  }

  /** Attached by BridgeHttpServer so getServerInfo() & status events stay accurate. */
  setServerStatusProvider(
    provider: () => BridgeServerStatusSnapshot,
    scripts?: { mcpScriptPath?: string; cliScriptPath?: string }
  ): void {
    this.serverStatusProvider = provider;
    if (scripts?.mcpScriptPath) this.mcpScriptPath = scripts.mcpScriptPath;
    if (scripts?.cliScriptPath) this.cliScriptPath = scripts.cliScriptPath;
  }

  getActiveCount(): number {
    return this.activeRuns.size;
  }

  getPendingApprovalCount(): number {
    return this.pendingApprovals.size;
  }

  getServerInfo(): BridgeServerInfo {
    const snap = this.serverStatusProvider?.() ?? {
      running: false,
      url: null,
      port: null
    };
    const settings = this.store.getSettings();
    const globalDshRegistered =
      this.isGlobalDshRegisteredFn?.() ?? Boolean(settings.bridgeGlobalDshRegistered);
    return {
      running: snap.running,
      url: snap.url,
      port: snap.port,
      mcpScriptPath: snap.mcpScriptPath || this.mcpScriptPath,
      cliScriptPath: snap.cliScriptPath || this.cliScriptPath,
      globalDshRegistered,
      activeCount: this.activeRuns.size,
      pendingApprovalCount: this.pendingApprovals.size
    };
  }

  emitStatusUpdated(): void {
    this.emit({ type: 'bridge.status_updated', info: this.getServerInfo() });
  }

  listRelays(limit = 80): BridgeRelayRecord[] {
    return this.store.listBridgeRelays(limit);
  }

  clearRelays(): void {
    this.store.clearBridgeRelays();
    this.store.clearBridgeSessions();
    this.emitStatusUpdated();
  }

  /**
   * List all CLI providers with their bridge enablement, write permission, models, and quota.
   */
  listAvailableClis(): BridgeAvailableCli[] {
    const settings = this.store.getSettings();
    const providers = this.store.listCliProviders();
    const agents = this.store.listAgents();

    return providers.map((p) => {
      const providerAgents = agents.filter((a) => a.providerId === p.id);
      const builtin =
        providerAgents.find((a) => a.isBuiltin) ?? providerAgents[0] ?? null;
      const hasAdapter = Boolean(this.getAdapter(p.id));
      const ready = Boolean(
        p.enabled && p.status === 'ready' && p.resolvedRuntime && hasAdapter
      );
      return {
        providerId: p.id,
        displayName: p.displayName,
        defaultAgentId: builtin?.id ?? `agent-${p.id}`,
        status: p.status,
        ready,
        enabled: p.enabled,
        enabledForBridge: settings.bridgeEnabledTargets.includes(p.id),
        allowWrite: settings.bridgeAllowWriteTargets.includes(p.id),
        version: p.version,
        quotaSummary: p.quotaSummary,
        models: p.models,
        agents: providerAgents.map((a) => ({
          id: a.id,
          name: a.name,
          model: a.model,
          isBuiltin: a.isBuiltin
        }))
      };
    });
  }

  /**
   * Relay a single prompt from Primary Harness (or manual Bridge Console) to a target CLI.
   */
  async ask(input: BridgeAskInput): Promise<BridgeRelayRecord> {
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) {
      throw new Error('桥接请求内容 (prompt) 不能为空');
    }

    const targetProvider = input.targetProvider;
    if (!VALID_PROVIDERS.has(targetProvider)) {
      throw new Error(`不支持的目标 CLI: ${String(targetProvider)}`);
    }

    const settings = this.store.getSettings();
    if (!settings.bridgeEnabledTargets.includes(targetProvider)) {
      throw new Error(
        `目标 CLI "${PROVIDER_LABELS[targetProvider]}" 未在桥接模式中启用，请先在桥接控制台开启。`
      );
    }

    const provider = this.getProviderFn(targetProvider);
    const adapter = this.getAdapter(targetProvider);
    if (!provider || !provider.enabled || provider.status !== 'ready' || !provider.resolvedRuntime) {
      throw new Error(
        `目标 CLI "${PROVIDER_LABELS[targetProvider]}" 当前不可用（状态: ${provider?.status ?? 'not_found'}），请前往 CLI 诊断中心检查。`
      );
    }
    if (!adapter) {
      throw new Error(`缺少目标 CLI "${PROVIDER_LABELS[targetProvider]}" 的适配器`);
    }

    const targetAgent = this.resolveTargetAgent(targetProvider, input.targetAgentId);
    const sessionKey = (input.sessionKey ?? '').trim() || 'default';
    const fromAgent = (input.fromAgent ?? '').trim() || 'harness';
    const rawWs = input.workspacePath?.trim() || null;
    const wsValid = Boolean(rawWs && this.dirExists(rawWs));
    const effectiveWorkspace = wsValid ? rawWs : null;

    const requestedWrite =
      input.sandboxMode === 'workspace-write' || input.sandboxMode === 'danger-full-access';
    const allowWriteSetting = settings.bridgeAllowWriteTargets.includes(targetProvider);

    // Sandbox policy resolution:
    //  - Default is always read-only.
    //  - Without an existing workspace directory, write is NEVER permitted (downgrade to read-only).
    //  - With valid workspace + requestedWrite:
    //      * if skipApproval: only allow workspace-write when targetProvider is in bridgeAllowWriteTargets
    //      * if !skipApproval: enter Approval Gate so the user can approve (or reject) the write request.
    let sandboxMode: SandboxMode = 'read-only';
    let writeRequiresApproval = false;
    if (requestedWrite && wsValid) {
      if (input.skipApproval) {
        sandboxMode = allowWriteSetting ? 'workspace-write' : 'read-only';
      } else {
        sandboxMode = 'workspace-write';
        writeRequiresApproval = true;
      }
    }

    const requiresGeneralApproval =
      !input.skipApproval &&
      settings.bridgeRequireApproval &&
      !this.sessionAutoApprovedTargets.has(targetProvider);
    const needsApproval = writeRequiresApproval || requiresGeneralApproval;

    const initialReferencedFiles = extractReferencedFiles({
      explicitFiles: input.files ?? [],
      workspacePath: effectiveWorkspace
    });

    const relay = this.store.createBridgeRelay({
      sessionKey,
      fromAgent,
      targetProvider,
      targetAgentId: targetAgent.id,
      prompt,
      workspacePath: effectiveWorkspace,
      sandboxMode,
      referencedFiles: initialReferencedFiles,
      status: needsApproval ? 'pending_approval' : 'running'
    });
    this.emit({ type: 'bridge.relay_created', relay });
    this.emitStatusUpdated();

    // ---- Approval Gate ----
    if (needsApproval) {
      const outcome = await this.waitForApproval(relay.id, targetProvider, writeRequiresApproval);
      if (outcome.decision === 'rejected') {
        const rejected =
          this.store.updateBridgeRelay(relay.id, {
            status: 'rejected',
            error: outcome.reason?.trim() || '用户拒绝了本次桥接请求',
            finishedAt: new Date(this.now()).toISOString()
          }) ?? relay;
        this.emit({ type: 'bridge.relay_updated', relay: rejected });
        this.emitStatusUpdated();
        return rejected;
      }
      if (outcome.decision === 'aborted') {
        const aborted =
          this.store.updateBridgeRelay(relay.id, {
            status: 'aborted',
            error: '已被用户中止',
            finishedAt: new Date(this.now()).toISOString()
          }) ?? relay;
        this.emit({ type: 'bridge.relay_updated', relay: aborted });
        this.emitStatusUpdated();
        return aborted;
      }

      const running =
        this.store.updateBridgeRelay(relay.id, { status: 'running' }) ?? {
          ...relay,
          status: 'running' as const
        };
      this.emit({ type: 'bridge.relay_updated', relay: running });
      this.emitStatusUpdated();
    }

    // ---- Serialized execution per (sessionKey, targetAgentId) ----
    const genAtQueue = this.stopGeneration;
    try {
      return await this.runSerialized(sessionKey, targetAgent.id, genAtQueue, () =>
        this.executeRelay({
          relayId: relay.id,
          sessionKey,
          fromAgent,
          targetProvider,
          targetAgent,
          provider,
          adapter,
          prompt,
          workspacePath: effectiveWorkspace,
          sandboxMode,
          explicitFiles: input.files ?? [],
          genAtQueue
        })
      );
    } catch (err) {
      if (isAbortError(err)) {
        const aborted =
          this.store.updateBridgeRelay(relay.id, {
            status: 'aborted',
            error: '已被用户中止',
            finishedAt: new Date(this.now()).toISOString()
          }) ?? relay;
        this.emit({ type: 'bridge.relay_updated', relay: aborted });
        this.emitStatusUpdated();
        return aborted;
      }
      const failed =
        this.store.updateBridgeRelay(relay.id, {
          status: 'error',
          error: errorMessage(err),
          finishedAt: new Date(this.now()).toISOString()
        }) ?? relay;
      this.emit({ type: 'bridge.relay_updated', relay: failed });
      this.emitStatusUpdated();
      return failed;
    }
  }

  /**
   * Relay the same prompt to multiple target CLIs in parallel.
   */
  async broadcast(input: BridgeBroadcastInput): Promise<BridgeRelayRecord[]> {
    const uniqueTargets = Array.from(new Set(input.targets ?? []));
    if (uniqueTargets.length === 0) {
      throw new Error('broadcast 至少需要指定 1 个目标 CLI');
    }

    const settled = await Promise.allSettled(
      uniqueTargets.map((targetProvider) =>
        this.ask({
          targetProvider,
          prompt: input.prompt,
          sessionKey: input.sessionKey,
          workspacePath: input.workspacePath,
          sandboxMode: input.sandboxMode,
          files: input.files,
          fromAgent: input.fromAgent,
          skipApproval: input.skipApproval
        })
      )
    );

    return settled.map((res, idx) => {
      if (res.status === 'fulfilled') return res.value;
      const targetProvider = uniqueTargets[idx];
      const errMsg = errorMessage(res.reason);
      const nowIso = new Date(this.now()).toISOString();
      const failed = this.store.createBridgeRelay({
        sessionKey: (input.sessionKey ?? '').trim() || 'default',
        fromAgent: (input.fromAgent ?? '').trim() || 'harness',
        targetProvider,
        targetAgentId: `agent-${targetProvider}`,
        prompt: String(input.prompt ?? '').trim(),
        workspacePath: input.workspacePath?.trim() || null,
        sandboxMode: 'read-only',
        referencedFiles: input.files ?? [],
        status: 'error',
        error: errMsg,
        createdAt: nowIso,
        finishedAt: nowIso
      });
      this.emit({ type: 'bridge.relay_created', relay: failed });
      return failed;
    });
  }

  /**
   * Approve a pending bridge relay.
   */
  approve(
    relayId: string,
    options?: { alwaysAllowTarget?: boolean }
  ): { ok: boolean } {
    const pending = this.pendingApprovals.get(relayId);
    if (!pending) return { ok: false };
    this.pendingApprovals.delete(relayId);

    if (options?.alwaysAllowTarget) {
      this.sessionAutoApprovedTargets.add(pending.targetProvider);
      if (pending.requestedWrite) {
        const settings = this.store.getSettings();
        if (!settings.bridgeAllowWriteTargets.includes(pending.targetProvider)) {
          this.store.updateSettings({
            bridgeAllowWriteTargets: [...settings.bridgeAllowWriteTargets, pending.targetProvider]
          });
        }
      }
    }

    pending.resolve({ decision: 'approved' });
    this.emitStatusUpdated();
    return { ok: true };
  }

  /**
   * Reject a pending bridge relay.
   */
  reject(relayId: string, reason?: string): { ok: boolean } {
    const pending = this.pendingApprovals.get(relayId);
    if (!pending) return { ok: false };
    this.pendingApprovals.delete(relayId);
    pending.resolve({ decision: 'rejected', reason });
    this.emitStatusUpdated();
    return { ok: true };
  }

  /**
   * Abort a single active or pending-approval relay.
   */
  abort(relayId: string): { ok: boolean } {
    const pending = this.pendingApprovals.get(relayId);
    if (pending) {
      this.pendingApprovals.delete(relayId);
      pending.resolve({ decision: 'aborted' });
      this.emitStatusUpdated();
      return { ok: true };
    }

    const active = this.activeRuns.get(relayId);
    if (!active) return { ok: false };
    if (!active.controller.signal.aborted) {
      active.controller.abort(new GuardAbortError('桥接传话已被中止'));
    }
    for (const pid of active.pids) this.killTree(pid);
    this.activeRuns.delete(relayId);
    this.emitStatusUpdated();
    return { ok: true };
  }

  /**
   * Register a child PID on an active relay for clean Windows process tree termination.
   */
  registerPid(relayId: string, pid: number): void {
    const active = this.activeRuns.get(relayId);
    if (active && Number.isInteger(pid) && pid > 0) {
      active.pids.add(pid);
    }
  }

  /**
   * Global bridge kill switch: abort every active run, pending approval, and queued relay.
   */
  stopAll(): { abortedCount: number } {
    this.stopGeneration++;
    let abortedCount = 0;

    for (const [id, pending] of [...this.pendingApprovals.entries()]) {
      this.pendingApprovals.delete(id);
      pending.resolve({ decision: 'aborted' });
      abortedCount++;
    }

    for (const [id, active] of [...this.activeRuns.entries()]) {
      this.activeRuns.delete(id);
      if (!active.controller.signal.aborted) {
        active.controller.abort(new GuardAbortError('急停：已中止全部桥接传话'));
      }
      for (const pid of active.pids) this.killTree(pid);
      abortedCount++;
    }

    this.emitStatusUpdated();
    if (abortedCount > 0) {
      this.emit({
        type: 'system.notice',
        groupId: null,
        level: 'warning',
        text: `桥接急停：已中止全部 ${abortedCount} 个传话任务`
      });
    }
    return { abortedCount };
  }

  /**
   * Notify user via DM / desktop notification callback.
   */
  async notifyUser(payload: BridgeNotifyPayload): Promise<BridgeNotifyResult> {
    const message = String(payload.message ?? '').trim();
    if (!message) {
      return { ok: false, error: '通知内容不能为空' };
    }
    if (this.onNotifyUser) {
      return await this.onNotifyUser({
        title: payload.title?.trim() || null,
        message,
        priority: payload.priority === 'urgent' ? 'urgent' : 'normal',
        fromAgent: payload.fromAgent?.trim() || 'harness'
      });
    }
    this.emit({
      type: 'system.notice',
      groupId: null,
      level: payload.priority === 'urgent' ? 'warning' : 'info',
      text: payload.title ? `【${payload.title}】${message}` : message
    });
    return { ok: true };
  }

  /* ============================ internals ============================ */

  private resolveTargetAgent(
    providerId: CliProviderId,
    explicitAgentId?: string | null
  ): AgentRecord {
    if (explicitAgentId) {
      const found = this.store.getAgent(explicitAgentId);
      if (found && found.providerId === providerId) return found;
    }
    const agents = this.store.listAgents().filter((a) => a.providerId === providerId);
    const builtin = agents.find((a) => a.isBuiltin) ?? agents[0];
    if (builtin) return builtin;

    return {
      id: `agent-${providerId}`,
      providerId,
      name: PROVIDER_LABELS[providerId],
      avatarKey: providerId,
      color: '#10A37F',
      model: null,
      reasoningEffort: null,
      systemPersona: '',
      isBuiltin: true,
      createdAt: new Date(this.now()).toISOString()
    };
  }

  private waitForApproval(
    relayId: string,
    targetProvider: CliProviderId,
    requestedWrite: boolean
  ): Promise<ApprovalOutcome> {
    return new Promise<ApprovalOutcome>((resolveApproval) => {
      this.pendingApprovals.set(relayId, {
        relayId,
        targetProvider,
        requestedWrite,
        resolve: resolveApproval
      });
    });
  }

  private runSerialized<T>(
    sessionKey: string,
    targetAgentId: string,
    genAtQueue: number,
    fn: () => Promise<T>
  ): Promise<T> {
    const key = `${sessionKey}\u0000${targetAgentId}`;
    let entry = this.sessionLocks.get(key);
    if (!entry) {
      entry = { tail: Promise.resolve(), pending: 0 };
      this.sessionLocks.set(key, entry);
    }
    const lock = entry;
    lock.pending++;

    const run = async (): Promise<T> => {
      if (this.stopGeneration !== genAtQueue) {
        throw new GuardAbortError('排队中的桥接任务已被中止');
      }
      return fn();
    };

    const result = lock.tail.then(run, run);
    lock.tail = result.then(
      () => undefined,
      () => undefined
    );
    const cleanup = (): void => {
      lock.pending--;
      if (lock.pending <= 0 && this.sessionLocks.get(key) === lock) {
        this.sessionLocks.delete(key);
      }
    };
    result.then(cleanup, cleanup);
    return result;
  }

  private buildBridgePrompt(params: {
    fromAgent: string;
    sessionKey: string;
    targetAgent: AgentRecord;
    workspacePath: string | null;
    sandboxMode: SandboxMode;
    prompt: string;
    explicitFiles: string[];
    isFreshSession: boolean;
  }): string {
    const lines: string[] = [];
    const wsText = params.workspacePath || '未绑定';
    const permText =
      params.sandboxMode === 'workspace-write'
        ? `允许修改工作区 (${wsText}) 内文件，请谨慎操作并明确列出改动文件`
        : '只读模式，请勿修改任何文件，仅提供分析与建议';

    lines.push(
      `[AgentsChat 桥接请求 | 发起方: ${params.fromAgent} | 会话: ${params.sessionKey} | 工作区: ${wsText}]`
    );
    lines.push(`[权限]: ${permText}`);
    if (params.isFreshSession && params.targetAgent.systemPersona?.trim()) {
      lines.push(`[你的角色]: ${params.targetAgent.systemPersona.trim()}`);
    }
    if (params.explicitFiles.length > 0) {
      lines.push(
        `[参考文件]:\n${params.explicitFiles.map((f) => `- ${f}`).join('\n')}`
      );
    }
    lines.push('');
    lines.push(params.prompt);
    return lines.join('\n');
  }

  private async executeRelay(params: {
    relayId: string;
    sessionKey: string;
    fromAgent: string;
    targetProvider: CliProviderId;
    targetAgent: AgentRecord;
    provider: CliProviderRecord;
    adapter: CliAdapter;
    prompt: string;
    workspacePath: string | null;
    sandboxMode: SandboxMode;
    explicitFiles: string[];
    genAtQueue: number;
  }): Promise<BridgeRelayRecord> {
    if (this.stopGeneration !== params.genAtQueue) {
      throw new GuardAbortError('桥接传话已被中止');
    }

    const controller = new AbortController();
    const run: ActiveBridgeRun = {
      relayId: params.relayId,
      targetProvider: params.targetProvider,
      targetAgentId: params.targetAgent.id,
      sessionKey: params.sessionKey,
      controller,
      pids: new Set(),
      startedAt: this.now()
    };
    this.activeRuns.set(params.relayId, run);
    this.emitStatusUpdated();

    const existingSessionId = this.store.getBridgeSession(
      params.sessionKey,
      params.targetAgent.id
    );
    const builtPrompt = this.buildBridgePrompt({
      fromAgent: params.fromAgent,
      sessionKey: params.sessionKey,
      targetAgent: params.targetAgent,
      workspacePath: params.workspacePath,
      sandboxMode: params.sandboxMode,
      prompt: params.prompt,
      explicitFiles: params.explicitFiles,
      isFreshSession: !existingSessionId
    });

    let text = '';
    let doneFinalText = '';
    let thinking = '';
    const tools: ToolEvent[] = [];
    let streamSession: string | null = null;
    let stderr = '';
    let errorEventMsg: string | null = null;
    let errorExit: number | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let finalized = false;

    const flush = (): void => {
      flushTimer = null;
      if (finalized) return;
      this.store.updateBridgeRelay(params.relayId, {
        responseText: text,
        thinkingText: thinking,
        toolEvents: [...tools]
      });
    };
    const scheduleFlush = (): void => {
      if (finalized || flushTimer) return;
      if (this.persistThrottleMs === 0) return flush();
      flushTimer = setTimeout(flush, this.persistThrottleMs);
    };

    const onEvent = (ev: AdapterStreamEvent): void => {
      if (finalized) return;
      switch (ev.type) {
        case 'text_delta':
          text = ev.replace ? ev.text : text + ev.text;
          this.emit({
            type: 'bridge.relay_stream',
            relayId: params.relayId,
            deltaKind: 'text',
            text: ev.text,
            replace: ev.replace
          });
          scheduleFlush();
          break;
        case 'thinking':
          thinking = ev.replace ? ev.text : thinking + ev.text;
          this.emit({
            type: 'bridge.relay_stream',
            relayId: params.relayId,
            deltaKind: 'thinking',
            text: ev.text,
            replace: ev.replace
          });
          scheduleFlush();
          break;
        case 'tool_call': {
          const idx = tools.findIndex((t) => t.id === ev.tool.id);
          if (idx === -1) tools.push(ev.tool);
          else tools[idx] = { ...tools[idx], ...ev.tool };
          this.emit({
            type: 'bridge.relay_stream',
            relayId: params.relayId,
            deltaKind: 'tool',
            tool: ev.tool
          });
          scheduleFlush();
          break;
        }
        case 'session_id':
          streamSession = ev.sessionId;
          break;
        case 'stderr':
          stderr = (stderr + ev.text).slice(-8000);
          break;
        case 'error':
          errorEventMsg = ev.message;
          errorExit = ev.exitCode ?? null;
          if (ev.rawStderr) stderr = (stderr + ev.rawStderr).slice(-8000);
          break;
        case 'done':
          if (ev.sessionId) streamSession = ev.sessionId;
          if (ev.finalText) doneFinalText = ev.finalText;
          break;
      }
    };

    const extraEnv = this.getExtraEnv?.({
      relayId: params.relayId,
      targetProvider: params.targetProvider,
      targetAgentId: params.targetAgent.id
    });

    let result: AdapterRunResult | null = null;
    let thrown: unknown = null;
    try {
      result = await params.adapter.run(
        {
          prompt: builtPrompt,
          runtime: params.provider.resolvedRuntime!,
          workspacePath: params.workspacePath,
          sandboxMode: params.sandboxMode,
          sessionId: existingSessionId,
          model: params.targetAgent.model,
          reasoningEffort: params.targetAgent.reasoningEffort,
          cliVersion: params.provider.version,
          extraEnv,
          signal: controller.signal,
          timeoutMs: this.timeoutMs()
        },
        onEvent
      );
    } catch (err) {
      thrown = err;
    }

    finalized = true;
    if (flushTimer) clearTimeout(flushTimer);
    this.activeRuns.delete(params.relayId);

    const aborted =
      controller.signal.aborted ||
      Boolean(result?.aborted) ||
      (thrown != null && isAbortError(thrown));
    const finalText = (
      (result?.text && result.text.trim()) ||
      doneFinalText.trim() ||
      text.trim()
    ).trim();
    const exitCode = result ? result.exitCode : errorExit ?? (aborted ? null : 1);
    const ok =
      !aborted &&
      !thrown &&
      result != null &&
      result.exitCode === 0 &&
      !(errorEventMsg && !finalText);
    const status: BridgeRelayStatus = aborted ? 'aborted' : ok ? 'done' : 'error';
    const failure =
      thrown
        ? errorMessage(thrown)
        : errorEventMsg ??
          (result && result.exitCode !== 0
            ? `进程退出码 ${result.exitCode}${stderr ? `: ${stderr.trim().slice(0, 240)}` : ''}`
            : null);

    const finalTools = result?.toolEvents?.length ? result.toolEvents : tools;
    const referencedFiles = extractReferencedFiles({
      text: finalText,
      toolEvents: finalTools,
      workspacePath: params.workspacePath,
      explicitFiles: params.explicitFiles
    });

    const newSession = result?.sessionId ?? streamSession ?? null;
    if (status !== 'aborted' && newSession && newSession !== existingSessionId) {
      this.store.setBridgeSession(params.sessionKey, params.targetAgent.id, newSession);
    }

    const latencyMs = result?.latencyMs ?? this.now() - run.startedAt;
    const updated =
      this.store.updateBridgeRelay(params.relayId, {
        responseText: finalText,
        thinkingText: result?.thinkingText || thinking,
        toolEvents: finalTools,
        referencedFiles,
        status,
        latencyMs,
        exitCode: exitCode ?? null,
        error: status === 'done' ? null : status === 'aborted' ? '已被用户中止' : failure ?? '未知错误',
        finishedAt: new Date(this.now()).toISOString()
      }) ?? this.store.getBridgeRelay(params.relayId)!;

    this.emit({ type: 'bridge.relay_updated', relay: updated });
    this.emitStatusUpdated();

    if (status !== 'aborted') {
      try {
        this.onRelayFinished?.(params.targetProvider, updated);
      } catch {
        // ignore post-relay callback error
      }
    }

    return updated;
  }

  private timeoutMs(): number {
    if (this.fixedTimeoutMs && this.fixedTimeoutMs > 0) return this.fixedTimeoutMs;
    const sec = this.store.getSettings().defaultTimeoutSec;
    return Math.max(10, Math.min(300, Number(sec) || 180)) * 1000;
  }

  private emit(event: AppStreamEvent): void {
    try {
      this.emitEvent(event);
    } catch {
      // never break relay engine on UI listener error
    }
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
