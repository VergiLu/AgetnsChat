import { create } from 'zustand';
import type {
  AgentRecord,
  AgyServerStatus,
  AppMode,
  AppSettings,
  AppStreamEvent,
  BridgeAskInput,
  BridgeLayoutMode,
  BridgeRelayRecord,
  BridgeServerInfo,
  CliPingResult,
  CliProviderId,
  CliProviderRecord,
  CreateAgentInput,
  CreateGroupInput,
  DmBridgeInfo,
  FolderInspectionResult,
  GroupWithDetails,
  HarnessServerStatus,
  HarnessSessionEntry,
  MessageAttachment,
  MessageRecord,
  RegistryScanReport,
  ThemeMode,
  ToolEvent,
  UpdateAgentInput,
  UpdateGroupInput
} from '@shared/types';
import { truncatePreview } from '../utils/format';

export type NavTab = 'chats' | 'harness' | 'agents' | 'diagnostics' | 'settings';
export type RightPanelTab = 'quota' | 'info' | 'files';

export interface FilePreviewTarget {
  path: string;
  line?: number | null;
  endLine?: number | null;
}

export interface LightboxImageTarget {
  path: string;
  name: string;
  dataUrl?: string;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  level: 'info' | 'warning' | 'error' | 'success';
  text: string;
  action?: ToastAction;
}

export interface TurnInfo {
  currentTurn: number;
  maxAutoTurns: number;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  defaultMaxAutoTurns: 4,
  defaultTimeoutSec: 180,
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

function getBridge() {
  return typeof window !== 'undefined' ? window.agentChat : undefined;
}

function applyThemeClass(theme: ThemeMode) {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }
  try {
    localStorage.setItem('agentschat-theme', theme);
  } catch {
    // ignore
  }
}

function loadInitialTheme(): ThemeMode {
  try {
    const saved =
      localStorage.getItem('agentschat-theme') ?? localStorage.getItem('agentwechat-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  return 'light';
}

function upsertToolEvent(list: ToolEvent[], incoming: ToolEvent): ToolEvent[] {
  const idx = list.findIndex((t) => t.id === incoming.id);
  if (idx === -1) return [...list, incoming];
  const next = [...list];
  next[idx] = { ...next[idx], ...incoming };
  return next;
}

function sortGroups(groups: GroupWithDetails[]): GroupWithDetails[] {
  return [...groups].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aTime = a.lastMessage?.createdAt || a.updatedAt || a.createdAt;
    const bTime = b.lastMessage?.createdAt || b.updatedAt || b.createdAt;
    return bTime.localeCompare(aTime);
  });
}

interface AppState {
  initialized: boolean;
  activeTab: NavTab;
  settings: AppSettings;
  providers: CliProviderRecord[];
  cliCheckingAll: boolean;
  cliCheckingIds: Record<string, boolean>;
  pingResults: Partial<Record<CliProviderId, CliPingResult>>;
  pingLoading: Partial<Record<CliProviderId, boolean>>;
  startupBannerDismissed: boolean;

  registryScanReport: RegistryScanReport | null;
  registryScanning: boolean;
  folderVerifyOpen: boolean;
  folderVerifyLoading: boolean;
  folderVerifyResult: FolderInspectionResult | null;
  folderVerifyTargetProvider: CliProviderId | null;

  harnessStatus: HarnessServerStatus;
  harnessSessions: HarnessSessionEntry[];
  harnessSessionsLoading: boolean;

  // Phase 6: Bridge Mode & File UI State
  bridgeInfo: BridgeServerInfo | null;
  bridgeRelays: BridgeRelayRecord[];
  bridgeAsking: boolean;
  filePreviewTarget: FilePreviewTarget | null;
  lightboxImage: LightboxImageTarget | null;
  chatSearchOpen: boolean;
  forwardAttachments: MessageAttachment[] | null;
  highlightedMessageId: string | null;

  agents: AgentRecord[];
  groups: GroupWithDetails[];
  activeGroupId: string | null;
  messagesByGroup: Record<string, MessageRecord[]>;
  loadedGroups: Record<string, boolean>;
  turnInfoByGroup: Record<string, TurnInfo | null>;

  groupDrawerOpen: boolean;
  rightPanelTab: RightPanelTab;
  quotaPanelOpen: boolean;
  dmBridgeInfo: DmBridgeInfo | null;
  quotaRefreshing: boolean;
  createGroupOpen: boolean;
  replyToByGroup: Record<string, MessageRecord | null>;
  draftByGroup: Record<string, string>;
  attachmentsByGroup: Record<string, MessageAttachment[]>;
  rawLogMessage: MessageRecord | null;
  toasts: ToastItem[];

  // Lifecycle
  initialize: () => Promise<() => void>;
  handleStreamEvent: (event: AppStreamEvent) => void;

  // UI Navigation
  setActiveTab: (tab: NavTab) => void;
  setTheme: (theme: ThemeMode) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  toggleGroupDrawer: (open?: boolean) => void;
  toggleRightPanelTab: (tab?: RightPanelTab) => void;
  setQuotaPanelOpen: (open: boolean) => Promise<void>;
  setCreateGroupOpen: (open: boolean) => void;
  dismissStartupBanner: () => void;
  setRawLogMessage: (msg: MessageRecord | null) => void;
  pushToast: (level: ToastItem['level'], text: string, action?: ToastAction) => void;
  dismissToast: (id: string) => void;

  // Composer drafts & quote
  setDraft: (groupId: string, text: string) => void;
  appendToDraft: (groupId: string, text: string) => void;
  setReplyTo: (groupId: string, msg: MessageRecord | null) => void;
  addAttachments: (groupId: string, items: MessageAttachment[]) => void;
  removeAttachment: (groupId: string, path: string) => void;
  clearAttachments: (groupId: string) => void;

  // Groups & Chat
  selectGroup: (groupId: string) => Promise<void>;
  openDirect: (agentId: string) => Promise<GroupWithDetails | null>;
  refreshGroups: () => Promise<void>;
  createGroup: (input: CreateGroupInput) => Promise<GroupWithDetails | null>;
  updateGroup: (groupId: string, patch: UpdateGroupInput) => Promise<void>;
  deleteGroup: (groupId: string) => Promise<void>;
  addGroupMember: (groupId: string, agentId: string) => Promise<void>;
  removeGroupMember: (groupId: string, agentId: string) => Promise<void>;
  updateGroupMember: (
    groupId: string,
    agentId: string,
    patch: { allowWrite?: boolean; sortOrder?: number; externalSessionId?: string | null }
  ) => Promise<void>;
  resetSessions: (groupId: string) => Promise<void>;
  sendMessage: (groupId: string, content: string) => Promise<void>;
  continueDiscussion: (groupId: string, extraTurns?: number) => Promise<void>;
  stopGroup: (groupId: string) => Promise<void>;
  stopAll: () => Promise<void>;
  clearMessages: (groupId: string) => Promise<void>;
  exportGroupMarkdown: (groupId: string) => Promise<void>;

  // DM Bridge & Quotas
  refreshQuotas: (providerId?: CliProviderId) => Promise<void>;
  loadDmBridgeInfo: () => Promise<DmBridgeInfo | null>;
  sendTestDm: (agentId: string, content?: string) => Promise<void>;

  // Agents
  refreshAgents: () => Promise<void>;
  createAgent: (input: CreateAgentInput) => Promise<AgentRecord | null>;
  updateAgent: (agentId: string, patch: UpdateAgentInput) => Promise<AgentRecord | null>;
  deleteAgent: (agentId: string) => Promise<void>;

