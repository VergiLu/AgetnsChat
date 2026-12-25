/**
 * ChatOrchestrator — multi-agent group chat scheduling engine.
 *
 * Modes:
 *  - mention:      user @A → A; @A @B / @所有人 → parallel; no @ → all online members in parallel.
 *                  Agent replies never auto-trigger further turns.
 *  - auto_discuss: user message wakes mentioned (or all online) members; each finished reply is
 *                  parsed for @mentions and handed off automatically within maxAutoTurns.
 *                  On cap, a system notice with metadata.canContinueTurns = true is appended and
 *                  continueDiscussion(groupId, extraTurns = 2) resumes the cut-off handoffs.
 *  - round_robin:  online members sequentially in sort_order, each seeing previous replies.
 *  - pipeline:     online members sequentially in sort_order with explicit stage framing and the
 *                  upstream output passed along.
 *
 * Streaming lifecycle per agent turn:
 *  placeholder `streaming` message → message.created → message.stream deltas (text/thinking/tool)
 *  + group.typing → finalize done/error/aborted with latency_ms & exit_code → message.updated
 *  → persist external_session_id & last_read_seq.
 */
import type {
  AdapterRunResult,
  AdapterStreamEvent,
  AgentRecord,
  AppSettings,
  AppStreamEvent,
  ChatMode,
  CliAdapter,
  CliProviderId,
  CliProviderRecord,
  GroupMemberRecord,
  GroupRecord,
  MessageMetadata,
  MessageRecord,
  ResolvedRuntimeInfo,
  SendMessageInput,
  ToolEvent
} from '../../shared/types';
import { extractReferencedFiles } from '../bridge/bridge-relay';
import { buildAgentContext, isContextDivider, type PipelineFraming, type RosterEntry } from './context-builder';
import { parseAgentDms, sanitizeStreamingDmText } from './dm-protocol';
import { ChatGuard, isAbortError, type Discussion } from './guard';
import { parseMentions, type MentionCandidate } from './mention-parser';

/* ------------------------------------------------------------------ */
/* Ports                                                               */
/* ------------------------------------------------------------------ */

/** Subset of AppStore (src/main/db/store.ts) used by the orchestrator. */
export interface OrchestratorStore {
  getGroup(groupId: string): GroupRecord | null;
  getGroupMembers(groupId: string): GroupMemberRecord[];
  getGroupMember(groupId: string, agentId: string): GroupMemberRecord | null;
  updateGroupMember(
    groupId: string,
    agentId: string,
    patch: { externalSessionId?: string | null; lastReadSeq?: number }
  ): GroupMemberRecord | null;
  resetGroupSessions(groupId: string, lastReadSeq?: number): void;
  getAgent(agentId: string): AgentRecord | null;
  getCliProvider(id: CliProviderId): CliProviderRecord | null;
  appendMessage(input: {
    groupId: string;
    senderType: 'user' | 'agent' | 'system';
    senderId: string;
    replyToMessageId?: string | null;
    mentions?: string[];
    content: string;
    thinkingText?: string;
    toolEvents?: ToolEvent[];
    status?: 'streaming' | 'done' | 'error' | 'aborted';
    latencyMs?: number | null;
    exitCode?: number | null;
    rawStderr?: string | null;
    metadata?: MessageMetadata | null;
  }): MessageRecord;
  updateMessage(
    messageId: string,
    patch: Partial<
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
    >
  ): MessageRecord | null;
  getMessage(messageId: string): MessageRecord | null;
  listMessages(groupId: string, options?: { sinceSeq?: number; limit?: number }): MessageRecord[];
  getSettings?(): AppSettings;
}

export interface ProviderAvailability {
  available: boolean;
  reason?: string | null;
  runtime: ResolvedRuntimeInfo | null;
}

export interface AgentDmHookPayload {
  sourceGroupId: string;
  sourceGroupName: string;
  sourceMessageId: string;
  agentId: string;
  providerId: CliProviderId;
  content: string;
  title?: string;
  priority: 'normal' | 'urgent';
}

export interface OrchestratorDeps {
  store: OrchestratorStore;
  /** Returns the adapter for a provider (e.g. from src/main/cli). */
  getAdapter: (providerId: CliProviderId) => CliAdapter | null | undefined;
  /** Push an event to the renderer. */
  emit: (event: AppStreamEvent) => void;
  guard?: ChatGuard;
  /** Override provider availability (default: store.getCliProvider status/enabled/runtime). */
  getProviderAvailability?: (providerId: CliProviderId) => ProviderAvailability;
  /** Deliver a `<dm-user>` private message extracted from a group reply. */
  onAgentDm?: (payload: AgentDmHookPayload) => { messageId: string } | null;
  /** Called after an agent turn finishes (done or error, not aborted) to trigger quota refresh. */
  onTurnFinished?: (providerId: CliProviderId) => void;
  /** Extra environment variables injected per agent subprocess turn (e.g. DM Bridge env). */
  getExtraEnv?: (ctx: {
    groupId: string;
    agentId: string;
    providerId: CliProviderId;
  }) => Record<string, string> | undefined;
  /** Per-run timeout (default: settings.defaultTimeoutSec or 120s). */
  timeoutMs?: number;
  /** Throttle for persisting streaming content into the store (ms). Default 400. */
  persistThrottleMs?: number;
  now?: () => number;
}

