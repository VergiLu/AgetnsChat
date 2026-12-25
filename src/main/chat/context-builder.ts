/**
 * Context builder — produces the incremental "Delta Group Digest" prompt for one agent.
 *
 * Cursor semantics (group_members.last_read_seq):
 *  - Only messages with seq > last_read_seq are included.
 *  - The returned `uptoSeq` is the highest seq the agent has *actually seen*. It never jumps over
 *    a still-streaming message from another member (so the agent will see the finished reply next
 *    time), which keeps parallel replies consistent.
 *  - The orchestrator persists `uptoSeq` into last_read_seq after a successful reply. The agent's
 *    own reply (seq > uptoSeq) is skipped next time because it already lives in its CLI session.
 *
 * Context divider / reset session:
 *  - A system message with `metadata.isContextDivider === true` (or noticeKind 'divider') inside the
 *    delta means "start fresh": only messages after the LAST divider are included and
 *    `resetSession = true` is returned so the caller clears external_session_id.
 */
import type {
  AgentRecord,
  ChatMode,
  GroupMemberRecord,
  GroupRecord,
  MessageRecord,
  SandboxMode
} from '../../shared/types';

export interface RosterEntry {
  agent: AgentRecord;
  online: boolean;
  /** Optional reason shown when offline. */
  offlineReason?: string | null;
}

export interface PipelineFraming {
  /** 1-based stage index. */
  stageIndex: number;
  totalStages: number;
  /** All stages in order (agent names + personas) so each member knows the relay. */
  stages: Array<{ agentId: string; name: string; role?: string | null }>;
  /** Output from the immediate upstream stage (null for the first stage). */
  upstream?: { agentId: string; name: string; content: string; messageId?: string } | null;
}

export interface BuildContextInput {
  group: GroupRecord;
  agent: AgentRecord;
  member: GroupMemberRecord;
  roster: RosterEntry[];
  /** Messages with seq > member.lastReadSeq, ascending by seq (extra older ones are ignored). */
  messages: MessageRecord[];
  mode: ChatMode;
  sandbox: SandboxMode;
  /** Lookup for reply-quote targets that are not in the delta. */
  resolveMessage?: (messageId: string) => MessageRecord | null | undefined;
  /** Returns true when a streaming message is still actively being generated. Default: always true. */
  isMessageActive?: (messageId: string) => boolean;
  /** Auto-discuss turn info. */
  turn?: { index: number; max: number } | null;
  /** Round-robin position (1-based). */
  sequence?: { position: number; total: number } | null;
  pipeline?: PipelineFraming | null;
  /** Messages to exclude from the transcript (e.g. already passed as pipeline upstream). */
  excludeMessageIds?: string[];
  /** Whether to instruct the agent about `<dm-user>` private messaging in group chats. Default true. */
  allowAgentGroupDm?: boolean;
  /**
   * When true in a 1-on-1 direct conversation (e.g. DSH Harness Native mode), pass the user's
   * raw message directly to the CLI without AgentsChat wrapper headers/boilerplate.
   */
  nativePassthrough?: boolean;
  options?: {
    /** Max messages to include in the transcript (newest kept). Default 40. */
    maxMessages?: number;
    /** Per-message character cap. Default 6000. */
    maxCharsPerMessage?: number;
    /** Clock for the "轮到你发言" line. */
    now?: () => Date;
  };
}

export interface BuiltContext {
  prompt: string;
  /** Highest message seq covered by this context; persist into last_read_seq after success. */
  uptoSeq: number;
  /** True when a context divider was found (caller must clear external_session_id). */
  resetSession: boolean;
  /** True when this is the first message of a CLI session (no session id or reset). */
  freshSession: boolean;
  /** Number of transcript lines included. */
  includedCount: number;
  /** True if older messages were dropped due to maxMessages. */
  truncated: boolean;
  /** True if scanning stopped early before a still-streaming message from another member. */
  blockedByStreaming: boolean;
}

export const USER_DISPLAY_NAME = '用户';
export const SYSTEM_DISPLAY_NAME = '系统';