  // CLI
  refreshProviders: () => Promise<void>;
  checkAllClis: () => Promise<void>;
  checkOneCli: (providerId: CliProviderId) => Promise<void>;
  setCliCustomPath: (providerId: CliProviderId, path: string | null) => Promise<void>;
  setCliEnabled: (providerId: CliProviderId, enabled: boolean) => Promise<void>;
  pingCli: (providerId: CliProviderId) => Promise<CliPingResult | null>;
  openLoginTerminal: (providerId: CliProviderId) => Promise<void>;
  toggleAgyServer: (action: 'start' | 'stop' | 'status') => Promise<AgyServerStatus | null>;

  // Registry Scan & Folder Verification
  scanRegistry: (options?: { autoApply?: boolean }) => Promise<RegistryScanReport | null>;
  inspectFolder: (
    folderPath: string,
    targetProviderId?: CliProviderId | null
  ) => Promise<FolderInspectionResult | null>;
  pickAndInspectFolder: (
    targetProviderId?: CliProviderId | null,
    defaultPath?: string
  ) => Promise<FolderInspectionResult | null>;
  applyFolderMatch: (
    providerId: CliProviderId,
    executablePath: string,
    folderPath?: string
  ) => Promise<CliProviderRecord | null>;
  applyAllVerifiedFolderMatches: (result: FolderInspectionResult) => Promise<void>;
  removeCustomFolder: (folderPath: string) => Promise<void>;
  closeFolderVerifyModal: () => void;

  // DeepSeek Harness Workbench & Sessions
  startHarness: (options?: { syncPlugins?: boolean }) => Promise<HarnessServerStatus | null>;
  stopHarness: () => Promise<HarnessServerStatus | null>;
  restartHarness: (options?: { syncPlugins?: boolean }) => Promise<HarnessServerStatus | null>;
  openHarnessTab: () => void;
  loadHarnessSessions: (workspacePath?: string | null) => Promise<HarnessSessionEntry[]>;

  // Phase 6: Dual Mode, Bridge Mode & WeChat File Actions
  setAppMode: (mode: AppMode) => Promise<void>;
  setBridgeLayout: (layout: BridgeLayoutMode) => Promise<void>;
  refreshBridge: () => Promise<void>;
  bridgeAsk: (input: BridgeAskInput) => Promise<BridgeRelayRecord | null>;
  bridgeApprove: (
    relayId: string,
    options?: { alwaysAllowTarget?: boolean }
  ) => Promise<void>;
  bridgeReject: (relayId: string, reason?: string) => Promise<void>;
  bridgeAbort: (relayId: string) => Promise<void>;
  bridgeStopAll: () => Promise<void>;
  bridgeClearRelays: () => Promise<void>;
  bridgeSetGlobalDshRegistered: (enabled: boolean) => Promise<void>;
  openFilePreview: (target: FilePreviewTarget) => void;
  closeFilePreview: () => void;
  openLightbox: (img: LightboxImageTarget) => void;
  closeLightbox: () => void;
  setChatSearchOpen: (open: boolean) => void;
  setForwardAttachments: (atts: MessageAttachment[] | null) => void;
  jumpToMessage: (groupId: string, messageId: string) => Promise<void>;
  attachPathsToGroup: (groupId: string, paths: string[]) => Promise<MessageAttachment[]>;
  revealInExplorer: (targetPath: string) => Promise<void>;

  // Native Dialogs
  pickDirectory: (defaultPath?: string) => Promise<string | null>;
  pickFiles: (options?: {
    title?: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    defaultPath?: string;
    multi?: boolean;
  }) => Promise<string[]>;
}