export interface SendResult {
  userMessage: MessageRecord;
  /** Resolves when every agent turn triggered by this message (including handoffs) settles. */
  completion: Promise<void>;
}

export interface ContinueResult {
  ok: boolean;
  reason?: string;
  completion: Promise<void>;
}

interface TurnRequest {
  groupId: string;
  agentId: string;
  mode: ChatMode;
  discussion?: Discussion;
  turn?: { index: number; max: number } | null;
  sequence?: { position: number; total: number } | null;
  pipeline?: PipelineFraming | null;
  /** Stop token captured when the user triggered the work. */
  stopToken: string;
  triggeredBy?: string | null;
}

interface PendingHandoff {
  agentId: string;
  fromAgentId: string;
}

interface DiscussionState {
  pending: PendingHandoff[];
  limitReached: boolean;
  noticeMessageId: string | null;
  pingPongNotified: boolean;
  running: boolean;
}

export const ALL_MENTION_ID = '__all__';
const PROVIDER_LABEL: Record<string, string> = { codex: 'Codex', agy: 'AGY', dsh: 'DSH' };

export class ChatOrchestrator {
  readonly guard: ChatGuard;
  private readonly store: OrchestratorStore;
  private readonly getAdapter: OrchestratorDeps['getAdapter'];
  private readonly emitEvent: OrchestratorDeps['emit'];
  private readonly availabilityOverride?: OrchestratorDeps['getProviderAvailability'];
  private readonly onAgentDm?: OrchestratorDeps['onAgentDm'];
  private readonly onTurnFinished?: OrchestratorDeps['onTurnFinished'];
  private readonly getExtraEnv?: OrchestratorDeps['getExtraEnv'];
  private readonly fixedTimeoutMs?: number;
  private readonly persistThrottleMs: number;
  private readonly now: () => number;

  /** groupId → agentId → active turn count */
  private readonly typing = new Map<string, Map<string, number>>();
  private readonly discussionState = new Map<string, DiscussionState>();

  constructor(deps: OrchestratorDeps) {
    this.store = deps.store;
    this.getAdapter = deps.getAdapter;
    this.emitEvent = deps.emit;
    this.guard = deps.guard ?? new ChatGuard();
    this.availabilityOverride = deps.getProviderAvailability;
    this.onAgentDm = deps.onAgentDm;
    this.onTurnFinished = deps.onTurnFinished;
    this.getExtraEnv = deps.getExtraEnv;
    this.fixedTimeoutMs = deps.timeoutMs;
    this.persistThrottleMs = Math.max(0, deps.persistThrottleMs ?? 400);
    this.now = deps.now ?? Date.now;
  }

  /* ============================ public API ============================ */

  /**
   * Handle a user message: persist it, then schedule agent turns according to the group mode.
   * Returns immediately with the stored user message; `completion` settles when all turns end.
   */
  sendMessage(input: SendMessageInput): SendResult {
    const group = this.store.getGroup(input.groupId);
    if (!group) throw new Error(`群聊不存在: ${input.groupId}`);
    const content = String(input.content ?? '').trim();
    const attachments = input.attachments ?? [];
    if (!content && attachments.length === 0) throw new Error('消息内容不能为空');

    const roster = this.buildRoster(group.id);
    const isDirect = group.kind === 'direct';
    let mentionAll = false;
    const mentioned = new Set<string>();

    if (!isDirect) {
      const candidates = this.toCandidates(roster);
      const parsed = parseMentions(content, candidates);
      const explicit = (input.mentions ?? []).filter(Boolean);
      mentionAll =
        parsed.all || explicit.some((m) => m === ALL_MENTION_ID || m === 'all' || m === '所有人');
      for (const id of parsed.agentIds) mentioned.add(id);
      for (const id of explicit) if (roster.some((r) => r.agent.id === id)) mentioned.add(id);
    }

    const userMessage = this.store.appendMessage({
      groupId: group.id,
      senderType: 'user',
      senderId: 'user',
      replyToMessageId: input.replyToMessageId ?? null,
      mentions: isDirect ? [] : mentionAll ? [ALL_MENTION_ID] : [...mentioned],
      content,
      status: 'done',
      metadata: attachments.length ? { attachments } : null
    });
    this.emit({ type: 'message.created', groupId: group.id, message: userMessage });

    const stopToken = this.guard.stopToken(group.id);
    const completion = this.dispatch(group, roster, {
      mentionAll,
      mentioned: [...mentioned],
      stopToken,
      triggerMessage: userMessage
    }).catch((err) => {
      this.postNotice(group.id, `调度异常：${errorMessage(err)}`, { noticeKind: 'warning' }, 'error');
    });
    return { userMessage, completion };
  }

