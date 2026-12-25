import { describe, expect, it } from 'vitest';
import type {
  AdapterRunOptions,
  AdapterRunResult,
  AdapterStreamEvent,
  CliProviderId,
  CliProviderRecord,
  ResolvedRuntimeInfo
} from '../../src/shared/types';
import type { DiscoveryResult } from '../../src/main/cli/discovery';
import {
  getLoginCommand,
  inspectProviderHealth,
  parseAgyModels,
  parseAgyServerStatus,
  parseAgyUsage,
  parseVersion,
  pingProvider,
  toggleAgyServer
} from '../../src/main/cli/health';
import { CliManager, type CliProviderStore } from '../../src/main/cli/index';
import type { RunProcessResult } from '../../src/main/cli/process-runner';

function makeRunResult(overrides: Partial<RunProcessResult> = {}): RunProcessResult {
  return {
    exitCode: 0,
    signal: null,
    stdout: '',
    stderr: '',
    latencyMs: 25,
    aborted: false,
    timedOut: false,
    ...overrides
  };
}

function makeDiscovery(
  providerId: CliProviderId,
  executablePath: string | null,
  source: DiscoveryResult['source'] = 'path'
): DiscoveryResult {
  const runtime: ResolvedRuntimeInfo | null = executablePath
    ? { executablePath, source, candidates: [{ path: executablePath, source: 'path', exists: true }] }
    : null;
  return {
    providerId,
    detectedPath: executablePath,
    source: executablePath ? source : 'none',
    runtime,
    candidates: runtime?.candidates ?? []
  };
}

describe('Health parsers', () => {
  it('parses CLI version strings cleanly', () => {
    expect(parseVersion('codex-cli 0.174.0\n')).toBe('0.174.0');
    expect(parseVersion('1.6.4')).toBe('1.6.4');
    expect(parseVersion('0.2.0-rc.2\r\n')).toBe('0.2.0-rc.2');
    expect(parseVersion('')).toBeNull();
  });

  it('parses real agy usage output into concise quota summary', () => {
    const sample = [
      'Gemini Models\tWeekly Limit Remaining\t15%\t2026-12-25T10:32:44Z',
      'Gemini Models\tFive Hour Limit Remaining\t95%\t2026-12-24T18:35:49Z',
      'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
      'Claude and GPT models\tFive Hour Limit Remaining\t100%\t'
    ].join('\n');

    const parsed = parseAgyUsage(sample);
    expect(parsed.isUnauthenticated).toBe(false);
    expect(parsed.quotaSummary).toBe('Gemini 5h 95% / 周 15% · Claude/GPT 5h 100%');
  });

  it('parses real agy models table and skips status preamble', () => {
    const sample = [
      'Fetching available models...',
      'gemini-4-neon-high\tGemini Neon (High)',
      'claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)'
    ].join('\n');

    expect(parseAgyModels(sample)).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
      { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' }
    ]);
  });

  it('parses agy server status', () => {
    expect(parseAgyServerStatus('Status: active\n')).toBe('active');
    expect(parseAgyServerStatus('Status: inactive\n')).toBe('inactive');
    expect(parseAgyServerStatus('unexpected')).toBe('unknown');
  });
});