const MODE_LABEL: Record<ChatMode, string> = {
  mention: '@点名',
  auto_discuss: '自由互聊',
  round_robin: '圆桌轮流',
  pipeline: '流水线接力'
};

/** Notice kinds that are pure UI/orchestration chatter and never shown to agents. */
const HIDDEN_NOTICE_KINDS = new Set(['limit_reached', 'offline_agent', 'cli_status']);

export function isContextDivider(m: MessageRecord): boolean {
  return (
    m.senderType === 'system' &&
    (m.metadata?.isContextDivider === true || m.metadata?.noticeKind === 'divider')
  );
}

function isHiddenFromAgents(m: MessageRecord): boolean {
  if (m.senderType !== 'system') return false;
  if (m.metadata?.hiddenFromAgents === true) return true;
  const kind = m.metadata?.noticeKind;
  return typeof kind === 'string' && HIDDEN_NOTICE_KINDS.has(kind);
}

export function formatClock(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…（已截断，原文 ${text.length} 字）`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function senderName(m: Pick<MessageRecord, 'senderType' | 'senderId'>, roster: RosterEntry[]): string {
  if (m.senderType === 'user') return USER_DISPLAY_NAME;
  if (m.senderType === 'system') return SYSTEM_DISPLAY_NAME;
  return roster.find((r) => r.agent.id === m.senderId)?.agent.name ?? m.senderId;
}

/** Example mention handles for the protocol text (other online members). */
function mentionExamples(roster: RosterEntry[], selfId: string): string {
  const names = roster.filter((r) => r.online && r.agent.id !== selfId).map((r) => `@${r.agent.name}`);
  return names.length ? names.slice(0, 3).join(' 或 ') : '@成员名称';
}

function protocolText(input: BuildContextInput): string {
  const { mode, agent, roster } = input;
  const examples = mentionExamples(roster, agent.id);
  switch (mode) {
    case 'auto_discuss': {
      const t = input.turn;
      const turnText = t ? `（本轮自动讨论第 ${t.index}/${t.max} 次发言）` : '';
      return [
        `请基于以上群聊最新进展发表你的观点${turnText}。`,
        `若希望某位群成员继续接话，请在回复中 @对方名称（如 ${examples}），并说明希望对方做什么；`,
        '若讨论已充分、结论明确，请直接给出结论，不要再 @ 任何人。不要 @ 你自己，避免与同一成员反复来回。'
      ].join('');
    }
    case 'round_robin': {
      const s = input.sequence;
      const pos = s ? `你是本轮圆桌第 ${s.position}/${s.total} 位发言者。` : '';
      return `${pos}请认真阅读前序成员的发言，给出你的独立补充、质疑或总结，避免重复他人已说过的内容。本模式下按顺序轮流发言，无需 @ 他人。`;
    }
    case 'pipeline': {
      const p = input.pipeline;
      const stage = p ? `你负责流水线第 ${p.stageIndex}/${p.totalStages} 棒。` : '';
      const isLast = p ? p.stageIndex >= p.totalStages : false;
      return `${stage}请严格按照你的阶段角色完成本棒产出${
        isLast ? '，作为最后一棒请给出可直接交付的最终结果' : '，产出将自动交给下一棒'
      }。本模式下无需 @ 他人。`;
    }
    case 'mention':
    default:
      return '请直接回应群聊中与你相关的最新内容，回答精炼、切中要点。（本模式下你回复中的 @ 只做展示，不会自动唤醒其他成员。）';
  }
}

function renderPipelineBlock(p: PipelineFraming, selfId: string): string {
  const lines: string[] = [];
  const relay = p.stages
    .map((s, i) => `${i + 1}. ${s.name}${s.agentId === selfId ? '（你）' : ''}${s.role ? `：${oneLine(s.role, 60)}` : ''}`)
    .join('\n');
  lines.push(`[流水线分工]\n${relay}`);
  if (p.upstream && p.upstream.content.trim()) {
    lines.push(`[上游产出 · 第 ${p.stageIndex - 1} 棒 ${p.upstream.name}]\n${p.upstream.content.trim()}`);
  } else if (p.stageIndex > 1) {
    lines.push('[上游产出]: （上游未产生有效输出，请基于原始议题独立完成本棒）');
  }
  return lines.join('\n');
}

/**
 * Build the incremental prompt for one agent.
 */
export function buildAgentContext(input: BuildContextInput): BuiltContext {
  const { group, agent, member, roster } = input;
  const maxMessages = Math.max(1, input.options?.maxMessages ?? 40);
  const maxChars = Math.max(200, input.options?.maxCharsPerMessage ?? 6000);
  const now = input.options?.now ?? (() => new Date());
  const isActive = input.isMessageActive ?? (() => true);
  const exclude = new Set(input.excludeMessageIds ?? []);

  const delta = input.messages
    .filter((m) => m.seq > member.lastReadSeq)
    .sort((a, b) => a.seq - b.seq);

  // 1) Locate the last context divider inside the delta.
  let resetSession = false;
  let startIdx = 0;
  for (let i = delta.length - 1; i >= 0; i--) {
    if (isContextDivider(delta[i])) {
      resetSession = true;
      startIdx = i + 1;
      break;
    }
  }
  const freshSession = resetSession || !member.externalSessionId;

  // 2) Scan forward, stopping before any still-streaming message from someone else.
  let uptoSeq = member.lastReadSeq;
  let blockedByStreaming = false;
  if (resetSession) uptoSeq = delta[startIdx - 1].seq;
  const visible: MessageRecord[] = [];
  for (let i = startIdx; i < delta.length; i++) {
    const m = delta[i];
    const isSelf = m.senderType === 'agent' && m.senderId === agent.id;
    if (m.status === 'streaming' && !isSelf && isActive(m.messageId)) {
      blockedByStreaming = true;
      break;
    }
    uptoSeq = m.seq;
    if (exclude.has(m.messageId)) continue;
    if (isHiddenFromAgents(m) || isContextDivider(m)) continue;
    if (isSelf && !freshSession) continue; // already in the agent's CLI session
    if (isSelf && m.status === 'streaming') continue;
    if (!m.content.trim() && !(m.metadata?.attachments?.length)) continue;
    visible.push(m);
  }

  const truncated = visible.length > maxMessages;
  const shown = truncated ? visible.slice(-maxMessages) : visible;
  const byId = new Map(delta.map((m) => [m.messageId, m] as const));

  // 3) Native passthrough mode for 1-on-1 direct conversations (e.g. DeepSeek Harness parity):
  //    Deliver the user's exact input directly without AgentsChat wrapper boilerplate so slash
  //    commands, tools, and prompts behave identically to typing inside Harness.
  const isDirect = group.kind === 'direct';
  if (isDirect && input.nativePassthrough) {
    const rawBlocks: string[] = [];
    for (const m of shown) {
      if (m.senderType !== 'user') continue;
      let chunk = truncate(m.content.trim(), maxChars);
      if (m.replyToMessageId) {
        const q = byId.get(m.replyToMessageId) ?? input.resolveMessage?.(m.replyToMessageId) ?? null;
        if (q) {
          chunk = `> 引用 ${senderName(q, roster)}: ${oneLine(q.content, 120)}\n\n${chunk}`;
        }
      }
      const atts = m.metadata?.attachments;
      if (Array.isArray(atts) && atts.length) {
        const attLines = atts.map((a) => `[附件: ${a.name} (${a.path})]`).join('\n');
        chunk = chunk ? `${chunk}\n\n${attLines}` : attLines;
      }
      if (chunk.trim()) rawBlocks.push(chunk.trim());
    }
    return {
      prompt: rawBlocks.join('\n\n') || '',
      uptoSeq,
      resetSession,
      freshSession,
      includedCount: shown.length,
      truncated,
      blockedByStreaming
    };
  }

  // 3) Header.
  const lines: string[] = [];
  const ws = group.workspacePath?.trim() ? group.workspacePath.trim() : '未绑定';
  if (isDirect) {
    lines.push(`[1对1私聊任务: ${agent.name} | 工作区: ${ws}]`);
  } else {
    const memberNames = [USER_DISPLAY_NAME, ...roster.map((r) => `${r.agent.name}${r.online ? '' : '(离线)'}`)];
    lines.push(
      `[群聊: ${group.name} | 模式: ${MODE_LABEL[input.mode]} | 工作区: ${ws} | 当前成员: ${memberNames.join(', ')}]`
    );
  }
  lines.push(
    input.sandbox === 'workspace-write'
      ? `[权限]: 你被允许在工作区 ${ws} 内修改文件，请谨慎操作并在回复中说明改动。`
      : '[权限]: 只读模式，请勿修改任何文件，只做分析与建议。'
  );
  if (group.announcement?.trim()) {
    lines.push(`[群公告]: ${group.announcement.trim()}`);
  }
  if (freshSession) {
    const persona = agent.systemPersona?.trim();
    if (isDirect) {
      lines.push(`[你的身份]: 你是「${agent.name}」。${persona ? persona : ''}`);
      lines.push(
        '[私聊协议]: 当前是与用户的一对一私聊任务会话，请直接完成用户交付的任务或回答问题，无需 @ 任何人。'
      );
    } else {
      lines.push(`[你的身份]: 你是群成员「${agent.name}」。${persona ? persona : ''}`);
      const groupDmHint =
        input.allowAgentGroupDm !== false
          ? '仅当有不适合在群聊公开、需要单独向用户汇报或确认的重要事项时，可使用 <dm-user title="简短标题">私信内容</dm-user> 单独私信用户（正文将仅投递到私聊）。'
          : '';
      lines.push(
        '[群聊协议]: 你正在一个多 Agent 微信群中与用户和其他 AI 成员协作。下方是群聊记录片段，' +
          '格式为 [时间 发言者]: 内容。请只以你自己的身份发言，不要替其他成员说话。' +
          groupDmHint
      );
    }
  }
  if (!isDirect && input.mode === 'pipeline' && input.pipeline) {
    lines.push(renderPipelineBlock(input.pipeline, agent.id));
  }
  if (resetSession) {
    lines.push('[上下文已重置]: 用户插入了上下文分隔线，请忽略此前的话题，从以下新内容开始。');
  }
  if (truncated) {
    lines.push(`[提示]: 较早的 ${visible.length - shown.length} 条消息已省略。`);
  }

  // 4) Transcript.
  for (const m of shown) {
    const name = senderName(m, roster);
    const self = m.senderType === 'agent' && m.senderId === agent.id ? '(你)' : '';
    let quote = '';
    if (m.replyToMessageId) {
      const q = byId.get(m.replyToMessageId) ?? input.resolveMessage?.(m.replyToMessageId) ?? null;
      if (q) quote = `「引用 ${senderName(q, roster)}: ${oneLine(q.content, 80)}」 `;
    }
    let body = truncate(m.content.trim(), maxChars);
    const atts = m.metadata?.attachments;
    if (Array.isArray(atts) && atts.length) {
      body += `${body ? '\n' : ''}${atts.map((a) => `[附件: ${a.name} (${a.path})]`).join(' ')}`;
    }
    if (m.status === 'error') body += '（该成员本次回复出错，内容可能不完整）';
    if (m.status === 'aborted') body += '（该回复已被用户中止）';
    lines.push(`[${formatClock(m.createdAt)} ${name}${self}]: ${quote}${body}`);
  }
  if (shown.length === 0) {
    lines.push(
      isDirect ? '[私聊记录]: （自你上次回复以来没有新的消息）' : '[群聊记录]: （自你上次发言以来没有新的消息）'
    );
  }

  // 5) Turn line + protocol.
  if (isDirect) {
    lines.push(`[${formatClock(now())} 用户向你发送私聊任务]: 请直接回应并完成需求。`);
  } else {
    lines.push(`[${formatClock(now())} 轮到你发言 (${agent.name})]: ${protocolText(input)}`);
  }

  return {
    prompt: lines.join('\n'),
    uptoSeq,
    resetSession,
    freshSession,
    includedCount: shown.length,
    truncated,
    blockedByStreaming
  };
}