const initialTheme = loadInitialTheme();
applyThemeClass(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  initialized: false,
  activeTab: 'chats',
  settings: { ...DEFAULT_SETTINGS, theme: initialTheme },
  providers: [],
  cliCheckingAll: false,
  cliCheckingIds: {},
  pingResults: {},
  pingLoading: {},
  startupBannerDismissed: false,

  registryScanReport: null,
  registryScanning: false,
  folderVerifyOpen: false,
  folderVerifyLoading: false,
  folderVerifyResult: null,
  folderVerifyTargetProvider: null,

  harnessStatus: {
    state: 'stopped',
    url: null,
    port: null,
    version: null,
    profileName: 'web',
    syncedPlugins: [],
    headlessPlugins: [],
    desktopModel: null,
    desktopReasoningEffort: null,
    startedAt: null,
    error: null
  },
  harnessSessions: [],
  harnessSessionsLoading: false,

  bridgeInfo: null,
  bridgeRelays: [],
  bridgeAsking: false,
  filePreviewTarget: null,
  lightboxImage: null,
  chatSearchOpen: false,
  forwardAttachments: null,
  highlightedMessageId: null,

  agents: [],
  groups: [],
  activeGroupId: null,
  messagesByGroup: {},
  loadedGroups: {},
  turnInfoByGroup: {},

  groupDrawerOpen: false,
  rightPanelTab: 'quota',
  quotaPanelOpen: true,
  dmBridgeInfo: null,
  quotaRefreshing: false,
  createGroupOpen: false,
  replyToByGroup: {},
  draftByGroup: {},
  attachmentsByGroup: {},
  rawLogMessage: null,
  toasts: [],

  initialize: async () => {
    const api = getBridge();
    if (!api) {
      set({ initialized: true });
      return () => {};
    }

    let receivedCheckAllEvent = false;
    let receivedRegistryScanEvent = false;
    let receivedBridgeStatusEvent = false;
    const liveUpdatedProviderIds = new Set<string>();

    const unsubscribe = api.onStreamEvent((event) => {
      if (event.type === 'cli.check_all_state') {
        receivedCheckAllEvent = true;
      } else if (event.type === 'cli.status_updated') {
        liveUpdatedProviderIds.add(event.provider.id);
      } else if (event.type === 'cli.registry_scan_updated') {
        receivedRegistryScanEvent = true;
      } else if (event.type === 'bridge.status_updated') {
        receivedBridgeStatusEvent = true;
      }
      get().handleStreamEvent(event);
    });

    try {
      const [
        rawSettings,
        providers,
        agents,
        groups,
        activeRuns,
        dmBridgeInfo,
        registryScan,
        harnessStatus,
        bridgeInfo,
        bridgeRelays
      ] = await Promise.all([
        api.app.getSettings().catch(() => DEFAULT_SETTINGS),
        api.cli.listProviders().catch(() => []),
        api.agents.list().catch(() => []),
        api.groups.list().catch(() => []),
        api.chat.getActiveRuns().catch(() => ({} as Record<string, string[]>)),
        api.dm?.getBridgeInfo().catch(() => null) ?? Promise.resolve(null),
        api.cli?.getRegistryScan?.().catch(() => null) ?? Promise.resolve(null),
        api.harness?.getStatus?.().catch(() => null) ?? Promise.resolve(null),
        api.bridge?.getInfo?.().catch(() => null) ?? Promise.resolve(null),
        api.bridge?.listRelays?.(80).catch(() => []) ?? Promise.resolve([])
      ]);

      const settings: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...rawSettings,
        customAgentFolders: Array.isArray(rawSettings?.customAgentFolders)
          ? rawSettings.customAgentFolders
          : [],
        bridgeEnabledTargets: Array.isArray(rawSettings?.bridgeEnabledTargets)
          ? rawSettings.bridgeEnabledTargets
          : DEFAULT_SETTINGS.bridgeEnabledTargets,
        bridgeAllowWriteTargets: Array.isArray(rawSettings?.bridgeAllowWriteTargets)
          ? rawSettings.bridgeAllowWriteTargets
          : DEFAULT_SETTINGS.bridgeAllowWriteTargets
      };
      applyThemeClass(settings.theme);

      const mergedGroups = sortGroups(
        groups.map((g) => ({
          ...g,
          activeAgentIds: activeRuns[g.id] ?? g.activeAgentIds ?? []
        }))
      );

      let resolvedGroupId: string | null = null;
      set((state) => {
        const liveProviderMap = new Map(state.providers.map((p) => [p.id, p]));
        const nextProviders = receivedCheckAllEvent
          ? state.providers
          : providers.map((p) =>
              liveUpdatedProviderIds.has(p.id) && liveProviderMap.has(p.id)
                ? liveProviderMap.get(p.id)!
                : p
            );
        const nextCliCheckingAll = receivedCheckAllEvent
          ? state.cliCheckingAll
          : nextProviders.some((p) => p.status === 'checking');
        const nextRegistryReport = receivedRegistryScanEvent
          ? state.registryScanReport
          : (registryScan ?? state.registryScanReport);
        const nextBridgeInfo = receivedBridgeStatusEvent
          ? state.bridgeInfo
          : (bridgeInfo ?? state.bridgeInfo);

        // Merge any live relays streamed while Promise.all was in flight
        const existingRelayIds = new Set(state.bridgeRelays.map((r) => r.id));
        const nextBridgeRelays =
          state.bridgeRelays.length > 0
            ? [
                ...state.bridgeRelays,
                ...bridgeRelays.filter((r) => !existingRelayIds.has(r.id))
              ]
            : bridgeRelays;

        const preferredDefault =
          mergedGroups.find((g) => g.id === 'group-default')?.id ?? mergedGroups[0]?.id ?? null;
        resolvedGroupId = state.activeGroupId ?? preferredDefault;

        return {
          initialized: true,
          settings,
          quotaPanelOpen: settings.quotaPanelOpen ?? true,
          dmBridgeInfo,
          providers: nextProviders,
          cliCheckingAll: nextCliCheckingAll,
          registryScanReport: nextRegistryReport,
          ...(harnessStatus ? { harnessStatus } : {}),
          bridgeInfo: nextBridgeInfo,
          bridgeRelays: nextBridgeRelays,
          agents,
          groups: mergedGroups,
          activeGroupId: resolvedGroupId
        };
      });

      if (resolvedGroupId) {
        await get().selectGroup(resolvedGroupId);
      } else {
        api.app?.setActiveGroup?.(null).catch(() => {});
      }
    } catch (err) {
      set({ initialized: true });
      get().pushToast('error', `初始化失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    return unsubscribe;
  },

  handleStreamEvent: (event) => {
    switch (event.type) {
      case 'cli.status_updated': {
        set((state) => {
          const exists = state.providers.some((p) => p.id === event.provider.id);
          const providers = exists
            ? state.providers.map((p) => (p.id === event.provider.id ? event.provider : p))
            : [...state.providers, event.provider];
          return {
            providers,
            cliCheckingIds: {
              ...state.cliCheckingIds,
              [event.provider.id]: event.provider.status === 'checking'
            }
          };
        });
        break;
      }

      case 'cli.quota_updated': {
        set((state) => ({
          providers: state.providers.map((p) =>
            p.id === event.providerId
              ? { ...p, quota: event.quota, quotaSummary: event.quotaSummary }
              : p
          )
        }));
        break;
      }

      case 'cli.check_all_state': {
        set({
          cliCheckingAll: event.checking,
          providers: event.providers,
          startupBannerDismissed: event.checking ? false : get().startupBannerDismissed
        });
        break;
      }

      case 'cli.registry_scan_updated': {
        set((state) => ({
          registryScanReport: event.report,
          registryScanning: false,
          settings: {
            ...state.settings,
            initialRegistryScanCompleted: true
          }
        }));
        break;
      }

      case 'harness.status_updated': {
        set({ harnessStatus: event.status });
        break;
      }

      case 'bridge.relay_created': {
        set((state) => {
          const exists = state.bridgeRelays.some((r) => r.id === event.relay.id);
          const nextRelays = exists
            ? state.bridgeRelays.map((r) => (r.id === event.relay.id ? event.relay : r))
            : [event.relay, ...state.bridgeRelays].slice(0, 120);
          return { bridgeRelays: nextRelays };
        });
        if (event.relay.status === 'pending_approval' && get().settings.appMode !== 'bridge') {
          get().pushToast(
            'warning',
            `主控 Harness 请求通过桥接调用 ${event.relay.targetProvider.toUpperCase()}，等待审批`,
            {
              label: '前往桥接模式',
              onClick: () => {
                void get().setAppMode('bridge');
              }
            }
          );
        }
        break;
      }

      case 'bridge.relay_stream': {
        const { relayId, deltaKind, text, replace, tool } = event;
        set((state) => {
          const idx = state.bridgeRelays.findIndex((r) => r.id === relayId);
          if (idx === -1) return state;
          const next = [...state.bridgeRelays];
          const curr = next[idx];
          if (deltaKind === 'text' && text !== undefined) {
            next[idx] = { ...curr, responseText: replace ? text : curr.responseText + text };
          } else if (deltaKind === 'thinking' && text !== undefined) {
            next[idx] = { ...curr, thinkingText: replace ? text : curr.thinkingText + text };
          } else if (deltaKind === 'tool' && tool) {
            next[idx] = { ...curr, toolEvents: upsertToolEvent(curr.toolEvents, tool) };
          }
          return { bridgeRelays: next };
        });
        break;
      }

      case 'bridge.relay_updated': {
        set((state) => {
          const exists = state.bridgeRelays.some((r) => r.id === event.relay.id);
          const nextRelays = exists
            ? state.bridgeRelays.map((r) => (r.id === event.relay.id ? event.relay : r))
            : [event.relay, ...state.bridgeRelays].slice(0, 120);
          return { bridgeRelays: nextRelays };
        });
        break;
      }

      case 'bridge.status_updated': {
        set((state) => ({
          bridgeInfo: event.info,
          settings: {
            ...state.settings,
            bridgeGlobalDshRegistered: event.info.globalDshRegistered
          }
        }));
        break;
      }

      case 'message.created': {
        const { groupId, message } = event;
        set((state) => {
          const prevList = state.messagesByGroup[groupId] ?? [];
          const alreadyExists = prevList.some((m) => m.messageId === message.messageId);
          const nextList = alreadyExists
            ? prevList.map((m) => (m.messageId === message.messageId ? message : m))
            : [...prevList, message];

          const isViewing = state.activeGroupId === groupId && state.activeTab === 'chats';
          const groups = sortGroups(
            state.groups.map((g) => {
              if (g.id !== groupId) return g;
              return {
                ...g,
                lastMessage: message,
                updatedAt: message.createdAt,
                unreadCount: isViewing
                  ? 0
                  : message.senderType === 'user'
                    ? g.unreadCount
                    : g.unreadCount + (alreadyExists ? 0 : 1)
              };
            })
          );

          return {
            messagesByGroup: { ...state.messagesByGroup, [groupId]: nextList },
            groups
          };
        });
        const stateAfter = get();
        if (stateAfter.activeGroupId === groupId && stateAfter.activeTab === 'chats') {
          getBridge()?.groups.markRead(groupId).catch(() => {});
        }
        break;
      }

      case 'message.stream': {
        const { groupId, messageId, deltaKind, text, replace, tool } = event;
        set((state) => {
          const prevList = state.messagesByGroup[groupId];
          if (!prevList) return state;
          let updatedMsg: MessageRecord | null = null;
          const nextList = prevList.map((m) => {
            if (m.messageId !== messageId) return m;
            if (deltaKind === 'text' && text !== undefined) {
              updatedMsg = {
                ...m,
                content: replace ? text : m.content + text
              };
              return updatedMsg;
            }
            if (deltaKind === 'thinking' && text !== undefined) {
              updatedMsg = {
                ...m,
                thinkingText: replace ? text : m.thinkingText + text
              };
              return updatedMsg;
            }
            if (deltaKind === 'tool' && tool) {
              updatedMsg = {
                ...m,
                toolEvents: upsertToolEvent(m.toolEvents, tool)
              };
              return updatedMsg;
            }
            return m;
          });

          if (!updatedMsg) return state;
          const finalUpdated = updatedMsg as MessageRecord;
          const groups = state.groups.map((g) =>
            g.id === groupId && g.lastMessage?.messageId === messageId
              ? { ...g, lastMessage: finalUpdated }
              : g
          );

          return {
            messagesByGroup: { ...state.messagesByGroup, [groupId]: nextList },
            groups
          };
        });
        break;
      }

      case 'message.updated': {
        const { groupId, message } = event;
        set((state) => {
          const prevList = state.messagesByGroup[groupId] ?? [];
          const exists = prevList.some((m) => m.messageId === message.messageId);
          const nextList = exists
            ? prevList.map((m) => (m.messageId === message.messageId ? message : m))
            : [...prevList, message];

          const groups = state.groups.map((g) =>
            g.id === groupId &&
            (!g.lastMessage || g.lastMessage.messageId === message.messageId || message.seq >= g.lastMessage.seq)
              ? { ...g, lastMessage: message, updatedAt: message.createdAt }
              : g
          );

          return {
            messagesByGroup: { ...state.messagesByGroup, [groupId]: nextList },
            groups: sortGroups(groups)
          };
        });
        break;
      }

      case 'group.updated': {
        set((state) => {
          const exists = state.groups.some((g) => g.id === event.group.id);
          const isViewing = state.activeGroupId === event.group.id && state.activeTab === 'chats';
          const normalized: GroupWithDetails = {
            ...event.group,
            unreadCount: isViewing ? 0 : event.group.unreadCount
          };
          const groups = exists
            ? state.groups.map((g) => (g.id === normalized.id ? normalized : g))
            : [...state.groups, normalized];
          return { groups: sortGroups(groups) };
        });
        break;
      }

      case 'group.typing': {
        set((state) => ({
          groups: state.groups.map((g) =>
            g.id === event.groupId ? { ...g, activeAgentIds: event.activeAgentIds } : g
          ),
          turnInfoByGroup: {
            ...state.turnInfoByGroup,
            [event.groupId]: event.turnInfo ?? null
          }
        }));
        break;
      }

      case 'dm.received': {
        const st = get();
        const isViewingThisDm = st.activeTab === 'chats' && st.activeGroupId === event.groupId;
        if (!isViewingThisDm) {
          const agentName =
            st.agents.find((a) => a.id === event.agentId)?.name || event.agentId;
          const preview =
            event.title?.trim() || truncatePreview(event.message.content, 48) || '发来了一条私信';
          st.pushToast(
            event.priority === 'urgent' ? 'warning' : 'info',
            `[${agentName}] 私信：${preview}`,
            {
              label: '查看',
              onClick: () => {
                void get().selectGroup(event.groupId);
              }
            }
          );
        }
        break;
      }

      case 'app.focus_group': {
        void get().selectGroup(event.groupId);
        break;
      }

      case 'system.notice': {
        get().pushToast(event.level, event.text);
        break;
      }
    }
  },

  setActiveTab: (tab) => {
    set({ activeTab: tab });
    const api = getBridge();
    const gid = get().activeGroupId;
    api?.app?.setActiveGroup?.(tab === 'chats' ? gid : null).catch(() => {});
    if (tab === 'chats' && gid) {
      api?.groups.markRead(gid).catch(() => {});
      set((s) => ({
        groups: s.groups.map((g) => (g.id === gid ? { ...g, unreadCount: 0 } : g))
      }));
    } else if (tab === 'settings') {
      void get().loadDmBridgeInfo();
    }
  },

  setTheme: async (theme) => {
    applyThemeClass(theme);
    set((state) => ({ settings: { ...state.settings, theme } }));
    const api = getBridge();
    if (api) {
      try {
        const updated = await api.app.updateSettings({ theme });
        set({ settings: { ...DEFAULT_SETTINGS, ...updated } });
      } catch {
        // keep optimistic local theme
      }
    }
  },

  updateSettings: async (patch) => {
    if (patch.theme) applyThemeClass(patch.theme);
    set((state) => ({
      settings: { ...state.settings, ...patch },
      ...(patch.quotaPanelOpen !== undefined ? { quotaPanelOpen: patch.quotaPanelOpen } : {})
    }));
    const api = getBridge();
    if (api) {
      try {
        const updated = await api.app.updateSettings(patch);
        const merged = { ...DEFAULT_SETTINGS, ...updated };
        set({
          settings: merged,
          ...(patch.quotaPanelOpen !== undefined ? { quotaPanelOpen: merged.quotaPanelOpen } : {})
        });
        if (patch.enableLocalDmBridge !== undefined) {
          void get().loadDmBridgeInfo();
        }
      } catch (err) {
        get().pushToast('error', `保存设置失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  },

  toggleGroupDrawer: (open) =>
    set((state) => {
      const shouldOpen =
        open !== undefined ? open : !(state.groupDrawerOpen && state.rightPanelTab === 'info');
      return shouldOpen
        ? { groupDrawerOpen: true, rightPanelTab: 'info' }
        : { groupDrawerOpen: false, rightPanelTab: 'quota' };
    }),

  toggleRightPanelTab: (tab) =>
    set((state) => {
      const nextTab: RightPanelTab =
        tab ??
        (state.rightPanelTab === 'quota'
          ? 'info'
          : state.rightPanelTab === 'info'
            ? 'files'
            : 'quota');
      if (nextTab === 'quota') {
        return { rightPanelTab: 'quota', groupDrawerOpen: false, quotaPanelOpen: true };
      }
      return { rightPanelTab: nextTab, groupDrawerOpen: true };
    }),

  setQuotaPanelOpen: async (open) => {
    set({
      quotaPanelOpen: open,
      groupDrawerOpen: false,
      rightPanelTab: 'quota'
    });
    await get().updateSettings({ quotaPanelOpen: open });
  },

  setCreateGroupOpen: (open) => set({ createGroupOpen: open }),
  dismissStartupBanner: () => set({ startupBannerDismissed: true }),
  setRawLogMessage: (msg) => set({ rawLogMessage: msg }),

  pushToast: (level, text, action) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({ toasts: [...state.toasts.slice(-3), { id, level, text, action }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4500);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  setDraft: (groupId, text) =>
    set((state) => ({ draftByGroup: { ...state.draftByGroup, [groupId]: text } })),

  appendToDraft: (groupId, text) =>
    set((state) => {
      const curr = state.draftByGroup[groupId] ?? '';
      const sep = curr && !curr.endsWith(' ') ? ' ' : '';
      return {
        draftByGroup: { ...state.draftByGroup, [groupId]: `${curr}${sep}${text}` }
      };
    }),

  setReplyTo: (groupId, msg) =>
    set((state) => ({ replyToByGroup: { ...state.replyToByGroup, [groupId]: msg } })),

  addAttachments: (groupId, items) =>
    set((state) => {
      const prev = state.attachmentsByGroup[groupId] ?? [];
      const existingPaths = new Set(prev.map((a) => a.path));
      const deduped = items.filter((i) => !existingPaths.has(i.path));
      return {
        attachmentsByGroup: { ...state.attachmentsByGroup, [groupId]: [...prev, ...deduped] }
      };
    }),

  removeAttachment: (groupId, path) =>
    set((state) => ({
      attachmentsByGroup: {
        ...state.attachmentsByGroup,
        [groupId]: (state.attachmentsByGroup[groupId] ?? []).filter((a) => a.path !== path)
      }
    })),

  clearAttachments: (groupId) =>
    set((state) => ({
      attachmentsByGroup: { ...state.attachmentsByGroup, [groupId]: [] }
    })),

  selectGroup: async (groupId) => {
    set((state) => ({
      activeGroupId: groupId,
      activeTab: 'chats',
      groups: state.groups.map((g) => (g.id === groupId ? { ...g, unreadCount: 0 } : g))
    }));
    const api = getBridge();
    if (!api) return;

    api.app?.setActiveGroup?.(groupId).catch(() => {});
    api.groups.markRead(groupId).catch(() => {});

    try {
      const messages = await api.chat.listMessages(groupId, { limit: 300 });
      set((state) => ({
        messagesByGroup: { ...state.messagesByGroup, [groupId]: messages },
        loadedGroups: { ...state.loadedGroups, [groupId]: true }
      }));
    } catch (err) {
      get().pushToast('error', `加载消息失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  openDirect: async (agentId) => {
    const api = getBridge();
    if (!api) return null;
    try {
      const dmGroup = await api.groups.openDirect(agentId);
      set((state) => ({
        groups: sortGroups([...state.groups.filter((g) => g.id !== dmGroup.id), dmGroup])
      }));
      await get().selectGroup(dmGroup.id);
      return dmGroup;
    } catch (err) {
      get().pushToast('error', `打开私聊失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  refreshGroups: async () => {
    const api = getBridge();
    if (!api) return;
    const groups = await api.groups.list();
    set({ groups: sortGroups(groups) });
  },

  createGroup: async (input) => {
    const api = getBridge();
    if (!api) return null;
    try {
      const created = await api.groups.create(input);
      set((state) => ({
        groups: sortGroups([...state.groups.filter((g) => g.id !== created.id), created]),
        createGroupOpen: false
      }));
      await get().selectGroup(created.id);
      get().pushToast('success', `已创建群聊「${created.name}」`);
      return created;
    } catch (err) {
      get().pushToast('error', `建群失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  updateGroup: async (groupId, patch) => {
    const api = getBridge();
    if (!api) return;
    try {
      const updated = await api.groups.update(groupId, patch);
      set((state) => ({
        groups: sortGroups(state.groups.map((g) => (g.id === groupId ? updated : g)))
      }));
    } catch (err) {
      get().pushToast('error', `更新群配置失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  deleteGroup: async (groupId) => {
    const api = getBridge();
    if (!api) return;
    try {
      await api.groups.delete(groupId);
      set((state) => {
        const remaining = state.groups.filter((g) => g.id !== groupId);
        const nextActive =
          state.activeGroupId === groupId
            ? remaining.find((g) => g.id === 'group-default')?.id ?? remaining[0]?.id ?? null
            : state.activeGroupId;
        const { [groupId]: _removed, ...restMsgs } = state.messagesByGroup;
        return {
          groups: remaining,
          activeGroupId: nextActive,
          groupDrawerOpen: state.activeGroupId === groupId ? false : state.groupDrawerOpen,
          rightPanelTab: state.activeGroupId === groupId ? 'quota' : state.rightPanelTab,
          messagesByGroup: restMsgs
        };
      });
      const nextId = get().activeGroupId;
      if (nextId) {
        await get().selectGroup(nextId);
      } else {
        api.app?.setActiveGroup?.(null).catch(() => {});
      }
      get().pushToast('info', '已删除群聊');
    } catch (err) {
      get().pushToast('error', `删除群聊失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  addGroupMember: async (groupId, agentId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const updated = await api.groups.addMember(groupId, agentId);
      set((state) => ({
        groups: sortGroups(state.groups.map((g) => (g.id === groupId ? updated : g)))
      }));
    } catch (err) {
      get().pushToast('error', `添加成员失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  removeGroupMember: async (groupId, agentId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const updated = await api.groups.removeMember(groupId, agentId);
      set((state) => ({
        groups: sortGroups(state.groups.map((g) => (g.id === groupId ? updated : g)))
      }));
    } catch (err) {
      get().pushToast('error', `移出成员失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  updateGroupMember: async (groupId, agentId, patch) => {
    const api = getBridge();
    if (!api) return;
    try {
      const updated = await api.groups.updateMember(groupId, agentId, patch);
      set((state) => ({
        groups: sortGroups(state.groups.map((g) => (g.id === groupId ? updated : g)))
      }));
    } catch (err) {
      get().pushToast('error', `更新成员权限失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  resetSessions: async (groupId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const res = await api.groups.resetSessions(groupId);
      if (res.dividerMessage) {
        get().handleStreamEvent({
          type: 'message.created',
          groupId,
          message: res.dividerMessage
        });
      }
      get().pushToast('info', '已插入新话题分隔线，各 Agent 会话已重置');
    } catch (err) {
      get().pushToast('error', `重置会话失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  sendMessage: async (groupId, content) => {
    const api = getBridge();
    if (!api) return;
    const trimmed = content.trim();
    const attachments = get().attachmentsByGroup[groupId] ?? [];
    if (!trimmed && attachments.length === 0) return;

    const replyTo = get().replyToByGroup[groupId] ?? null;

    set((state) => ({
      draftByGroup: { ...state.draftByGroup, [groupId]: '' },
      replyToByGroup: { ...state.replyToByGroup, [groupId]: null },
      attachmentsByGroup: { ...state.attachmentsByGroup, [groupId]: [] }
    }));

    try {
      const res = await api.chat.sendMessage({
        groupId,
        content: trimmed || attachments.map((a) => `[附件: ${a.name}]`).join(' '),
        replyToMessageId: replyTo?.messageId ?? null,
        attachments: attachments.length > 0 ? attachments : undefined
      });
      if (res?.userMessage) {
        get().handleStreamEvent({
          type: 'message.created',
          groupId,
          message: res.userMessage
        });
      }
    } catch (err) {
      get().pushToast('error', `发送失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  continueDiscussion: async (groupId, extraTurns = 2) => {
    const api = getBridge();
    if (!api) return;
    try {
      await api.chat.continueDiscussion(groupId, extraTurns);
    } catch (err) {
      get().pushToast('error', `继续讨论失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  stopGroup: async (groupId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const { abortedCount } = await api.chat.stopGroup(groupId);
      get().pushToast('warning', abortedCount > 0 ? `已紧急停止 ${abortedCount} 个运行中的 Agent` : '当前无运行中任务');
    } catch (err) {
      get().pushToast('error', `停止失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  stopAll: async () => {
    const api = getBridge();
    if (!api) return;
    try {
      const { abortedCount } = await api.chat.stopAll();
      get().pushToast('warning', abortedCount > 0 ? `已全局紧急停止 ${abortedCount} 个任务` : '当前无运行中任务');
    } catch (err) {
      get().pushToast('error', `全局停止失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  clearMessages: async (groupId) => {
    const api = getBridge();
    if (!api) return;
    try {
      await api.chat.clearMessages(groupId);
      set((state) => ({
        messagesByGroup: { ...state.messagesByGroup, [groupId]: [] },
        groups: state.groups.map((g) => (g.id === groupId ? { ...g, lastMessage: null } : g))
      }));
      get().pushToast('info', '已清空群聊记录');
    } catch (err) {
      get().pushToast('error', `清空失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  exportGroupMarkdown: async (groupId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const res = await api.app.exportGroupMarkdown(groupId);
      if (!res.canceled && res.filePath) {
        get().pushToast('success', `已导出至 ${res.filePath}`);
      }
    } catch (err) {
      get().pushToast('error', `导出失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  refreshQuotas: async (providerId) => {
    const api = getBridge();
    if (!api?.cli?.refreshQuotas) return;
    set({ quotaRefreshing: true });
    try {
      const updatedProviders = await api.cli.refreshQuotas(providerId);
      set({ providers: updatedProviders, quotaRefreshing: false });
    } catch (err) {
      set({ quotaRefreshing: false });
      get().pushToast('error', `刷新额度失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  loadDmBridgeInfo: async () => {
    const api = getBridge();
    if (!api?.dm?.getBridgeInfo) return null;
    try {
      const info = await api.dm.getBridgeInfo();
      set({ dmBridgeInfo: info });
      return info;
    } catch {
      return null;
    }
  },

  sendTestDm: async (agentId, content) => {
    const api = getBridge();
    if (!api?.dm?.sendTest) return;
    try {
      await api.dm.sendTest(agentId, content);
      get().pushToast('success', '已模拟 Agent 主动私信推送');
    } catch (err) {
      get().pushToast('error', `模拟私信失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  refreshAgents: async () => {
    const api = getBridge();
    if (!api) return;
    const agents = await api.agents.list();
    set({ agents });
  },

  createAgent: async (input) => {
    const api = getBridge();
    if (!api) return null;
    try {
      const created = await api.agents.create(input);
      set((state) => ({ agents: [...state.agents, created] }));
      get().pushToast('success', `已创建 Agent「${created.name}」`);
      return created;
    } catch (err) {
      get().pushToast('error', `创建 Agent 失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  updateAgent: async (agentId, patch) => {
    const api = getBridge();
    if (!api) return null;
    try {
      const updated = await api.agents.update(agentId, patch);
      set((state) => ({
        agents: state.agents.map((a) => (a.id === agentId ? updated : a))
      }));
      get().pushToast('success', `已保存「${updated.name}」配置`);
      return updated;
    } catch (err) {
      get().pushToast('error', `更新 Agent 失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  deleteAgent: async (agentId) => {
    const api = getBridge();
    if (!api) return;
    try {
      await api.agents.delete(agentId);
      set((state) => ({
        agents: state.agents.filter((a) => a.id !== agentId)
      }));
      await get().refreshGroups();
      get().pushToast('info', '已删除自定义 Agent');
    } catch (err) {
      get().pushToast('error', `删除 Agent 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  refreshProviders: async () => {
    const api = getBridge();
    if (!api) return;
    const providers = await api.cli.listProviders();
    set({ providers });
  },

  checkAllClis: async () => {
    const api = getBridge();
    if (!api) return;
    set({ cliCheckingAll: true, startupBannerDismissed: false });
    try {
      const providers = await api.cli.checkAll();
      set({ providers, cliCheckingAll: false });
    } catch (err) {
      set({ cliCheckingAll: false });
      get().pushToast('error', `CLI 检测失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  checkOneCli: async (providerId) => {
    const api = getBridge();
    if (!api) return;
    set((state) => ({
      cliCheckingIds: { ...state.cliCheckingIds, [providerId]: true }
    }));
    try {
      const updated = await api.cli.checkOne(providerId);
      set((state) => ({
        providers: state.providers.map((p) => (p.id === providerId ? updated : p)),
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false }
      }));
    } catch (err) {
      set((state) => ({
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false }
      }));
      get().pushToast('error', `检测 ${providerId} 失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  setCliCustomPath: async (providerId, executablePath) => {
    const api = getBridge();
    if (!api) return;
    set((state) => ({
      cliCheckingIds: { ...state.cliCheckingIds, [providerId]: true }
    }));
    try {
      const updated = await api.cli.setCustomPath(providerId, executablePath);
      set((state) => ({
        providers: state.providers.map((p) => (p.id === providerId ? updated : p)),
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false }
      }));
      get().pushToast(
        'success',
        executablePath ? `已指定 ${providerId} 路径并重新检测` : `已恢复 ${providerId} 自动查找`
      );
    } catch (err) {
      set((state) => ({
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false }
      }));
      get().pushToast('error', `设置路径失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  setCliEnabled: async (providerId, enabled) => {
    const api = getBridge();
    if (!api) return;
    try {
      const updated = await api.cli.setEnabled(providerId, enabled);
      set((state) => ({
        providers: state.providers.map((p) => (p.id === providerId ? updated : p))
      }));
    } catch (err) {
      get().pushToast('error', `切换启用状态失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  pingCli: async (providerId) => {
    const api = getBridge();
    if (!api) return null;
    set((state) => ({
      pingLoading: { ...state.pingLoading, [providerId]: true }
    }));
    try {
      const result = await api.cli.ping(providerId);
      set((state) => ({
        pingResults: { ...state.pingResults, [providerId]: result },
        pingLoading: { ...state.pingLoading, [providerId]: false }
      }));
      if (result.ok) {
        get().pushToast('success', `${providerId.toUpperCase()} 测试通过 (${(result.totalMs / 1000).toFixed(1)}s)`);
      } else {
        get().pushToast('error', `${providerId.toUpperCase()} 测试失败: ${result.error || '未知错误'}`);
      }
      return result;
    } catch (err) {
      set((state) => ({
        pingLoading: { ...state.pingLoading, [providerId]: false }
      }));
      get().pushToast('error', `测试失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  openLoginTerminal: async (providerId) => {
    const api = getBridge();
    if (!api) return;
    try {
      const res = await api.cli.openLoginTerminal(providerId);
      if (res.ok) {
        get().pushToast('info', `已打开终端执行: ${res.command}，登录完成后请点击重新检测`);
      } else {
        get().pushToast('error', res.error || '打开终端失败');
      }
    } catch (err) {
      get().pushToast('error', `打开终端失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  toggleAgyServer: async (action) => {
    const api = getBridge();
    if (!api) return null;
    try {
      const res = await api.cli.toggleAgyServer(action);
      set((state) => ({
        providers: state.providers.map((p) =>
          p.id === 'agy' ? { ...p, serverStatus: res.status } : p
        )
      }));
      if (action !== 'status') {
        get().pushToast(
          res.ok ? 'success' : 'warning',
          res.ok
            ? `agy 本地服务状态: ${res.status === 'active' ? '运行中' : '已停止'}`
            : `agy server ${action} 失败: ${res.output}`
        );
      }
      return res.status;
    } catch (err) {
      get().pushToast('error', `agy server 操作失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  scanRegistry: async (options) => {
    const api = getBridge();
    if (!api?.cli?.scanRegistry) return null;
    set({ registryScanning: true });
    try {
      const { report, providers } = await api.cli.scanRegistry(options ?? { autoApply: true });
      set((state) => ({
        registryScanReport: report,
        registryScanning: false,
        providers: providers?.length ? providers : state.providers,
        settings: { ...state.settings, initialRegistryScanCompleted: true }
      }));
      if (report.error) {
        get().pushToast('warning', `注册表扫描完成但存在提示: ${report.error}`);
      } else {
        const directCount = Object.values(report.matchedProviders || {}).filter(
          (list) => Array.isArray(list) && list.length > 0
        ).length;
        get().pushToast(
          'success',
          `注册表扫描完成：发现 ${report.software.length} 款软件，匹配 ${directCount} 个可直连 CLI`
        );
      }
      return report;
    } catch (err) {
      set({ registryScanning: false });
      get().pushToast('error', `注册表扫描失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  inspectFolder: async (folderPath, targetProviderId = null) => {
    const api = getBridge();
    if (!api?.cli?.inspectFolder) return null;
    const isTargeted = Boolean(targetProviderId);

    set({
      folderVerifyOpen: !isTargeted,
      folderVerifyLoading: true,
      folderVerifyTargetProvider: targetProviderId ?? null,
      folderVerifyResult: null
    });

    try {
      const result = await api.cli.inspectFolder(folderPath, targetProviderId);

      if (isTargeted && targetProviderId && result.targetMatched) {
        const matched =
          result.matches.find(
            (m) =>
              m.providerId === targetProviderId &&
              m.supportLevel === 'supported_cli' &&
              m.verified
          ) ??
          result.matches.find((m) => m.providerId === targetProviderId && m.verified);

        if (matched) {
          set({
            folderVerifyLoading: false,
            folderVerifyResult: result,
            folderVerifyOpen: false
          });
          await get().applyFolderMatch(targetProviderId, matched.executablePath, result.folderPath);
          const verStr = matched.version ? ` v${matched.version.replace(/^v/i, '')}` : '';
          get().pushToast(
            'success',
            `查验通过：已为 ${targetProviderId.toUpperCase()} 绑定 ${matched.name}${verStr}`,
            {
              label: '查看详情',
              onClick: () =>
                set({
                  folderVerifyOpen: true,
                  folderVerifyResult: result,
                  folderVerifyTargetProvider: targetProviderId
                })
            }
          );
          return result;
        }
      }

      // Global scan OR targeted scan where target wasn't verified -> show full modal
      set({
        folderVerifyOpen: true,
        folderVerifyLoading: false,
        folderVerifyResult: result,
        folderVerifyTargetProvider: targetProviderId ?? null
      });
      return result;
    } catch (err) {
      set({
        folderVerifyLoading: false,
        folderVerifyOpen: false
      });
      get().pushToast('error', `查验文件夹失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  pickAndInspectFolder: async (targetProviderId = null, defaultPath) => {
    const picked = await get().pickDirectory(defaultPath);
    if (!picked) return null;
    return get().inspectFolder(picked, targetProviderId);
  },

  applyFolderMatch: async (providerId, executablePath, folderPath) => {
    const api = getBridge();
    if (!api?.cli?.applyFolderMatch) return null;
    set((state) => ({
      cliCheckingIds: { ...state.cliCheckingIds, [providerId]: true }
    }));
    try {
      const updated = await api.cli.applyFolderMatch(providerId, executablePath, folderPath);
      const freshSettings = await api.app.getSettings().catch(() => null);
      set((state) => ({
        providers: state.providers.map((p) => (p.id === providerId ? updated : p)),
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false },
        ...(freshSettings
          ? {
              settings: {
                ...DEFAULT_SETTINGS,
                ...freshSettings,
                customAgentFolders: Array.isArray(freshSettings.customAgentFolders)
                  ? freshSettings.customAgentFolders
                  : []
              }
            }
          : {})
      }));
      get().pushToast(
        'success',
        `已绑定 ${updated.displayName}${updated.version ? ` v${updated.version.replace(/^v/i, '')}` : ''}`
      );
      return updated;
    } catch (err) {
      set((state) => ({
        cliCheckingIds: { ...state.cliCheckingIds, [providerId]: false }
      }));
      get().pushToast('error', `应用目录绑定失败: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  },

  applyAllVerifiedFolderMatches: async (result) => {
    const api = getBridge();
    if (!api?.cli?.applyFolderMatch) return;

    // Pick the first verified match per supported providerId
    const seen = new Set<CliProviderId>();
    const targets = result.matches.filter((m) => {
      if (m.supportLevel !== 'supported_cli' || !m.verified || !m.providerId) return false;
      if (seen.has(m.providerId)) return false;
      seen.add(m.providerId);
      return true;
    });

    if (targets.length === 0) return;

    try {
      const updatedList: CliProviderRecord[] = [];
      for (const m of targets) {
        if (!m.providerId) continue;
        const updated = await api.cli.applyFolderMatch(
          m.providerId,
          m.executablePath,
          result.folderPath
        );
        updatedList.push(updated);
      }

      const [freshProviders, freshSettings] = await Promise.all([
        api.cli.listProviders().catch(() => null),
        api.app.getSettings().catch(() => null)
      ]);

      set((state) => ({
        providers: freshProviders ?? state.providers,
        ...(freshSettings
          ? {
              settings: {
                ...DEFAULT_SETTINGS,
                ...freshSettings,
                customAgentFolders: Array.isArray(freshSettings.customAgentFolders)
                  ? freshSettings.customAgentFolders
                  : []
              }
            }
          : {}),
        folderVerifyOpen: false
      }));

      get().pushToast(
        'success',
        `已一键应用 ${updatedList.length} 个验证通过的 CLI (${updatedList
          .map((p) => p.displayName)
          .join(' / ')})`
      );
    } catch (err) {
      get().pushToast('error', `批量应用失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  removeCustomFolder: async (folderPath) => {
    const api = getBridge();
    if (!api?.cli?.removeCustomFolder) return;
    try {
      const updatedSettings = await api.cli.removeCustomFolder(folderPath);
      set({
        settings: {
          ...DEFAULT_SETTINGS,
          ...updatedSettings,
          customAgentFolders: Array.isArray(updatedSettings?.customAgentFolders)
            ? updatedSettings.customAgentFolders
            : []
        }
      });
      get().pushToast('info', '已移除自定义 Agent 目录');
    } catch (err) {
      get().pushToast('error', `移除目录失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  closeFolderVerifyModal: () =>
    set({
      folderVerifyOpen: false,
      folderVerifyLoading: false
    }),

  startHarness: async (options) => {
    const api = getBridge();
    if (!api?.harness) return null;
    try {
      const status = await api.harness.start(options);
      set({ harnessStatus: status });
      return status;
    } catch (err) {
      get().pushToast(
        'error',
        `启动 Harness 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  },

  stopHarness: async () => {
    const api = getBridge();
    if (!api?.harness) return null;
    try {
      const status = await api.harness.stop();
      set({ harnessStatus: status });
      return status;
    } catch (err) {
      get().pushToast(
        'error',
        `停止 Harness 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  },

  restartHarness: async (options) => {
    const api = getBridge();
    if (!api?.harness) return null;
    try {
      const status = await api.harness.restart(options);
      set({ harnessStatus: status });
      if (status.state === 'running') {
        get().pushToast('success', '已重新同步插件并重启 Harness 工作台');
      }
      return status;
    } catch (err) {
      get().pushToast(
        'error',
        `重启 Harness 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  },

  openHarnessTab: () => {
    set({ activeTab: 'harness' });
    const st = get().harnessStatus.state;
    if (st === 'stopped' || st === 'error') {
      void get().startHarness({ syncPlugins: true });
    }
  },

  loadHarnessSessions: async (workspacePath) => {
    const api = getBridge();
    if (!api?.harness) return [];
    set({ harnessSessionsLoading: true });
    try {
      const sessions = await api.harness.listSessions(workspacePath ?? null);
      set({ harnessSessions: sessions, harnessSessionsLoading: false });
      return sessions;
    } catch {
      set({ harnessSessionsLoading: false });
      return [];
    }
  },

  setAppMode: async (mode) => {
    await get().updateSettings({ appMode: mode });
    if (mode === 'bridge') {
      void get().refreshBridge();
      const layout = get().settings.bridgeLayout;
      const st = get().harnessStatus.state;
      if (layout !== 'monitor_only' && (st === 'stopped' || st === 'error')) {
        void get().startHarness({ syncPlugins: true });
      }
    }
  },

  setBridgeLayout: async (layout) => {
    await get().updateSettings({ bridgeLayout: layout });
    if (layout !== 'monitor_only') {
      const st = get().harnessStatus.state;
      if (st === 'stopped' || st === 'error') {
        void get().startHarness({ syncPlugins: true });
      }
    }
  },

  refreshBridge: async () => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      const [info, relays] = await Promise.all([
        api.bridge.getInfo().catch(() => null),
        api.bridge.listRelays(80).catch(() => null)
      ]);
      set((state) => ({
        ...(info ? { bridgeInfo: info } : {}),
        ...(relays ? { bridgeRelays: relays } : {})
      }));
    } catch {
      // ignore
    }
  },

  bridgeAsk: async (input) => {
    const api = getBridge();
    if (!api?.bridge) return null;
    set({ bridgeAsking: true });
    try {
      const relay = await api.bridge.ask(input);
      set((state) => {
        const exists = state.bridgeRelays.some((r) => r.id === relay.id);
        return {
          bridgeAsking: false,
          bridgeRelays: exists
            ? state.bridgeRelays.map((r) => (r.id === relay.id ? relay : r))
            : [relay, ...state.bridgeRelays].slice(0, 120)
        };
      });
      return relay;
    } catch (err) {
      set({ bridgeAsking: false });
      get().pushToast(
        'error',
        `桥接传话失败: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  },

  bridgeApprove: async (relayId, options) => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      await api.bridge.approve(relayId, options);
      if (options?.alwaysAllowTarget) {
        const freshSettings = await api.app.getSettings().catch(() => null);
        if (freshSettings) {
          set({ settings: { ...DEFAULT_SETTINGS, ...freshSettings } });
        }
      }
    } catch (err) {
      get().pushToast('error', `放行失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  bridgeReject: async (relayId, reason) => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      await api.bridge.reject(relayId, reason);
      get().pushToast('info', '已拒绝该次桥接调用');
    } catch (err) {
      get().pushToast('error', `拒绝失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  bridgeAbort: async (relayId) => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      await api.bridge.abort(relayId);
      get().pushToast('warning', '已中止该条桥接传话');
    } catch (err) {
      get().pushToast('error', `中止失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  bridgeStopAll: async () => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      const { abortedCount } = await api.bridge.stopAll();
      get().pushToast(
        'warning',
        abortedCount > 0 ? `已中断 ${abortedCount} 条运行中的桥接传话` : '当前无运行中的桥接传话'
      );
    } catch (err) {
      get().pushToast('error', `中断失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  bridgeClearRelays: async () => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      await api.bridge.clearRelays();
      set({ bridgeRelays: [] });
      get().pushToast('info', '已清空桥接传话历史');
    } catch (err) {
      get().pushToast('error', `清空失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  bridgeSetGlobalDshRegistered: async (enabled) => {
    const api = getBridge();
    if (!api?.bridge) return;
    try {
      const res = await api.bridge.setGlobalDshRegistered(enabled);
      if (res.ok) {
        set((state) => ({
          settings: { ...state.settings, bridgeGlobalDshRegistered: res.registered },
          bridgeInfo: state.bridgeInfo
            ? { ...state.bridgeInfo, globalDshRegistered: res.registered }
            : state.bridgeInfo
        }));
        get().pushToast(
          'success',
          res.registered
            ? `已注册到全局 ~/.dsh/cordis.patch.yml${res.backupPath ? '（已自动备份）' : ''}`
            : '已从全局 ~/.dsh/cordis.patch.yml 安全移除桥接 MCP'
        );
      } else {
        get().pushToast('error', res.error || '更新全局 DSH 配置失败');
      }
    } catch (err) {
      get().pushToast(
        'error',
        `更新全局 DSH 配置失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  },

  openFilePreview: (target) => set({ filePreviewTarget: target }),
  closeFilePreview: () => set({ filePreviewTarget: null }),
  openLightbox: (img) => set({ lightboxImage: img }),
  closeLightbox: () => set({ lightboxImage: null }),
  setChatSearchOpen: (open) => set({ chatSearchOpen: open }),
  setForwardAttachments: (atts) => set({ forwardAttachments: atts }),

  jumpToMessage: async (groupId, messageId) => {
    set({ chatSearchOpen: false });
    if (get().settings.appMode !== 'group') {
      await get().setAppMode('group');
    }
    if (get().activeGroupId !== groupId || get().activeTab !== 'chats') {
      await get().selectGroup(groupId);
    }
    set({ highlightedMessageId: messageId });
    setTimeout(() => {
      if (get().highlightedMessageId === messageId) {
        set({ highlightedMessageId: null });
      }
    }, 2600);
  },

  attachPathsToGroup: async (groupId, paths) => {
    const cleaned = paths.filter(Boolean);
    if (cleaned.length === 0) return [];
    const api = getBridge();
    if (!api?.files?.inspectPaths) {
      const fallback: MessageAttachment[] = cleaned.map((p) => {
        const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
        const name = parts[parts.length - 1] || p;
        const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() : undefined;
        const isImg = Boolean(ext && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext));
        return { name, path: p, kind: isImg ? 'image' : 'file', ext };
      });
      get().addAttachments(groupId, fallback);
      return fallback;
    }
    try {
      const inspected = await api.files.inspectPaths(cleaned);
      if (inspected.length > 0) {
        get().addAttachments(groupId, inspected);
      }
      return inspected;
    } catch (err) {
      get().pushToast('error', `解析文件失败: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  },

  revealInExplorer: async (targetPath) => {
    const api = getBridge();
    if (!api?.files?.revealInExplorer) return;
    try {
      const res = await api.files.revealInExplorer(targetPath);
      if (!res.ok) {
        get().pushToast('warning', res.error || '无法在文件管理器中定位该路径');
      } else if (res.fallbackParent) {
        get().pushToast('info', '原文件已移动或删除，已为您定位到上级目录');
      }
    } catch (err) {
      get().pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  pickDirectory: async (defaultPath) => {
    const api = getBridge();
    if (!api) return null;
    return api.app.pickDirectory(defaultPath);
  },

  pickFiles: async (options) => {
    const api = getBridge();
    if (!api) return [];
    return api.app.pickFile(options);
  }
}));
