// Canonical shared contracts between Main, Preload, Renderer, CLI Engine, Orchestrator, and Store.

export type CliProviderId = 'codex' | 'agy' | 'dsh';

export type CliStatus = 'ready' | 'needs_auth' | 'not_found' | 'checking' | 'disabled';

export type CliDiscoverySource = 'configured' | 'path' | 'known_dir' | 'registry' | 'none';

export type CliAuthStatus = 'authenticated' | 'unauthenticated' | 'unknown' | 'error';

export type AgyServerStatus = 'active' | 'inactive' | 'unknown';

export type ChatMode = 'mention' | 'auto_discuss' | 'round_robin' | 'pipeline';

export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export type HarnessStatusState = 'stopped' | 'starting' | 'running' | 'error';

export interface HarnessServerStatus {
  state: HarnessStatusState;
  url: string | null;
  port: number | null;
  version: string | null;
  profileName: string;
  syncedPlugins: string[];
  headlessPlugins: string[];
  desktopModel: string | null;
  desktopReasoningEffort: string | null;
  startedAt: string | null;
  error: string | null;
}

export interface HarnessSessionEntry {
  sessionId: string;
  workspacePath: string | null;
  workspaceLabel: string;
  updatedAt: string;
  title?: string | null;
}

export type MessageSenderType = 'user' | 'agent' | 'system';

export type MessageStatus = 'streaming' | 'done' | 'error' | 'aborted';

export type ThemeMode = 'light' | 'dark';

export type AppMode = 'group' | 'bridge';

export type BridgeLayoutMode = 'split' | 'monitor_only' | 'harness_full';

export type FileClickAction = 'reveal_in_explorer' | 'quick_preview' | 'open_default';

export type ConversationKind = 'group' | 'direct';

export type QuotaBucketKind = 'percentage' | 'balance';

export interface QuotaBucket {
  id: string;
  label: string;
  kind: QuotaBucketKind;
  remainingPercent?: number | null;
  usedPercent?: number | null;
  balanceAmount?: number | null;
  currency?: string | null;
  todayUsage?: number | null;
  windowMinutes?: number | null;
  /** ISO-8601 UTC timestamp for next quota reset */
  resetsAt?: string | null;
  /** True when resetsAt <= now relative to local clock */
  resetPassed?: boolean;
  resetPolicyNote?: string | null;
}

export interface ProviderQuotaSnapshot {
  providerId: CliProviderId;
  planLabel?: string | null;
  buckets: QuotaBucket[];
  source: 'cli_usage' | 'local_session_telemetry' | 'local_usage_file' | 'unavailable';
  sourceDetail?: string | null;
  fetchedAt: string;
  snapshotAt?: string | null;
  error?: string | null;
}

export interface DmOriginMetadata {
  kind: 'group_private' | 'bridge_push';
  title?: string | null;
  priority?: 'normal' | 'urgent';
  sourceGroupId?: string | null;
  sourceGroupName?: string | null;
  sourceMessageId?: string | null;
}

export interface DmBridgeInfo {
  enabled: boolean;
  running: boolean;
  url: string | null;
  port: number | null;
  cliScriptPath: string;
  configFilePath: string;
  tokenPreview: string | null;
}

export type RegistrySourceKind =
  | 'uninstall_hkcu'
  | 'uninstall_hklm'
  | 'uninstall_wow64'
  | 'app_paths'
  | 'registry_env_path';

export interface DiscoveredAgentSoftware {
  id: string;
  name: string;
  version: string | null;
  publisher: string | null;
  installDir: string | null;
  executablePath: string | null;
  registryKey: string;
  registrySource: RegistrySourceKind;
  matchedProviderId: CliProviderId | null;
  /** 'supported_cli' can chat directly; 'detected_agent_app' is informational */
  supportLevel: 'supported_cli' | 'detected_agent_app';
  existsOnDisk: boolean;
}

export interface RegistryScanReport {
  scannedAt: string;
  origin: 'installer' | 'first_launch' | 'manual' | 'startup';
  durationMs: number;
  scannedKeysCount: number;
  software: DiscoveredAgentSoftware[];
  matchedProviders: Partial<Record<CliProviderId, string[]>>;
  error?: string | null;
}

