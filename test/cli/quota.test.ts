import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CliManager,
  QuotaPoller,
  formatCodexQuotaSummary,
  formatDshQuotaSummary,
  parseAgyUsageQuota,
  readCodexQuotaFromSessions,
  readDshQuotaFromUsageFile,
  type CliProviderStore
} from '../../src/main/cli';
import type { DiscoveryResult } from '../../src/main/cli/discovery';
import type { RunProcessResult } from '../../src/main/cli/process-runner';
import type {
  AppStreamEvent,
  CliProviderId,
  CliProviderRecord,
  ProviderQuotaSnapshot
} from '../../src/shared/types';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

describe('parseAgyUsageQuota', () => {
  it('parses unordered 4-line real agy usage output with 0% and empty reset column', () => {
    const now = new Date('2026-12-24T19:00:00Z');
    const raw = [
      'Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-24T18:43:43Z',
      'Gemini Models\tWeekly Limit Remaining\t4%\t2026-12-25T10:32:44Z',
      'Claude and GPT models\tWeekly Limit Remaining\t100%\t',
      'Gemini Models\tFive Hour Limit Remaining\t50%\t2026-12-24T20:35:49Z'
    ].join('\n');

    const res = parseAgyUsageQuota(raw, now);
    expect(res.isUnauthenticated).toBe(false);
    expect(res.quota.providerId).toBe('agy');
    expect(res.quota.source).toBe('cli_usage');
    expect(res.quota.error).toBeNull();
    expect(res.quota.fetchedAt).toBe('2026-12-24T19:00:00.000Z');

    // Sorted into canonical UI order regardless of input row order
    expect(res.quota.buckets.map((b) => b.id)).toEqual([
      'gemini_5h',
      'gemini_weekly',
      'claude_gpt_5h',
      'claude_gpt_weekly'
    ]);

    const [g5h, gWeek, c5h, cWeek] = res.quota.buckets;
    expect(g5h).toMatchObject({
      id: 'gemini_5h',
      label: 'Gemini 5小时',
      kind: 'percentage',
      remainingPercent: 50,
      usedPercent: 50,
      windowMinutes: 300,
      resetsAt: '2026-12-24T20:35:49.000Z',
      resetPassed: false
    });
    expect(gWeek).toMatchObject({
      id: 'gemini_weekly',
      remainingPercent: 4,
      usedPercent: 96,
      windowMinutes: 10080,
      resetPassed: false
    });
    // 0% must not be skipped or treated as falsy
    expect(c5h).toMatchObject({
      id: 'claude_gpt_5h',
      remainingPercent: 0,
      usedPercent: 100,
      resetsAt: '2026-12-24T18:43:43.000Z',
      resetPassed: true
    });
    // Empty 4th column (`100%\t`) preserves column indexing cleanly
    expect(cWeek).toMatchObject({
      id: 'claude_gpt_weekly',
      remainingPercent: 100,
      usedPercent: 0,
      resetsAt: null,
      resetPassed: false
    });

    expect(res.quotaSummary).toBe('Gemini 5h 50% / 周 4% · Claude/GPT 5h 0% / 周 100%');
  });

  it('strips ANSI escapes and detects unauthenticated output', () => {
    const ansiUnauth = '\u001b[31mError: Not logged in. Please run agy login.\u001b[0m';
    const res = parseAgyUsageQuota(ansiUnauth, new Date('2026-12-24T12:00:00Z'));
    expect(res.isUnauthenticated).toBe(true);
    expect(res.quota.source).toBe('unavailable');
    expect(res.quota.buckets).toEqual([]);
    expect(res.quotaSummary).toBeNull();
  });

  it('returns unavailable when output is empty or unparseable', () => {
    const emptyRes = parseAgyUsageQuota('   \n');
    expect(emptyRes.isUnauthenticated).toBe(false);
    expect(emptyRes.quota.source).toBe('unavailable');
    expect(emptyRes.quotaSummary).toBeNull();

    const garbageRes = parseAgyUsageQuota('unexpected line without tabs');
    expect(garbageRes.isUnauthenticated).toBe(false);
    expect(garbageRes.quota.source).toBe('unavailable');
    expect(garbageRes.quotaSummary).toBeNull();
  });
});

