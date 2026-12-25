import { describe, expect, it } from 'vitest';
import { buildAgentContext, type RosterEntry } from '../../src/main/chat/context-builder';
import type { AgentRecord, GroupMemberRecord, GroupRecord, MessageRecord } from '../../src/shared/types';

function makeAgent(id: string, name: string, providerId: 'agy' | 'codex' | 'dsh', persona = ''): AgentRecord {
  return {
    id,
    providerId,
    name,
    avatarKey: providerId,
    color: '#10A37F',
    model: null,
    reasoningEffort: null,
    systemPersona: persona,
    isBuiltin: true,
    createdAt: '2026-12-24T10:00:00.000Z'
  };
}

function makeGroup(overrides: Partial<GroupRecord> = {}): GroupRecord {
  return {
    id: 'group-1',
    name: '全员协作群',
    announcement: '正在评审认证模块，请精炼回答。',
    workspacePath: 'D:\\Agents\\AgentsChat',
    chatMode: 'auto_discuss',
    maxAutoTurns: 4,
    pinned: false,
    muted: false,
    unreadCount: 0,
    kind: 'group',
    directAgentId: null,
    createdAt: '2026-12-24T10:00:00.000Z',
    updatedAt: '2026-12-24T10:00:00.000Z',
    ...overrides
  };
}

function makeMember(overrides: Partial<GroupMemberRecord> = {}): GroupMemberRecord {
  return {
    groupId: 'group-1',
    agentId: 'agent-dsh',
    sortOrder: 2,
    allowWrite: false,
    externalSessionId: null,
    lastReadSeq: 0,
    joinedAt: '2026-12-24T10:00:00.000Z',
    ...overrides
  };
}

function makeMsg(seq: number, overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    seq,
    messageId: `msg-${seq}`,
    groupId: 'group-1',
    senderType: 'user',
    senderId: 'user',
    replyToMessageId: null,
    mentions: [],
    content: `消息 ${seq}`,
    thinkingText: '',
    toolEvents: [],
    status: 'done',
    latencyMs: null,
    exitCode: null,
    rawStderr: null,
    metadata: null,
    createdAt: '2026-12-24T13:40:00.000Z',
    ...overrides
  };
}

const AGY = makeAgent('agent-agy', 'AGY', 'agy', '擅长系统架构');
const CODEX = makeAgent('agent-codex', 'Codex', 'codex', '擅长边界审查');
const DSH = makeAgent('agent-dsh', 'DSH', 'dsh', '擅长逻辑复核');

const ROSTER: RosterEntry[] = [
  { agent: AGY, online: true },
  { agent: CODEX, online: true },
  { agent: DSH, online: true }
];