export interface FolderVerifiedAgentMatch {
  providerId: CliProviderId | null;
  name: string;
  executablePath: string;
  supportLevel: 'supported_cli' | 'detected_agent_app';
  verified: boolean;
  version: string | null;
  verifyDetail: string;
  runtime?: ResolvedRuntimeInfo | null;
}

export interface FolderInspectionResult {
  folderPath: string;
  exists: boolean;
  targetProviderId?: CliProviderId | null;
  found: boolean;
  /** True when targetProviderId was specified and verified in this folder */
  targetMatched: boolean;
  matches: FolderVerifiedAgentMatch[];
  scannedDirsCount: number;
  truncated: boolean;
  durationMs: number;
  summary: string;
  error?: string | null;
}

export interface CliCandidate {
  path: string;
  source: Exclude<CliDiscoverySource, 'none'>;
  exists: boolean;
  notes?: string;
}

export interface ResolvedRuntimeInfo {
  /** Path to the discovered CLI entrypoint (.exe / .cmd / .js) */
  executablePath: string;
  /** Optional underlying binary to spawn directly (e.g. node.exe or DeepSeek Harness.exe) */
  runnerPath?: string;
  /** Optional script path passed to runnerPath (e.g. codex.js or dsh cli.js) */
  scriptPath?: string;
  /** Optional arguments prepended before CLI subcommands */
  extraArgs?: string[];
  /** Optional environment variables required by the runtime (e.g. ELECTRON_RUN_AS_NODE=1) */
  extraEnv?: Record<string, string>;
  source: CliDiscoverySource;
  candidates?: CliCandidate[];
}

