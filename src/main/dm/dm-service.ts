import type {
  AgentRecord,
  AppSettings,
  AppStreamEvent,
  CliProviderId,
  DmOriginMetadata,
  GroupWithDetails,
  MessageMetadata,
  MessageRecord
} from '../../shared/types';

const KNOWN_PROVIDERS = new Set<string>(['agy', 'codex', 'dsh']);

export interface DirectMessageStore {
  getAgent(id: string): AgentRecord | null;
  listAgents(): AgentRecord[];
  ensureDirectConversation(agentId: string): GroupWithDetails;
  appendMessage(input: {
    groupId: string;
    senderType: 'user' | 'agent' | 'system';
    senderId: string;
    content: string;
    status?: 'streaming' | 'done' | 'error' | 'aborted';
    metadata?: MessageMetadata | null;
  }): MessageRecord;
  incrementUnread(groupId: string, delta?: number): void;
  getGroupDetails(groupId: string, activeAgentIds?: string[]): GroupWithDetails | null;
  getSettings(): AppSettings;
}

export interface DmNotificationPayload {
  group: GroupWithDetails;
  agent: AgentRecord;
  message: MessageRecord;
  title: string;
  body: string;
  urgent: boolean;
}

export interface DirectMessageServiceDeps {
  store: DirectMessageStore;
  emit: (event: AppStreamEvent) => void;
  isWindowFocused?: () => boolean;
  getActiveGroupId?: () => string | null;
  getActiveAgentIds?: (groupId: string) => string[];
  onNotify?: (payload: DmNotificationPayload) => void;
}

export interface ResolveAgentInput {
  agentId?: string;
  providerId?: CliProviderId | string;
}

export interface DeliverAgentDmInput {
  agentId?: string;
  providerId?: CliProviderId;
  content: string;
  title?: string | null;
  priority?: 'normal' | 'urgent';
  origin: DmOriginMetadata;
}

export interface DeliverAgentDmResult {
  group: GroupWithDetails;
  message: MessageRecord;
}

export class DirectMessageService {
  private readonly store: DirectMessageStore;
  private readonly emitEvent: (event: AppStreamEvent) => void;
  private readonly isWindowFocused: () => boolean;
  private readonly getActiveGroupId: () => string | null;
  private readonly getActiveAgentIds: (groupId: string) => string[];
  private readonly onNotify?: (payload: DmNotificationPayload) => void;

  constructor(deps: DirectMessageServiceDeps) {
    this.store = deps.store;
    this.emitEvent = deps.emit;
    this.isWindowFocused = deps.isWindowFocused ?? (() => false);
    this.getActiveGroupId = deps.getActiveGroupId ?? (() => null);
    this.getActiveAgentIds = deps.getActiveAgentIds ?? (() => []);
    this.onNotify = deps.onNotify;
  }

  /**
   * Resolve target agent flexibly from explicit agentId, providerId ('agy' | 'codex' | 'dsh'),
   * or case-insensitive agent name.
   */
  resolveAgent(input: ResolveAgentInput): AgentRecord {
    const rawAgentId = typeof input.agentId === 'string' ? input.agentId.trim() : '';
    const rawProviderId = typeof input.providerId === 'string' ? input.providerId.trim() : '';

    if (rawAgentId) {
      const exact = this.store.getAgent(rawAgentId);
      if (exact) return exact;

      const lower = rawAgentId.toLowerCase();
      const agents = this.store.listAgents();

      if (KNOWN_PROVIDERS.has(lower)) {
        const byBuiltinId = this.store.getAgent(`agent-${lower}`);
        if (byBuiltinId) return byBuiltinId;

        const firstBuiltin = agents.find((a) => a.isBuiltin && a.providerId === lower);
        if (firstBuiltin) return firstBuiltin;

        const firstProvider = agents.find((a) => a.providerId === lower);
        if (firstProvider) return firstProvider;
      }

      const byName = agents.find((a) => a.name.trim().toLowerCase() === lower);
      if (byName) return byName;

      throw new Error(`未找到目标 Agent: ${rawAgentId}`);
    }

    if (rawProviderId) {
      const lower = rawProviderId.toLowerCase();
      const agents = this.store.listAgents();

      const byBuiltinId = this.store.getAgent(`agent-${lower}`);
      if (byBuiltinId && byBuiltinId.providerId === lower) return byBuiltinId;

      const firstBuiltin = agents.find((a) => a.isBuiltin && a.providerId === lower);
      if (firstBuiltin) return firstBuiltin;

      const firstProvider = agents.find((a) => a.providerId === lower);
      if (firstProvider) return firstProvider;

      throw new Error(`未找到 Provider 对应的 Agent: ${rawProviderId}`);
    }

    throw new Error('未指定目标 agentId 或 providerId');
  }

  /**
   * Deliver an agent-initiated DM to the user's 1-on-1 direct conversation with that agent.
   */
  deliverAgentDm(input: DeliverAgentDmInput): DeliverAgentDmResult {
    const body = String(input.content ?? '').trim();
    if (!body) {
      throw new Error('私信内容不能为空');
    }

    const agent = this.resolveAgent({ agentId: input.agentId, providerId: input.providerId });
    const dmGroup = this.store.ensureDirectConversation(agent.id);

    const priority: 'normal' | 'urgent' =
      (input.priority ?? input.origin.priority) === 'urgent' ? 'urgent' : 'normal';
    const rawTitle = input.title ?? input.origin.title ?? null;
    const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : null;

    const dmOrigin: DmOriginMetadata = {
      ...input.origin,
      title,
      priority
    };

    const message = this.store.appendMessage({
      groupId: dmGroup.id,
      senderType: 'agent',
      senderId: agent.id,
      content: body,
      status: 'done',
      metadata: {
        providerId: agent.providerId,
        dmOrigin
      }
    });

    const focused = this.isWindowFocused();
    const viewingThisDm = focused && this.getActiveGroupId() === dmGroup.id;
    if (!viewingThisDm) {
      this.store.incrementUnread(dmGroup.id, 1);
    }

    const groupDetails =
      this.store.getGroupDetails(dmGroup.id, this.getActiveAgentIds(dmGroup.id)) ?? dmGroup;

    this.emit({ type: 'message.created', groupId: dmGroup.id, message });
    this.emit({ type: 'group.updated', group: groupDetails });
    this.emit({
      type: 'dm.received',
      groupId: dmGroup.id,
      agentId: agent.id,
      message,
      title,
      priority
    });

    const settings = this.store.getSettings();
    if (settings.enableNotifications && !groupDetails.muted && (!focused || priority === 'urgent')) {
      const notifyTitle = title ? `${agent.name} · ${title}` : `${agent.name} 发来一条私信`;
      const notifyBody = body.replace(/\s+/g, ' ').trim().slice(0, 140);
      try {
        this.onNotify?.({
          group: groupDetails,
          agent,
          message,
          title: notifyTitle,
          body: notifyBody,
          urgent: priority === 'urgent'
        });
      } catch {
        // never let notification failure break DM delivery
      }
    }

    return { group: groupDetails, message };
  }

  private emit(event: AppStreamEvent): void {
    try {
      this.emitEvent(event);
    } catch {
      // ignore downstream event listener errors
    }
  }
}
