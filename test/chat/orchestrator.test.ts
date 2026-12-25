import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatGuard, ChatOrchestrator, GuardAbortError } from '../../src/main/chat';
import { AppStore, DEFAULT_GROUP_ID } from '../../src/main/db/store';
import type {
  AdapterRunOptions,
  AdapterRunResult,
  AdapterStreamEvent,
  AppStreamEvent,
  CliAdapter,
  CliProviderId,
  ResolvedRuntimeInfo
} from '../../src/shared/types';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function makeRuntime(id: CliProviderId): ResolvedRuntimeInfo {
  return {
    executablePath: `/mock/bin/${id}`,
    source: 'path'
  };
}

interface RecordedCall {
  providerId: CliProviderId;
  prompt: string;
  sessionId: string | null;
  sandboxMode: AdapterRunOptions['sandboxMode'];
  workspacePath: string | null;
  startedAt: number;
  endedAt?: number;
}

type MockHandler = (
  options: AdapterRunOptions,
  onEvent: (ev: AdapterStreamEvent) => void,
  callIndex: number
) => Promise<Partial<AdapterRunResult> | string>;

function createTestHarness(handlers: Partial<Record<CliProviderId, MockHandler>>, options?: { guard?: ChatGuard }) {
  const store = new AppStore(join(tmpdir(), 'agentschat-test-mem'), { memoryOnly: true });
  const events: AppStreamEvent[] = [];
  const calls: RecordedCall[] = [];
  const callCounts: Record<CliProviderId, number> = { agy: 0, codex: 0, dsh: 0 };

  // Mark all three providers ready by default.
  for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
    store.upsertCliProvider(id, {
      status: 'ready',
      enabled: true,
      detectedPath: `/mock/bin/${id}`,
      discoverySource: 'path',
      resolvedRuntime: makeRuntime(id),
      version: '1.0.0'
    });
  }

  const adapters = new Map<CliProviderId, CliAdapter>();
  for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
    adapters.set(id, {
      providerId: id,
      async run(opts, onEvent): Promise<AdapterRunResult> {
        const idx = callCounts[id]++;
        const rec: RecordedCall = {
          providerId: id,
          prompt: opts.prompt,
          sessionId: opts.sessionId ?? null,
          sandboxMode: opts.sandboxMode,
          workspacePath: opts.workspacePath ?? null,
          startedAt: Date.now()
        };
        calls.push(rec);

        const handler = handlers[id];
        const raw = handler ? await handler(opts, onEvent, idx) : `reply from ${id}#${idx}`;
        rec.endedAt = Date.now();
        if (typeof raw === 'string') {
          onEvent({ type: 'text_delta', text: raw });
          const sid = opts.sessionId ?? `${id}-sess-${idx + 1}`;
          onEvent({ type: 'session_id', sessionId: sid });
          onEvent({ type: 'done', finalText: raw, sessionId: sid, exitCode: 0, latencyMs: 12 });
          return {
            text: raw,
            thinkingText: '',
            toolEvents: [],
            sessionId: sid,
            exitCode: 0,
            latencyMs: 12,
            rawStderr: '',
            commandSummary: `${id} --mock`
          };
        }
        return {
          text: raw.text ?? '',
          thinkingText: raw.thinkingText ?? '',
          toolEvents: raw.toolEvents ?? [],
          sessionId: raw.sessionId ?? opts.sessionId ?? `${id}-sess-${idx + 1}`,
          exitCode: raw.exitCode ?? 0,
          latencyMs: raw.latencyMs ?? 15,
          rawStderr: raw.rawStderr ?? '',
          commandSummary: raw.commandSummary ?? `${id} --mock`,
          aborted: raw.aborted
        };
      }
    });
  }

  const orchestrator = new ChatOrchestrator({
    store,
    getAdapter: (id) => adapters.get(id),
    emit: (ev) => events.push(ev),
    guard: options?.guard ?? new ChatGuard(),
    persistThrottleMs: 0
  });

  return { store, orchestrator, events, calls };
}