export interface CliModelInfo {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

export interface CliProviderRecord {
  id: CliProviderId;
  displayName: string;
  configuredPath: string | null;
  detectedPath: string | null;
  discoverySource: CliDiscoverySource;
  resolvedRuntime: ResolvedRuntimeInfo | null;
  version: string | null;
  status: CliStatus;
  authStatus: CliAuthStatus;
  authDetail: string | null;
  quotaSummary: string | null;
  quota: ProviderQuotaSnapshot | null;
  models: CliModelInfo[];
  serverStatus: AgyServerStatus | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  enabled: boolean;
  candidates: CliCandidate[];
}

export interface CliPingResult {
  providerId: CliProviderId;
  ok: boolean;
  replyText: string;
  ttftMs: number | null;
  totalMs: number;
  sessionId?: string | null;
  exitCode?: number | null;
  error?: string | null;
}

export interface AgentRecord {
  id: string;
  providerId: CliProviderId;
  name: string;
  avatarKey: string;
  color: string;
  model: string | null;
  reasoningEffort: string | null;
  systemPersona: string;
  isBuiltin: boolean;
  createdAt: string;
}

export interface CreateAgentInput {
  providerId: CliProviderId;
  name: string;
  avatarKey?: string;
  color?: string;
  model?: string | null;
  reasoningEffort?: string | null;
  systemPersona?: string;
}

export interface UpdateAgentInput {
  name?: string;
  avatarKey?: string;
  color?: string;
  model?: string | null;
  reasoningEffort?: string | null;
  systemPersona?: string;
}

export interface GroupRecord {
  id: string;
  name: string;
  announcement: string;
  workspacePath: string | null;
  chatMode: ChatMode;
  maxAutoTurns: number;
  pinned: boolean;
  muted: boolean;
  unreadCount: number;
  kind: ConversationKind;
  directAgentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMemberRecord {
  groupId: string;
  agentId: string;
  sortOrder: number;
  allowWrite: boolean;
  externalSessionId: string | null;
  lastReadSeq: number;
  joinedAt: string;
}

export interface ToolEvent {
  id: string;
  name: string;
  status: 'running' | 'done' | 'error';
  summary?: string;
  input?: string;
  output?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface MessageAttachment {
  name: string;
  path: string;
  kind: 'file' | 'image' | 'folder';
  size?: number;
  ext?: string;
  mimeType?: string;
  exists?: boolean;
  previewDataUrl?: string;
  source?: 'picker' | 'drop' | 'clipboard' | 'forward' | 'agent';
}

export interface ResolvedFileTarget {
  rawText: string;
  resolvedPath: string | null;
  exists: boolean;
  isDirectory: boolean;
  size?: number | null;
  ext?: string | null;
  line?: number | null;
  endLine?: number | null;
}

export interface FilePreviewResult {
  ok: boolean;
  path: string;
  name: string;
  kind: 'text' | 'image' | 'binary' | 'directory' | 'missing';
  size: number;
  ext: string;
  content?: string;
  totalLines?: number;
  truncated?: boolean;
  dataUrl?: string;
  error?: string | null;
}

export interface WorkspaceTreeNode {
  name: string;
  path: string;
  isDirectory: boolean;
  size?: number;
  ext?: string;
  hasChildren?: boolean;
}

export interface ChatFileItem {
  id: string;
  groupId: string;
  groupName: string;
  messageId: string;
  senderType: MessageSenderType;
  senderId: string;
  name: string;
  path: string;
  kind: 'file' | 'image' | 'folder';
  ext: string;
  size?: number | null;
  exists: boolean;
  source: 'attachment' | 'agent_mention';
  createdAt: string;
}

export interface SearchMessageHit {
  message: MessageRecord;
  groupId: string;
  groupName: string;
  groupKind: ConversationKind;
}

export type BridgeRelayStatus =
  | 'pending_approval'
  | 'running'
  | 'done'
  | 'error'
  | 'aborted'
  | 'rejected';

export interface BridgeRelayRecord {
  id: string;
  sessionKey: string;
  fromAgent: string;
  targetProvider: CliProviderId;
  targetAgentId: string;
  prompt: string;
  responseText: string;
  thinkingText: string;
  toolEvents: ToolEvent[];
  workspacePath: string | null;
  sandboxMode: SandboxMode;
  referencedFiles: string[];
  status: BridgeRelayStatus;
  latencyMs: number | null;
  exitCode: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface BridgeServerInfo {
  running: boolean;
  url: string | null;
  port: number | null;
  mcpScriptPath: string;
  cliScriptPath: string;
  globalDshRegistered: boolean;
  activeCount: number;
  pendingApprovalCount: number;
}

export interface BridgeAskInput {
  targetProvider: CliProviderId;
  targetAgentId?: string | null;
  prompt: string;
  sessionKey?: string;
  workspacePath?: string | null;
  sandboxMode?: SandboxMode;
  files?: string[];
  fromAgent?: string;
  skipApproval?: boolean;
}

export interface MessageMetadata {
  canContinueTurns?: boolean;
  suggestedExtraTurns?: number;
  isContextDivider?: boolean;
  modelUsed?: string | null;
  providerId?: CliProviderId | null;
  sessionId?: string | null;
  commandSummary?: string | null;
  attachments?: MessageAttachment[];
  referencedFiles?: string[];
  autoTurnIndex?: number;
  maxAutoTurns?: number;
  dmOrigin?: DmOriginMetadata | null;
  sentDmCount?: number;
  sentDmMessageIds?: string[];
  noticeKind?:
    | 'info'
    | 'warning'
    | 'limit_reached'
    | 'divider'
    | 'offline_agent'
    | 'cli_status';
  [key: string]: unknown;
}

export interface MessageRecord {
  seq: number;
  messageId: string;
  groupId: string;
  senderType: MessageSenderType;
  senderId: string;
  replyToMessageId: string | null;
  mentions: string[];
  content: string;
  thinkingText: string;
  toolEvents: ToolEvent[];
  status: MessageStatus;
  latencyMs: number | null;
  exitCode: number | null;
  rawStderr: string | null;
  metadata: MessageMetadata | null;
  createdAt: string;
}

export interface GroupWithDetails extends GroupRecord {
  members: GroupMemberRecord[];
  lastMessage: MessageRecord | null;
  activeAgentIds: string[];
}

export interface CreateGroupInput {
  name: string;
  announcement?: string;
  workspacePath?: string | null;
  chatMode?: ChatMode;
  maxAutoTurns?: number;
  memberAgentIds: string[];
}

export interface UpdateGroupInput {
  name?: string;
  announcement?: string;
  workspacePath?: string | null;
  chatMode?: ChatMode;
  maxAutoTurns?: number;
  pinned?: boolean;
  muted?: boolean;
}

export interface SendMessageInput {
  groupId: string;
  content: string;
  replyToMessageId?: string | null;
  mentions?: string[];
  attachments?: MessageAttachment[];
}

export interface AppSettings {
  theme: ThemeMode;
  defaultMaxAutoTurns: number;
  defaultTimeoutSec: number;
  enableNotifications: boolean;
  minimizeToTray: boolean;
  sendOnEnter: boolean;
  quotaRefreshIntervalSec: number;
  quotaPanelOpen: boolean;
  allowAgentGroupDm: boolean;
  enableLocalDmBridge: boolean;
  dshNativePassthrough: boolean;
  customAgentFolders: string[];
  initialRegistryScanCompleted: boolean;
  appMode: AppMode;
  bridgeLayout: BridgeLayoutMode;
  fileClickAction: FileClickAction;
  bridgeRequireApproval: boolean;
  bridgeEnabledTargets: CliProviderId[];
  bridgeAllowWriteTargets: CliProviderId[];
  bridgeGlobalDshRegistered: boolean;
}

// ============================================================================
// CLI Adapter & Orchestrator Internal Contracts
// ============================================================================

export interface AdapterRunOptions {
  prompt: string;
  runtime: ResolvedRuntimeInfo;
  workspacePath?: string | null;
  sandboxMode: SandboxMode;
  sessionId?: string | null;
  model?: string | null;
  reasoningEffort?: string | null;
  cliVersion?: string | null;
  attachments?: MessageAttachment[];
  extraEnv?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type AdapterStreamEvent =
  | { type: 'session_id'; sessionId: string }
  | { type: 'thinking'; text: string; replace?: boolean }
  | { type: 'tool_call'; tool: ToolEvent }
  | { type: 'text_delta'; text: string; replace?: boolean }
  | { type: 'stderr'; text: string }
  | {
      type: 'done';
      finalText?: string;
      sessionId?: string | null;
      exitCode: number;
      latencyMs: number;
      commandSummary?: string;
    }
  | {
      type: 'error';
      message: string;
      exitCode?: number | null;
      rawStderr?: string;
    };

export interface AdapterRunResult {
  text: string;
  thinkingText: string;
  toolEvents: ToolEvent[];
  sessionId: string | null;
  exitCode: number;
  latencyMs: number;
  rawStderr: string;
  commandSummary: string;
  aborted?: boolean;
}

export interface CliAdapter {
  readonly providerId: CliProviderId;
  run(
    options: AdapterRunOptions,
    onEvent: (event: AdapterStreamEvent) => void
  ): Promise<AdapterRunResult>;
}

// ============================================================================
// IPC Events & Preload Bridge API
// ============================================================================

export type AppStreamEvent =
  | {
      type: 'cli.status_updated';
      provider: CliProviderRecord;
    }
  | {
      type: 'cli.quota_updated';
      providerId: CliProviderId;
      quota: ProviderQuotaSnapshot | null;
      quotaSummary: string | null;
    }
  | {
      type: 'cli.check_all_state';
      checking: boolean;
      providers: CliProviderRecord[];
    }
  | {
      type: 'cli.registry_scan_updated';
      report: RegistryScanReport;
    }
  | {
      type: 'harness.status_updated';
      status: HarnessServerStatus;
    }
  | {
      type: 'bridge.relay_created';
      relay: BridgeRelayRecord;
    }
  | {
      type: 'bridge.relay_stream';
      relayId: string;
      deltaKind: 'text' | 'thinking' | 'tool';
      text?: string;
      replace?: boolean;
      tool?: ToolEvent;
    }
  | {
      type: 'bridge.relay_updated';
      relay: BridgeRelayRecord;
    }
  | {
      type: 'bridge.status_updated';
      info: BridgeServerInfo;
    }
  | {
      type: 'message.created';
      groupId: string;
      message: MessageRecord;
    }
  | {
      type: 'message.stream';
      groupId: string;
      messageId: string;
      deltaKind: 'text' | 'thinking' | 'tool';
      text?: string;
      replace?: boolean;
      tool?: ToolEvent;
    }
  | {
      type: 'message.updated';
      groupId: string;
      message: MessageRecord;
    }
  | {
      type: 'group.updated';
      group: GroupWithDetails;
    }
  | {
      type: 'group.typing';
      groupId: string;
      activeAgentIds: string[];
      turnInfo?: { currentTurn: number; maxAutoTurns: number } | null;
    }
  | {
      type: 'dm.received';
      groupId: string;
      agentId: string;
      message: MessageRecord;
      title?: string | null;
      priority?: 'normal' | 'urgent';
    }
  | {
      type: 'app.focus_group';
      groupId: string;
    }
  | {
      type: 'system.notice';
      groupId?: string | null;
      level: 'info' | 'warning' | 'error';
      text: string;
    };

export const IPC_CHANNELS = {
  STREAM_EVENT: 'agentchat:stream-event',

  APP_GET_SETTINGS: 'app:get-settings',
  APP_UPDATE_SETTINGS: 'app:update-settings',
  APP_SET_ACTIVE_GROUP: 'app:set-active-group',
  APP_PICK_DIRECTORY: 'app:pick-directory',
  APP_PICK_FILE: 'app:pick-file',
  APP_OPEN_EXTERNAL_PATH: 'app:open-external-path',
  APP_EXPORT_GROUP_MARKDOWN: 'app:export-group-markdown',

  CLI_LIST_PROVIDERS: 'cli:list-providers',
  CLI_CHECK_ALL: 'cli:check-all',
  CLI_CHECK_ONE: 'cli:check-one',
  CLI_REFRESH_QUOTAS: 'cli:refresh-quotas',
  CLI_SET_CUSTOM_PATH: 'cli:set-custom-path',
  CLI_SET_ENABLED: 'cli:set-enabled',
  CLI_PING: 'cli:ping',
  CLI_OPEN_LOGIN_TERMINAL: 'cli:open-login-terminal',
  CLI_TOGGLE_AGY_SERVER: 'cli:toggle-agy-server',
  CLI_GET_REGISTRY_SCAN: 'cli:get-registry-scan',
  CLI_SCAN_REGISTRY: 'cli:scan-registry',
  CLI_INSPECT_FOLDER: 'cli:inspect-folder',
  CLI_APPLY_FOLDER_MATCH: 'cli:apply-folder-match',
  CLI_REMOVE_CUSTOM_FOLDER: 'cli:remove-custom-folder',

  AGENTS_LIST: 'agents:list',
  AGENTS_CREATE: 'agents:create',
  AGENTS_UPDATE: 'agents:update',
  AGENTS_DELETE: 'agents:delete',

  GROUPS_LIST: 'groups:list',
  GROUPS_GET: 'groups:get',
  GROUPS_CREATE: 'groups:create',
  GROUPS_OPEN_DIRECT: 'groups:open-direct',
  GROUPS_UPDATE: 'groups:update',
  GROUPS_DELETE: 'groups:delete',
  GROUPS_MARK_READ: 'groups:mark-read',
  GROUPS_ADD_MEMBER: 'groups:add-member',
  GROUPS_REMOVE_MEMBER: 'groups:remove-member',
  GROUPS_UPDATE_MEMBER: 'groups:update-member',
  GROUPS_RESET_SESSIONS: 'groups:reset-sessions',

  DM_GET_BRIDGE_INFO: 'dm:get-bridge-info',
  DM_SEND_TEST: 'dm:send-test',

  HARNESS_GET_STATUS: 'harness:get-status',
  HARNESS_START: 'harness:start',
  HARNESS_STOP: 'harness:stop',
  HARNESS_RESTART: 'harness:restart',
  HARNESS_LIST_SESSIONS: 'harness:list-sessions',
  HARNESS_SYNC_PROFILES: 'harness:sync-profiles',

  FILES_INSPECT_PATHS: 'files:inspect-paths',
  FILES_RESOLVE_PATHS: 'files:resolve-paths',
  FILES_REVEAL_IN_EXPLORER: 'files:reveal-in-explorer',
  FILES_OPEN_FILE: 'files:open-file',
  FILES_SAVE_AS: 'files:save-as',
  FILES_SAVE_CLIPBOARD_IMAGE: 'files:save-clipboard-image',
  FILES_READ_PREVIEW: 'files:read-preview',
  FILES_LIST_DIR: 'files:list-dir',
  FILES_LIST_CHAT_FILES: 'files:list-chat-files',
  FILES_SEARCH_MESSAGES: 'files:search-messages',
  FILES_FORWARD_FILES: 'files:forward-files',

  BRIDGE_GET_INFO: 'bridge:get-info',
  BRIDGE_LIST_RELAYS: 'bridge:list-relays',
  BRIDGE_ASK: 'bridge:ask',
  BRIDGE_APPROVE: 'bridge:approve',
  BRIDGE_REJECT: 'bridge:reject',
  BRIDGE_ABORT: 'bridge:abort',
  BRIDGE_STOP_ALL: 'bridge:stop-all',
  BRIDGE_CLEAR_RELAYS: 'bridge:clear-relays',
  BRIDGE_SET_GLOBAL_DSH_REGISTERED: 'bridge:set-global-dsh-registered',

  CHAT_LIST_MESSAGES: 'chat:list-messages',
  CHAT_SEND_MESSAGE: 'chat:send-message',
  CHAT_CONTINUE_DISCUSSION: 'chat:continue-discussion',
  CHAT_STOP_GROUP: 'chat:stop-group',
  CHAT_STOP_ALL: 'chat:stop-all',
  CHAT_CLEAR_MESSAGES: 'chat:clear-messages',
  CHAT_GET_ACTIVE_RUNS: 'chat:get-active-runs'
} as const;

export interface WindowAgentChatAPI {
  app: {
    getSettings(): Promise<AppSettings>;
    updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
    setActiveGroup(groupId: string | null): Promise<{ ok: boolean }>;
    pickDirectory(defaultPath?: string): Promise<string | null>;
    pickFile(options?: {
      title?: string;
      filters?: Array<{ name: string; extensions: string[] }>;
      defaultPath?: string;
      multi?: boolean;
    }): Promise<string[]>;
    openExternalPath(targetPath: string): Promise<void>;
    exportGroupMarkdown(groupId: string): Promise<{ canceled: boolean; filePath?: string }>;
  };