describe('Health status transitions (5 statuses)', () => {
  it('returns disabled when provider is disabled without invoking CLI', async () => {
    let executed = false;
    const record = await inspectProviderHealth(
      { providerId: 'codex', enabled: false },
      {
        discoverProvider: async () => makeDiscovery('codex', 'C:\\npm\\codex.cmd'),
        execRuntime: async () => {
          executed = true;
          return makeRunResult();
        }
      }
    );

    expect(record.status).toBe('disabled');
    expect(executed).toBe(false);
  });

  it('returns not_found when discovery finds no executable', async () => {
    const record = await inspectProviderHealth(
      { providerId: 'dsh', enabled: true },
      {
        discoverProvider: async () => makeDiscovery('dsh', null, 'none')
      }
    );

    expect(record.status).toBe('not_found');
    expect(record.version).toBeNull();
  });

  it('returns ready for codex when login status outputs Logged in using ChatGPT on stderr', async () => {
    const record = await inspectProviderHealth(
      { providerId: 'codex', enabled: true },
      {
        env: {},
        homeDir: 'C:\\FakeHome',
        discoverProvider: async () => makeDiscovery('codex', 'C:\\npm\\codex.cmd'),
        readTextFile: () => 'model = "gpt-6.3-astra"\n',
        checkFileNonEmpty: () => true,
        execRuntime: async (_rt, args) => {
          if (args[0] === '--version') return makeRunResult({ stdout: 'codex-cli 0.174.0\n' });
          if (args[0] === 'login') return makeRunResult({ stderr: 'Logged in using ChatGPT\n' });
          return makeRunResult();
        }
      }
    );

    expect(record.status).toBe('ready');
    expect(record.version).toBe('0.174.0');
    expect(record.authStatus).toBe('authenticated');
    expect(record.authDetail).toBe('Logged in using ChatGPT');
    expect(record.models[0]).toMatchObject({ id: 'gpt-6.3-astra', isDefault: true });
  });

  it('returns needs_auth for codex when not logged in and no API key', async () => {
    const record = await inspectProviderHealth(
      { providerId: 'codex', enabled: true },
      {
        env: {},
        homeDir: 'C:\\FakeHome',
        discoverProvider: async () => makeDiscovery('codex', 'C:\\npm\\codex.cmd'),
        checkFileNonEmpty: () => false,
        readTextFile: () => null,
        execRuntime: async (_rt, args) => {
          if (args[0] === '--version') return makeRunResult({ stdout: 'codex-cli 0.174.0\n' });
          return makeRunResult({ exitCode: 1, stderr: 'Not logged in' });
        }
      }
    );

    expect(record.status).toBe('needs_auth');
    expect(record.authStatus).toBe('unauthenticated');
    expect(record.version).toBe('0.174.0');
  });

  it('returns ready for agy with quota, models, and server status', async () => {
    const record = await inspectProviderHealth(
      { providerId: 'agy', enabled: true },
      {
        discoverProvider: async () => makeDiscovery('agy', 'C:\\agy\\agy.exe'),
        execRuntime: async (_rt, args) => {
          if (args[0] === '--version') return makeRunResult({ stdout: '1.6.4\n' });
          if (args[0] === 'usage') {
            return makeRunResult({
              stdout: 'Gemini Models\tFive Hour Limit Remaining\t99%\t\n'
            });
          }
          if (args[0] === 'models') {
            return makeRunResult({ stdout: 'gemini-4-neon-high\tGemini Neon (High)\n' });
          }
          if (args[0] === 'server') {
            return makeRunResult({ stdout: 'Status: inactive\n' });
          }
          return makeRunResult();
        }
      }
    );

    expect(record.status).toBe('ready');
    expect(record.version).toBe('1.6.4');
    expect(record.quotaSummary).toBe('Gemini 5h 99%');
    expect(record.models).toHaveLength(1);
    expect(record.serverStatus).toBe('inactive');
  });

  it('returns needs_auth for dsh when credentials are missing', async () => {
    const record = await inspectProviderHealth(
      { providerId: 'dsh', enabled: true },
      {
        env: {},
        homeDir: 'C:\\NonExistentHomeForTest',
        discoverProvider: async () => makeDiscovery('dsh', 'D:\\Agents\\DSH\\dsh.cmd', 'known_dir'),
        checkFileNonEmpty: () => false,
        readTextFile: () => null,
        execRuntime: async (_rt, args) => {
          if (args[0] === '--version') return makeRunResult({ stdout: '0.2.0-rc.2\n' });
          return makeRunResult({ stdout: 'Usage: dsh --profile headless ...' });
        }
      }
    );

    expect(record.status).toBe('needs_auth');
    expect(record.authStatus).toBe('unauthenticated');
    expect(record.version).toBe('0.2.0-rc.2');
  });

  it('Layer 3 live ping records TTFT and total latency through adapter', async () => {
    const mockAdapter = {
      providerId: 'codex' as const,
      async run(
        _options: AdapterRunOptions,
        onEvent: (event: AdapterStreamEvent) => void
      ): Promise<AdapterRunResult> {
        onEvent({ type: 'session_id', sessionId: 'thread-123' });
        onEvent({ type: 'text_delta', text: 'OK' });
        return {
          text: 'OK',
          thinkingText: '',
          toolEvents: [],
          sessionId: 'thread-123',
          exitCode: 0,
          latencyMs: 50,
          rawStderr: '',
          commandSummary: 'codex exec --json'
        };
      }
    };

    const ping = await pingProvider(
      'codex',
      { executablePath: 'codex.cmd', source: 'path' },
      {},
      { getAdapter: () => mockAdapter }
    );

    expect(ping.ok).toBe(true);
    expect(ping.replyText).toBe('OK');
    expect(ping.sessionId).toBe('thread-123');
    expect(ping.ttftMs).not.toBeNull();
  });

  it('toggles agy server and verifies post-action status', async () => {
    const calls: string[][] = [];
    const res = await toggleAgyServer(
      { executablePath: 'agy.exe', source: 'path' },
      'start',
      {
        execRuntime: async (_rt, args) => {
          calls.push(args);
          if (args[1] === 'start') return makeRunResult({ stdout: 'Started server' });
          return makeRunResult({ stdout: 'Status: active' });
        }
      }
    );

    expect(calls).toEqual([
      ['server', 'start'],
      ['server', 'status']
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe('active');
  });

  it('builds login commands for all 3 providers', () => {
    expect(getLoginCommand('codex').displayCommand).toBe('codex login');
    expect(getLoginCommand('agy').displayCommand).toBe('agy login');
    expect(getLoginCommand('dsh').displayCommand).toContain('DeepSeek Harness');
  });
});

describe('CliManager state transitions', () => {
  function createMemoryStore(): CliProviderStore {
    const map = new Map<CliProviderId, CliProviderRecord>();
    for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
      map.set(id, {
        id,
        displayName: id.toUpperCase(),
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
        serverStatus: id === 'agy' ? 'unknown' : null,
        lastCheckedAt: null,
        lastError: null,
        enabled: true,
        candidates: []
      });
    }
    return {
      listCliProviders: () => Array.from(map.values()),
      getCliProvider: (id) => map.get(id) ?? null,
      upsertCliProvider: (id, patch) => {
        const next = { ...map.get(id)!, ...patch, id };
        map.set(id, next);
        return next;
      }
    };
  }

  it('emits checking -> ready events during checkAll and supports setEnabled toggle', async () => {
    const store = createMemoryStore();
    const events: string[] = [];
    const manager = new CliManager(store, {
      onEvent: (ev) => {
        if (ev.type === 'cli.status_updated') {
          events.push(`${ev.provider.id}:${ev.provider.status}`);
        } else if (ev.type === 'cli.check_all_state') {
          events.push(`all:${ev.checking}`);
        }
      },
      healthDeps: {
        env: { OPENAI_API_KEY: 'test-key-present', DEEPSEEK_API_KEY: 'test-key-present' },
        homeDir: 'C:\\FakeHome',
        discoverProvider: async (id) => makeDiscovery(id, `C:\\bin\\${id}.exe`),
        execRuntime: async (_rt, args) => {
          if (args[0] === '--version') return makeRunResult({ stdout: '1.0.0' });
          if (args[0] === 'usage') {
            return makeRunResult({ stdout: 'Gemini Models\tFive Hour Limit Remaining\t100%\t' });
          }
          if (args[0] === 'server') return makeRunResult({ stdout: 'Status: inactive' });
          return makeRunResult({ stdout: 'ok' });
        }
      }
    });

    const results = await manager.checkAll();
    expect(results.every((r) => r.status === 'ready')).toBe(true);
    expect(events[0]).toBe('agy:checking');
    expect(events).toContain('all:true');
    expect(events).toContain('all:false');
    expect(manager.isProviderReady('codex')).toBe(true);

    const disabled = await manager.setEnabled('codex', false);
    expect(disabled.status).toBe('disabled');
    expect(manager.isProviderReady('codex')).toBe(false);
  });
});
