import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ChatOrchestrator,
  buildAgentContext,
  parseAgentDms,
  sanitizeStreamingDmText
} from '../../src/main/chat';
import { AppStore, DEFAULT_GROUP_ID } from '../../src/main/db/store';
import { DmBridgeServer } from '../../src/main/dm/bridge-server';
import { DirectMessageService } from '../../src/main/dm/dm-service';
import type {
  AdapterRunOptions,
  AdapterRunResult,
  AdapterStreamEvent,
  AppStreamEvent,
  CliAdapter,
  CliProviderId,
  ResolvedRuntimeInfo
} from '../../src/shared/types';

const execFileAsync = promisify(execFile);
const DM_CLI_PATH = resolve(process.cwd(), 'resources/bin/agentschat-dm.mjs');

function makeRuntime(id: CliProviderId): ResolvedRuntimeInfo {
  return { executablePath: `/mock/bin/${id}`, source: 'path' };
}

function tryOpenNodeSqlite(): (new (p: string) => { exec(sql: string): void; close(): void }) | null {
  try {
    const req = createRequire(import.meta.url);
    const mod = req('node:sqlite') as {
      DatabaseSync?: new (p: string) => { exec(sql: string): void; close(): void };
    };
    return mod?.DatabaseSync ?? null;
  } catch {
    return null;
  }
}

describe('<dm-user> protocol (parseAgentDms & sanitizeStreamingDmText)', () => {
  it('parses multiple <dm-user> tags with title and priority attributes, stripping tags & collapsing blank lines', () => {
    const raw = [
      '群里的公开结论已经整理好了。',
      '',
      '<dm-user title="私密确认" priority="urgent">',
      '  API Key 请单独核对一下。',
      '</dm-user>',
      '',
      '',
      '<dm-user title=\'补充进度\'>',
      '  单元测试已补齐。',
      '</dm-user>',
      '',
      '欢迎大家继续补充。'
    ].join('\n');

    const parsed = parseAgentDms(raw);
    expect(parsed.dms).toEqual([
      {
        title: '私密确认',
        priority: 'urgent',
        content: 'API Key 请单独核对一下。'
      },
      {
        title: '补充进度',
        priority: 'normal',
        content: '单元测试已补齐。'
      }
    ]);
    expect(parsed.publicContent).toBe('群里的公开结论已经整理好了。\n\n欢迎大家继续补充。');
  });

  it('ignores <dm-user> tags inside fenced (``` / ~~~) and inline code blocks and skips empty DMs', () => {
    const raw = [
      '文档示例：使用行内标签 `<dm-user title="example">行内不应触发</dm-user>` 或 ``<dm-user>双反引号</dm-user>``。',
      '',
      '```xml',
      '<dm-user title="fenced1">代码块里的示例</dm-user>',
      '```',
      '',
      '~~~markdown',
      '<dm-user priority="urgent">波浪线代码块里的示例</dm-user>',
      '~~~',
      '',
      '<dm-user title="空消息">   </dm-user>',
      '<dm-user title="真实私信">真正需要私信的内容</dm-user>'
    ].join('\n');

    const parsed = parseAgentDms(raw);
    expect(parsed.dms).toEqual([
      {
        title: '真实私信',
        priority: 'normal',
        content: '真正需要私信的内容'
      }
    ]);
    expect(parsed.publicContent).toContain('`<dm-user title="example">行内不应触发</dm-user>`');
    expect(parsed.publicContent).toContain('<dm-user title="fenced1">代码块里的示例</dm-user>');
    expect(parsed.publicContent).toContain('<dm-user priority="urgent">波浪线代码块里的示例</dm-user>');
    expect(parsed.publicContent).not.toContain('真正需要私信的内容');
  });

  it('sanitizes streaming output by stripping completed tags and truncating unclosed tail tags', () => {
    // Unchanged when no real <dm-user> tag exists
    const codeOnly = '示例：` <dm-user>not real</dm-user> `';
    expect(sanitizeStreamingDmText(codeOnly)).toBe(codeOnly);

    // Unclosed <dm-user at tail is hidden behind notice
    const midStream = '公开分析如下。\n\n<dm-user title="机密">正在输出一半的私信';
    expect(sanitizeStreamingDmText(midStream)).toBe(
      '公开分析如下。\n\n_（正在整理私信内容…）_'
    );

    // Completed <dm-user> is stripped while keeping surrounding public text
    const afterClose = '公开分析如下。\n\n<dm-user title="机密">私信正文</dm-user>\n\n继续公开结论。';
    expect(sanitizeStreamingDmText(afterClose)).toBe('公开分析如下。\n\n继续公开结论。');
  });
});