  cli: {
    listProviders(): Promise<CliProviderRecord[]>;
    checkAll(): Promise<CliProviderRecord[]>;
    checkOne(providerId: CliProviderId): Promise<CliProviderRecord>;
    refreshQuotas(providerId?: CliProviderId): Promise<CliProviderRecord[]>;
    setCustomPath(providerId: CliProviderId, executablePath: string | null): Promise<CliProviderRecord>;
    setEnabled(providerId: CliProviderId, enabled: boolean): Promise<CliProviderRecord>;
    ping(providerId: CliProviderId): Promise<CliPingResult>;
    openLoginTerminal(providerId: CliProviderId): Promise<{ ok: boolean; command: string; error?: string }>;
    toggleAgyServer(action: 'start' | 'stop' | 'status'): Promise<{
      ok: boolean;
      status: AgyServerStatus;
      output: string;
    }>;
    getRegistryScan(): Promise<RegistryScanReport | null>;
    scanRegistry(options?: {
      autoApply?: boolean;
    }): Promise<{ report: RegistryScanReport; providers: CliProviderRecord[] }>;
    inspectFolder(
      folderPath: string,
      targetProviderId?: CliProviderId | null
    ): Promise<FolderInspectionResult>;
    applyFolderMatch(
      providerId: CliProviderId,
      executablePath: string,
      folderPath?: string
    ): Promise<CliProviderRecord>;
    removeCustomFolder(folderPath: string): Promise<AppSettings>;
  };