describe('ChatOrchestrator', () => {
  const storesToClose: AppStore[] = [];
  afterEach(() => {
    while (storesToClose.length) storesToClose.pop()?.close();
  });

  describe('mention mode', () => {
    it('invokes only the mentioned agent and does NOT auto-trigger mentions inside agent output', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        codex: async () => '我看完了，建议 @AGY 和 @DSH 也关注下。'
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'mention' });

      const { completion } = orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '@Codex 检查一下这个问题'
      });
      await completion;

      expect(calls.map((c) => c.providerId)).toEqual(['codex']);
    });

    it('invokes multiple mentioned agents or all online agents in parallel when no @ is given', async () => {
      let inFlight = 0;
      let peak = 0;
      const trackParallel: MockHandler = async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await delay(30);
        inFlight--;
        return 'ok';
      };

      const { store, orchestrator, calls } = createTestHarness({
        agy: trackParallel,
        codex: trackParallel,
        dsh: trackParallel
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'mention' });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '大家怎么看这个方案？'
      }).completion;

      expect(calls).toHaveLength(3);
      expect(peak).toBe(3);
    });
  });

  describe('auto_discuss mode', () => {
    it('chains AGY -> Codex -> DSH via @mentions, injects incremental context, ignores code-block @ and self-@', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        agy: async () => [
          '架构方案如下。不要触发自身 @AGY 。',
          '```ts',
          '// @DSH 在代码块里不应触发',
          '```',
          '请 @Codex 帮我查下边界条件。'
        ].join('\n'),
        codex: async () => '边界条件已核查，建议加锁。@DSH 复核下最终结论。',
        dsh: async () => '同意以上方案，结论已收敛。'
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'auto_discuss', maxAutoTurns: 4 });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '@AGY 先出方案，大家讨论'
      }).completion;

      expect(calls.map((c) => c.providerId)).toEqual(['agy', 'codex', 'dsh']);
      // Codex sees AGY's message
      expect(calls[1].prompt).toContain('架构方案如下');
      // DSH sees both AGY and Codex messages
      expect(calls[2].prompt).toContain('架构方案如下');
      expect(calls[2].prompt).toContain('边界条件已核查');
    });

    it('stops at maxAutoTurns with canContinueTurns notice and resumes via continueDiscussion', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        agy: async () => 'AGY 发言 -> @Codex 请接力',
        codex: async () => 'Codex 发言 -> @DSH 请接力',
        dsh: async () => 'DSH 发言 -> 讨论收敛完毕'
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'auto_discuss', maxAutoTurns: 2 });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '@AGY 开始讨论'
      }).completion;

      // Only 2 turns ran: AGY (1/2) -> Codex (2/2); DSH hit cap!
      expect(calls.map((c) => c.providerId)).toEqual(['agy', 'codex']);
      const msgsAfterCap = store.listMessages(DEFAULT_GROUP_ID);
      const capNotice = msgsAfterCap.find((m) => m.metadata?.canContinueTurns === true);
      expect(capNotice).toBeDefined();
      expect(capNotice?.metadata?.noticeKind).toBe('limit_reached');
      expect(capNotice?.content).toContain('DSH');

      // Continue with 2 extra turns -> DSH runs and converges
      const cont = orchestrator.continueDiscussion(DEFAULT_GROUP_ID, 2);
      expect(cont.ok).toBe(true);
      await cont.completion;

      expect(calls.map((c) => c.providerId)).toEqual(['agy', 'codex', 'dsh']);
      expect(calls[2].prompt).toContain('Codex 发言');
      // Old cap notice button disabled
      expect(store.getMessage(capNotice!.messageId)?.metadata?.canContinueTurns).toBe(false);
    });

    it('damps A <-> B ping-pong loops even when maxAutoTurns is high', async () => {
      const { store, orchestrator, calls } = createTestHarness(
        {
          agy: async (_opts, _onEvent, idx) => `AGY 第 ${idx + 1} 轮，@Codex 你怎么看？`,
          codex: async (_opts, _onEvent, idx) => `Codex 第 ${idx + 1} 轮，@AGY 你再看看？`
        },
        { guard: new ChatGuard({ pingPongThreshold: 4 }) }
      );
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'auto_discuss', maxAutoTurns: 10 });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '@AGY 和 Codex 辩论一下'
      }).completion;

      // AGY(1) -> Codex(2) -> AGY(3) -> Codex(4) -> 5th (AGY) damped!
      expect(calls.map((c) => c.providerId)).toEqual(['agy', 'codex', 'agy', 'codex']);
      const messages = store.listMessages(DEFAULT_GROUP_ID);
      expect(messages.some((m) => m.senderType === 'system' && m.content.includes('连续来回接话'))).toBe(true);
    });
  });

  describe('round_robin mode', () => {
    it('invokes online members strictly sequentially in sort_order with cumulative context', async () => {
      const order: string[] = [];
      const makeSeqHandler = (label: string): MockHandler => async () => {
        order.push(`start:${label}`);
        await delay(15);
        order.push(`end:${label}`);
        return `${label} 的独立观点`;
      };

      const { store, orchestrator, calls } = createTestHarness({
        agy: makeSeqHandler('AGY'),
        codex: makeSeqHandler('Codex'),
        dsh: makeSeqHandler('DSH')
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'round_robin' });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '圆桌评审一下存储层设计'
      }).completion;

      expect(order).toEqual(['start:AGY', 'end:AGY', 'start:Codex', 'end:Codex', 'start:DSH', 'end:DSH']);
      expect(calls[1].prompt).toContain('AGY 的独立观点');
      expect(calls[2].prompt).toContain('AGY 的独立观点');
      expect(calls[2].prompt).toContain('Codex 的独立观点');
    });
  });

  describe('pipeline mode', () => {
    it('invokes members sequentially with role framing and upstream relay output', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        agy: async () => '阶段1产出：接口定义 V1',
        codex: async () => '阶段2产出：实现补丁与边界修复',
        dsh: async () => '阶段3产出：最终审查通过'
      });
      storesToClose.push(store);
      store.updateGroup(DEFAULT_GROUP_ID, { chatMode: 'pipeline' });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '设计并审核一个速率限制器'
      }).completion;

      expect(calls.map((c) => c.providerId)).toEqual(['agy', 'codex', 'dsh']);
      expect(calls[0].prompt).toContain('[流水线分工]');
      expect(calls[0].prompt).toContain('第 1/3 棒');
      expect(calls[1].prompt).toContain('[上游产出 · 第 1 棒 AGY]\n阶段1产出：接口定义 V1');
      expect(calls[2].prompt).toContain('[上游产出 · 第 2 棒 Codex]\n阶段2产出：实现补丁与边界修复');
    });
  });

  describe('streaming lifecycle, incremental cursors, and context divider', () => {
    it('emits streaming lifecycle events, updates session + lastReadSeq, and sends only delta next turn', async () => {
      const { store, orchestrator, events, calls } = createTestHarness({
        codex: async (opts, onEvent, idx) => {
          onEvent({ type: 'thinking', text: '正在分析问题...' });
          onEvent({
            type: 'tool_call',
            tool: { id: 't1', name: 'read_file', status: 'running', summary: '读取 store.ts', startedAt: new Date().toISOString() }
          });
          onEvent({
            type: 'tool_call',
            tool: { id: 't1', name: 'read_file', status: 'done', summary: '已读取 store.ts', startedAt: new Date().toISOString() }
          });
          onEvent({ type: 'text_delta', text: `第${idx + 1}次` });
          onEvent({ type: 'text_delta', text: '流式回复' });
          const sid = opts.sessionId ?? 'codex-thread-42';
          onEvent({ type: 'session_id', sessionId: sid });
          return {
            text: `第${idx + 1}次流式回复`,
            thinkingText: '正在分析问题...',
            toolEvents: [{ id: 't1', name: 'read_file', status: 'done', summary: '已读取 store.ts', startedAt: new Date().toISOString() }],
            sessionId: sid,
            exitCode: 0,
            latencyMs: 88,
            commandSummary: 'codex exec --json'
          };
        }
      });
      storesToClose.push(store);

      // Turn 1
      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex 第一轮问题' }).completion;

      const streamEvents = events.filter((e) => e.type === 'message.stream');
      expect(streamEvents.map((e) => e.deltaKind)).toEqual(['thinking', 'tool', 'tool', 'text', 'text']);
      const typingEvents = events.filter((e) => e.type === 'group.typing');
      expect(typingEvents[0].activeAgentIds).toEqual(['agent-codex']);
      expect(typingEvents[typingEvents.length - 1].activeAgentIds).toEqual([]);

      const memberAfter1 = store.getGroupMember(DEFAULT_GROUP_ID, 'agent-codex')!;
      expect(memberAfter1.externalSessionId).toBe('codex-thread-42');
      expect(memberAfter1.lastReadSeq).toBeGreaterThan(0);

      // Turn 2: should reuse session and NOT re-send Turn 1 message
      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex 第二轮追问' }).completion;
      expect(calls[1].sessionId).toBe('codex-thread-42');
      expect(calls[1].prompt).not.toContain('第一轮问题');
      expect(calls[1].prompt).toContain('第二轮追问');

      // Insert context divider: should clear session and drop prior messages
      const divider = orchestrator.insertContextDivider(DEFAULT_GROUP_ID);
      expect(divider.metadata?.isContextDivider).toBe(true);
      expect(store.getGroupMember(DEFAULT_GROUP_ID, 'agent-codex')!.externalSessionId).toBeNull();

      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex 全新话题' }).completion;
      expect(calls[2].sessionId).toBeNull();
      expect(calls[2].prompt).toContain('[上下文已重置]');
      expect(calls[2].prompt).not.toContain('第二轮追问');
      expect(calls[2].prompt).toContain('全新话题');
    });
  });

  describe('write-permission guard & offline CLI filtering', () => {
    it('enforces read-only by default and only allows workspace-write when allowWrite && existing workspace', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        codex: async () => 'checked'
      });
      storesToClose.push(store);

      // Default: read-only
      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex check 1' }).completion;
      expect(calls[0].sandboxMode).toBe('read-only');

      // allowWrite = true, nonexistent workspace -> downgraded to read-only
      store.updateGroupMember(DEFAULT_GROUP_ID, 'agent-codex', { allowWrite: true });
      store.updateGroup(DEFAULT_GROUP_ID, { workspacePath: join(tmpdir(), 'nonexistent-ws-xyz-777') });
      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex check 2' }).completion;
      expect(calls[1].sandboxMode).toBe('read-only');

      // allowWrite = true + real directory -> workspace-write
      const realWs = tmpdir();
      store.updateGroup(DEFAULT_GROUP_ID, { workspacePath: realWs });
      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@Codex check 3' }).completion;
      expect(calls[2].sandboxMode).toBe('workspace-write');
      expect(calls[2].workspacePath).toBe(realWs);
    });

    it('filters offline agents cleanly and posts helpful notice when user mentions an offline agent', async () => {
      const { store, orchestrator, calls } = createTestHarness({
        agy: async () => 'AGY 在线回复'
      });
      storesToClose.push(store);

      store.upsertCliProvider('dsh', { status: 'not_found', resolvedRuntime: null });

      await orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@DSH 你在吗？' }).completion;
      expect(calls).toHaveLength(0);
      const notices = store.listMessages(DEFAULT_GROUP_ID).filter((m) => m.metadata?.noticeKind === 'offline_agent');
      expect(notices.length).toBeGreaterThanOrEqual(1);
      expect(notices[0].content).toContain('DSH');
    });
  });

  describe('Stop group & Stop-All kill switch', () => {
    it('aborts active runs across groups, returns exact abortedCount, and preserves partial text', async () => {
      const slowHandler: MockHandler = (opts, onEvent) =>
        new Promise((resolve, reject) => {
          onEvent({ type: 'text_delta', text: '部分输出' });
          const timer = setTimeout(() => resolve({ text: '完整输出', exitCode: 0, latencyMs: 5000 }), 5000);
          opts.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              reject(new GuardAbortError('aborted by test'));
            },
            { once: true }
          );
        });

      const { store, orchestrator } = createTestHarness({
        agy: slowHandler,
        codex: slowHandler
      });
      storesToClose.push(store);

      const secondGroup = store.createGroup({
        name: '第二群',
        memberAgentIds: ['agent-codex']
      });

      const run1 = orchestrator.sendMessage({ groupId: DEFAULT_GROUP_ID, content: '@AGY 长时间任务' });
      const run2 = orchestrator.sendMessage({ groupId: secondGroup.id, content: '@Codex 长时间任务' });

      await delay(20);
      expect(orchestrator.getActiveAgentIds(DEFAULT_GROUP_ID)).toEqual(['agent-agy']);
      expect(orchestrator.getActiveAgentIds(secondGroup.id)).toEqual(['agent-codex']);

      // Stop only default group first -> second group keeps running
      const stop1 = orchestrator.stopGroup(DEFAULT_GROUP_ID);
      expect(stop1.abortedCount).toBe(1);
      await run1.completion;

      expect(orchestrator.getActiveAgentIds(DEFAULT_GROUP_ID)).toEqual([]);
      expect(orchestrator.getActiveAgentIds(secondGroup.id)).toEqual(['agent-codex']);

      const abortedMsg = store
        .listMessages(DEFAULT_GROUP_ID)
        .find((m) => m.senderType === 'agent' && m.senderId === 'agent-agy');
      expect(abortedMsg?.status).toBe('aborted');
      expect(abortedMsg?.content).toBe('部分输出');
      // Cursor must NOT advance on aborted message
      expect(store.getGroupMember(DEFAULT_GROUP_ID, 'agent-agy')!.lastReadSeq).toBe(0);

      // Global stopAll aborts the remaining second group run
      const stopAllRes = orchestrator.stopAll();
      expect(stopAllRes.abortedCount).toBe(1);
      await run2.completion;
      expect(orchestrator.getActiveRuns()).toEqual({});
    });
  });
});