describe('readCodexQuotaFromSessions', () => {
  const tempDirs: string[] = [];

  function makeCodexHome(): string {
    const dir = mkdtempSync(join(tmpdir(), 'agentschat-codex-quota-'));
    tempDirs.push(dir);
    return dir;
  }

  function writeRollout(
    codexHome: string,
    relPath: string,
    lines: string[],
    mtimeSec?: number
  ): string {
    const full = join(codexHome, 'sessions', relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, lines.join('\n') + '\n', 'utf8');
    if (mtimeSec !== undefined) {
      const d = new Date(mtimeSec * 1000);
      utimesSync(full, d, d);
    }
    return full;
  }

  function tokenCountLine(rateLimits: Record<string, unknown> | null, timestamp = '2026-12-24T14:08:59.951Z'): string {
    return JSON.stringify({
      timestamp,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: rateLimits
      }
    });
  }

  afterEach(() => {
    while (tempDirs.length) {
      const d = tempDirs.pop()!;
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('returns unavailable fallback when sessions directory is missing or empty', () => {
    const missingHome = join(tmpdir(), `missing-codex-${Date.now()}`);
    const snap = readCodexQuotaFromSessions(missingHome, new Date('2026-12-24T15:00:00Z'));
    expect(snap.providerId).toBe('codex');
    expect(snap.source).toBe('unavailable');
    expect(snap.buckets).toEqual([]);
    expect(snap.error).toContain('暂无本地会话额度记录');
    expect(formatCodexQuotaSummary(snap)).toBeNull();
  });

  it('scans newest files first, skips rate_limits: null, prefers limit_id=codex, computes remainingPercent & resetPassed', () => {
    const codexHome = makeCodexHome();
    const now = new Date('2026-12-24T15:00:00Z');
    const pastResetSec = Math.floor(new Date('2026-12-24T14:30:00Z').getTime() / 1000);
    const futureResetSec = Math.floor(new Date('2026-12-28T00:00:00Z').getTime() / 1000);

    // Older file (should not override newer file)
    writeRollout(
      codexHome,
      '2026/12/23/rollout-old.jsonl',
      [
        tokenCountLine({
          limit_id: 'codex',
          primary: { used_percent: 99, window_minutes: 300, resets_at: futureResetSec },
          secondary: { used_percent: 99, window_minutes: 10080, resets_at: futureResetSec },
          plan_type: 'pro'
        })
      ],
      1798000000
    );

    // Newer file: has non-codex limit_id at the bottom, codex limit_id above it, and rate_limits: null at very end
    writeRollout(
      codexHome,
      '2026/12/24/rollout-new.jsonl',
      [
        tokenCountLine(
          {
            limit_id: 'codex',
            primary: { used_percent: 1.5, window_minutes: 300, resets_at: pastResetSec },
            secondary: { used_percent: 96, window_minutes: 10080, resets_at: futureResetSec },
            credits: { has_credits: true, unlimited: false, balance: '12.50' },
            plan_type: 'plus'
          },
          '2026-12-24T14:08:59.951Z'
        ),
        tokenCountLine(
          {
            limit_id: 'other_bucket',
            primary: { used_percent: 50, window_minutes: 300, resets_at: futureResetSec },
            plan_type: 'plus'
          },
          '2026-12-24T14:09:10.000Z'
        ),
        tokenCountLine(null, '2026-12-24T14:09:20.000Z'),
        'not valid json line'
      ],
      1798100000
    );

    const snap = readCodexQuotaFromSessions(codexHome, now);
    expect(snap.source).toBe('local_session_telemetry');
    expect(snap.sourceDetail).toBe('rollout-new.jsonl');
    expect(snap.planLabel).toBe('ChatGPT Plus');
    expect(snap.snapshotAt).toBe('2026-12-24T14:08:59.951Z');
    expect(snap.buckets).toHaveLength(3);

    expect(snap.buckets[0]).toMatchObject({
      id: 'codex_primary',
      label: '5小时窗口',
      kind: 'percentage',
      usedPercent: 1.5,
      remainingPercent: 98.5,
      windowMinutes: 300,
      resetsAt: new Date(pastResetSec * 1000).toISOString(),
      resetPassed: true
    });
    expect(snap.buckets[1]).toMatchObject({
      id: 'codex_secondary',
      label: '周窗口',
      kind: 'percentage',
      usedPercent: 96,
      remainingPercent: 4,
      windowMinutes: 10080,
      resetsAt: new Date(futureResetSec * 1000).toISOString(),
      resetPassed: false
    });
    expect(snap.buckets[2]).toMatchObject({
      id: 'codex_credits',
      label: 'Credits 余额',
      kind: 'balance',
      balanceAmount: 12.5,
      currency: 'USD'
    });

    expect(formatCodexQuotaSummary(snap)).toBe('5h 已重置 / 周 4%');
  });

  it('reads only the last 256KB tail of large rollout files and skips events older than 5 newest files', () => {
    const codexHome = makeCodexHome();
    const now = new Date('2026-12-24T15:00:00Z');
    const futureResetSec = Math.floor(new Date('2026-12-29T00:00:00Z').getTime() / 1000);

    // Create 6 rollout files: oldest (#0) has telemetry, 5 newer (#1..#5) have only null rate_limits -> should NOT inspect #0
    writeRollout(
      codexHome,
      '2026/12/20/rollout-0.jsonl',
      [
        tokenCountLine({
          limit_id: 'codex',
          primary: { used_percent: 25, window_minutes: 300, resets_at: futureResetSec }
        })
      ],
      1797000000
    );
    for (let i = 1; i <= 5; i++) {
      writeRollout(
        codexHome,
        `2026/12/24/rollout-${i}.jsonl`,
        [tokenCountLine(null)],
        1798000000 + i * 100
      );
    }

    const cappedSnap = readCodexQuotaFromSessions(codexHome, now);
    expect(cappedSnap.source).toBe('unavailable');

    // Now test >256KB file tail reading on newest file
    const fillerLine = JSON.stringify({ type: 'log', text: 'x'.repeat(250) });
    const bigLines: string[] = [];
    // Early line (>300KB from EOF) should NOT be read
    bigLines.push(
      tokenCountLine({
        limit_id: 'codex',
        primary: { used_percent: 80, window_minutes: 300, resets_at: futureResetSec }
      })
    );
    for (let i = 0; i < 1200; i++) {
      bigLines.push(fillerLine);
    }
    // Tail line within last 256KB SHOULD be read
    bigLines.push(
      tokenCountLine({
        limit_id: 'codex',
        primary: { used_percent: 12, window_minutes: 300, resets_at: futureResetSec },
        plan_type: 'pro'
      })
    );
    writeRollout(codexHome, '2026/12/24/rollout-big.jsonl', bigLines, 1799000000);

    const bigSnap = readCodexQuotaFromSessions(codexHome, now);
    expect(bigSnap.source).toBe('local_session_telemetry');
    expect(bigSnap.sourceDetail).toBe('rollout-big.jsonl');
    expect(bigSnap.planLabel).toBe('ChatGPT Pro');
    expect(bigSnap.buckets[0]?.remainingPercent).toBe(88);
  });
});

describe('readDshQuotaFromUsageFile', () => {
  const tempDirs: string[] = [];

  function makeDshHome(usagePayload: unknown): string {
    const dir = mkdtempSync(join(tmpdir(), 'agentschat-dsh-quota-'));
    tempDirs.push(dir);
    writeFileSync(
      join(dir, '.dshw-usage.json'),
      typeof usagePayload === 'string' ? usagePayload : JSON.stringify(usagePayload),
      'utf8'
    );
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('uses todayUsage when date matches local today and resolves CNY currency from active book', () => {
    const now = new Date(2026, 11, 24, 15, 30, 0); // local 2026-12-24
    const dshHome = makeDshHome({
      lastBalance: 72.988212,
      date: '2026-12-24',
      todayUsage: 1.45,
      history: { '2026-12-23': 3.2 },
      accounting: {
        active: 'bd52f96396e224bac5369ef6-CNY',
        books: {
          'bd52f96396e224bac5369ef6-CNY': { currency: 'CNY' }
        }
      }
    });

    const snap = readDshQuotaFromUsageFile(dshHome, now);
    expect(snap.providerId).toBe('dsh');
    expect(snap.source).toBe('local_usage_file');
    expect(snap.buckets).toEqual([
      {
        id: 'dsh_balance',
        label: '账户余额',
        kind: 'balance',
        balanceAmount: 72.988212,
        currency: 'CNY',
        todayUsage: 1.45,
        resetPolicyNote: '按量计费 · 无固定周期重置'
      }
    ]);
    expect(formatDshQuotaSummary(snap)).toBe('账户余额 ¥72.99');
  });

  it('falls back to history[todayStr] or 0 when file date is stale and resolves USD suffix', () => {
    const now = new Date(2026, 11, 24, 10, 0, 0); // local 2026-12-24
    const dshHomeStaleZero = makeDshHome({
      lastBalance: 18.5,
      date: '2026-12-20',
      todayUsage: 9.99,
      history: { '2026-12-20': 9.99 },
      accounting: {
        active: 'acct-123-USD'
      }
    });

    const snapZero = readDshQuotaFromUsageFile(dshHomeStaleZero, now);
    expect(snapZero.buckets[0]).toMatchObject({
      balanceAmount: 18.5,
      currency: 'USD',
      todayUsage: 0,
      resetPolicyNote: '按量计费 · 无固定周期重置'
    });
    expect(formatDshQuotaSummary(snapZero)).toBe('账户余额 $18.50');

    const dshHomeFromHistory = makeDshHome({
      lastBalance: 20,
      date: '2026-12-20',
      todayUsage: 9.99,
      history: { '2026-12-24': 2.34 }
    });
    const snapHist = readDshQuotaFromUsageFile(dshHomeFromHistory, now);
    expect(snapHist.buckets[0]?.todayUsage).toBe(2.34);
    expect(snapHist.buckets[0]?.currency).toBe('CNY');
  });

  it('handles missing or malformed .dshw-usage.json safely', () => {
    const missing = readDshQuotaFromUsageFile(join(tmpdir(), `missing-dsh-${Date.now()}`));
    expect(missing.source).toBe('unavailable');
    expect(missing.buckets).toEqual([]);

    const badJsonHome = makeDshHome('{broken json');
    const bad = readDshQuotaFromUsageFile(badJsonHome);
    expect(bad.source).toBe('unavailable');
    expect(bad.error).toContain('JSON');
  });
});

describe('QuotaPoller & CliManager.refreshQuotas', () => {
  it('coalesces concurrent refreshOne and refreshAll calls without overlapping runs', async () => {
    let allCount = 0;
    const oneCounts: Record<string, number> = { agy: 0, codex: 0, dsh: 0 };

    const poller = new QuotaPoller({
      getIntervalSec: () => 60,
      refreshAll: async () => {
        allCount++;
        await delay(30);
      },
      refreshOne: async (id) => {
        oneCounts[id] = (oneCounts[id] ?? 0) + 1;
        await delay(30);
      }
    });

    await Promise.all([poller.refreshAll(), poller.refreshAll(), poller.refreshAll()]);
    expect(allCount).toBe(1);

    await Promise.all([
      poller.refreshOne('agy'),
      poller.refreshOne('agy'),
      poller.refreshOne('codex')
    ]);
    expect(oneCounts.agy).toBe(1);
    expect(oneCounts.codex).toBe(1);

    // Next sequential call runs cleanly after previous settled
    await poller.refreshAll();
    expect(allCount).toBe(2);
    poller.stop();
  });

  it('pauses timer when hidden and triggers immediate catch-up refresh on resume when stale', async () => {
    let allCount = 0;
    let intervalSec = 0;

    const poller = new QuotaPoller({
      getIntervalSec: () => intervalSec,
      refreshAll: async () => {
        allCount++;
      },
      refreshOne: async () => {}
    });

    poller.start();
    // intervalSec = 0 (manual-only) -> pause/resume does not fire
    poller.pause();
    poller.resume();
    await delay(20);
    expect(allCount).toBe(0);

    // Switch to active interval, pause, then resume -> lastRefreshAtMs === 0 triggers immediate refreshAll
    intervalSec = 60;
    poller.setIntervalSec(60);
    poller.pause();
    poller.resume();
    await delay(20);
    expect(allCount).toBe(1);

    // Second pause/resume within 60s should NOT double-trigger immediately
    poller.pause();
    poller.resume();
    await delay(20);
    expect(allCount).toBe(1);

    poller.stop();
  });

  it('CliManager.refreshQuotas updates quota & emits cli.quota_updated while coalescing concurrent calls', async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'agentschat-climgr-quota-'));
    try {
      mkdirSync(join(tempHome, '.codex', 'sessions', '2026', '12', '24'), { recursive: true });
      writeFileSync(
        join(tempHome, '.codex', 'sessions', '2026', '12', '24', 'rollout-1.jsonl'),
        JSON.stringify({
          timestamp: '2026-12-24T14:00:00Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            rate_limits: {
              limit_id: 'codex',
              primary: { used_percent: 10, window_minutes: 300, resets_at: 1898137846 },
              plan_type: 'plus'
            }
          }
        }) + '\n',
        'utf8'
      );
      mkdirSync(join(tempHome, '.dsh'), { recursive: true });
      writeFileSync(
        join(tempHome, '.dsh', '.dshw-usage.json'),
        JSON.stringify({ lastBalance: 55.5, date: '2026-12-24', todayUsage: 0.5 }),
        'utf8'
      );

      const map = new Map<CliProviderId, CliProviderRecord>();
      for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
        map.set(id, {
          id,
          displayName: id.toUpperCase(),
          configuredPath: null,
          detectedPath: `/bin/${id}`,
          discoverySource: 'path',
          resolvedRuntime: { executablePath: `/bin/${id}`, source: 'path' },
          version: '1.0.0',
          status: 'ready',
          authStatus: 'authenticated',
          authDetail: 'OK',
          quotaSummary: null,
          quota: null,
          models: [],
          serverStatus: id === 'agy' ? 'inactive' : null,
          lastCheckedAt: null,
          lastError: null,
          enabled: true,
          candidates: []
        });
      }

      let quotaUpdateCalls = 0;
      const store: CliProviderStore = {
        listCliProviders: () => Array.from(map.values()),
        getCliProvider: (id) => map.get(id) ?? null,
        upsertCliProvider: (id, patch) => {
          const next = { ...map.get(id)!, ...patch, id };
          map.set(id, next);
          return next;
        },
        updateProviderQuota: (id: CliProviderId, quota: ProviderQuotaSnapshot | null, quotaSummary: string | null) => {
          quotaUpdateCalls++;
          const next = { ...map.get(id)!, quota, quotaSummary };
          map.set(id, next);
          return next;
        }
      };

      let agyUsageSpawns = 0;
      const events: AppStreamEvent[] = [];
      const manager = new CliManager(store, {
        onEvent: (ev) => events.push(ev),
        healthDeps: {
          env: {},
          homeDir: tempHome,
          discoverProvider: async (id): Promise<DiscoveryResult> => ({
            providerId: id,
            detectedPath: `/bin/${id}`,
            source: 'path',
            runtime: { executablePath: `/bin/${id}`, source: 'path' },
            candidates: []
          }),
          execRuntime: async (_rt, args): Promise<RunProcessResult> => {
            if (args[0] === 'usage') {
              agyUsageSpawns++;
              await delay(25);
              return {
                exitCode: 0,
                signal: null,
                stdout: 'Gemini Models\tFive Hour Limit Remaining\t80%\t2026-12-25T00:00:00Z\n',
                stderr: '',
                latencyMs: 25,
                aborted: false,
                timedOut: false
              };
            }
            return {
              exitCode: 0,
              signal: null,
              stdout: '',
              stderr: '',
              latencyMs: 5,
              aborted: false,
              timedOut: false
            };
          }
        }
      });

      const [r1, r2] = await Promise.all([manager.refreshQuotas(), manager.refreshQuotas()]);
      expect(agyUsageSpawns).toBe(1);
      expect(quotaUpdateCalls).toBe(3);
      expect(r1).toHaveLength(3);
      expect(r2.find((p) => p.id === 'agy')?.quota?.buckets[0]?.remainingPercent).toBe(80);
      expect(r2.find((p) => p.id === 'codex')?.quota?.buckets[0]?.remainingPercent).toBe(90);
      expect(r2.find((p) => p.id === 'dsh')?.quota?.buckets[0]?.balanceAmount).toBe(55.5);
      expect(r2.every((p) => p.status === 'ready')).toBe(true);

      const quotaEvents = events.filter((e) => e.type === 'cli.quota_updated');
      expect(quotaEvents.map((e) => e.providerId).sort()).toEqual(['agy', 'codex', 'dsh']);
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});