  agents: {
    list(): Promise<AgentRecord[]>;
    create(input: CreateAgentInput): Promise<AgentRecord>;
    update(agentId: string, patch: UpdateAgentInput): Promise<AgentRecord>;
    delete(agentId: string): Promise<{ ok: boolean }>;
  };

  groups: {
    list(): Promise<GroupWithDetails[]>;
    get(groupId: string): Promise<GroupWithDetails | null>;
    create(input: CreateGroupInput): Promise<GroupWithDetails>;
    openDirect(agentId: string): Promise<GroupWithDetails>;
    update(groupId: string, patch: UpdateGroupInput): Promise<GroupWithDetails>;
    delete(groupId: string): Promise<{ ok: boolean }>;
    markRead(groupId: string): Promise<{ ok: boolean }>;
    addMember(groupId: string, agentId: string): Promise<GroupWithDetails>;
    removeMember(groupId: string, agentId: string): Promise<GroupWithDetails>;
    updateMember(
      groupId: string,
      agentId: string,
      patch: { allowWrite?: boolean; sortOrder?: number; externalSessionId?: string | null }
    ): Promise<GroupWithDetails>;
    resetSessions(groupId: string): Promise<{ ok: boolean; dividerMessage: MessageRecord }>;
  };

  dm: {
    getBridgeInfo(): Promise<DmBridgeInfo>;
    sendTest(agentId: string, content?: string): Promise<MessageRecord>;
  };