  /**
   * Continue an auto-discussion that hit maxAutoTurns. Resumes cut-off handoffs (or, if none, the
   * next online member after the last speaker) with `extraTurns` additional turns.
   */
  continueDiscussion(groupId: string, extraTurns = 2): ContinueResult {
    const done = Promise.resolve();
    const group = this.store.getGroup(groupId);
    if (!group) return { ok: false, reason: '群聊不存在', completion: done };
    if (group.kind === 'direct') return { ok: false, reason: '私聊会话不支持自动讨论', completion: done };
    const d = this.guard.getLatestDiscussion(groupId);
    if (!d) return { ok: false, reason: '没有可继续的讨论', completion: done };
    const state = this.getDiscussionState(d.id);
    if (state.running) return { ok: false, reason: '讨论仍在进行中', completion: done };

    this.guard.extendDiscussion(d, extraTurns);
    state.limitReached = false;
    if (state.noticeMessageId) {
      const old = this.store.getMessage(state.noticeMessageId);
      if (old) {
        const updated = this.store.updateMessage(old.messageId, {
          metadata: { ...(old.metadata ?? {}), canContinueTurns: false }
        });
        if (updated) this.emit({ type: 'message.updated', groupId, message: updated });
      }
      state.noticeMessageId = null;
    }

    const roster = this.buildRoster(groupId);
    let seeds = dedupeHandoffs(state.pending).filter((h) => this.isOnline(roster, h.agentId));
    state.pending = [];
    if (seeds.length === 0) {
      const online = roster.filter((r) => r.online);
      if (online.length === 0) return { ok: false, reason: '当前没有在线成员', completion: done };
      const last = d.speakers[d.speakers.length - 1];
      const idx = online.findIndex((r) => r.agent.id === last);
      const next = online[(idx + 1) % online.length];
      seeds = [{ agentId: next.agent.id, fromAgentId: last ?? 'user' }];
    }

    this.postNotice(groupId, `继续自动讨论 ${d.maxTurns - d.usedTurns} 轮…`, {
      noticeKind: 'info',
      hiddenFromAgents: true
    });
    const stopToken = this.guard.stopToken(groupId);
    const completion = this.runDiscussion(group, d, seeds.map((s) => s.agentId), stopToken).catch((err) => {
      this.postNotice(groupId, `调度异常：${errorMessage(err)}`, { noticeKind: 'warning' }, 'error');
    });
    return { ok: true, completion };
  }

  /** Stop every active / queued turn in one group. */
  stopGroup(groupId: string): { abortedCount: number } {
    const abortedCount = this.guard.stopGroup(groupId);
    this.emit({
      type: 'system.notice',
      groupId,
      level: 'info',
      text: abortedCount > 0 ? `已停止本群 ${abortedCount} 个正在运行的发言` : '本群当前没有正在运行的发言'
    });
    return { abortedCount };
  }

  /** Global kill switch. */
  stopAll(): { abortedCount: number } {
    const abortedCount = this.guard.stopAll();
    this.emit({
      type: 'system.notice',
      groupId: null,
      level: 'warning',
      text: abortedCount > 0 ? `急停：已中止全部 ${abortedCount} 个 Agent 运行` : '急停：当前没有运行中的 Agent'
    });
    return { abortedCount };
  }

