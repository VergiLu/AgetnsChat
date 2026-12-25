import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, extname, join } from 'node:path';
import type {
  AgentRecord,
  AgyServerStatus,
  AppMode,
  AppSettings,
  BridgeLayoutMode,
  BridgeRelayRecord,
  BridgeRelayStatus,
  ChatFileItem,
  ChatMode,
  CliAuthStatus,
  CliCandidate,
  CliDiscoverySource,
  CliModelInfo,
  CliProviderId,
  CliProviderRecord,
  CliStatus,
  ConversationKind,
  CreateAgentInput,
  CreateGroupInput,
  FileClickAction,
  GroupMemberRecord,
  GroupRecord,
  GroupWithDetails,
  MessageMetadata,
  MessageRecord,
  MessageSenderType,
  MessageStatus,
  ProviderQuotaSnapshot,
  RegistryScanReport,
  ResolvedRuntimeInfo,
  SandboxMode,
  SearchMessageHit,
  ToolEvent,
  UpdateAgentInput,
  UpdateGroupInput
} from '../../shared/types';

interface SqliteStatementLike {
  run(...params: unknown[]): { lastInsertRowid?: number | bigint; changes?: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

type DatabaseSyncConstructor = new (path: string) => SqliteDatabaseLike;

function tryLoadDatabaseSync(): DatabaseSyncConstructor | null {
  try {
    const req = typeof require === 'function' ? require : createRequire(import.meta.url);
    const specifier = 'node:sqlite';
    const mod = req(specifier) as { DatabaseSync?: DatabaseSyncConstructor };
    return mod?.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: 'light',
  defaultMaxAutoTurns: 4,
  defaultTimeoutSec: 120,
  enableNotifications: true,
  minimizeToTray: false,
  sendOnEnter: true,
  quotaRefreshIntervalSec: 60,
  quotaPanelOpen: true,
  allowAgentGroupDm: true,
  enableLocalDmBridge: true,
  dshNativePassthrough: true,
  customAgentFolders: [],
  initialRegistryScanCompleted: false,
  appMode: 'group',
  bridgeLayout: 'split',
  fileClickAction: 'reveal_in_explorer',
  bridgeRequireApproval: false,
  bridgeEnabledTargets: ['codex', 'agy'],
  bridgeAllowWriteTargets: [],
  bridgeGlobalDshRegistered: false
};

export const DEFAULT_GROUP_ID = 'group-default';

const BUILTIN_PROVIDERS: Array<Pick<CliProviderRecord, 'id' | 'displayName'>> = [
  { id: 'agy', displayName: 'AGY (Antigravity)' },
  { id: 'codex', displayName: 'Codex CLI' },
  { id: 'dsh', displayName: 'DSH (DeepSeek Harness)' }
];

const BUILTIN_AGENTS: Array<Omit<AgentRecord, 'createdAt'>> = [
  {
    id: 'agent-agy',
    providerId: 'agy',
    name: 'AGY',
    avatarKey: 'agy',
    color: '#4F46E5',
    model: null,
    reasoningEffort: null,
    systemPersona:
      '你是 AGY，擅长系统架构设计、全栈方案规划与代码审阅。回答清晰精炼，直击要点。',
    isBuiltin: true
  },
  {
    id: 'agent-codex',
    providerId: 'codex',
    name: 'Codex',
    avatarKey: 'codex',
    color: '#10A37F',
    model: null,
    reasoningEffort: null,
    systemPersona:
      '你是 Codex，擅长深入代码分析、边界条件排查、重构与工程实现。注重准确性和实证。',
    isBuiltin: true
  },
  {
    id: 'agent-dsh',
    providerId: 'dsh',
    name: 'DSH',
    avatarKey: 'dsh',
    color: '#2563EB',
    model: null,
    reasoningEffort: null,
    systemPersona:
      '你是 DSH，擅长深度逻辑推理、方案复核与风险权衡。善于总结分歧并推动共识。',
    isBuiltin: true
  }
];

interface JsonSnapshot {
  seq: number;
  providers: CliProviderRecord[];
  agents: AgentRecord[];
  groups: GroupRecord[];
  members: GroupMemberRecord[];
  messages: MessageRecord[];
  settings: AppSettings;
  registryScanReport?: RegistryScanReport | null;
  bridgeRelays?: BridgeRelayRecord[];
  bridgeSessions?: Record<string, string>;
}

export interface CreateBridgeRelayInput {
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
}

export type UpdateBridgeRelayPatch = Partial<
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
>;

export interface SearchMessagesOptions {
  query: string;
  groupId?: string | null;
  filter?: 'all' | 'files' | 'images';
  senderId?: string | null;
  limit?: number;
}

export interface AppendMessageInput {
  messageId?: string;
  groupId: string;
  senderType: MessageSenderType;
  senderId: string;
  replyToMessageId?: string | null;
  mentions?: string[];
  content: string;
  thinkingText?: string;
  toolEvents?: ToolEvent[];
  status?: MessageStatus;
  latencyMs?: number | null;
  exitCode?: number | null;
  rawStderr?: string | null;
  metadata?: MessageMetadata | null;
  createdAt?: string;
}

export type UpdateMessagePatch = Partial<
  Pick<
    MessageRecord,
    | 'content'
    | 'thinkingText'
    | 'toolEvents'
    | 'status'
    | 'latencyMs'
    | 'exitCode'
    | 'rawStderr'
    | 'metadata'
    | 'mentions'
  >
>;

export interface StoreOptions {
  memoryOnly?: boolean;
  forceJsonFallback?: boolean;
}

export class AppStore {
  readonly dataDir: string;
  readonly memoryOnly: boolean;
  readonly backend: 'sqlite' | 'json';

  private db: SqliteDatabaseLike | null = null;
  private jsonPath: string;
  private mem: JsonSnapshot;

  constructor(dataDir: string, options: StoreOptions = {}) {
    this.dataDir = dataDir;
    this.memoryOnly = Boolean(options.memoryOnly);
    this.jsonPath = join(dataDir, 'agentschat-store.json');
    this.mem = {
      seq: 0,
      providers: [],
      agents: [],
      groups: [],
      members: [],
      messages: [],
      settings: normalizeSettings(undefined),
      registryScanReport: null,
      bridgeRelays: [],
      bridgeSessions: {}
    };

    if (!this.memoryOnly) {
      mkdirSync(dataDir, { recursive: true });
    }

    const DatabaseSync = options.forceJsonFallback ? null : tryLoadDatabaseSync();
    if (DatabaseSync) {
      let dbPath = ':memory:';
      if (!this.memoryOnly) {
        dbPath = join(dataDir, 'agentschat.sqlite');
        const legacyDbPath = join(dataDir, 'agent-wechat.sqlite');
        if (!existsSync(dbPath) && existsSync(legacyDbPath)) {
          try {
            copyFileSync(legacyDbPath, dbPath);
            for (const suffix of ['-wal', '-shm']) {
              if (existsSync(`${legacyDbPath}${suffix}`)) {
                copyFileSync(`${legacyDbPath}${suffix}`, `${dbPath}${suffix}`);
              }
            }
          } catch {
            // Fall back to opening legacy path directly if copy fails
            dbPath = legacyDbPath;
          }
        }
      }
      this.db = new DatabaseSync(dbPath);
      this.backend = 'sqlite';
      this.initSchema();
    } else {
      this.backend = 'json';
      this.loadJsonSnapshot();
    }

    this.seedDefaults();
  }

  private initSchema(): void {
    if (!this.db) return;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS cli_providers (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        configured_path TEXT,
        detected_path TEXT,
        discovery_source TEXT NOT NULL DEFAULT 'none',
        resolved_runtime_json TEXT,
        version TEXT,
        status TEXT NOT NULL DEFAULT 'checking',
        auth_status TEXT NOT NULL DEFAULT 'unknown',
        auth_detail TEXT,
        quota_summary TEXT,
        quota_json TEXT,
        models_json TEXT NOT NULL DEFAULT '[]',
        server_status TEXT,
        last_checked_at TEXT,
        last_error TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        candidates_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        name TEXT NOT NULL,
        avatar_key TEXT NOT NULL,
        color TEXT NOT NULL,
        model TEXT,
        reasoning_effort TEXT,
        system_persona TEXT NOT NULL DEFAULT '',
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        announcement TEXT NOT NULL DEFAULT '',
        workspace_path TEXT,
        chat_mode TEXT NOT NULL DEFAULT 'mention',
        max_auto_turns INTEGER NOT NULL DEFAULT 4,
        pinned INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'group',
        direct_agent_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        allow_write INTEGER NOT NULL DEFAULT 0,
        external_session_id TEXT,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (group_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id TEXT UNIQUE NOT NULL,
        group_id TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        reply_to_message_id TEXT,
        mentions_json TEXT NOT NULL DEFAULT '[]',
        content TEXT NOT NULL,
        thinking_text TEXT NOT NULL DEFAULT '',
        tool_events_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'done',
        latency_ms INTEGER,
        exit_code INTEGER,
        raw_stderr TEXT,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_group_seq ON messages(group_id, seq);

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bridge_relays (
        id TEXT PRIMARY KEY,
        session_key TEXT NOT NULL,
        from_agent TEXT NOT NULL,
        target_provider TEXT NOT NULL,
        target_agent_id TEXT NOT NULL,
        prompt TEXT NOT NULL,
        response_text TEXT NOT NULL DEFAULT '',
        thinking_text TEXT NOT NULL DEFAULT '',
        tool_events_json TEXT NOT NULL DEFAULT '[]',
        workspace_path TEXT,
        sandbox_mode TEXT NOT NULL DEFAULT 'read-only',
        referenced_files_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'running',
        latency_ms INTEGER,
        exit_code INTEGER,
        error TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_bridge_relays_created ON bridge_relays(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_bridge_relays_session ON bridge_relays(session_key, created_at DESC);

      CREATE TABLE IF NOT EXISTS bridge_sessions (
        session_key TEXT NOT NULL,
        target_agent_id TEXT NOT NULL,
        external_session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (session_key, target_agent_id)
      );
    `);

    this.migrateSchema();
  }

  private migrateSchema(): void {
    if (!this.db) return;

    const providerCols = this.db.prepare('PRAGMA table_info(cli_providers)').all();
    if (!providerCols.some((c) => String(c.name) === 'quota_json')) {
      this.db.exec('ALTER TABLE cli_providers ADD COLUMN quota_json TEXT;');
    }

    const groupCols = this.db.prepare('PRAGMA table_info(groups)').all();
    if (!groupCols.some((c) => String(c.name) === 'kind')) {
      this.db.exec("ALTER TABLE groups ADD COLUMN kind TEXT NOT NULL DEFAULT 'group';");
    }
    if (!groupCols.some((c) => String(c.name) === 'direct_agent_id')) {
      this.db.exec('ALTER TABLE groups ADD COLUMN direct_agent_id TEXT;');
    }

    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_direct_agent
        ON groups(direct_agent_id)
        WHERE kind = 'direct' AND direct_agent_id IS NOT NULL;
    `);
  }

  private loadJsonSnapshot(): void {
    if (this.memoryOnly) return;
    const legacyJsonPath = join(this.dataDir, 'agent-wechat-store.json');
    const sourcePath = existsSync(this.jsonPath)
      ? this.jsonPath
      : existsSync(legacyJsonPath)
        ? legacyJsonPath
        : null;
    if (!sourcePath) return;
    try {
      const raw = readFileSync(sourcePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<JsonSnapshot>;
      this.mem = {
        seq: Number(parsed.seq) || 0,
        providers: Array.isArray(parsed.providers)
          ? parsed.providers.map((p) => ({
              ...p,
              quota: p.quota ?? null
            }))
          : [],
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        groups: Array.isArray(parsed.groups)
          ? parsed.groups.map((g) => ({
              ...g,
              kind: (g.kind === 'direct' ? 'direct' : 'group') as ConversationKind,
              directAgentId: g.directAgentId ?? null
            }))
          : [],
        members: Array.isArray(parsed.members) ? parsed.members : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        settings: normalizeSettings(parsed.settings),
        registryScanReport: parsed.registryScanReport ?? null,
        bridgeRelays: Array.isArray(parsed.bridgeRelays) ? parsed.bridgeRelays : [],
        bridgeSessions:
          parsed.bridgeSessions && typeof parsed.bridgeSessions === 'object'
            ? { ...parsed.bridgeSessions }
            : {}
      };
    } catch {
      // Ignore corrupt JSON snapshot and start fresh
    }
  }

  private persistJson(): void {
    if (this.db || this.memoryOnly) return;
    writeFileSync(this.jsonPath, JSON.stringify(this.mem, null, 2), 'utf8');
  }

  private seedDefaults(): void {
    const now = new Date().toISOString();

    for (const p of BUILTIN_PROVIDERS) {
      if (!this.getCliProvider(p.id)) {
        this.upsertCliProvider(p.id, {
          displayName: p.displayName,
          configuredPath: null,
          detectedPath: null,
          discoverySource: 'none',
          resolvedRuntime: null,
          version: null,
          status: 'checking',
          authStatus: 'unknown',
          authDetail: null,
          quotaSummary: null,
          quota: null,
          models: [],
          serverStatus: p.id === 'agy' ? 'unknown' : null,
          lastCheckedAt: null,
          lastError: null,
          enabled: true,
          candidates: []
        });
      }
    }

    for (const agent of BUILTIN_AGENTS) {
      if (!this.getAgent(agent.id)) {
        if (this.db) {
          this.db
            .prepare(
              `INSERT INTO agents (
                id, provider_id, name, avatar_key, color, model, reasoning_effort,
                system_persona, is_builtin, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              agent.id,
              agent.providerId,
              agent.name,
              agent.avatarKey,
              agent.color,
              agent.model,
              agent.reasoningEffort,
              agent.systemPersona,
              agent.isBuiltin ? 1 : 0,
              now
            );
        } else {
          this.mem.agents.push({ ...agent, createdAt: now });
          this.persistJson();
        }
      }
    }

    if (this.listGroups().length === 0) {
      if (this.db) {
        this.db
          .prepare(
            `INSERT INTO groups (
              id, name, announcement, workspace_path, chat_mode, max_auto_turns,
              pinned, muted, unread_count, kind, direct_agent_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'group', NULL, ?, ?)`
          )
          .run(
            DEFAULT_GROUP_ID,
            '全员研发群',
            '欢迎来到多 Agent 协同研发群！支持 @点名、自由互聊、圆桌轮流与流水线模式。所有成员默认只读工作区。',
            null,
            'mention',
            4,
            1,
            0,
            0,
            now,
            now
          );
      } else {
        this.mem.groups.push({
          id: DEFAULT_GROUP_ID,
          name: '全员研发群',
          announcement:
            '欢迎来到多 Agent 协同研发群！支持 @点名、自由互聊、圆桌轮流与流水线模式。所有成员默认只读工作区。',
          workspacePath: null,
          chatMode: 'mention',
          maxAutoTurns: 4,
          pinned: true,
          muted: false,
          unreadCount: 0,
          kind: 'group',
          directAgentId: null,
          createdAt: now,
          updatedAt: now
        });
        this.persistJson();
      }

      BUILTIN_AGENTS.forEach((a, idx) => {
        this.addGroupMember(DEFAULT_GROUP_ID, a.id, { allowWrite: false, sortOrder: idx });
      });

      this.appendMessage({
        groupId: DEFAULT_GROUP_ID,
        senderType: 'system',
        senderId: 'system',
        content: 'AGY、Codex、DSH 已加入「全员研发群」。正在自动检测本机 CLI 环境，就绪后即可直接开始协作。',
        status: 'done',
        metadata: { noticeKind: 'info' }
      });
    }

    for (const builtinId of ['agent-agy', 'agent-codex', 'agent-dsh']) {
      if (this.getAgent(builtinId)) {
        this.ensureDirectConversation(builtinId);
      }
    }
  }

  // ==========================================================================
  // CLI Providers
  // ==========================================================================

  private rowToProvider(row: Record<string, unknown>): CliProviderRecord {
    return {
      id: row.id as CliProviderId,
      displayName: String(row.display_name ?? row.id),
      configuredPath: row.configured_path ? String(row.configured_path) : null,
      detectedPath: row.detected_path ? String(row.detected_path) : null,
      discoverySource: (row.discovery_source as CliDiscoverySource) || 'none',
      resolvedRuntime: safeParse<ResolvedRuntimeInfo | null>(row.resolved_runtime_json, null),
      version: row.version ? String(row.version) : null,
      status: (row.status as CliStatus) || 'checking',
      authStatus: (row.auth_status as CliAuthStatus) || 'unknown',
      authDetail: row.auth_detail ? String(row.auth_detail) : null,
      quotaSummary: row.quota_summary ? String(row.quota_summary) : null,
      quota: safeParse<ProviderQuotaSnapshot | null>(row.quota_json, null),
      models: safeParse<CliModelInfo[]>(row.models_json, []),
      serverStatus: (row.server_status as AgyServerStatus | null) ?? null,
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
      lastError: row.last_error ? String(row.last_error) : null,
      enabled: Boolean(row.enabled),
      candidates: safeParse<CliCandidate[]>(row.candidates_json, [])
    };
  }

  listCliProviders(): CliProviderRecord[] {
    const order: Record<CliProviderId, number> = { agy: 0, codex: 1, dsh: 2 };
    if (this.db) {
      const rows = this.db.prepare('SELECT * FROM cli_providers').all();
      return rows
        .map((r) => this.rowToProvider(r))
        .sort((a, b) => (order[a.id] ?? 99) - (order[b.id] ?? 99));
    }
    return [...this.mem.providers].sort((a, b) => (order[a.id] ?? 99) - (order[b.id] ?? 99));
  }

  getCliProvider(id: CliProviderId): CliProviderRecord | null {
    if (this.db) {
      const row = this.db.prepare('SELECT * FROM cli_providers WHERE id = ?').get(id);
      return row ? this.rowToProvider(row) : null;
    }
    return this.mem.providers.find((p) => p.id === id) ?? null;
  }

  upsertCliProvider(
    id: CliProviderId,
    patch: Partial<Omit<CliProviderRecord, 'id'>>
  ): CliProviderRecord {
    const existing = this.getCliProvider(id);
    const defaultName =
      BUILTIN_PROVIDERS.find((p) => p.id === id)?.displayName ?? id.toUpperCase();
    const merged: CliProviderRecord = {
      id,
      displayName: patch.displayName ?? existing?.displayName ?? defaultName,
      configuredPath:
        patch.configuredPath !== undefined
          ? patch.configuredPath
          : (existing?.configuredPath ?? null),
      detectedPath:
        patch.detectedPath !== undefined ? patch.detectedPath : (existing?.detectedPath ?? null),
      discoverySource: patch.discoverySource ?? existing?.discoverySource ?? 'none',
      resolvedRuntime:
        patch.resolvedRuntime !== undefined
          ? patch.resolvedRuntime
          : (existing?.resolvedRuntime ?? null),
      version: patch.version !== undefined ? patch.version : (existing?.version ?? null),
      status: patch.status ?? existing?.status ?? 'checking',
      authStatus: patch.authStatus ?? existing?.authStatus ?? 'unknown',
      authDetail: patch.authDetail !== undefined ? patch.authDetail : (existing?.authDetail ?? null),
      quotaSummary:
        patch.quotaSummary !== undefined ? patch.quotaSummary : (existing?.quotaSummary ?? null),
      quota: patch.quota !== undefined ? patch.quota : (existing?.quota ?? null),
      models: patch.models ?? existing?.models ?? [],
      serverStatus:
        patch.serverStatus !== undefined ? patch.serverStatus : (existing?.serverStatus ?? null),
      lastCheckedAt:
        patch.lastCheckedAt !== undefined
          ? patch.lastCheckedAt
          : (existing?.lastCheckedAt ?? null),
      lastError: patch.lastError !== undefined ? patch.lastError : (existing?.lastError ?? null),
      enabled: patch.enabled !== undefined ? patch.enabled : (existing?.enabled ?? true),
      candidates: patch.candidates ?? existing?.candidates ?? []
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO cli_providers (
            id, display_name, configured_path, detected_path, discovery_source,
            resolved_runtime_json, version, status, auth_status, auth_detail,
            quota_summary, quota_json, models_json, server_status, last_checked_at,
            last_error, enabled, candidates_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            display_name = excluded.display_name,
            configured_path = excluded.configured_path,
            detected_path = excluded.detected_path,
            discovery_source = excluded.discovery_source,
            resolved_runtime_json = excluded.resolved_runtime_json,
            version = excluded.version,
            status = excluded.status,
            auth_status = excluded.auth_status,
            auth_detail = excluded.auth_detail,
            quota_summary = excluded.quota_summary,
            quota_json = excluded.quota_json,
            models_json = excluded.models_json,
            server_status = excluded.server_status,
            last_checked_at = excluded.last_checked_at,
            last_error = excluded.last_error,
            enabled = excluded.enabled,
            candidates_json = excluded.candidates_json`
        )
        .run(
          merged.id,
          merged.displayName,
          merged.configuredPath,
          merged.detectedPath,
          merged.discoverySource,
          merged.resolvedRuntime ? JSON.stringify(merged.resolvedRuntime) : null,
          merged.version,
          merged.status,
          merged.authStatus,
          merged.authDetail,
          merged.quotaSummary,
          merged.quota ? JSON.stringify(merged.quota) : null,
          JSON.stringify(merged.models),
          merged.serverStatus,
          merged.lastCheckedAt,
          merged.lastError,
          merged.enabled ? 1 : 0,
          JSON.stringify(merged.candidates)
        );
    } else {
      const idx = this.mem.providers.findIndex((p) => p.id === id);
      if (idx === -1) {
        this.mem.providers.push(merged);
      } else {
        this.mem.providers[idx] = merged;
      }
      this.persistJson();
    }

    return merged;
  }

  updateProviderQuota(
    providerId: CliProviderId,
    quota: ProviderQuotaSnapshot | null,
    quotaSummary: string | null
  ): CliProviderRecord | null {
    const existing = this.getCliProvider(providerId);
    if (!existing) return null;

    if (this.db) {
      this.db
        .prepare('UPDATE cli_providers SET quota_json = ?, quota_summary = ? WHERE id = ?')
        .run(quota ? JSON.stringify(quota) : null, quotaSummary, providerId);
      return this.getCliProvider(providerId);
    }

    const updated: CliProviderRecord = {
      ...existing,
      quota,
      quotaSummary
    };
    const idx = this.mem.providers.findIndex((p) => p.id === providerId);
    if (idx !== -1) {
      this.mem.providers[idx] = updated;
      this.persistJson();
    }
    return updated;
  }

  // ==========================================================================
  // Agents
  // ==========================================================================

  private rowToAgent(row: Record<string, unknown>): AgentRecord {
    return {
      id: String(row.id),
      providerId: row.provider_id as CliProviderId,
      name: String(row.name),
      avatarKey: String(row.avatar_key),
      color: String(row.color),
      model: row.model ? String(row.model) : null,
      reasoningEffort: row.reasoning_effort ? String(row.reasoning_effort) : null,
      systemPersona: String(row.system_persona ?? ''),
      isBuiltin: Boolean(row.is_builtin),
      createdAt: String(row.created_at)
    };
  }

  listAgents(): AgentRecord[] {
    if (this.db) {
      const rows = this.db
        .prepare('SELECT * FROM agents ORDER BY is_builtin DESC, created_at ASC')
        .all();
      return rows.map((r) => this.rowToAgent(r));
    }
    return [...this.mem.agents].sort((a, b) => {
      if (a.isBuiltin !== b.isBuiltin) return a.isBuiltin ? -1 : 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }

  getAgent(id: string): AgentRecord | null {
    if (this.db) {
      const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id);
      return row ? this.rowToAgent(row) : null;
    }
    return this.mem.agents.find((a) => a.id === id) ?? null;
  }

  createAgent(input: CreateAgentInput): AgentRecord {
    const now = new Date().toISOString();
    const record: AgentRecord = {
      id: `agent-${randomUUID().slice(0, 8)}`,
      providerId: input.providerId,
      name: input.name.trim(),
      avatarKey: input.avatarKey?.trim() || input.providerId,
      color: input.color?.trim() || '#0EA5E9',
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      systemPersona: input.systemPersona ?? '',
      isBuiltin: false,
      createdAt: now
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO agents (
            id, provider_id, name, avatar_key, color, model, reasoning_effort,
            system_persona, is_builtin, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        )
        .run(
          record.id,
          record.providerId,
          record.name,
          record.avatarKey,
          record.color,
          record.model,
          record.reasoningEffort,
          record.systemPersona,
          record.createdAt
        );
    } else {
      this.mem.agents.push(record);
      this.persistJson();
    }

    return record;
  }

  updateAgent(id: string, patch: UpdateAgentInput): AgentRecord | null {
    const existing = this.getAgent(id);
    if (!existing) return null;

    const merged: AgentRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      avatarKey: patch.avatarKey !== undefined ? patch.avatarKey : existing.avatarKey,
      color: patch.color !== undefined ? patch.color : existing.color,
      model: patch.model !== undefined ? patch.model : existing.model,
      reasoningEffort:
        patch.reasoningEffort !== undefined ? patch.reasoningEffort : existing.reasoningEffort,
      systemPersona:
        patch.systemPersona !== undefined ? patch.systemPersona : existing.systemPersona
    };

    if (this.db) {
      this.db
        .prepare(
          `UPDATE agents
           SET name = ?, avatar_key = ?, color = ?, model = ?, reasoning_effort = ?, system_persona = ?
           WHERE id = ?`
        )
        .run(
          merged.name,
          merged.avatarKey,
          merged.color,
          merged.model,
          merged.reasoningEffort,
          merged.systemPersona,
          id
        );
      if (patch.name !== undefined && merged.name !== existing.name) {
        this.db
          .prepare("UPDATE groups SET name = ? WHERE kind = 'direct' AND direct_agent_id = ?")
          .run(merged.name, id);
      }
    } else {
      const idx = this.mem.agents.findIndex((a) => a.id === id);
      if (idx !== -1) this.mem.agents[idx] = merged;
      if (patch.name !== undefined && merged.name !== existing.name) {
        for (const g of this.mem.groups) {
          if (g.kind === 'direct' && g.directAgentId === id) {
            g.name = merged.name;
          }
        }
      }
      this.persistJson();
    }

    return merged;
  }

  deleteAgent(id: string): boolean {
    const existing = this.getAgent(id);
    if (!existing || existing.isBuiltin) return false;

    if (this.db) {
      const directRows = this.db
        .prepare("SELECT id FROM groups WHERE kind = 'direct' AND direct_agent_id = ?")
        .all(id);
      for (const row of directRows) {
        this.deleteGroup(String(row.id));
      }
      this.db.prepare('DELETE FROM group_members WHERE agent_id = ?').run(id);
      this.db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    } else {
      const directGroups = this.mem.groups.filter(
        (g) => g.kind === 'direct' && g.directAgentId === id
      );
      for (const dg of directGroups) {
        this.deleteGroup(dg.id);
      }
      this.mem.members = this.mem.members.filter((m) => m.agentId !== id);
      this.mem.agents = this.mem.agents.filter((a) => a.id !== id);
      this.persistJson();
    }
    return true;
  }

  // ==========================================================================
  // Groups & Members
  // ==========================================================================

  private rowToGroup(row: Record<string, unknown>): GroupRecord {
    return {
      id: String(row.id),
      name: String(row.name),
      announcement: String(row.announcement ?? ''),
      workspacePath: row.workspace_path ? String(row.workspace_path) : null,
      chatMode: (row.chat_mode as ChatMode) || 'mention',
      maxAutoTurns: clampInt(Number(row.max_auto_turns), 1, 12, 4),
      pinned: Boolean(row.pinned),
      muted: Boolean(row.muted),
      unreadCount: Number(row.unread_count ?? 0),
      kind: row.kind === 'direct' ? 'direct' : 'group',
      directAgentId: row.direct_agent_id ? String(row.direct_agent_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at)
    };
  }

  private rowToMember(row: Record<string, unknown>): GroupMemberRecord {
    return {
      groupId: String(row.group_id),
      agentId: String(row.agent_id),
      sortOrder: Number(row.sort_order ?? 0),
      allowWrite: Boolean(row.allow_write),
      externalSessionId: row.external_session_id ? String(row.external_session_id) : null,
      lastReadSeq: Number(row.last_read_seq ?? 0),
      joinedAt: String(row.joined_at)
    };
  }

  listGroups(): GroupRecord[] {
    if (this.db) {
      const rows = this.db
        .prepare('SELECT * FROM groups ORDER BY pinned DESC, updated_at DESC')
        .all();
      return rows.map((r) => this.rowToGroup(r));
    }
    return [...this.mem.groups].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  getGroup(groupId: string): GroupRecord | null {
    if (this.db) {
      const row = this.db.prepare('SELECT * FROM groups WHERE id = ?').get(groupId);
      return row ? this.rowToGroup(row) : null;
    }
    return this.mem.groups.find((g) => g.id === groupId) ?? null;
  }

  getGroupDetails(groupId: string, activeAgentIds: string[] = []): GroupWithDetails | null {
    const group = this.getGroup(groupId);
    if (!group) return null;
    return {
      ...group,
      members: this.getGroupMembers(groupId),
      lastMessage: this.getLastMessage(groupId),
      activeAgentIds
    };
  }

  listGroupDetails(activeRunsMap?: Map<string, Set<string>>): GroupWithDetails[] {
    return this.listGroups().map((g) => ({
      ...g,
      members: this.getGroupMembers(g.id),
      lastMessage: this.getLastMessage(g.id),
      activeAgentIds: activeRunsMap ? Array.from(activeRunsMap.get(g.id) ?? []) : []
    }));
  }

  createGroup(input: CreateGroupInput): GroupRecord {
    const now = new Date().toISOString();
    const record: GroupRecord = {
      id: `group-${randomUUID().slice(0, 8)}`,
      name: input.name.trim() || '新建协作群',
      announcement: input.announcement ?? '',
      workspacePath: input.workspacePath ?? null,
      chatMode: input.chatMode ?? 'mention',
      maxAutoTurns: clampInt(input.maxAutoTurns ?? 4, 1, 12, 4),
      pinned: false,
      muted: false,
      unreadCount: 0,
      kind: 'group',
      directAgentId: null,
      createdAt: now,
      updatedAt: now
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO groups (
            id, name, announcement, workspace_path, chat_mode, max_auto_turns,
            pinned, muted, unread_count, kind, direct_agent_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'group', NULL, ?, ?)`
        )
        .run(
          record.id,
          record.name,
          record.announcement,
          record.workspacePath,
          record.chatMode,
          record.maxAutoTurns,
          record.createdAt,
          record.updatedAt
        );
    } else {
      this.mem.groups.push(record);
      this.persistJson();
    }

    const uniqueMemberIds = Array.from(new Set(input.memberAgentIds));
    uniqueMemberIds.forEach((agentId, idx) => {
      if (this.getAgent(agentId)) {
        this.addGroupMember(record.id, agentId, { allowWrite: false, sortOrder: idx });
      }
    });

    const memberNames = uniqueMemberIds
      .map((id) => this.getAgent(id)?.name)
      .filter(Boolean)
      .join('、');

    this.appendMessage({
      groupId: record.id,
      senderType: 'system',
      senderId: 'system',
      content: memberNames
        ? `${memberNames} 已加入群聊「${record.name}」。`
        : `群聊「${record.name}」已创建。`,
      status: 'done',
      metadata: { noticeKind: 'info' }
    });

    return record;
  }

  ensureDirectConversation(agentId: string): GroupWithDetails {
    const agent = this.getAgent(agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${agentId}`);
    }

    let existing: GroupRecord | null = null;
    if (this.db) {
      const row = this.db
        .prepare("SELECT * FROM groups WHERE kind = 'direct' AND direct_agent_id = ? LIMIT 1")
        .get(agentId);
      existing = row ? this.rowToGroup(row) : null;
    } else {
      existing =
        this.mem.groups.find((g) => g.kind === 'direct' && g.directAgentId === agentId) ?? null;
    }

    if (existing) {
      if (!this.getGroupMember(existing.id, agentId)) {
        this.addGroupMember(existing.id, agentId, { allowWrite: false, sortOrder: 0 });
      }
      return this.getGroupDetails(existing.id)!;
    }

    const baseId = `dm-${agentId}`;
    const id = this.getGroup(baseId) ? `${baseId}-${randomUUID().slice(0, 6)}` : baseId;
    const now = new Date().toISOString();
    const record: GroupRecord = {
      id,
      name: agent.name,
      announcement: '',
      workspacePath: null,
      chatMode: 'mention',
      maxAutoTurns: 1,
      pinned: false,
      muted: false,
      unreadCount: 0,
      kind: 'direct',
      directAgentId: agentId,
      createdAt: now,
      updatedAt: now
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO groups (
            id, name, announcement, workspace_path, chat_mode, max_auto_turns,
            pinned, muted, unread_count, kind, direct_agent_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'direct', ?, ?, ?)`
        )
        .run(
          record.id,
          record.name,
          record.announcement,
          record.workspacePath,
          record.chatMode,
          record.maxAutoTurns,
          record.directAgentId,
          record.createdAt,
          record.updatedAt
        );
    } else {
      this.mem.groups.push(record);
      this.persistJson();
    }

    this.addGroupMember(record.id, agentId, { allowWrite: false, sortOrder: 0 });

    this.appendMessage({
      groupId: record.id,
      senderType: 'system',
      senderId: 'system',
      content: `已开启与 ${agent.name} 的 1对1 私聊任务窗口，可直接下发指令（无需 @）。`,
      status: 'done',
      metadata: { noticeKind: 'info' }
    });

    return this.getGroupDetails(record.id)!;
  }

  updateGroup(groupId: string, patch: UpdateGroupInput): GroupRecord | null {
    const existing = this.getGroup(groupId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const merged: GroupRecord = {
      ...existing,
      name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      announcement: patch.announcement !== undefined ? patch.announcement : existing.announcement,
      workspacePath:
        patch.workspacePath !== undefined ? patch.workspacePath : existing.workspacePath,
      chatMode: existing.kind === 'direct' ? 'mention' : (patch.chatMode ?? existing.chatMode),
      maxAutoTurns:
        patch.maxAutoTurns !== undefined
          ? clampInt(patch.maxAutoTurns, 1, 12, existing.maxAutoTurns)
          : existing.maxAutoTurns,
      pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
      muted: patch.muted !== undefined ? patch.muted : existing.muted,
      updatedAt: now
    };

    if (this.db) {
      this.db
        .prepare(
          `UPDATE groups
           SET name = ?, announcement = ?, workspace_path = ?, chat_mode = ?,
               max_auto_turns = ?, pinned = ?, muted = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          merged.name,
          merged.announcement,
          merged.workspacePath,
          merged.chatMode,
          merged.maxAutoTurns,
          merged.pinned ? 1 : 0,
          merged.muted ? 1 : 0,
          merged.updatedAt,
          groupId
        );
    } else {
      const idx = this.mem.groups.findIndex((g) => g.id === groupId);
      if (idx !== -1) this.mem.groups[idx] = merged;
      this.persistJson();
    }

    return merged;
  }

  deleteGroup(groupId: string): boolean {
    const existing = this.getGroup(groupId);
    if (!existing) return false;

    if (this.db) {
      this.db.prepare('DELETE FROM messages WHERE group_id = ?').run(groupId);
      this.db.prepare('DELETE FROM group_members WHERE group_id = ?').run(groupId);
      this.db.prepare('DELETE FROM groups WHERE id = ?').run(groupId);
    } else {
      this.mem.messages = this.mem.messages.filter((m) => m.groupId !== groupId);
      this.mem.members = this.mem.members.filter((m) => m.groupId !== groupId);
      this.mem.groups = this.mem.groups.filter((g) => g.id !== groupId);
      this.persistJson();
    }
    return true;
  }

  incrementUnread(groupId: string, delta = 1): void {
    const existing = this.getGroup(groupId);
    if (!existing) return;
    const next = Math.max(0, existing.unreadCount + delta);
    if (this.db) {
      this.db.prepare('UPDATE groups SET unread_count = ? WHERE id = ?').run(next, groupId);
    } else {
      const idx = this.mem.groups.findIndex((g) => g.id === groupId);
      if (idx !== -1) this.mem.groups[idx].unreadCount = next;
      this.persistJson();
    }
  }

  clearUnread(groupId: string): void {
    if (this.db) {
      this.db.prepare('UPDATE groups SET unread_count = 0 WHERE id = ?').run(groupId);
    } else {
      const idx = this.mem.groups.findIndex((g) => g.id === groupId);
      if (idx !== -1) this.mem.groups[idx].unreadCount = 0;
      this.persistJson();
    }
  }

  markGroupRead(groupId: string): void {
    this.clearUnread(groupId);
  }

  getUnreadTotal(): number {
    if (this.db) {
      const row = this.db
        .prepare('SELECT COALESCE(SUM(unread_count), 0) AS total FROM groups')
        .get();
      return Number(row?.total ?? 0);
    }
    return this.mem.groups.reduce((sum, g) => sum + (g.unreadCount || 0), 0);
  }

  private touchGroup(groupId: string, isoTime?: string): void {
    const now = isoTime || new Date().toISOString();
    if (this.db) {
      this.db.prepare('UPDATE groups SET updated_at = ? WHERE id = ?').run(now, groupId);
    } else {
      const idx = this.mem.groups.findIndex((g) => g.id === groupId);
      if (idx !== -1) this.mem.groups[idx].updatedAt = now;
    }
  }

  getGroupMembers(groupId: string): GroupMemberRecord[] {
    if (this.db) {
      const rows = this.db
        .prepare(
          'SELECT * FROM group_members WHERE group_id = ? ORDER BY sort_order ASC, joined_at ASC'
        )
        .all(groupId);
      return rows.map((r) => this.rowToMember(r));
    }
    return this.mem.members
      .filter((m) => m.groupId === groupId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.joinedAt.localeCompare(b.joinedAt));
  }

  getGroupMember(groupId: string, agentId: string): GroupMemberRecord | null {
    if (this.db) {
      const row = this.db
        .prepare('SELECT * FROM group_members WHERE group_id = ? AND agent_id = ?')
        .get(groupId, agentId);
      return row ? this.rowToMember(row) : null;
    }
    return this.mem.members.find((m) => m.groupId === groupId && m.agentId === agentId) ?? null;
  }

  addGroupMember(
    groupId: string,
    agentId: string,
    options: { allowWrite?: boolean; sortOrder?: number } = {}
  ): GroupMemberRecord {
    const group = this.getGroup(groupId);
    if (group && group.kind === 'direct' && group.directAgentId !== agentId) {
      throw new Error('私聊会话不支持添加其他成员');
    }

    const existing = this.getGroupMember(groupId, agentId);
    if (existing) return existing;

    const currentMembers = this.getGroupMembers(groupId);
    const sortOrder =
      options.sortOrder !== undefined
        ? options.sortOrder
        : currentMembers.length > 0
          ? Math.max(...currentMembers.map((m) => m.sortOrder)) + 1
          : 0;

    const record: GroupMemberRecord = {
      groupId,
      agentId,
      sortOrder,
      allowWrite: Boolean(options.allowWrite),
      externalSessionId: null,
      lastReadSeq: 0,
      joinedAt: new Date().toISOString()
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO group_members (
            group_id, agent_id, sort_order, allow_write, external_session_id, last_read_seq, joined_at
          ) VALUES (?, ?, ?, ?, NULL, 0, ?)`
        )
        .run(
          record.groupId,
          record.agentId,
          record.sortOrder,
          record.allowWrite ? 1 : 0,
          record.joinedAt
        );
    } else {
      this.mem.members.push(record);
      this.persistJson();
    }

    return record;
  }

  removeGroupMember(groupId: string, agentId: string): boolean {
    const group = this.getGroup(groupId);
    if (group && group.kind === 'direct') {
      return false;
    }

    const existing = this.getGroupMember(groupId, agentId);
    if (!existing) return false;

    if (this.db) {
      this.db
        .prepare('DELETE FROM group_members WHERE group_id = ? AND agent_id = ?')
        .run(groupId, agentId);
    } else {
      this.mem.members = this.mem.members.filter(
        (m) => !(m.groupId === groupId && m.agentId === agentId)
      );
      this.persistJson();
    }
    return true;
  }

  updateGroupMember(
    groupId: string,
    agentId: string,
    patch: {
      allowWrite?: boolean;
      sortOrder?: number;
      externalSessionId?: string | null;
      lastReadSeq?: number;
    }
  ): GroupMemberRecord | null {
    const existing = this.getGroupMember(groupId, agentId);
    if (!existing) return null;

    const merged: GroupMemberRecord = {
      ...existing,
      allowWrite: patch.allowWrite !== undefined ? patch.allowWrite : existing.allowWrite,
      sortOrder: patch.sortOrder !== undefined ? patch.sortOrder : existing.sortOrder,
      externalSessionId:
        patch.externalSessionId !== undefined
          ? patch.externalSessionId
          : existing.externalSessionId,
      lastReadSeq: patch.lastReadSeq !== undefined ? patch.lastReadSeq : existing.lastReadSeq
    };

    if (this.db) {
      this.db
        .prepare(
          `UPDATE group_members
           SET allow_write = ?, sort_order = ?, external_session_id = ?, last_read_seq = ?
           WHERE group_id = ? AND agent_id = ?`
        )
        .run(
          merged.allowWrite ? 1 : 0,
          merged.sortOrder,
          merged.externalSessionId,
          merged.lastReadSeq,
          groupId,
          agentId
        );
    } else {
      const idx = this.mem.members.findIndex(
        (m) => m.groupId === groupId && m.agentId === agentId
      );
      if (idx !== -1) this.mem.members[idx] = merged;
      this.persistJson();
    }

    return merged;
  }

  resetGroupSessions(groupId: string, lastReadSeq?: number): void {
    const seq = lastReadSeq !== undefined ? lastReadSeq : this.getLatestSeq(groupId);
    if (this.db) {
      this.db
        .prepare(
          'UPDATE group_members SET external_session_id = NULL, last_read_seq = ? WHERE group_id = ?'
        )
        .run(seq, groupId);
    } else {
      for (const m of this.mem.members) {
        if (m.groupId === groupId) {
          m.externalSessionId = null;
          m.lastReadSeq = seq;
        }
      }
      this.persistJson();
    }
  }

  // ==========================================================================
  // Messages
  // ==========================================================================

  private rowToMessage(row: Record<string, unknown>): MessageRecord {
    return {
      seq: Number(row.seq),
      messageId: String(row.message_id),
      groupId: String(row.group_id),
      senderType: row.sender_type as MessageSenderType,
      senderId: String(row.sender_id),
      replyToMessageId: row.reply_to_message_id ? String(row.reply_to_message_id) : null,
      mentions: safeParse<string[]>(row.mentions_json, []),
      content: String(row.content ?? ''),
      thinkingText: String(row.thinking_text ?? ''),
      toolEvents: safeParse<ToolEvent[]>(row.tool_events_json, []),
      status: (row.status as MessageStatus) || 'done',
      latencyMs:
        row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
      exitCode:
        row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
      rawStderr: row.raw_stderr ? String(row.raw_stderr) : null,
      metadata: safeParse<MessageMetadata | null>(row.metadata_json, null),
      createdAt: String(row.created_at)
    };
  }

  appendMessage(input: AppendMessageInput): MessageRecord {
    const createdAt = input.createdAt || new Date().toISOString();
    const messageId = input.messageId || `msg-${randomUUID()}`;
    const record: MessageRecord = {
      seq: 0,
      messageId,
      groupId: input.groupId,
      senderType: input.senderType,
      senderId: input.senderId,
      replyToMessageId: input.replyToMessageId ?? null,
      mentions: input.mentions ?? [],
      content: input.content,
      thinkingText: input.thinkingText ?? '',
      toolEvents: input.toolEvents ?? [],
      status: input.status ?? 'done',
      latencyMs: input.latencyMs ?? null,
      exitCode: input.exitCode ?? null,
      rawStderr: input.rawStderr ?? null,
      metadata: input.metadata ?? null,
      createdAt
    };

    if (this.db) {
      const info = this.db
        .prepare(
          `INSERT INTO messages (
            message_id, group_id, sender_type, sender_id, reply_to_message_id,
            mentions_json, content, thinking_text, tool_events_json, status,
            latency_ms, exit_code, raw_stderr, metadata_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.messageId,
          record.groupId,
          record.senderType,
          record.senderId,
          record.replyToMessageId,
          JSON.stringify(record.mentions),
          record.content,
          record.thinkingText,
          JSON.stringify(record.toolEvents),
          record.status,
          record.latencyMs,
          record.exitCode,
          record.rawStderr,
          record.metadata ? JSON.stringify(record.metadata) : null,
          record.createdAt
        );
      record.seq = Number(info.lastInsertRowid);
      this.touchGroup(record.groupId, createdAt);
    } else {
      record.seq = ++this.mem.seq;
      this.mem.messages.push(record);
      this.touchGroup(record.groupId, createdAt);
      this.persistJson();
    }

    return record;
  }

  updateMessage(messageId: string, patch: UpdateMessagePatch): MessageRecord | null {
    const existing = this.getMessage(messageId);
    if (!existing) return null;

    const merged: MessageRecord = {
      ...existing,
      content: patch.content !== undefined ? patch.content : existing.content,
      thinkingText: patch.thinkingText !== undefined ? patch.thinkingText : existing.thinkingText,
      toolEvents: patch.toolEvents !== undefined ? patch.toolEvents : existing.toolEvents,
      status: patch.status !== undefined ? patch.status : existing.status,
      latencyMs: patch.latencyMs !== undefined ? patch.latencyMs : existing.latencyMs,
      exitCode: patch.exitCode !== undefined ? patch.exitCode : existing.exitCode,
      rawStderr: patch.rawStderr !== undefined ? patch.rawStderr : existing.rawStderr,
      metadata: patch.metadata !== undefined ? patch.metadata : existing.metadata,
      mentions: patch.mentions !== undefined ? patch.mentions : existing.mentions
    };

    if (this.db) {
      this.db
        .prepare(
          `UPDATE messages
           SET content = ?, thinking_text = ?, tool_events_json = ?, status = ?,
               latency_ms = ?, exit_code = ?, raw_stderr = ?, metadata_json = ?, mentions_json = ?
           WHERE message_id = ?`
        )
        .run(
          merged.content,
          merged.thinkingText,
          JSON.stringify(merged.toolEvents),
          merged.status,
          merged.latencyMs,
          merged.exitCode,
          merged.rawStderr,
          merged.metadata ? JSON.stringify(merged.metadata) : null,
          JSON.stringify(merged.mentions),
          messageId
        );
    } else {
      const idx = this.mem.messages.findIndex((m) => m.messageId === messageId);
      if (idx !== -1) this.mem.messages[idx] = merged;
      this.persistJson();
    }

    return merged;
  }

  getMessage(messageId: string): MessageRecord | null {
    if (this.db) {
      const row = this.db.prepare('SELECT * FROM messages WHERE message_id = ?').get(messageId);
      return row ? this.rowToMessage(row) : null;
    }
    return this.mem.messages.find((m) => m.messageId === messageId) ?? null;
  }

  listMessages(
    groupId: string,
    options: { sinceSeq?: number; limit?: number } = {}
  ): MessageRecord[] {
    const sinceSeq = Math.max(0, Number(options.sinceSeq) || 0);
    const limit = clampInt(options.limit ?? 300, 1, 1000, 300);

    if (this.db) {
      const rows = this.db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM messages
             WHERE group_id = ? AND seq > ?
             ORDER BY seq DESC
             LIMIT ?
           ) ORDER BY seq ASC`
        )
        .all(groupId, sinceSeq, limit);
      return rows.map((r) => this.rowToMessage(r));
    }

    return this.mem.messages
      .filter((m) => m.groupId === groupId && m.seq > sinceSeq)
      .sort((a, b) => a.seq - b.seq)
      .slice(-limit);
  }

  getLastMessage(groupId: string): MessageRecord | null {
    if (this.db) {
      const row = this.db
        .prepare('SELECT * FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 1')
        .get(groupId);
      return row ? this.rowToMessage(row) : null;
    }
    const list = this.mem.messages.filter((m) => m.groupId === groupId);
    return list.length > 0 ? list[list.length - 1] : null;
  }

  getLatestSeq(groupId: string): number {
    const last = this.getLastMessage(groupId);
    return last ? last.seq : 0;
  }

  clearMessages(groupId: string): void {
    if (this.db) {
      this.db.prepare('DELETE FROM messages WHERE group_id = ?').run(groupId);
    } else {
      this.mem.messages = this.mem.messages.filter((m) => m.groupId !== groupId);
      this.persistJson();
    }
    this.resetGroupSessions(groupId, 0);
  }

  // ==========================================================================
  // Chat Search & Chat Files Index
  // ==========================================================================

  searchMessages(options: SearchMessagesOptions): SearchMessageHit[] {
    const query = (options.query ?? '').trim().toLowerCase();
    const filter = options.filter ?? 'all';
    const groupId = options.groupId?.trim() || null;
    const senderId = options.senderId?.trim() || null;
    const limit = clampInt(options.limit ?? 80, 1, 300, 80);

    // If completely unrestricted and query is empty, still return recent matches for files/images/sender
    if (!query && filter === 'all' && !senderId) {
      return [];
    }

    const groupsMap = new Map(this.listGroups().map((g) => [g.id, g]));
    let candidates: MessageRecord[];

    if (this.db) {
      const conds: string[] = [];
      const params: unknown[] = [];
      if (groupId) {
        conds.push('group_id = ?');
        params.push(groupId);
      }
      if (senderId) {
        conds.push('sender_id = ?');
        params.push(senderId);
      }
      const whereClause = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
      const rows = this.db
        .prepare(`SELECT * FROM messages ${whereClause} ORDER BY seq DESC LIMIT 2000`)
        .all(...params);
      candidates = rows.map((r) => this.rowToMessage(r));
    } else {
      candidates = [...this.mem.messages]
        .filter((m) => (!groupId || m.groupId === groupId) && (!senderId || m.senderId === senderId))
        .sort((a, b) => b.seq - a.seq);
    }

    const hits: SearchMessageHit[] = [];
    for (const msg of candidates) {
      if (hits.length >= limit) break;
      const attachments = Array.isArray(msg.metadata?.attachments) ? msg.metadata.attachments : [];
      const referencedFiles = Array.isArray(msg.metadata?.referencedFiles)
        ? msg.metadata.referencedFiles
        : [];

      if (filter === 'images') {
        const hasImage = attachments.some((a) => a.kind === 'image');
        if (!hasImage) continue;
      } else if (filter === 'files') {
        const hasFile = attachments.length > 0 || referencedFiles.length > 0;
        if (!hasFile) continue;
      }

      if (query) {
        const inContent = msg.content.toLowerCase().includes(query);
        const inAttachments = attachments.some(
          (a) =>
            (a.name && a.name.toLowerCase().includes(query)) ||
            (a.path && a.path.toLowerCase().includes(query))
        );
        const inRefs = referencedFiles.some((p) => p.toLowerCase().includes(query));
        const inTools = msg.toolEvents.some(
          (t) =>
            (t.summary && t.summary.toLowerCase().includes(query)) ||
            (t.name && t.name.toLowerCase().includes(query))
        );
        if (!inContent && !inAttachments && !inRefs && !inTools) continue;
      }

      const grp = groupsMap.get(msg.groupId);
      hits.push({
        message: msg,
        groupId: msg.groupId,
        groupName: grp?.name ?? msg.groupId,
        groupKind: grp?.kind ?? 'group'
      });
    }

    return hits;
  }

  listChatFiles(groupId?: string | null): ChatFileItem[] {
    const targetGroupId = groupId?.trim() || null;
    const groupsMap = new Map(this.listGroups().map((g) => [g.id, g]));

    let messages: MessageRecord[];
    if (this.db) {
      const rows = targetGroupId
        ? this.db
            .prepare('SELECT * FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 1000')
            .all(targetGroupId)
        : this.db.prepare('SELECT * FROM messages ORDER BY seq DESC LIMIT 1500').all();
      messages = rows.map((r) => this.rowToMessage(r));
    } else {
      messages = [...this.mem.messages]
        .filter((m) => !targetGroupId || m.groupId === targetGroupId)
        .sort((a, b) => b.seq - a.seq);
    }

    const items: ChatFileItem[] = [];
    for (const msg of messages) {
      const grp = groupsMap.get(msg.groupId);
      const groupName = grp?.name ?? msg.groupId;
      const seenInMsg = new Set<string>();

      const attachments = Array.isArray(msg.metadata?.attachments) ? msg.metadata.attachments : [];
      attachments.forEach((att, idx) => {
        if (!att || typeof att.path !== 'string' || !att.path.trim()) return;
        const normKey = att.path.trim().toLowerCase();
        if (seenInMsg.has(normKey)) return;
        seenInMsg.add(normKey);

        const exists = safeExists(att.path);
        const stat = exists ? safeStat(att.path) : null;
        const kind: 'file' | 'image' | 'folder' =
          att.kind === 'folder' || stat?.isDirectory()
            ? 'folder'
            : att.kind === 'image' || isImageExt(att.ext || extname(att.name || att.path))
              ? 'image'
              : 'file';
        const name = att.name?.trim() || basename(att.path) || att.path;
        const ext = kind === 'folder' ? '' : (att.ext || extname(name || att.path)).toLowerCase();

        items.push({
          id: `${msg.messageId}:att:${idx}`,
          groupId: msg.groupId,
          groupName,
          messageId: msg.messageId,
          senderType: msg.senderType,
          senderId: msg.senderId,
          name,
          path: att.path,
          kind,
          ext,
          size: att.size ?? (stat && !stat.isDirectory() ? stat.size : null),
          exists,
          source: 'attachment',
          createdAt: msg.createdAt
        });
      });

      const referencedFiles = Array.isArray(msg.metadata?.referencedFiles)
        ? msg.metadata.referencedFiles
        : [];
      referencedFiles.forEach((rawPath, idx) => {
        if (typeof rawPath !== 'string' || !rawPath.trim()) return;
        const cleaned = rawPath.trim();
        const normKey = cleaned.toLowerCase();
        if (seenInMsg.has(normKey)) return;
        seenInMsg.add(normKey);

        const exists = safeExists(cleaned);
        const stat = exists ? safeStat(cleaned) : null;
        const isDir = Boolean(stat?.isDirectory());
        const name = basename(cleaned) || cleaned;
        const ext = isDir ? '' : extname(name).toLowerCase();
        const kind: 'file' | 'image' | 'folder' = isDir
          ? 'folder'
          : isImageExt(ext)
            ? 'image'
            : 'file';

        items.push({
          id: `${msg.messageId}:ref:${idx}`,
          groupId: msg.groupId,
          groupName,
          messageId: msg.messageId,
          senderType: msg.senderType,
          senderId: msg.senderId,
          name,
          path: cleaned,
          kind,
          ext,
          size: stat && !isDir ? stat.size : null,
          exists,
          source: 'agent_mention',
          createdAt: msg.createdAt
        });
      });
    }

    return items;
  }

  // ==========================================================================
  // Bridge Relays & Bridge Sessions
  // ==========================================================================

  private rowToBridgeRelay(row: Record<string, unknown>): BridgeRelayRecord {
    return {
      id: String(row.id),
      sessionKey: String(row.session_key),
      fromAgent: String(row.from_agent),
      targetProvider: row.target_provider as CliProviderId,
      targetAgentId: String(row.target_agent_id),
      prompt: String(row.prompt ?? ''),
      responseText: String(row.response_text ?? ''),
      thinkingText: String(row.thinking_text ?? ''),
      toolEvents: safeParse<ToolEvent[]>(row.tool_events_json, []),
      workspacePath: row.workspace_path ? String(row.workspace_path) : null,
      sandboxMode: (row.sandbox_mode as SandboxMode) || 'read-only',
      referencedFiles: safeParse<string[]>(row.referenced_files_json, []),
      status: (row.status as BridgeRelayStatus) || 'running',
      latencyMs:
        row.latency_ms === null || row.latency_ms === undefined ? null : Number(row.latency_ms),
      exitCode:
        row.exit_code === null || row.exit_code === undefined ? null : Number(row.exit_code),
      error: row.error ? String(row.error) : null,
      createdAt: String(row.created_at),
      finishedAt: row.finished_at ? String(row.finished_at) : null
    };
  }

  createBridgeRelay(input: CreateBridgeRelayInput): BridgeRelayRecord {
    const now = input.createdAt || new Date().toISOString();
    const record: BridgeRelayRecord = {
      id: input.id || `relay-${randomUUID().slice(0, 12)}`,
      sessionKey: input.sessionKey.trim() || 'default',
      fromAgent: input.fromAgent.trim() || 'harness',
      targetProvider: input.targetProvider,
      targetAgentId: input.targetAgentId,
      prompt: input.prompt,
      responseText: input.responseText ?? '',
      thinkingText: input.thinkingText ?? '',
      toolEvents: input.toolEvents ?? [],
      workspacePath: input.workspacePath ?? null,
      sandboxMode: input.sandboxMode ?? 'read-only',
      referencedFiles: input.referencedFiles ?? [],
      status: input.status ?? 'running',
      latencyMs: input.latencyMs ?? null,
      exitCode: input.exitCode ?? null,
      error: input.error ?? null,
      createdAt: now,
      finishedAt: input.finishedAt ?? null
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO bridge_relays (
            id, session_key, from_agent, target_provider, target_agent_id,
            prompt, response_text, thinking_text, tool_events_json,
            workspace_path, sandbox_mode, referenced_files_json, status,
            latency_ms, exit_code, error, created_at, finished_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          record.id,
          record.sessionKey,
          record.fromAgent,
          record.targetProvider,
          record.targetAgentId,
          record.prompt,
          record.responseText,
          record.thinkingText,
          JSON.stringify(record.toolEvents),
          record.workspacePath,
          record.sandboxMode,
          JSON.stringify(record.referencedFiles),
          record.status,
          record.latencyMs,
          record.exitCode,
          record.error,
          record.createdAt,
          record.finishedAt
        );
    } else {
      this.mem.bridgeRelays = this.mem.bridgeRelays ?? [];
      this.mem.bridgeRelays.push(record);
      this.persistJson();
    }

    return record;
  }

  updateBridgeRelay(id: string, patch: UpdateBridgeRelayPatch): BridgeRelayRecord | null {
    const existing = this.getBridgeRelay(id);
    if (!existing) return null;

    const merged: BridgeRelayRecord = {
      ...existing,
      responseText: patch.responseText !== undefined ? patch.responseText : existing.responseText,
      thinkingText: patch.thinkingText !== undefined ? patch.thinkingText : existing.thinkingText,
      toolEvents: patch.toolEvents !== undefined ? patch.toolEvents : existing.toolEvents,
      workspacePath:
        patch.workspacePath !== undefined ? patch.workspacePath : existing.workspacePath,
      sandboxMode: patch.sandboxMode !== undefined ? patch.sandboxMode : existing.sandboxMode,
      referencedFiles:
        patch.referencedFiles !== undefined ? patch.referencedFiles : existing.referencedFiles,
      status: patch.status !== undefined ? patch.status : existing.status,
      latencyMs: patch.latencyMs !== undefined ? patch.latencyMs : existing.latencyMs,
      exitCode: patch.exitCode !== undefined ? patch.exitCode : existing.exitCode,
      error: patch.error !== undefined ? patch.error : existing.error,
      finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt
    };

    if (this.db) {
      this.db
        .prepare(
          `UPDATE bridge_relays
           SET response_text = ?, thinking_text = ?, tool_events_json = ?,
               workspace_path = ?, sandbox_mode = ?, referenced_files_json = ?,
               status = ?, latency_ms = ?, exit_code = ?, error = ?, finished_at = ?
           WHERE id = ?`
        )
        .run(
          merged.responseText,
          merged.thinkingText,
          JSON.stringify(merged.toolEvents),
          merged.workspacePath,
          merged.sandboxMode,
          JSON.stringify(merged.referencedFiles),
          merged.status,
          merged.latencyMs,
          merged.exitCode,
          merged.error,
          merged.finishedAt,
          id
        );
    } else {
      this.mem.bridgeRelays = this.mem.bridgeRelays ?? [];
      const idx = this.mem.bridgeRelays.findIndex((r) => r.id === id);
      if (idx !== -1) this.mem.bridgeRelays[idx] = merged;
      this.persistJson();
    }

    return merged;
  }

  getBridgeRelay(id: string): BridgeRelayRecord | null {
    if (this.db) {
      const row = this.db.prepare('SELECT * FROM bridge_relays WHERE id = ?').get(id);
      return row ? this.rowToBridgeRelay(row) : null;
    }
    return (this.mem.bridgeRelays ?? []).find((r) => r.id === id) ?? null;
  }

  listBridgeRelays(limit = 100): BridgeRelayRecord[] {
    const safeLimit = clampInt(limit, 1, 500, 100);
    if (this.db) {
      const rows = this.db
        .prepare('SELECT * FROM bridge_relays ORDER BY created_at DESC, rowid DESC LIMIT ?')
        .all(safeLimit);
      return rows.map((r) => this.rowToBridgeRelay(r));
    }
    return [...(this.mem.bridgeRelays ?? [])]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, safeLimit);
  }

  clearBridgeRelays(): void {
    if (this.db) {
      this.db.prepare('DELETE FROM bridge_relays').run();
    } else {
      this.mem.bridgeRelays = [];
      this.persistJson();
    }
  }

  getBridgeSession(sessionKey: string, targetAgentId: string): string | null {
    const key = sessionKey.trim() || 'default';
    if (this.db) {
      const row = this.db
        .prepare(
          'SELECT external_session_id FROM bridge_sessions WHERE session_key = ? AND target_agent_id = ?'
        )
        .get(key, targetAgentId);
      return row?.external_session_id ? String(row.external_session_id) : null;
    }
    return this.mem.bridgeSessions?.[`${key}::${targetAgentId}`] ?? null;
  }

  setBridgeSession(
    sessionKey: string,
    targetAgentId: string,
    externalSessionId: string | null
  ): void {
    const key = sessionKey.trim() || 'default';
    const cleaned = externalSessionId?.trim() || null;

    if (this.db) {
      if (!cleaned) {
        this.db
          .prepare('DELETE FROM bridge_sessions WHERE session_key = ? AND target_agent_id = ?')
          .run(key, targetAgentId);
      } else {
        this.db
          .prepare(
            `INSERT INTO bridge_sessions (session_key, target_agent_id, external_session_id, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(session_key, target_agent_id)
             DO UPDATE SET external_session_id = excluded.external_session_id, updated_at = excluded.updated_at`
          )
          .run(key, targetAgentId, cleaned, new Date().toISOString());
      }
    } else {
      this.mem.bridgeSessions = this.mem.bridgeSessions ?? {};
      const mapKey = `${key}::${targetAgentId}`;
      if (!cleaned) {
        delete this.mem.bridgeSessions[mapKey];
      } else {
        this.mem.bridgeSessions[mapKey] = cleaned;
      }
      this.persistJson();
    }
  }

  clearBridgeSessions(sessionKey?: string): void {
    const key = sessionKey?.trim();
    if (this.db) {
      if (key) {
        this.db.prepare('DELETE FROM bridge_sessions WHERE session_key = ?').run(key);
      } else {
        this.db.prepare('DELETE FROM bridge_sessions').run();
      }
    } else {
      if (!this.mem.bridgeSessions) return;
      if (key) {
        const prefix = `${key}::`;
        for (const k of Object.keys(this.mem.bridgeSessions)) {
          if (k.startsWith(prefix)) delete this.mem.bridgeSessions[k];
        }
      } else {
        this.mem.bridgeSessions = {};
      }
      this.persistJson();
    }
  }

  // ==========================================================================
  // App Settings & Registry Scan Report
  // ==========================================================================

  getSettings(): AppSettings {
    if (this.db) {
      const row = this.db
        .prepare("SELECT value_json FROM app_settings WHERE key = 'app_settings'")
        .get();
      if (!row?.value_json) return normalizeSettings(undefined);
      return normalizeSettings(safeParse<Partial<AppSettings>>(row.value_json, {}));
    }
    return normalizeSettings(this.mem.settings);
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const merged = normalizeSettings({
      ...this.getSettings(),
      ...patch
    });
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO app_settings (key, value_json)
           VALUES ('app_settings', ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
        )
        .run(JSON.stringify(merged));
    } else {
      this.mem.settings = merged;
      this.persistJson();
    }
    return merged;
  }

  addCustomAgentFolder(folderPath: string): AppSettings {
    const cleaned = normalizeFolderPath(folderPath);
    const current = this.getSettings();
    if (!cleaned) return current;
    const key = cleaned.toLowerCase();
    const existing = current.customAgentFolders.filter((p) => normalizeFolderPath(p).toLowerCase() !== key);
    return this.updateSettings({
      customAgentFolders: [...existing, cleaned]
    });
  }

  removeCustomAgentFolder(folderPath: string): AppSettings {
    const cleaned = normalizeFolderPath(folderPath);
    const current = this.getSettings();
    if (!cleaned) return current;
    const key = cleaned.toLowerCase();
    const next = current.customAgentFolders.filter((p) => normalizeFolderPath(p).toLowerCase() !== key);
    return this.updateSettings({
      customAgentFolders: next
    });
  }

  getRegistryScanReport(): RegistryScanReport | null {
    if (this.db) {
      const row = this.db
        .prepare("SELECT value_json FROM app_settings WHERE key = 'registry_scan_report'")
        .get();
      if (!row?.value_json) return null;
      return safeParse<RegistryScanReport | null>(row.value_json, null);
    }
    return this.mem.registryScanReport ?? null;
  }

  saveRegistryScanReport(report: RegistryScanReport): void {
    if (this.db) {
      this.db
        .prepare(
          `INSERT INTO app_settings (key, value_json)
           VALUES ('registry_scan_report', ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
        )
        .run(JSON.stringify(report));
    } else {
      this.mem.registryScanReport = report;
      this.persistJson();
    }
  }

  close(): void {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
    }
  }
}

function safeParse<T>(raw: unknown, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeFolderPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/^"+|"+$/g, '');
  if (!trimmed) return '';
  if (/^[A-Za-z]:\\?$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}\\`;
  }
  return trimmed.replace(/[\\/]+$/, '');
}

function normalizeCustomFolders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const normalized = normalizeFolderPath(item);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

const VALID_CLI_PROVIDERS = new Set<CliProviderId>(['codex', 'agy', 'dsh']);
const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.ico',
  '.avif'
]);

function isImageExt(ext: string | undefined): boolean {
  if (!ext) return false;
  return IMAGE_EXTENSIONS.has(ext.toLowerCase());
}

function safeExists(targetPath: string): boolean {
  try {
    return existsSync(targetPath);
  } catch {
    return false;
  }
}

function safeStat(targetPath: string) {
  try {
    return statSync(targetPath);
  } catch {
    return null;
  }
}

function normalizeProviderList(raw: unknown, fallback: CliProviderId[]): CliProviderId[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<CliProviderId>();
  const out: CliProviderId[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && VALID_CLI_PROVIDERS.has(item as CliProviderId)) {
      const pid = item as CliProviderId;
      if (!seen.has(pid)) {
        seen.add(pid);
        out.push(pid);
      }
    }
  }
  return out;
}

function normalizeSettings(partial: Partial<AppSettings> | undefined): AppSettings {
  const merged = {
    ...DEFAULT_APP_SETTINGS,
    ...(partial ?? {})
  };
  const appMode: AppMode =
    merged.appMode === 'bridge' || merged.appMode === 'group'
      ? merged.appMode
      : DEFAULT_APP_SETTINGS.appMode;
  const bridgeLayout: BridgeLayoutMode =
    merged.bridgeLayout === 'split' ||
    merged.bridgeLayout === 'monitor_only' ||
    merged.bridgeLayout === 'harness_full'
      ? merged.bridgeLayout
      : DEFAULT_APP_SETTINGS.bridgeLayout;
  const fileClickAction: FileClickAction =
    merged.fileClickAction === 'reveal_in_explorer' ||
    merged.fileClickAction === 'quick_preview' ||
    merged.fileClickAction === 'open_default'
      ? merged.fileClickAction
      : DEFAULT_APP_SETTINGS.fileClickAction;

  return {
    ...merged,
    dshNativePassthrough:
      partial?.dshNativePassthrough !== undefined
        ? Boolean(partial.dshNativePassthrough)
        : DEFAULT_APP_SETTINGS.dshNativePassthrough,
    customAgentFolders: normalizeCustomFolders(merged.customAgentFolders),
    initialRegistryScanCompleted: Boolean(merged.initialRegistryScanCompleted),
    appMode,
    bridgeLayout,
    fileClickAction,
    bridgeRequireApproval: Boolean(merged.bridgeRequireApproval),
    bridgeEnabledTargets: normalizeProviderList(
      partial?.bridgeEnabledTargets,
      DEFAULT_APP_SETTINGS.bridgeEnabledTargets
    ),
    bridgeAllowWriteTargets: normalizeProviderList(
      partial?.bridgeAllowWriteTargets,
      DEFAULT_APP_SETTINGS.bridgeAllowWriteTargets
    ),
    bridgeGlobalDshRegistered: Boolean(merged.bridgeGlobalDshRegistered)
  };
}