  harness: {
    getStatus(): Promise<HarnessServerStatus>;
    start(options?: { syncPlugins?: boolean }): Promise<HarnessServerStatus>;
    stop(): Promise<HarnessServerStatus>;
    restart(options?: { syncPlugins?: boolean }): Promise<HarnessServerStatus>;
    listSessions(workspacePath?: string | null): Promise<HarnessSessionEntry[]>;
    syncProfiles(): Promise<{
      webProfile: string;
      headlessProfile: string;
      webPlugins: string[];
      headlessPlugins: string[];
    }>;
  };

  files: {
    getPathForFile(file: File): string;
    inspectPaths(paths: string[]): Promise<MessageAttachment[]>;
    resolvePaths(
      rawPaths: string[],
      workspacePath?: string | null
    ): Promise<ResolvedFileTarget[]>;
    revealInExplorer(targetPath: string): Promise<{
      ok: boolean;
      revealedPath?: string;
      fallbackParent?: boolean;
      error?: string;
    }>;
    openFile(targetPath: string): Promise<{ ok: boolean; error?: string }>;
    saveAs(
      sourcePath: string,
      defaultName?: string
    ): Promise<{ canceled: boolean; filePath?: string; error?: string }>;
    saveClipboardImage(dataUrl: string, ext?: string): Promise<MessageAttachment>;
    readPreview(
      targetPath: string,
      options?: { maxBytes?: number }
    ): Promise<FilePreviewResult>;
    listDir(
      dirPath: string,
      options?: { showHidden?: boolean }
    ): Promise<WorkspaceTreeNode[]>;
    listChatFiles(groupId?: string | null): Promise<ChatFileItem[]>;
    searchMessages(options: {
      query: string;
      groupId?: string | null;
      filter?: 'all' | 'files' | 'images';
      senderId?: string | null;
      limit?: number;
    }): Promise<SearchMessageHit[]>;
    forwardFiles(input: {
      targetGroupIds: string[];
      attachments: MessageAttachment[];
      note?: string;
    }): Promise<{ ok: boolean; sentCount: number }>;
  };