  /** groupId → active agent ids. */
  getActiveRuns(): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const [groupId, agents] of this.typing) {
      const ids = [...agents.entries()].filter(([, n]) => n > 0).map(([id]) => id);
      if (ids.length) out[groupId] = ids;
    }
    return out;
  }

  getActiveAgentIds(groupId: string): string[] {
    return this.getActiveRuns()[groupId] ?? [];
  }

  /** Map form compatible with AppStore.listGroupDetails(activeRunsMap). */
  getActiveRunsMap(): Map<string, Set<string>> {
    const m = new Map<string, Set<string>>();
    for (const [g, ids] of Object.entries(this.getActiveRuns())) m.set(g, new Set(ids));
    return m;
  }

  /**
   * Insert a context divider: clears every member's external_session_id and starts all agents
   * fresh from this point. Returns the divider message.
   */
  insertContextDivider(groupId: string, text = '—— 以下为新话题（已重置各成员会话上下文）——'): MessageRecord {
    const group = this.store.getGroup(groupId);
    if (!group) throw new Error(`群聊不存在: ${groupId}`);
    this.store.resetGroupSessions(groupId);
    const msg = this.store.appendMessage({
      groupId,
      senderType: 'system',
      senderId: 'system',
      content: text,
      status: 'done',
      metadata: { isContextDivider: true, noticeKind: 'divider' }
    });
    this.emit({ type: 'message.created', groupId, message: msg });
    return msg;
  }

  /* ============================ dispatching ============================ */

  private async dispatch(
    group: GroupRecord,
    roster: RosterEntry[],
    trigger: { mentionAll: boolean; mentioned: string[]; stopToken: string; triggerMessage: MessageRecord }
  ): Promise<void> {
    if (group.kind === 'direct') {
      const targetAgentId = group.directAgentId ?? roster[0]?.agent.id;
      const target = targetAgentId ? roster.find((r) => r.agent.id === targetAgentId) : undefined;
      if (!target) {
        this.postNotice(group.id, '未找到该私聊对象的 Agent 配置，请检查 Agent 通讯录。', {
          noticeKind: 'offline_agent'
        });
        return;
      }
      if (!target.online) {
        this.postNotice(
          group.id,
          `${target.agent.name} 当前不在线（${target.offlineReason || 'CLI 未就绪'}），请前往「CLI 诊断中心」修复。`,
          { noticeKind: 'offline_agent', agentId: target.agent.id }
        );
        return;
      }
      await this.runTurn({
        groupId: group.id,
        agentId: target.agent.id,
        mode: 'mention',
        stopToken: trigger.stopToken
      });
      return;
    }

    const ordered = roster; // already in sort_order
    const hasMention = trigger.mentionAll || trigger.mentioned.length > 0;
    let wanted: RosterEntry[];
    if (trigger.mentionAll || !hasMention) {
      wanted = ordered;
    } else {
      wanted = ordered.filter((r) => trigger.mentioned.includes(r.agent.id));
    }

    // Offline handling: notify for explicitly mentioned offline members.
    const offline = wanted.filter((r) => !r.online);
    if (hasMention && !trigger.mentionAll) {
      for (const r of offline) {
        this.postNotice(
          group.id,
          `${r.agent.name} 当前不在线（${r.offlineReason || 'CLI 未就绪'}），本条消息不会发送给 ${r.agent.name}。可前往「CLI 诊断中心」修复。`,
          { noticeKind: 'offline_agent', agentId: r.agent.id }
        );
      }
    }
    const targets = wanted.filter((r) => r.online).map((r) => r.agent.id);
    if (targets.length === 0) {
      const reason =
        roster.length === 0
          ? '本群还没有成员，请先邀请 Agent 加入群聊。'
          : hasMention && !trigger.mentionAll
            ? '被 @ 的成员均不在线，消息未发送给任何 Agent。'
            : '当前没有在线的群成员，请前往「CLI 诊断中心」检查 CLI 状态。';
      this.postNotice(group.id, reason, { noticeKind: 'offline_agent' });
      return;
    }

    switch (group.chatMode) {
      case 'auto_discuss': {
        const d = this.guard.startDiscussion(group.id, group.maxAutoTurns);
        await this.runDiscussion(group, d, targets, trigger.stopToken);
        return;
      }
      case 'round_robin':
        await this.runRoundRobin(group, targets, trigger.stopToken);
        return;
      case 'pipeline':
        await this.runPipeline(group, targets, trigger.stopToken);
        return;
      case 'mention':
      default:
        await Promise.all(
          targets.map((agentId) =>
            this.runTurn({ groupId: group.id, agentId, mode: 'mention', stopToken: trigger.stopToken })
          )
        );
    }
  }

  private async runRoundRobin(group: GroupRecord, targets: string[], stopToken: string): Promise<void> {
    for (let i = 0; i < targets.length; i++) {
      if (this.guard.stopToken(group.id) !== stopToken) return;
      await this.runTurn({
        groupId: group.id,
        agentId: targets[i],
        mode: 'round_robin',
        sequence: { position: i + 1, total: targets.length },
        stopToken
      });
    }
  }

  private async runPipeline(group: GroupRecord, targets: string[], stopToken: string): Promise<void> {
    const stages = targets.map((id) => {
      const a = this.store.getAgent(id);
      return { agentId: id, name: a?.name ?? id, role: a?.systemPersona ?? null };
    });
    let upstream: PipelineFraming['upstream'] = null;
    for (let i = 0; i < targets.length; i++) {
      if (this.guard.stopToken(group.id) !== stopToken) return;
      const msg = await this.runTurn({
        groupId: group.id,
        agentId: targets[i],
        mode: 'pipeline',
        pipeline: { stageIndex: i + 1, totalStages: targets.length, stages, upstream },
        stopToken
      });
      if (msg && msg.status === 'done' && msg.content.trim()) {
        upstream = { agentId: targets[i], name: stages[i].name, content: msg.content, messageId: msg.messageId };
      } else if (msg && msg.status === 'aborted') {
        return;
      }
    }
  }

  /**
   * Auto-discussion: run seeds in parallel (each consumes a turn), then follow @handoffs
   * found in each finished reply until no new mentions or the turn budget is exhausted.
   */
  private async runDiscussion(group: GroupRecord, d: Discussion, seeds: string[], stopToken: string): Promise<void> {
    const state = this.getDiscussionState(d.id);
    state.running = true;
    const tasks: Promise<void>[] = [];

    const spawn = (agentId: string, fromAgentId: string | null): void => {
      if (this.guard.stopToken(group.id) !== stopToken || d.stopped) return;
      if (!this.guard.tryConsumeTurn(d)) {
        state.limitReached = true;
        state.pending.push({ agentId, fromAgentId: fromAgentId ?? 'user' });
        return;
      }
      const turnIndex = d.usedTurns;
      const task = this.runTurn({
        groupId: group.id,
        agentId,
        mode: 'auto_discuss',
        discussion: d,
        turn: { index: turnIndex, max: d.maxTurns },
        stopToken,
        triggeredBy: fromAgentId
      }).then((msg) => {
        if (!msg) {
          // never executed (offline / cancelled while queued): give the turn back
          this.guard.refundTurn(d);
          return;
        }
        if (msg.status !== 'done') return;
        this.guard.recordSpeaker(d, agentId);
        this.handleHandoffs(group.id, d, state, agentId, msg, spawn);
      });
      tasks.push(task);
    };

    for (const id of seeds) spawn(id, null);
    // Drain: children are pushed synchronously before their parent task resolves.
    for (let i = 0; i < tasks.length; i++) {
      await tasks[i];
    }
    state.running = false;

    if (state.limitReached && !d.stopped && this.guard.stopToken(group.id) === stopToken) {
      const names = dedupeHandoffs(state.pending)
        .map((h) => this.store.getAgent(h.agentId)?.name ?? h.agentId)
        .join('、');
      const notice = this.postNotice(
        group.id,
        `已达到自动讨论上限（${d.maxTurns} 轮），讨论已暂停${names ? `（待接话：${names}）` : ''}。可点击「继续讨论 2 轮」继续。`,
        {
          noticeKind: 'limit_reached',
          canContinueTurns: true,
          suggestedExtraTurns: 2,
          maxAutoTurns: d.maxTurns,
          discussionId: d.id
        },
        'warning'
      );
      state.noticeMessageId = notice.messageId;
    } else if (d.stopped || this.guard.stopToken(group.id) !== stopToken) {
      state.pending = [];
    }
  }

  private handleHandoffs(
    groupId: string,
    d: Discussion,
    state: DiscussionState,
    fromAgentId: string,
    msg: MessageRecord,
    spawn: (agentId: string, from: string | null) => void
  ): void {
    const roster = this.buildRoster(groupId);
    const parsed = parseMentions(msg.content, this.toCandidates(roster));
    let targets = parsed.all ? roster.map((r) => r.agent.id) : parsed.agentIds;
    if (parsed.all) targets = targets.filter((id) => id !== fromAgentId);
    if (targets.length === 0) return;

    const decision = this.guard.filterHandoffTargets(d, fromAgentId, targets);
    const pingPong = decision.blocked.filter((b) => b.reason === 'ping_pong');
    if (pingPong.length && !state.pingPongNotified) {
      state.pingPongNotified = true;
      const a = this.store.getAgent(fromAgentId)?.name ?? fromAgentId;
      const b = this.store.getAgent(pingPong[0].agentId)?.name ?? pingPong[0].agentId;
      this.postNotice(
        groupId,
        `检测到 ${a} ↔ ${b} 连续来回接话，已暂停自动接力以促进收敛。如需继续请直接 @ 对方。`,
        { noticeKind: 'warning', hiddenFromAgents: true }
      );
    }
    for (const id of decision.allowed) {
      const entry = roster.find((r) => r.agent.id === id);
      if (!entry) continue;
      if (!entry.online) {
        this.postNotice(
          groupId,
          `${entry.agent.name} 当前不在线（${entry.offlineReason || 'CLI 未就绪'}），无法接话。`,
          { noticeKind: 'offline_agent', agentId: id }
        );
        continue;
      }
      spawn(id, fromAgentId);
    }
  }

  /* ============================ agent turn ============================ */

  /**
   * Run one agent turn, serialized per (group, agent). Resolves to the final message record, or
   * null if the turn never started (offline, missing, or cancelled while queued).
   */
  private async runTurn(req: TurnRequest): Promise<MessageRecord | null> {
    try {
      return await this.guard.runExclusive(req.groupId, req.agentId, () => this.executeTurn(req));
    } catch (err) {
      if (isAbortError(err)) return null;
      this.postNotice(req.groupId, `发言调度失败：${errorMessage(err)}`, { noticeKind: 'warning' }, 'error');
      return null;
    }
  }

  private async executeTurn(req: TurnRequest): Promise<MessageRecord | null> {
    const { groupId, agentId } = req;
    if (this.guard.stopToken(groupId) !== req.stopToken) return null;
    if (req.discussion?.stopped) return null;

    const group = this.store.getGroup(groupId);
    const member = this.store.getGroupMember(groupId, agentId);
    const agent = this.store.getAgent(agentId);
    if (!group || !member || !agent) return null;

    const avail = this.availability(agent.providerId);
    const adapter = this.getAdapter(agent.providerId);
    if (!avail.available || !avail.runtime || !adapter) {
      this.postNotice(
        groupId,
        `${agent.name} 当前不在线（${avail.reason || (adapter ? 'CLI 未就绪' : '缺少适配器')}），已跳过本次发言。`,
        { noticeKind: 'offline_agent', agentId }
      );
      return null;
    }

    // ---- build incremental context (synchronous up to placeholder creation) ----
    const roster = this.buildRoster(groupId);
    const delta = this.store.listMessages(groupId, { sinceSeq: member.lastReadSeq, limit: 1000 });
    const sandbox = this.guard.resolveSandbox({ allowWrite: member.allowWrite, workspacePath: group.workspacePath });
    if (sandbox.reason) {
      this.emit({ type: 'system.notice', groupId, level: 'warning', text: `${agent.name}：${sandbox.reason}` });
    }
    const allowGroupDm =
      group.kind === 'group' && (this.store.getSettings?.()?.allowAgentGroupDm ?? true);
    const nativePassthrough =
      group.kind === 'direct' &&
      agent.providerId === 'dsh' &&
      (this.store.getSettings?.()?.dshNativePassthrough ?? true);
    const ctx = buildAgentContext({
      group,
      agent,
      member,
      roster,
      messages: delta,
      mode: req.mode,
      sandbox: sandbox.sandbox,
      resolveMessage: (id) => this.store.getMessage(id),
      isMessageActive: (id) => this.isMessageActive(id),
      turn: req.turn ?? null,
      sequence: req.sequence ?? null,
      pipeline: req.pipeline ?? null,
      excludeMessageIds: req.pipeline?.upstream?.messageId ? [req.pipeline.upstream.messageId] : [],
      allowAgentGroupDm: allowGroupDm,
      nativePassthrough
    });

    let sessionId = member.externalSessionId;
    if (ctx.resetSession && sessionId) {
      sessionId = null;
      this.store.updateGroupMember(groupId, agentId, { externalSessionId: null });
    }

    const baseMeta: MessageMetadata = {
      providerId: agent.providerId,
      modelUsed: agent.model ?? null,
      sandboxMode: sandbox.sandbox,
      ...(req.turn ? { autoTurnIndex: req.turn.index, maxAutoTurns: req.turn.max } : {}),
      ...(req.pipeline ? { pipelineStage: req.pipeline.stageIndex, pipelineTotal: req.pipeline.totalStages } : {}),
      ...(req.sequence ? { roundPosition: req.sequence.position, roundTotal: req.sequence.total } : {}),
      ...(req.triggeredBy ? { triggeredBy: req.triggeredBy } : {})
    };
    const placeholder = this.store.appendMessage({
      groupId,
      senderType: 'agent',
      senderId: agentId,
      content: '',
      status: 'streaming',
      metadata: baseMeta
    });
    const run = this.guard.registerRun({
      groupId,
      agentId,
      messageId: placeholder.messageId,
      discussionId: req.discussion?.id
    });
    this.emit({ type: 'message.created', groupId, message: placeholder });
    this.setTyping(groupId, agentId, +1, req.turn ?? null);

    // ---- streaming accumulation ----
    const startedAt = this.now();
    let text = '';
    let emittedText = '';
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
      const displayText = allowGroupDm ? sanitizeStreamingDmText(text) : text;
      this.store.updateMessage(placeholder.messageId, {
        content: displayText,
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
          if (!allowGroupDm) {
            this.emit({
              type: 'message.stream',
              groupId,
              messageId: placeholder.messageId,
              deltaKind: 'text',
              text: ev.text,
              replace: ev.replace
            });
          } else {
            const sanitized = sanitizeStreamingDmText(text);
            if (!ev.replace && sanitized === emittedText + ev.text) {
              this.emit({
                type: 'message.stream',
                groupId,
                messageId: placeholder.messageId,
                deltaKind: 'text',
                text: ev.text,
                replace: ev.replace
              });
            } else if (sanitized !== emittedText || ev.replace) {
              this.emit({
                type: 'message.stream',
                groupId,
                messageId: placeholder.messageId,
                deltaKind: 'text',
                text: sanitized,
                replace: true
              });
            }
            emittedText = sanitized;
          }
          scheduleFlush();
          break;
        case 'thinking':
          thinking = ev.replace ? ev.text : thinking + ev.text;
          this.emit({ type: 'message.stream', groupId, messageId: placeholder.messageId, deltaKind: 'thinking', text: ev.text, replace: ev.replace });
          scheduleFlush();
          break;
        case 'tool_call': {
          const idx = tools.findIndex((t) => t.id === ev.tool.id);
          if (idx === -1) tools.push(ev.tool);
          else tools[idx] = { ...tools[idx], ...ev.tool };
          this.emit({ type: 'message.stream', groupId, messageId: placeholder.messageId, deltaKind: 'tool', tool: ev.tool });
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
      groupId,
      agentId,
      providerId: agent.providerId
    });
    const providerRecord = this.store.getCliProvider(agent.providerId);
    const recentAttachments = delta
      .filter((m) => m.senderType === 'user' && Array.isArray(m.metadata?.attachments))
      .flatMap((m) => m.metadata?.attachments ?? []);
    let result: AdapterRunResult | null = null;
    let thrown: unknown = null;
    try {
      result = await adapter.run(
        {
          prompt: ctx.prompt,
          runtime: avail.runtime,
          workspacePath: sandbox.workspacePath,
          sandboxMode: sandbox.sandbox,
          sessionId,
          model: agent.model,
          reasoningEffort: agent.reasoningEffort,
          cliVersion: providerRecord?.version ?? null,
          attachments: recentAttachments.length > 0 ? recentAttachments : undefined,
          extraEnv,
          signal: run.controller.signal,
          timeoutMs: this.timeoutMs()
        },
        onEvent
      );
    } catch (err) {
      thrown = err;
    }
    finalized = true;
    if (flushTimer) clearTimeout(flushTimer);

    // ---- finalize ----
    const aborted = run.controller.signal.aborted || !!result?.aborted || (thrown != null && isAbortError(thrown));
    const finalText = (
      (result?.text && result.text.trim()) ||
      doneFinalText.trim() ||
      text.trim()
    ).trim();
    const exitCode = result ? result.exitCode : errorExit ?? (aborted ? null : 1);
    const ok = !aborted && !thrown && result != null && result.exitCode === 0 && !(errorEventMsg && !finalText);
    const status: MessageRecord['status'] = aborted ? 'aborted' : ok ? 'done' : 'error';
    const failure = thrown ? errorMessage(thrown) : errorEventMsg ?? (result && result.exitCode !== 0 ? `进程退出码 ${result.exitCode}` : null);

    let content = finalText;
    const sentDmMessageIds: string[] = [];
    if (status === 'done' && allowGroupDm) {
      const dmParsed = parseAgentDms(content);
      if (dmParsed.dms.length > 0) {
        content = dmParsed.publicContent || '（已通过私信单独回复）';
        for (const dm of dmParsed.dms) {
          try {
            const delivered = this.onAgentDm?.({
              sourceGroupId: group.id,
              sourceGroupName: group.name,
              sourceMessageId: placeholder.messageId,
              agentId: agent.id,
              providerId: agent.providerId,
              content: dm.content,
              title: dm.title ?? undefined,
              priority: dm.priority
            });
            if (delivered?.messageId) {
              sentDmMessageIds.push(delivered.messageId);
            }
          } catch {
            // ignore DM hook failure so group message still finalizes
          }
        }
      }
    } else if (status !== 'done' && allowGroupDm && content) {
      content = sanitizeStreamingDmText(content);
    }

    if (status === 'error' && !content) content = `⚠️ ${agent.name} 运行失败：${failure ?? '未知错误'}`;
    if (status === 'aborted' && !content) content = '（已中止）';

    const newSession = result?.sessionId ?? streamSession ?? null;
    const latencyMs = result?.latencyMs ?? this.now() - startedAt;
    const finalMentions =
      status === 'done' && group.kind === 'group'
        ? parseMentions(content, this.toCandidates(roster)).agentIds.filter((id) => id !== agentId)
        : [];

    const finalTools = result?.toolEvents?.length ? result.toolEvents : tools;
    const referencedFiles = extractReferencedFiles({
      text: content,
      toolEvents: finalTools,
      workspacePath: group.workspacePath
    });

    const updated =
      this.store.updateMessage(placeholder.messageId, {
        content,
        thinkingText: result?.thinkingText || thinking,
        toolEvents: finalTools,
        status,
        latencyMs,
        exitCode: exitCode ?? null,
        rawStderr: (result?.rawStderr || stderr || (status === 'error' ? failure : '') || null) as string | null,
        mentions: finalMentions,
        metadata: {
          ...baseMeta,
          sessionId: newSession ?? sessionId ?? null,
          commandSummary: result?.commandSummary ?? null,
          ...(referencedFiles.length > 0 ? { referencedFiles } : {}),
          ...(sentDmMessageIds.length > 0
            ? {
                sentDmCount: sentDmMessageIds.length,
                sentDmMessageIds
              }
            : {})
        }
      }) ?? placeholder;

    // Session + cursor bookkeeping (guard against overwriting a mid-flight session reset).
    const dividerInsertedMidFlight = this.store
      .listMessages(groupId, { sinceSeq: placeholder.seq, limit: 100 })
      .some(isContextDivider);
    const effectiveSession = newSession ?? sessionId ?? null;
    const memberPatch: { externalSessionId?: string | null; lastReadSeq?: number } = {};
    if (!dividerInsertedMidFlight && status !== 'aborted' && newSession && newSession !== member.externalSessionId) {
      memberPatch.externalSessionId = newSession;
    }
    if (status === 'done' && !dividerInsertedMidFlight) {
      const targetSeq = !ctx.blockedByStreaming && effectiveSession ? placeholder.seq : ctx.uptoSeq;
      memberPatch.lastReadSeq = Math.max(member.lastReadSeq, targetSeq);
    }
    if (Object.keys(memberPatch).length) this.store.updateGroupMember(groupId, agentId, memberPatch);

    this.guard.finishRun(run.runId);
    this.setTyping(groupId, agentId, -1, req.turn ?? null);
    this.emit({ type: 'message.updated', groupId, message: updated });
    if (status !== 'aborted') {
      try {
        this.onTurnFinished?.(agent.providerId);
      } catch {
        // ignore post-turn callback errors
      }
    }
    return updated;
  }

  /* ============================ helpers ============================ */

  private emit(event: AppStreamEvent): void {
    try {
      this.emitEvent(event);
    } catch {
      /* never let a renderer push failure break orchestration */
    }
  }

  private timeoutMs(): number {
    if (this.fixedTimeoutMs && this.fixedTimeoutMs > 0) return this.fixedTimeoutMs;
    const sec = this.store.getSettings?.().defaultTimeoutSec;
    return Math.max(5, Number(sec) || 120) * 1000;
  }

  private availability(providerId: CliProviderId): ProviderAvailability {
    if (this.availabilityOverride) return this.availabilityOverride(providerId);
    const p = this.store.getCliProvider(providerId);
    const label = PROVIDER_LABEL[providerId] ?? providerId;
    if (!p) return { available: false, reason: `${label} CLI 未注册`, runtime: null };
    if (!p.enabled || p.status === 'disabled') return { available: false, reason: `${label} CLI 已停用`, runtime: null };
    if (p.status === 'checking') return { available: false, reason: `${label} CLI 检测中`, runtime: null };
    if (p.status === 'not_found') return { available: false, reason: `未找到 ${label} CLI`, runtime: null };
    if (p.status === 'needs_auth') return { available: false, reason: `${label} CLI 需要登录`, runtime: null };
    if (!p.resolvedRuntime) return { available: false, reason: `${label} CLI 路径未解析`, runtime: null };
    return { available: true, runtime: p.resolvedRuntime };
  }

  private buildRoster(groupId: string): RosterEntry[] {
    const out: RosterEntry[] = [];
    for (const m of this.store.getGroupMembers(groupId)) {
      const agent = this.store.getAgent(m.agentId);
      if (!agent) continue;
      const avail = this.availability(agent.providerId);
      const hasAdapter = !!this.getAdapter(agent.providerId);
      out.push({
        agent,
        online: avail.available && !!avail.runtime && hasAdapter,
        offlineReason: !avail.available ? avail.reason ?? null : hasAdapter ? null : '缺少适配器'
      });
    }
    return out;
  }

  private toCandidates(roster: RosterEntry[]): MentionCandidate[] {
    return roster.map((r) => ({ id: r.agent.id, name: r.agent.name, providerId: r.agent.providerId }));
  }

  private isOnline(roster: RosterEntry[], agentId: string): boolean {
    return roster.some((r) => r.agent.id === agentId && r.online);
  }

  private isMessageActive(messageId: string): boolean {
    return this.guard.listActiveRuns().some((r) => r.messageId === messageId);
  }

  private getDiscussionState(id: string): DiscussionState {
    let s = this.discussionState.get(id);
    if (!s) {
      // keep the map small: discussions are replaced per group by the guard
      if (this.discussionState.size > 200) {
        const first = this.discussionState.keys().next().value;
        if (first) this.discussionState.delete(first);
      }
      s = { pending: [], limitReached: false, noticeMessageId: null, pingPongNotified: false, running: false };
      this.discussionState.set(id, s);
    }
    return s;
  }

  private setTyping(groupId: string, agentId: string, delta: number, turn: { index: number; max: number } | null): void {
    let g = this.typing.get(groupId);
    if (!g) {
      g = new Map();
      this.typing.set(groupId, g);
    }
    const n = Math.max(0, (g.get(agentId) ?? 0) + delta);
    if (n === 0) g.delete(agentId);
    else g.set(agentId, n);
    if (g.size === 0) this.typing.delete(groupId);
    const activeAgentIds = this.getActiveAgentIds(groupId);
    this.emit({
      type: 'group.typing',
      groupId,
      activeAgentIds,
      turnInfo: activeAgentIds.length > 0 && turn ? { currentTurn: turn.index, maxAutoTurns: turn.max } : null
    });
  }

  private postNotice(
    groupId: string,
    text: string,
    metadata: MessageMetadata,
    level: 'info' | 'warning' | 'error' = 'info'
  ): MessageRecord {
    const msg = this.store.appendMessage({
      groupId,
      senderType: 'system',
      senderId: 'system',
      content: text,
      status: 'done',
      metadata
    });
    this.emit({ type: 'message.created', groupId, message: msg });
    if (level !== 'info') this.emit({ type: 'system.notice', groupId, level, text });
    return msg;
  }
}

function dedupeHandoffs(list: PendingHandoff[]): PendingHandoff[] {
  const seen = new Set<string>();
  const out: PendingHandoff[] = [];
  for (const h of list) {
    if (seen.has(h.agentId)) continue;
    seen.add(h.agentId);
    out.push(h);
  }
  return out;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