describe('AppStore Phase 2 persistence, migration & guardrails', () => {
  const stores: AppStore[] = [];
  const dirs: string[] = [];

  function makeTempDir(): string {
    const d = mkdtempSync(join(tmpdir(), 'agentschat-dm-store-'));
    dirs.push(d);
    return d;
  }

  afterEach(() => {
    while (stores.length) stores.pop()?.close();
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('pre-seeds 3 direct conversations, enforces idempotency, syncs update/delete, and guards direct members', () => {
    const store = new AppStore(makeTempDir(), { memoryOnly: true });
    stores.push(store);

    const groups = store.listGroups();
    const directs = groups.filter((g) => g.kind === 'direct');
    expect(directs.map((d) => d.id).sort()).toEqual([
      'dm-agent-agy',
      'dm-agent-codex',
      'dm-agent-dsh'
    ]);
    expect(groups.find((g) => g.id === DEFAULT_GROUP_ID)?.kind).toBe('group');

    // ensureDirectConversation is idempotent
    const first = store.ensureDirectConversation('agent-codex');
    const second = store.ensureDirectConversation('agent-codex');
    expect(first.id).toBe('dm-agent-codex');
    expect(second.id).toBe(first.id);
    expect(second.members.map((m) => m.agentId)).toEqual(['agent-codex']);

    // Guardrails on direct conversation
    expect(() => store.addGroupMember(first.id, 'agent-agy')).toThrow(/私聊会话/);
    expect(store.removeGroupMember(first.id, 'agent-codex')).toBe(false);
    const updatedGroup = store.updateGroup(first.id, { chatMode: 'auto_discuss' });
    expect(updatedGroup?.chatMode).toBe('mention');

    // Custom agent direct conversation syncs rename & delete
    const custom = store.createAgent({ providerId: 'codex', name: 'ReviewBot' });
    const customDm = store.ensureDirectConversation(custom.id);
    expect(customDm.name).toBe('ReviewBot');

    store.updateAgent(custom.id, { name: 'AuditBot' });
    expect(store.getGroup(customDm.id)?.name).toBe('AuditBot');

    expect(store.deleteAgent(custom.id)).toBe(true);
    expect(store.getGroup(customDm.id)).toBeNull();
  });

  it('works identically in JSON fallback mode and migrates legacy SQLite DBs cleanly', () => {
    const jsonDir = makeTempDir();
    const jsonStore = new AppStore(jsonDir, { forceJsonFallback: true });
    stores.push(jsonStore);
    expect(jsonStore.backend).toBe('json');
    expect(jsonStore.listGroups().filter((g) => g.kind === 'direct')).toHaveLength(3);

    const DatabaseSync = tryOpenNodeSqlite();
    if (!DatabaseSync) return;

    const sqliteDir = makeTempDir();
    const dbPath = join(sqliteDir, 'agent-wechat.sqlite');
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE cli_providers (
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
        models_json TEXT NOT NULL DEFAULT '[]',
        server_status TEXT,
        last_checked_at TEXT,
        last_error TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        candidates_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        announcement TEXT NOT NULL DEFAULT '',
        workspace_path TEXT,
        chat_mode TEXT NOT NULL DEFAULT 'mention',
        max_auto_turns INTEGER NOT NULL DEFAULT 4,
        pinned INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        unread_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    legacyDb.close();

    const migrated = new AppStore(sqliteDir);
    stores.push(migrated);
    expect(migrated.backend).toBe('sqlite');
    expect(migrated.listGroups().filter((g) => g.kind === 'direct')).toHaveLength(3);
    const updatedProvider = migrated.updateProviderQuota(
      'dsh',
      {
        providerId: 'dsh',
        buckets: [{ id: 'dsh_balance', label: '账户余额', kind: 'balance', balanceAmount: 42, currency: 'CNY' }],
        source: 'local_usage_file',
        fetchedAt: new Date().toISOString()
      },
      '账户余额 ¥42.00'
    );
    expect(updatedProvider?.quota?.buckets[0]?.balanceAmount).toBe(42);
  });
});

describe('ChatOrchestrator direct chat & group <dm-user> routing', () => {
  const stores: AppStore[] = [];
  const tempDirs: string[] = [];

  afterEach(() => {
    while (stores.length) stores.pop()?.close();
    while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  function setupOrchestratorHarness(options?: {
    handler?: (providerId: CliProviderId, opts: AdapterRunOptions, onEvent: (ev: AdapterStreamEvent) => void, callIdx: number) => Promise<string>;
    isWindowFocused?: () => boolean;
    getActiveGroupId?: () => string | null;
    getExtraEnv?: (ctx: { groupId: string; agentId: string; providerId: CliProviderId }) => Record<string, string> | undefined;
    onTurnFinished?: (providerId: CliProviderId) => void;
  }) {
    const store = new AppStore(join(tmpdir(), 'agentschat-dm-orch'), { memoryOnly: true });
    stores.push(store);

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

    const events: AppStreamEvent[] = [];
    const notifications: Array<{ title: string; body: string; urgent: boolean; groupId: string }> = [];
    const recordedCalls: Array<{
      providerId: CliProviderId;
      prompt: string;
      sessionId: string | null;
      sandboxMode: AdapterRunOptions['sandboxMode'];
      extraEnv?: Record<string, string>;
    }> = [];
    const callCounters: Record<CliProviderId, number> = { agy: 0, codex: 0, dsh: 0 };

    const dmService = new DirectMessageService({
      store,
      emit: (ev) => events.push(ev),
      isWindowFocused: options?.isWindowFocused ?? (() => false),
      getActiveGroupId: options?.getActiveGroupId ?? (() => null),
      onNotify: (n) =>
        notifications.push({
          title: n.title,
          body: n.body,
          urgent: n.urgent,
          groupId: n.group.id
        })
    });

    const adapters = new Map<CliProviderId, CliAdapter>();
    for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
      adapters.set(id, {
        providerId: id,
        async run(opts, onEvent): Promise<AdapterRunResult> {
          const idx = callCounters[id]++;
          recordedCalls.push({
            providerId: id,
            prompt: opts.prompt,
            sessionId: opts.sessionId ?? null,
            sandboxMode: opts.sandboxMode,
            extraEnv: opts.extraEnv
          });
          const text = options?.handler
            ? await options.handler(id, opts, onEvent, idx)
            : `reply-${id}-${idx}`;
          const sid = opts.sessionId ?? `${id}-native-${idx + 1}`;
          onEvent({ type: 'session_id', sessionId: sid });
          onEvent({ type: 'done', finalText: text, sessionId: sid, exitCode: 0, latencyMs: 10 });
          return {
            text,
            thinkingText: '',
            toolEvents: [],
            sessionId: sid,
            exitCode: 0,
            latencyMs: 10,
            rawStderr: '',
            commandSummary: `${id} --mock`
          };
        }
      });
    }

    const orchestrator = new ChatOrchestrator({
      store,
      getAdapter: (id) => adapters.get(id),
      emit: (ev) => events.push(ev),
      persistThrottleMs: 0,
      getExtraEnv: options?.getExtraEnv,
      onTurnFinished: options?.onTurnFinished,
      onAgentDm: (payload) => {
        const res = dmService.deliverAgentDm({
          agentId: payload.agentId,
          providerId: payload.providerId,
          content: payload.content,
          title: payload.title ?? null,
          priority: payload.priority,
          origin: {
            kind: 'group_private',
            title: payload.title ?? null,
            priority: payload.priority,
            sourceGroupId: payload.sourceGroupId,
            sourceGroupName: payload.sourceGroupName,
            sourceMessageId: payload.sourceMessageId
          }
        });
        return { messageId: res.message.messageId };
      }
    });

    return { store, dmService, orchestrator, events, recordedCalls, notifications };
  }

  it('dispatches kind === direct without @ mention, resumes session, enforces allowWrite sandbox, and calls onTurnFinished', async () => {
    const finishedProviders: CliProviderId[] = [];
    const { store, orchestrator, recordedCalls } = setupOrchestratorHarness({
      getExtraEnv: ({ agentId }) => ({ AGENTSCHAT_AGENT_ID: agentId, TEST_BRIDGE: '1' }),
      onTurnFinished: (pid) => finishedProviders.push(pid)
    });

    const dmGroup = store.ensureDirectConversation('agent-codex');

    // First turn: read-only by default, even without @mention or workspace
    await orchestrator.sendMessage({
      groupId: dmGroup.id,
      content: '请帮我总结项目结构（注意不需要 @）'
    }).completion;

    expect(recordedCalls).toHaveLength(1);
    expect(recordedCalls[0].providerId).toBe('codex');
    expect(recordedCalls[0].sessionId).toBeNull();
    expect(recordedCalls[0].sandboxMode).toBe('read-only');
    expect(recordedCalls[0].extraEnv).toEqual({
      AGENTSCHAT_AGENT_ID: 'agent-codex',
      TEST_BRIDGE: '1'
    });
    expect(recordedCalls[0].prompt).toContain('[1对1私聊任务: Codex');
    expect(recordedCalls[0].prompt).toContain('无需 @ 任何人');
    expect(recordedCalls[0].prompt).not.toContain('<dm-user');

    // Enable existing workspace + allowWrite, then send second turn -> resumes native session & grants workspace-write
    const workspaceDir = mkdtempSync(join(tmpdir(), 'agentschat-dm-ws-'));
    tempDirs.push(workspaceDir);
    store.updateGroup(dmGroup.id, { workspacePath: workspaceDir });
    store.updateGroupMember(dmGroup.id, 'agent-codex', { allowWrite: true });

    await orchestrator.sendMessage({
      groupId: dmGroup.id,
      content: '现在可以修改配置文件了'
    }).completion;

    expect(recordedCalls).toHaveLength(2);
    expect(recordedCalls[1].sessionId).toBe('codex-native-1');
    expect(recordedCalls[1].sandboxMode).toBe('workspace-write');
    expect(finishedProviders).toEqual(['codex', 'codex']);
  });

  it('routes group <dm-user> to DM via DirectMessageService, manages unreadCount, emits dm.received, and hides streaming DM text', async () => {
    let focused = true;
    let activeGroupId: string | null = DEFAULT_GROUP_ID;

    const { store, orchestrator, events, notifications } = setupOrchestratorHarness({
      isWindowFocused: () => focused,
      getActiveGroupId: () => activeGroupId,
      handler: async (_pid, _opts, onEvent) => {
        onEvent({ type: 'text_delta', text: '公开部分：方案已定。\n\n' });
        onEvent({ type: 'text_delta', text: '<dm-user title="私密账单" priority="urgent">敏感细节' });
        onEvent({ type: 'text_delta', text: '内容</dm-user>\n\n公开结尾。' });
        return '公开部分：方案已定。\n\n<dm-user title="私密账单" priority="urgent">敏感细节内容</dm-user>\n\n公开结尾。';
      }
    });

    await orchestrator.sendMessage({
      groupId: DEFAULT_GROUP_ID,
      content: '@Codex 请分析方案'
    }).completion;

    // 1. Streaming deltas emitted to group NEVER contained the private DM body
    const streamDeltas = events
      .filter((e): e is Extract<AppStreamEvent, { type: 'message.stream' }> => e.type === 'message.stream')
      .map((e) => e.text)
      .join('\n');
    expect(streamDeltas).not.toContain('敏感细节');

    // 2. Group message has stripped content and sentDmCount/sentDmMessageIds metadata
    const groupMsgs = store.listMessages(DEFAULT_GROUP_ID);
    const agentGroupMsg = [...groupMsgs].reverse().find((m) => m.senderId === 'agent-codex')!;
    expect(agentGroupMsg.content).toBe('公开部分：方案已定。\n\n公开结尾。');
    expect(agentGroupMsg.metadata?.sentDmCount).toBe(1);
    expect(agentGroupMsg.metadata?.sentDmMessageIds).toHaveLength(1);

    // 3. DM thread received the private message and incremented unreadCount (since activeGroupId === DEFAULT_GROUP_ID)
    const dmGroup = store.getGroupDetails('dm-agent-codex')!;
    expect(dmGroup.unreadCount).toBe(1);
    const dmMsgs = store.listMessages(dmGroup.id);
    const dmMsg = dmMsgs.find((m) => m.messageId === agentGroupMsg.metadata?.sentDmMessageIds?.[0])!;
    expect(dmMsg.content).toBe('敏感细节内容');
    expect(dmMsg.metadata?.dmOrigin).toMatchObject({
      kind: 'group_private',
      title: '私密账单',
      priority: 'urgent',
      sourceGroupId: DEFAULT_GROUP_ID,
      sourceGroupName: '全员研发群',
      sourceMessageId: agentGroupMsg.messageId
    });

    // 4. dm.received event & urgent notification fired
    const dmReceived = events.find((e) => e.type === 'dm.received');
    expect(dmReceived).toMatchObject({
      type: 'dm.received',
      groupId: 'dm-agent-codex',
      agentId: 'agent-codex',
      title: '私密账单',
      priority: 'urgent'
    });
    expect(notifications).toHaveLength(1);

    // 5. When focused directly on dm-agent-codex, unreadCount is suppressed (does not increment)
    store.clearUnread('dm-agent-codex');
    focused = true;
    activeGroupId = 'dm-agent-codex';

    await orchestrator.sendMessage({
      groupId: DEFAULT_GROUP_ID,
      content: '@Codex 再汇报一次'
    }).completion;
    expect(store.getGroup('dm-agent-codex')?.unreadCount).toBe(0);
  });

  it('does not inject or parse <dm-user> when allowAgentGroupDm is disabled', async () => {
    const { store, orchestrator, recordedCalls } = setupOrchestratorHarness({
      handler: async () => '文本含 <dm-user title="x">不应该拆分</dm-user>'
    });
    store.updateSettings({ allowAgentGroupDm: false });

    await orchestrator.sendMessage({
      groupId: DEFAULT_GROUP_ID,
      content: '@AGY 回复一条消息'
    }).completion;

    expect(recordedCalls[0].prompt).not.toContain('<dm-user');
    const last = store.listMessages(DEFAULT_GROUP_ID).at(-1)!;
    expect(last.content).toContain('<dm-user title="x">不应该拆分</dm-user>');
    expect(last.metadata?.sentDmCount).toBeUndefined();

    // context-builder sanity check when allowAgentGroupDm: false
    const ctx = buildAgentContext({
      group: store.getGroup(DEFAULT_GROUP_ID)!,
      agent: store.getAgent('agent-agy')!,
      member: store.getGroupMember(DEFAULT_GROUP_ID, 'agent-agy')!,
      roster: [],
      messages: [],
      mode: 'mention',
      sandbox: 'read-only',
      allowAgentGroupDm: false
    });
    expect(ctx.prompt).not.toContain('<dm-user');
  });
});

describe('DmBridgeServer & agentschat-dm.mjs CLI', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  function createBridgeHarness(opts?: { rateLimitMax?: number }) {
    const dataDir = mkdtempSync(join(tmpdir(), 'agentschat-dm-bridge-'));
    const store = new AppStore(dataDir, { memoryOnly: true });
    const events: AppStreamEvent[] = [];
    const dmService = new DirectMessageService({
      store,
      emit: (ev) => events.push(ev),
      isWindowFocused: () => false,
      getActiveGroupId: () => null
    });
    const bridge = new DmBridgeServer({
      dataDir,
      dmService,
      cliScriptPath: DM_CLI_PATH,
      rateLimitMax: opts?.rateLimitMax ?? 10
    });

    cleanups.push(async () => {
      await bridge.stop();
      store.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    return { dataDir, store, events, dmService, bridge };
  }

  it('enforces /healthz, auth (401), unknown agent (404), payload cap (413), valid delivery (200), rate limit (429), and cleanup', async () => {
    const { dataDir, store, events, bridge } = createBridgeHarness({ rateLimitMax: 10 });
    const info = await bridge.start();
    expect(info.running).toBe(true);
    expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const cfgPath = join(dataDir, 'dm-bridge.json');
    expect(existsSync(cfgPath)).toBe(true);
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      url: string;
      port: number;
      token: string;
      pid: number;
    };
    expect(cfg.pid).toBe(process.pid);
    expect(cfg.token).toHaveLength(64);

    // 1. GET /healthz -> 200
    const healthRes = await fetch(`${cfg.url}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true, pid: process.pid });

    // 2. Missing / wrong token -> 401
    const noTokRes = await fetch(`${cfg.url}/api/dm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'codex', content: 'hi' })
    });
    expect(noTokRes.status).toBe(401);

    const badTokRes = await fetch(`${cfg.url}/api/dm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AgentsChat-Token': 'wrong-token'
      },
      body: JSON.stringify({ agentId: 'codex', content: 'hi' })
    });
    expect(badTokRes.status).toBe(401);

    // 3. Unknown agent -> 404 (and does not consume rate limit)
    const unknownRes = await fetch(`${cfg.url}/api/dm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AgentsChat-Token': cfg.token
      },
      body: JSON.stringify({ agentId: 'non-existent-agent', content: 'hi' })
    });
    expect(unknownRes.status).toBe(404);

    // 4. Payload > 64KB -> 413
    const tooBigRes = await fetch(`${cfg.url}/api/dm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AgentsChat-Token': cfg.token
      },
      body: JSON.stringify({ agentId: 'codex', content: 'A'.repeat(70 * 1024) })
    });
    expect(tooBigRes.status).toBe(413);

    // 5. Valid delivery with flexible provider alias `codex` -> 200 (1..10 allowed)
    for (let i = 1; i <= 10; i++) {
      const okRes = await fetch(`${cfg.url}/api/dm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AgentsChat-Token': cfg.token
        },
        body: JSON.stringify({
          agentId: 'codex',
          title: `Task #${i}`,
          priority: i === 1 ? 'urgent' : 'normal',
          content: `Bridge push #${i}`
        })
      });
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as { ok: boolean; groupId: string; messageId: string };
      expect(body.ok).toBe(true);
      expect(body.groupId).toBe('dm-agent-codex');
    }

    // 6. 11th message within 1 minute -> 429 rate limit
    const rateRes = await fetch(`${cfg.url}/api/dm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-AgentsChat-Token': cfg.token
      },
      body: JSON.stringify({ agentId: 'codex', content: '11th message' })
    });
    expect(rateRes.status).toBe(429);

    const dmMsgs = store.listMessages('dm-agent-codex');
    const pushed = dmMsgs.filter((m) => m.metadata?.dmOrigin?.kind === 'bridge_push');
    expect(pushed).toHaveLength(10);
    expect(pushed[0].metadata?.dmOrigin).toMatchObject({
      kind: 'bridge_push',
      title: 'Task #1',
      priority: 'urgent'
    });
    expect(events.filter((e) => e.type === 'dm.received')).toHaveLength(10);

    // 7. stop() closes server and deletes owned dm-bridge.json
    await bridge.stop();
    expect(bridge.isRunning()).toBe(false);
    expect(existsSync(cfgPath)).toBe(false);
  });

  it('delivers DM end-to-end when invoking resources/bin/agentschat-dm.mjs via child_process', async () => {
    const { dataDir, store, bridge } = createBridgeHarness();
    await bridge.start();
    const cfgPath = join(dataDir, 'dm-bridge.json');

    // Mode A: --config + --agent codex + --title + --priority urgent
    const res1 = await execFileAsync(
      process.execPath,
      [
        DM_CLI_PATH,
        '--config',
        cfgPath,
        '--agent',
        'codex',
        '--title',
        '构建完成',
        '--priority',
        'urgent',
        'CLI 推送测试消息'
      ],
      { env: { ...process.env } }
    );
    const out1 = JSON.parse(res1.stdout.trim()) as { ok: boolean; groupId: string; messageId: string };
    expect(out1.ok).toBe(true);
    expect(out1.groupId).toBe('dm-agent-codex');

    // Mode B: AGENTSCHAT_DATA_DIR + AGENTSCHAT_AGENT_ID fallback
    const res2 = await execFileAsync(
      process.execPath,
      [DM_CLI_PATH, '--title', 'Env 发现', '通过 DATA_DIR 自动发现 Bridge'],
      {
        env: {
          ...process.env,
          AGENTSCHAT_DATA_DIR: dataDir,
          AGENTSCHAT_AGENT_ID: 'agent-dsh'
        }
      }
    );
    const out2 = JSON.parse(res2.stdout.trim()) as { ok: boolean; groupId: string; messageId: string };
    expect(out2.ok).toBe(true);
    expect(out2.groupId).toBe('dm-agent-dsh');

    // Mode C: Subprocess env injected by bridge.getSubprocessEnv()
    const subEnv = bridge.getSubprocessEnv('agent-agy');
    const res3 = await execFileAsync(
      process.execPath,
      [DM_CLI_PATH, '通过注入环境变量推送'],
      {
        env: {
          ...process.env,
          ...subEnv
        }
      }
    );
    const out3 = JSON.parse(res3.stdout.trim()) as { ok: boolean; groupId: string; messageId: string };
    expect(out3.ok).toBe(true);
    expect(out3.groupId).toBe('dm-agent-agy');

    expect(store.getMessage(out1.messageId)?.content).toBe('CLI 推送测试消息');
    expect(store.getMessage(out1.messageId)?.metadata?.dmOrigin?.priority).toBe('urgent');
    expect(store.getMessage(out2.messageId)?.content).toBe('通过 DATA_DIR 自动发现 Bridge');
    expect(store.getMessage(out3.messageId)?.content).toBe('通过注入环境变量推送');

    // Ensure non-existent config exits non-zero
    await expect(
      execFileAsync(process.execPath, [
        DM_CLI_PATH,
        '--config',
        join(dataDir, 'nope.json'),
        '--agent',
        'codex',
        'fail'
      ])
    ).rejects.toThrow();
  });
});