  bridge: {
    getInfo(): Promise<BridgeServerInfo>;
    listRelays(limit?: number): Promise<BridgeRelayRecord[]>;
    ask(input: BridgeAskInput): Promise<BridgeRelayRecord>;
    approve(
      relayId: string,
      options?: { alwaysAllowTarget?: boolean }
    ): Promise<{ ok: boolean }>;
    reject(relayId: string, reason?: string): Promise<{ ok: boolean }>;
    abort(relayId: string): Promise<{ ok: boolean }>;
    stopAll(): Promise<{ abortedCount: number }>;
    clearRelays(): Promise<{ ok: boolean }>;
    setGlobalDshRegistered(enabled: boolean): Promise<{
      ok: boolean;
      registered: boolean;
      backupPath?: string | null;
      error?: string | null;
    }>;
  };

  chat: {
    listMessages(
      groupId: string,
      options?: { sinceSeq?: number; limit?: number }
    ): Promise<MessageRecord[]>;
    sendMessage(input: SendMessageInput): Promise<{ userMessage: MessageRecord }>;
    continueDiscussion(groupId: string, extraTurns?: number): Promise<{ ok: boolean }>;
    stopGroup(groupId: string): Promise<{ abortedCount: number }>;
    stopAll(): Promise<{ abortedCount: number }>;
    clearMessages(groupId: string): Promise<{ ok: boolean }>;
    getActiveRuns(): Promise<Record<string, string[]>>;
  };

  onStreamEvent(listener: (event: AppStreamEvent) => void): () => void;
}

declare global {
  interface Window {
    agentChat: WindowAgentChatAPI;
  }
}
