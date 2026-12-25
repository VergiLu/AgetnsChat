import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BridgeHttpServer,
  BridgeRelayEngine,
  extractReferencedFiles,
  resolveBridgeCliScriptPath,
  resolveBridgeMcpScriptPath
} from '../../src/main/bridge';
import { ChatOrchestrator, GuardAbortError } from '../../src/main/chat';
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
  sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access';
  workspacePath: string | null;
}

type MockHandler = (
  options: AdapterRunOptions,
  onEvent: (ev: AdapterStreamEvent) => void,
  callIndex: number
) => Promise<Partial<AdapterRunResult> | string>;

function createBridgeHarness(
  handlers: Partial<Record<CliProviderId, MockHandler>>,
  opts: {
    onRelayFinished?: (providerId: CliProviderId) => void;
    onNotifyUser?: (payload: {
      title?: string | null;
      message: string;
      priority?: 'normal' | 'urgent';
      fromAgent?: string;
    }) => { ok: boolean; messageId?: string };
  } = {}
) {
  const store = new AppStore(join(tmpdir(), 'agentschat-bridge-mem'), { memoryOnly: true });
  const events: AppStreamEvent[] = [];
  const calls: RecordedCall[] = [];
  const counts: Record<CliProviderId, number> = { agy: 0, codex: 0, dsh: 0 };

  for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
    store.upsertCliProvider(id, {
      status: 'ready',
      enabled: true,
      detectedPath: `/mock/bin/${id}`,
      discoverySource: 'path',
      resolvedRuntime: makeRuntime(id),
      version: '1.2.3',
      quotaSummary: `${id} 95%`,
      models: [{ id: `${id}-default`, label: `${id.toUpperCase()} Default`, isDefault: true }]
    });
  }

  const adapters = new Map<CliProviderId, CliAdapter>();
  for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
    adapters.set(id, {
      providerId: id,
      async run(options, onEvent): Promise<AdapterRunResult> {
        const idx = counts[id]++;
        calls.push({
          providerId: id,
          prompt: options.prompt,
          sessionId: options.sessionId ?? null,
          sandboxMode: options.sandboxMode,
          workspacePath: options.workspacePath ?? null
        });

        const handler = handlers[id];
        const raw = handler ? await handler(options, onEvent, idx) : `${id} reply #${idx + 1}`;
        if (typeof raw === 'string') {
          onEvent({ type: 'thinking', text: `${id} thinking...` });
          onEvent({ type: 'text_delta', text: raw });
          const sid = options.sessionId ?? `${id}-bridge-sess-${idx + 1}`;
          onEvent({ type: 'session_id', sessionId: sid });
          onEvent({ type: 'done', finalText: raw, sessionId: sid, exitCode: 0, latencyMs: 18 });
          return {
            text: raw,
            thinkingText: `${id} thinking...`,
            toolEvents: [],
            sessionId: sid,
            exitCode: 0,
            latencyMs: 18,
            rawStderr: '',
            commandSummary: `${id} --mock`
          };
        }
        return {
          text: raw.text ?? '',
          thinkingText: raw.thinkingText ?? '',
          toolEvents: raw.toolEvents ?? [],
          sessionId: raw.sessionId ?? options.sessionId ?? `${id}-bridge-sess-${idx + 1}`,
          exitCode: raw.exitCode ?? 0,
          latencyMs: raw.latencyMs ?? 20,
          rawStderr: raw.rawStderr ?? '',
          commandSummary: raw.commandSummary ?? `${id} --mock`,
          aborted: raw.aborted
        };
      }
    });
  }

  const engine = new BridgeRelayEngine({
    store,
    getAdapter: (id) => adapters.get(id),
    emit: (ev) => events.push(ev),
    onRelayFinished: opts.onRelayFinished ? (pid) => opts.onRelayFinished?.(pid) : undefined,
    onNotifyUser: opts.onNotifyUser,
    persistThrottleMs: 0
  });

  return { store, engine, events, calls, adapters };
}

class StdioJsonRpcClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  stderrLogs = '';

  constructor(scriptPath: string, env: NodeJS.ProcessEnv) {
    this.proc = spawn(process.execPath, [scriptPath], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderrLogs += chunk;
    });
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.id === 'number' && this.pending.has(parsed.id)) {
          const entry = this.pending.get(parsed.id)!;
          this.pending.delete(parsed.id);
          entry.resolve(parsed);
        }
      }
    });
    this.proc.on('exit', (code) => {
      for (const [, p] of this.pending) {
        p.reject(new Error(`MCP process exited unexpectedly with code ${code}: ${this.stderrLogs}`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rej(new Error(`Timeout waiting for MCP response to ${method}; stderr=${this.stderrLogs}`));
        }
      }, 10_000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          res(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          rej(err);
        }
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async close(): Promise<void> {
    if (this.proc.exitCode !== null) return;
    this.proc.stdin.end();
    await new Promise<void>((r) => {
      const timer = setTimeout(() => {
        this.proc.kill();
        r();
      }, 1500);
      this.proc.once('exit', () => {
        clearTimeout(timer);
        r();
      });
    });
  }
}

describe('Phase 6 Bridge Mode & Referenced File Extraction', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  describe('extractReferencedFiles & orchestrator indexing', () => {
    it('extracts existing absolute, relative, file:///, and tool-event paths while rejecting URLs and missing files', () => {
      const tempDir = mkdtempSync(join(tmpdir(), 'agentschat-refs-'));
      cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

      const srcDir = join(tempDir, 'src');
      mkdirSync(srcDir, { recursive: true });
      const fileA = join(srcDir, 'index.ts');
      const fileB = join(tempDir, 'README.md');
      writeFileSync(fileA, 'export const a = 1;\n', 'utf8');
      writeFileSync(fileB, '# Hello\n', 'utf8');

      const uriB = `file:///${fileB.replace(/\\/g, '/')}#L1-L2`;
      const text = [
        '已审查 `src/index.ts:1` 和 [README](' + uriB + ')。',
        '不要误报 https://example.com/foo.ts 或 v1.6.4 或 admin@codex.com 或 `src/nonexistent.ts`。'
      ].join('\n');

      const refs = extractReferencedFiles({
        text,
        toolEvents: [
          {
            id: 't1',
            name: 'read_file',
            status: 'done',
            input: JSON.stringify({ file_path: fileA }),
            startedAt: new Date().toISOString()
          },
          {
            id: 't2',
            name: 'shell',
            status: 'done',
            input: JSON.stringify({
              command: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -Command dir'
            }),
            summary: 'C:\\Windows\\System32\\cmd.exe /c echo hi',
            startedAt: new Date().toISOString()
          }
        ],
        workspacePath: tempDir
      });

      expect(refs).toEqual([resolve(fileA), resolve(fileB)]);
    });

    it('filters out OS shell and Windows System32/SysWOW64 binaries from auto-extracted references', () => {
      const refs = extractReferencedFiles({
        text: [
          'Ran C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          'Also saw C:\\Windows\\SysWOW64\\cmd.exe and D:\\Tools\\pwsh.exe and /bin/bash',
          'Real file: D:\\Projects\\app\\index.ts'
        ].join('\n'),
        existsFn: () => true
      });

      expect(refs).toEqual([resolve('D:\\Projects\\app\\index.ts')]);
    });

    it('persists metadata.referencedFiles in ChatOrchestrator so AppStore.listChatFiles indexes agent-mentioned files', async () => {
      const tempDir = mkdtempSync(join(tmpdir(), 'agentschat-orch-refs-'));
      cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

      const targetFile = join(tempDir, 'sample.ts');
      writeFileSync(targetFile, 'console.log("ok");\n', 'utf8');

      const { store, adapters } = createBridgeHarness({
        codex: async () => `检查完成，详见 \`sample.ts:1\`。`
      });
      cleanups.push(() => store.close());

      store.updateGroup(DEFAULT_GROUP_ID, { workspacePath: tempDir });
      const orchestrator = new ChatOrchestrator({
        store,
        getAdapter: (id) => adapters.get(id),
        emit: () => {},
        persistThrottleMs: 0
      });

      await orchestrator.sendMessage({
        groupId: DEFAULT_GROUP_ID,
        content: '@Codex 检查 sample.ts'
      }).completion;

      const agentMsg = store
        .listMessages(DEFAULT_GROUP_ID)
        .find((m) => m.senderType === 'agent' && m.senderId === 'agent-codex');
      expect(agentMsg?.metadata?.referencedFiles).toEqual([resolve(targetFile)]);

      const chatFiles = store.listChatFiles(DEFAULT_GROUP_ID);
      expect(
        chatFiles.some(
          (f) => f.source === 'agent_mention' && f.path === resolve(targetFile) && f.exists === true
        )
      ).toBe(true);
    });
  });

  describe('BridgeRelayEngine', () => {
    it('relays ask(), streams events, reuses sessionKey across turns, and triggers onRelayFinished', async () => {
      const finishedProviders: CliProviderId[] = [];
      const { store, engine, events, calls } = createBridgeHarness(
        {
          codex: async (_opts, _ev, idx) => `Codex 回答第 ${idx + 1} 轮`
        },
        { onRelayFinished: (p) => finishedProviders.push(p) }
      );
      cleanups.push(() => store.close());

      const clis = engine.listAvailableClis();
      expect(clis.find((c) => c.providerId === 'codex')?.enabledForBridge).toBe(true);
      expect(clis.find((c) => c.providerId === 'dsh')?.enabledForBridge).toBe(false);

      const r1 = await engine.ask({
        targetProvider: 'codex',
        prompt: '审查桥接模块',
        sessionKey: 'task-42'
      });
      expect(r1.status).toBe('done');
      expect(r1.responseText).toBe('Codex 回答第 1 轮');
      expect(calls[0].sessionId).toBeNull();
      expect(calls[0].sandboxMode).toBe('read-only');
      expect(events.some((e) => e.type === 'bridge.relay_created')).toBe(true);
      expect(events.some((e) => e.type === 'bridge.relay_stream' && e.deltaKind === 'text')).toBe(true);
      expect(events.some((e) => e.type === 'bridge.relay_updated' && e.relay.status === 'done')).toBe(true);
      expect(finishedProviders).toEqual(['codex']);

      // Follow-up in same sessionKey reuses persisted external session id
      const r2 = await engine.ask({
        targetProvider: 'codex',
        prompt: '继续补充边界条件',
        sessionKey: 'task-42'
      });
      expect(r2.status).toBe('done');
      expect(calls[1].sessionId).toBe('codex-bridge-sess-1');

      // Different sessionKey starts a fresh session
      await engine.ask({
        targetProvider: 'codex',
        prompt: '全新独立任务',
        sessionKey: 'task-99'
      });
      expect(calls[2].sessionId).toBeNull();
    });

    it('enforces read-only by default and downgrades write without valid workspace or allowlist', async () => {
      const { store, engine, calls } = createBridgeHarness({
        codex: async () => 'done'
      });
      cleanups.push(() => store.close());

      // skipApproval + workspace-write + missing workspace -> read-only
      await engine.ask({
        targetProvider: 'codex',
        prompt: 'test 1',
        workspacePath: join(tmpdir(), 'nonexistent-bridge-ws-999999'),
        sandboxMode: 'workspace-write',
        skipApproval: true
      });
      expect(calls[0].sandboxMode).toBe('read-only');

      // skipApproval + workspace-write + real workspace, NOT in bridgeAllowWriteTargets -> read-only
      const realWs = tmpdir();
      await engine.ask({
        targetProvider: 'codex',
        prompt: 'test 2',
        workspacePath: realWs,
        sandboxMode: 'workspace-write',
        skipApproval: true
      });
      expect(calls[1].sandboxMode).toBe('read-only');

      // Allowlist codex write + real workspace -> workspace-write!
      store.updateSettings({ bridgeAllowWriteTargets: ['codex'] });
      await engine.ask({
        targetProvider: 'codex',
        prompt: 'test 3',
        workspacePath: realWs,
        sandboxMode: 'workspace-write',
        skipApproval: true
      });
      expect(calls[2].sandboxMode).toBe('workspace-write');
      expect(calls[2].workspacePath).toBe(realWs);
    });

    it('supports Approval Gate: approve (including alwaysAllowTarget) and reject', async () => {
      const { store, engine, calls } = createBridgeHarness({
        codex: async () => 'approved reply',
        agy: async () => 'agy reply'
      });
      cleanups.push(() => store.close());

      store.updateSettings({ bridgeRequireApproval: true });

      // 1) Pending approval -> reject
      const rejectPromise = engine.ask({
        targetProvider: 'agy',
        prompt: '会被拒绝的请求'
      });
      await delay(15);
      expect(engine.getPendingApprovalCount()).toBe(1);
      const pending1 = engine.listRelays(10).find((r) => r.status === 'pending_approval')!;
      expect(pending1).toBeDefined();
      expect(engine.reject(pending1.id, '不需要调用 AGY')).toEqual({ ok: true });

      const rejected = await rejectPromise;
      expect(rejected.status).toBe('rejected');
      expect(rejected.error).toContain('不需要调用 AGY');
      expect(calls).toHaveLength(0);

      // 2) Write request -> pending approval -> approve with alwaysAllowTarget
      const realWs = tmpdir();
      const approvePromise = engine.ask({
        targetProvider: 'codex',
        prompt: '修改测试文件',
        workspacePath: realWs,
        sandboxMode: 'workspace-write'
      });
      await delay(15);
      const pending2 = engine.listRelays(10).find((r) => r.status === 'pending_approval')!;
      expect(pending2.sandboxMode).toBe('workspace-write');
      expect(engine.approve(pending2.id, { alwaysAllowTarget: true })).toEqual({ ok: true });

      const approved = await approvePromise;
      expect(approved.status).toBe('done');
      expect(calls).toHaveLength(1);
      expect(calls[0].sandboxMode).toBe('workspace-write');
      expect(store.getSettings().bridgeAllowWriteTargets).toContain('codex');

      // Subsequent read-only call to codex in same session auto-skips general approval
      const autoApproved = await engine.ask({
        targetProvider: 'codex',
        prompt: '后续只读追问'
      });
      expect(autoApproved.status).toBe('done');
      expect(calls).toHaveLength(2);
    });

    it('broadcasts in parallel and supports abort() & stopAll()', async () => {
      const slowHandler: MockHandler = (opts, onEvent) =>
        new Promise((res, rej) => {
          onEvent({ type: 'text_delta', text: 'partial' });
          const timer = setTimeout(() => res({ text: 'full', exitCode: 0, latencyMs: 5000 }), 5000);
          opts.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              rej(new GuardAbortError('aborted'));
            },
            { once: true }
          );
        });

      const { store, engine } = createBridgeHarness({
        codex: slowHandler,
        agy: slowHandler
      });
      cleanups.push(() => store.close());

      const broadcastPromise = engine.broadcast({
        targets: ['codex', 'agy'],
        prompt: '并行分析任务'
      });

      await delay(25);
      expect(engine.getActiveCount()).toBe(2);

      const stopped = engine.stopAll();
      expect(stopped.abortedCount).toBe(2);

      const relays = await broadcastPromise;
      expect(relays).toHaveLength(2);
      expect(relays.every((r) => r.status === 'aborted')).toBe(true);
      expect(engine.getActiveCount()).toBe(0);
    });

    it('aborts a single relay via abort(relayId) without disturbing another active relay', async () => {
      const { store, engine } = createBridgeHarness({
        codex: (opts) =>
          new Promise((res, rej) => {
            const timer = setTimeout(() => res({ text: 'codex done', exitCode: 0, latencyMs: 500 }), 5000);
            opts.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                rej(new GuardAbortError('aborted codex'));
              },
              { once: true }
            );
          }),
        agy: async () => {
          await delay(60);
          return 'agy finished cleanly';
        }
      });
      cleanups.push(() => store.close());

      const pCodex = engine.ask({ targetProvider: 'codex', prompt: 'slow codex' });
      const pAgy = engine.ask({ targetProvider: 'agy', prompt: 'normal agy' });
      await delay(15);

      const codexRelay = engine
        .listRelays(10)
        .find((r) => r.targetProvider === 'codex' && r.status === 'running')!;
      expect(engine.abort(codexRelay.id)).toEqual({ ok: true });

      const [rCodex, rAgy] = await Promise.all([pCodex, pAgy]);
      expect(rCodex.status).toBe('aborted');
      expect(rAgy.status).toBe('done');
      expect(rAgy.responseText).toBe('agy finished cleanly');
    });
  });

  describe('BridgeHttpServer & Live MCP stdio / CLI scripts', () => {
    it('enforces loopback token auth, serves all endpoints, and works end-to-end with spawned MCP stdio & CLI', async () => {
      const tempDataDir = mkdtempSync(join(tmpdir(), 'agentschat-bridge-http-'));
      cleanups.push(() => rmSync(tempDataDir, { recursive: true, force: true }));

      const notifySpy = vi.fn().mockReturnValue({ ok: true, messageId: 'dm-1' });
      const { store, engine } = createBridgeHarness(
        {
          codex: async (opts) => `Codex MCP 实测成功 (${opts.sessionId ? 'resumed' : 'fresh'})`,
          agy: async () => 'AGY MCP 实测成功'
        },
        { onNotifyUser: notifySpy }
      );
      cleanups.push(() => store.close());

      const httpServer = new BridgeHttpServer({
        dataDir: tempDataDir,
        engine
      });
      const info = await httpServer.start();
      cleanups.push(async () => {
        await httpServer.stop();
      });

      expect(info.running).toBe(true);
      expect(info.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(existsSync(httpServer.runtimeFilePath)).toBe(true);
      const runtimeJson = JSON.parse(readFileSync(httpServer.runtimeFilePath, 'utf8'));
      expect(runtimeJson.token).toBe(httpServer.getToken());

      // 1) /healthz open without token
      const healthRes = await fetch(`${info.url}/healthz`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { ok: boolean };
      expect(healthBody.ok).toBe(true);

      // 2) Auth check: missing token -> 401, wrong token -> 401, valid token -> 200
      const unauth1 = await fetch(`${info.url}/api/bridge/clis`);
      expect(unauth1.status).toBe(401);
      const unauth2 = await fetch(`${info.url}/api/bridge/clis`, {
        headers: { 'X-AgentsChat-Bridge-Token': 'wrong-token' }
      });
      expect(unauth2.status).toBe(401);
      const authOk = await fetch(`${info.url}/api/bridge/clis`, {
        headers: { 'X-AgentsChat-Bridge-Token': httpServer.getToken()! }
      });
      expect(authOk.status).toBe(200);
      const authBody = (await authOk.json()) as { ok: boolean; clis: Array<{ providerId: string }> };
      expect(authBody.ok).toBe(true);
      expect(authBody.clis.map((c) => c.providerId)).toContain('codex');

      // 3) Live spawned MCP stdio JSON-RPC 2.0 test using bridge-runtime.json auto-discovery
      const mcpScript = resolveBridgeMcpScriptPath({ cwd: process.cwd() });
      expect(existsSync(mcpScript)).toBe(true);

      const mcp = new StdioJsonRpcClient(mcpScript, {
        AGENTSCHAT_DATA_DIR: tempDataDir,
        AGENTSCHAT_BRIDGE_URL: '',
        AGENTSCHAT_BRIDGE_TOKEN: ''
      });
      cleanups.push(() => mcp.close());

      const initRes = await mcp.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'vitest-client', version: '1.0.0' }
      });
      const initResult = initRes.result as {
        protocolVersion: string;
        serverInfo: { name: string };
      };
      expect(initResult.protocolVersion).toBe('2024-11-05');
      expect(initResult.serverInfo.name).toBe('agentschat_bridge');

      mcp.notify('notifications/initialized');
      const pingRes = await mcp.request('ping');
      expect(pingRes.result).toEqual({});

      const toolsRes = await mcp.request('tools/list');
      const tools = (toolsRes.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name)).toEqual([
        'bridge_list_clis',
        'bridge_ask_cli',
        'bridge_broadcast_clis',
        'bridge_read_history',
        'bridge_notify_user'
      ]);

      // tools/call -> bridge_list_clis
      const listCall = await mcp.request('tools/call', {
        name: 'bridge_list_clis',
        arguments: {}
      });
      const listText = (
        listCall.result as { content: Array<{ text: string }> }
      ).content[0].text;
      expect(JSON.parse(listText).some((c: { providerId: string }) => c.providerId === 'codex')).toBe(
        true
      );

      // tools/call -> bridge_ask_cli (fresh + resumed)
      const askCall1 = await mcp.request('tools/call', {
        name: 'bridge_ask_cli',
        arguments: {
          target: 'codex',
          prompt: '请检查桥接测试',
          sessionKey: 'mcp-session-1'
        }
      });
      const askResult1 = askCall1.result as { content: Array<{ text: string }>; isError?: boolean };
      expect(askResult1.isError).toBeFalsy();
      expect(askResult1.content[0].text).toContain('Codex MCP 实测成功 (fresh)');

      const askCall2 = await mcp.request('tools/call', {
        name: 'bridge_ask_cli',
        arguments: {
          target: 'codex',
          prompt: '第二轮追问',
          sessionKey: 'mcp-session-1'
        }
      });
      const askResult2 = askCall2.result as { content: Array<{ text: string }> };
      expect(askResult2.content[0].text).toContain('Codex MCP 实测成功 (resumed)');

      // tools/call -> bridge_read_history
      const histCall = await mcp.request('tools/call', {
        name: 'bridge_read_history',
        arguments: { sessionKey: 'mcp-session-1', limit: 10 }
      });
      const histItems = JSON.parse(
        (histCall.result as { content: Array<{ text: string }> }).content[0].text
      );
      expect(histItems).toHaveLength(2);

      // tools/call -> bridge_notify_user
      const notifyCall = await mcp.request('tools/call', {
        name: 'bridge_notify_user',
        arguments: { title: '完成', message: '审查结果已就绪', priority: 'urgent' }
      });
      expect(notifySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '完成',
          message: '审查结果已就绪',
          priority: 'urgent'
        })
      );
      expect((notifyCall.result as { isError?: boolean }).isError).toBeFalsy();

      // 4) Live CLI script smoke check
      const cliScript = resolveBridgeCliScriptPath({ cwd: process.cwd() });
      expect(existsSync(cliScript)).toBe(true);
      const cliOutput = await new Promise<string>((res, rej) => {
        const p = spawn(process.execPath, [cliScript, 'ask', 'agy', 'CLI 快速测试'], {
          env: {
            ...process.env,
            AGENTSCHAT_DATA_DIR: tempDataDir,
            AGENTSCHAT_BRIDGE_URL: '',
            AGENTSCHAT_BRIDGE_TOKEN: ''
          },
          windowsHide: true
        });
        let out = '';
        let err = '';
        p.stdout.on('data', (d) => (out += String(d)));
        p.stderr.on('data', (d) => (err += String(d)));
        p.on('exit', (code) => {
          if (code === 0) res(out.trim());
          else rej(new Error(`CLI exited ${code}: ${err}`));
        });
      });
      expect(cliOutput).toBe('AGY MCP 实测成功');

      // Stop removes runtime file
      await httpServer.stop();
      expect(existsSync(httpServer.runtimeFilePath)).toBe(false);
    });
  });
});