describe('buildAgentContext', () => {
  it('builds incremental transcript strictly from seq > lastReadSeq with header, announcement, persona, and quotes', () => {
    const olderUnquotedMsg = makeMsg(1, { content: '完全不应出现的已读旧消息' });
    const olderQuotedMsg = makeMsg(2, { content: '很久之前的被引用消息' });
    const messages: MessageRecord[] = [
      olderUnquotedMsg,
      olderQuotedMsg,
      makeMsg(3, { senderType: 'user', senderId: 'user', content: '@所有人 看看竞态问题' }),
      makeMsg(4, {
        senderType: 'agent',
        senderId: 'agent-codex',
        replyToMessageId: 'msg-2',
        content: '我检查了 orchestrator，发现并发队列已加锁。'
      }),
      makeMsg(5, {
        senderType: 'system',
        senderId: 'system',
        content: '离线提示不应发给模型',
        metadata: { noticeKind: 'offline_agent' }
      })
    ];

    const ctx = buildAgentContext({
      group: makeGroup(),
      agent: DSH,
      member: makeMember({ lastReadSeq: 2, externalSessionId: null }),
      roster: ROSTER,
      messages,
      mode: 'auto_discuss',
      sandbox: 'read-only',
      turn: { index: 2, max: 4 },
      resolveMessage: (id) => (id === 'msg-2' ? olderQuotedMsg : null),
      options: { now: () => new Date('2026-12-24T13:41:00.000Z') }
    });

    expect(ctx.uptoSeq).toBe(5);
    expect(ctx.resetSession).toBe(false);
    expect(ctx.freshSession).toBe(true);
    expect(ctx.blockedByStreaming).toBe(false);
    expect(ctx.includedCount).toBe(2);

    expect(ctx.prompt).toContain('[群聊: 全员协作群 | 模式: 自由互聊 | 工作区: D:\\Agents\\AgentsChat');
    expect(ctx.prompt).toContain('[群公告]: 正在评审认证模块，请精炼回答。');
    expect(ctx.prompt).toContain('只读模式');
    expect(ctx.prompt).toContain('[你的身份]: 你是群成员「DSH」。擅长逻辑复核');
    expect(ctx.prompt).not.toContain('完全不应出现的已读旧消息');
    expect(ctx.prompt).toContain('「引用 用户: 很久之前的被引用消息」');
    expect(ctx.prompt).toContain('@所有人 看看竞态问题');
    expect(ctx.prompt).toContain('我检查了 orchestrator，发现并发队列已加锁。');
    expect(ctx.prompt).not.toContain('离线提示不应发给模型');
    expect(ctx.prompt).toContain('第 2/4 次发言');
  });

  it('omits persona boilerplate and agent own messages on resumed session', () => {
    const messages: MessageRecord[] = [
      makeMsg(5, { senderType: 'agent', senderId: 'agent-dsh', content: '我上一轮的回答' }),
      makeMsg(6, { senderType: 'user', senderId: 'user', content: '继续追问细节' })
    ];

    const ctx = buildAgentContext({
      group: makeGroup(),
      agent: DSH,
      member: makeMember({ lastReadSeq: 4, externalSessionId: 'dsh-sess-1' }),
      roster: ROSTER,
      messages,
      mode: 'mention',
      sandbox: 'workspace-write'
    });

    expect(ctx.freshSession).toBe(false);
    expect(ctx.prompt).toContain('允许在工作区');
    expect(ctx.prompt).not.toContain('[你的身份]:');
    expect(ctx.prompt).not.toContain('我上一轮的回答');
    expect(ctx.prompt).toContain('继续追问细节');
    expect(ctx.uptoSeq).toBe(6);
  });

  it('handles context divider by resetting session and keeping only post-divider messages', () => {
    const messages: MessageRecord[] = [
      makeMsg(10, { content: '旧话题内容' }),
      makeMsg(11, {
        senderType: 'system',
        senderId: 'system',
        content: '—— 新话题 ——',
        metadata: { isContextDivider: true, noticeKind: 'divider' }
      }),
      makeMsg(12, { content: '新话题第一条' })
    ];

    const ctx = buildAgentContext({
      group: makeGroup(),
      agent: DSH,
      member: makeMember({ lastReadSeq: 9, externalSessionId: 'old-sess-id' }),
      roster: ROSTER,
      messages,
      mode: 'mention',
      sandbox: 'read-only'
    });

    expect(ctx.resetSession).toBe(true);
    expect(ctx.freshSession).toBe(true);
    expect(ctx.uptoSeq).toBe(12);
    expect(ctx.prompt).toContain('[上下文已重置]');
    expect(ctx.prompt).toContain('[你的身份]:');
    expect(ctx.prompt).not.toContain('旧话题内容');
    expect(ctx.prompt).toContain('新话题第一条');
  });

  it('stops uptoSeq before an actively streaming message from another member', () => {
    const messages: MessageRecord[] = [
      makeMsg(1, { content: '用户提问' }),
      makeMsg(2, { senderType: 'agent', senderId: 'agent-codex', status: 'streaming', content: '正在输入...' }),
      makeMsg(3, { content: '紧随其后的消息' })
    ];

    const ctx = buildAgentContext({
      group: makeGroup(),
      agent: DSH,
      member: makeMember({ lastReadSeq: 0 }),
      roster: ROSTER,
      messages,
      mode: 'mention',
      sandbox: 'read-only',
      isMessageActive: (id) => id === 'msg-2'
    });

    expect(ctx.blockedByStreaming).toBe(true);
    expect(ctx.uptoSeq).toBe(1);
    expect(ctx.prompt).toContain('用户提问');
    expect(ctx.prompt).not.toContain('正在输入');
  });

  it('includes pipeline stages and upstream output in pipeline mode', () => {
    const ctx = buildAgentContext({
      group: makeGroup({ chatMode: 'pipeline' }),
      agent: CODEX,
      member: makeMember({ agentId: 'agent-codex', lastReadSeq: 0 }),
      roster: ROSTER,
      messages: [makeMsg(1, { content: '重构登录逻辑' }), makeMsg(2, { senderType: 'agent', senderId: 'agent-agy', content: 'AGY 架构草案' })],
      mode: 'pipeline',
      sandbox: 'read-only',
      excludeMessageIds: ['msg-2'],
      pipeline: {
        stageIndex: 2,
        totalStages: 3,
        stages: [
          { agentId: 'agent-agy', name: 'AGY', role: '起草架构' },
          { agentId: 'agent-codex', name: 'Codex', role: '代码挑刺' },
          { agentId: 'agent-dsh', name: 'DSH', role: '终审拍板' }
        ],
        upstream: { agentId: 'agent-agy', name: 'AGY', content: 'AGY 架构草案', messageId: 'msg-2' }
      }
    });

    expect(ctx.prompt).toContain('[流水线分工]');
    expect(ctx.prompt).toContain('2. Codex（你）：代码挑刺');
    expect(ctx.prompt).toContain('[上游产出 · 第 1 棒 AGY]\nAGY 架构草案');
    expect(ctx.prompt).toContain('第 2/3 棒');
  });
});
