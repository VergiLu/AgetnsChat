import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type {
  CliProviderId,
  ProviderQuotaSnapshot,
  QuotaBucket
} from '../../shared/types';
import { stripAnsi } from './process-runner';

const CODEX_TAIL_READ_BYTES = 262_144; // 256 KB
const CODEX_MAX_INSPECT_FILES = 5;

const AGY_BUCKET_ORDER: Record<string, number> = {
  gemini_5h: 0,
  gemini_weekly: 1,
  claude_gpt_5h: 2,
  claude_gpt_weekly: 3
};

function clampPercent(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val * 100) / 100));
}

function defaultReadTextFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export interface ParsedAgyUsageResult {
  quota: ProviderQuotaSnapshot;
  quotaSummary: string | null;
  isUnauthenticated: boolean;
}

/**
 * Parses `agy usage` TSV output into structured QuotaBuckets + legacy quotaSummary.
 * Preserves empty trailing columns (e.g. `100%\t`) and handles `0%` accurately.
 */
export function parseAgyUsageQuota(
  rawOutput: string,
  now: Date = new Date()
): ParsedAgyUsageResult {
  const fetchedAt = now.toISOString();
  const nowMs = now.getTime();
  const clean = stripAnsi(rawOutput).trim();

  if (!clean) {
    return {
      quota: {
        providerId: 'agy',
        planLabel: null,
        buckets: [],
        source: 'unavailable',
        sourceDetail: 'agy usage',
        fetchedAt,
        snapshotAt: null,
        error: 'AGY 额度输出为空'
      },
      quotaSummary: null,
      isUnauthenticated: false
    };
  }

  if (/not logged in|unauthenticated|please run.*login|sign in required|unauthorized/i.test(clean)) {
    return {
      quota: {
        providerId: 'agy',
        planLabel: null,
        buckets: [],
        source: 'unavailable',
        sourceDetail: 'agy usage',
        fetchedAt,
        snapshotAt: null,
        error: 'AGY 未登录'
      },
      quotaSummary: null,
      isUnauthenticated: true
    };
  }

  const bucketMap = new Map<string, QuotaBucket>();
  let gemini5hPct: string | null = null;
  let geminiWeeklyPct: string | null = null;
  let claude5hPct: string | null = null;
  let claudeWeeklyPct: string | null = null;

  for (const rawLine of clean.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    // Do NOT filter(Boolean): empty 4th column (`100%\t`) must preserve column indices.
    const parts = rawLine.split('\t').map((p) => p.trim());
    if (parts.length < 3) continue;

    const bucketCol = parts[0];
    const periodCol = parts[1];
    const pctCol = parts[2];
    const resetCol = parts[3] ?? '';

    const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(pctCol);
    if (!pctMatch) continue;

    const rawRemaining = Number(pctMatch[1]);
    if (!Number.isFinite(rawRemaining)) continue;

    const remainingPercent = clampPercent(rawRemaining);
    const usedPercent = clampPercent(100 - remainingPercent);
    const pctLabel = `${pctMatch[1]}%`;

    let resetsAt: string | null = null;
    let resetPassed = false;
    if (resetCol) {
      const parsedMs = Date.parse(resetCol);
      if (Number.isFinite(parsedMs)) {
        resetsAt = new Date(parsedMs).toISOString();
        resetPassed = parsedMs <= nowMs;
      }
    }

    let id: string | null = null;
    let label = '';
    let windowMinutes: number | null = null;

    if (/gemini/i.test(bucketCol)) {
      if (/five hour|5\s*h/i.test(periodCol)) {
        id = 'gemini_5h';
        label = 'Gemini 5小时';
        windowMinutes = 300;
        gemini5hPct = pctLabel;
      } else if (/week/i.test(periodCol)) {
        id = 'gemini_weekly';
        label = 'Gemini 周额度';
        windowMinutes = 10080;
        geminiWeeklyPct = pctLabel;
      }
    } else if (/claude|gpt/i.test(bucketCol)) {
      if (/five hour|5\s*h/i.test(periodCol)) {
        id = 'claude_gpt_5h';
        label = 'Claude/GPT 5小时';
        windowMinutes = 300;
        claude5hPct = pctLabel;
      } else if (/week/i.test(periodCol)) {
        id = 'claude_gpt_weekly';
        label = 'Claude/GPT 周额度';
        windowMinutes = 10080;
        claudeWeeklyPct = pctLabel;
      }
    }

    if (!id) continue;

    bucketMap.set(id, {
      id,
      label,
      kind: 'percentage',
      remainingPercent,
      usedPercent,
      windowMinutes,
      resetsAt,
      resetPassed
    });
  }

  const buckets = Array.from(bucketMap.values()).sort(
    (a, b) => (AGY_BUCKET_ORDER[a.id] ?? 99) - (AGY_BUCKET_ORDER[b.id] ?? 99)
  );

  const segments: string[] = [];
  if (gemini5hPct !== null || geminiWeeklyPct !== null) {
    const details = [
      gemini5hPct !== null ? `5h ${gemini5hPct}` : null,
      geminiWeeklyPct !== null ? `周 ${geminiWeeklyPct}` : null
    ]
      .filter(Boolean)
      .join(' / ');
    segments.push(`Gemini ${details}`);
  }
  if (claude5hPct !== null || claudeWeeklyPct !== null) {
    const details = [
      claude5hPct !== null ? `5h ${claude5hPct}` : null,
      claudeWeeklyPct !== null && claudeWeeklyPct !== claude5hPct
        ? `周 ${claudeWeeklyPct}`
        : null
    ]
      .filter(Boolean)
      .join(' / ');
    segments.push(`Claude/GPT ${details}`);
  }

  const quotaSummary = segments.length > 0 ? segments.join(' · ') : null;

  if (buckets.length === 0) {
    return {
      quota: {
        providerId: 'agy',
        planLabel: null,
        buckets: [],
        source: 'unavailable',
        sourceDetail: 'agy usage',
        fetchedAt,
        snapshotAt: null,
        error: '未能解析 AGY 额度数据'
      },
      quotaSummary: null,
      isUnauthenticated: false
    };
  }

  return {
    quota: {
      providerId: 'agy',
      planLabel: null,
      buckets,
      source: 'cli_usage',
      sourceDetail: 'agy usage',
      fetchedAt,
      snapshotAt: fetchedAt,
      error: null
    },
    quotaSummary,
    isUnauthenticated: false
  };
}

interface RolloutFileEntry {
  path: string;
  mtimeMs: number;
}

function collectRolloutFiles(dir: string, out: RolloutFileEntry[]): void {
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        collectRolloutFiles(fullPath, out);
      } else if (entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)) {
        try {
          const st = statSync(fullPath);
          out.push({ path: fullPath, mtimeMs: st.mtimeMs });
        } catch {
          // Ignore unreadable rollout file
        }
      }
    }
  } catch {
    // Ignore unreadable directory
  }
}

function readTailFromFile(filePath: string, maxBytes: number = CODEX_TAIL_READ_BYTES): string {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const st = fstatSync(fd);
    const size = st.size;
    if (size <= 0) return '';

    const start = Math.max(0, size - maxBytes);
    const readLen = size - start;
    const buf = Buffer.alloc(readLen);
    const bytesRead = readSync(fd, buf, 0, readLen, start);
    let text = buf.subarray(0, bytesRead).toString('utf8');

    // If we sought past byte 0, drop the truncated leading line
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      if (firstNewline === -1) return '';
      text = text.slice(firstNewline + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function mapCodexPlanLabel(planType: unknown): string | null {
  if (typeof planType !== 'string') return null;
  const trimmed = planType.trim();
  if (!trimmed) return null;
  switch (trimmed.toLowerCase()) {
    case 'plus':
      return 'ChatGPT Plus';
    case 'pro':
      return 'ChatGPT Pro';
    case 'team':
      return 'ChatGPT Team';
    default:
      return trimmed;
  }
}

function mapCodexWindowBucket(
  rawWin: unknown,
  id: string,
  defaultLabel: string,
  nowMs: number
): QuotaBucket | null {
  if (!rawWin || typeof rawWin !== 'object') return null;
  const win = rawWin as Record<string, unknown>;
  const rawUsed = Number(win.used_percent);
  if (!Number.isFinite(rawUsed)) return null;

  const usedPercent = clampPercent(rawUsed);
  const remainingPercent = clampPercent(100 - usedPercent);
  const windowMinutes =
    typeof win.window_minutes === 'number' && Number.isFinite(win.window_minutes)
      ? win.window_minutes
      : null;

  let label = defaultLabel;
  if (windowMinutes === 300) label = '5小时窗口';
  else if (windowMinutes === 10080) label = '周窗口';
  else if (windowMinutes !== null && windowMinutes > 0) label = `${windowMinutes}m 窗口`;

  let resetsAt: string | null = null;
  let resetPassed = false;
  const rawReset = Number(win.resets_at);
  if (Number.isFinite(rawReset) && rawReset > 0) {
    const ms = rawReset > 1e12 ? rawReset : rawReset * 1000;
    resetsAt = new Date(ms).toISOString();
    resetPassed = ms <= nowMs;
  }

  return {
    id,
    label,
    kind: 'percentage',
    remainingPercent,
    usedPercent,
    windowMinutes,
    resetsAt,
    resetPassed
  };
}

interface CodexTelemetryMatch {
  eventTimestamp: string | null;
  rateLimits: Record<string, unknown>;
  file: RolloutFileEntry;
}

/**
 * Zero-token Codex quota reader: inspects up to 5 newest `rollout-*.jsonl` files under
 * `<codexHome>/sessions`, reading at most the last 256 KB from EOF and scanning bottom-to-top.
 */
export function readCodexQuotaFromSessions(
  codexHome?: string,
  now: Date = new Date()
): ProviderQuotaSnapshot {
  const fetchedAt = now.toISOString();
  const nowMs = now.getTime();
  const resolvedHome = codexHome?.trim() || process.env.CODEX_HOME?.trim() || join(homedir(), '.codex');
  const sessionsDir = join(resolvedHome, 'sessions');

  if (!existsSync(sessionsDir)) {
    return {
      providerId: 'codex',
      planLabel: null,
      buckets: [],
      source: 'unavailable',
      sourceDetail: null,
      fetchedAt,
      snapshotAt: null,
      error: '暂无本地会话额度记录（调用一次 Codex 后自动同步）'
    };
  }

  const files: RolloutFileEntry[] = [];
  collectRolloutFiles(sessionsDir, files);
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const candidates = files.slice(0, CODEX_MAX_INSPECT_FILES);
  let preferredMatch: CodexTelemetryMatch | null = null;
  let fallbackMatch: CodexTelemetryMatch | null = null;

  for (const file of candidates) {
    const tailText = readTailFromFile(file.path, CODEX_TAIL_READ_BYTES);
    if (!tailText) continue;

    const lines = tailText.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const trimmed = lines[i].trim();
      if (!trimmed || !trimmed.includes('token_count')) continue;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }

      if (parsed.type !== 'event_msg') continue;
      const payload = parsed.payload as Record<string, unknown> | undefined;
      if (!payload || payload.type !== 'token_count') continue;

      const rateLimits = payload.rate_limits as Record<string, unknown> | null | undefined;
      if (!rateLimits || typeof rateLimits !== 'object') continue;
      if (!rateLimits.primary && !rateLimits.secondary) continue;

      const match: CodexTelemetryMatch = {
        eventTimestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : null,
        rateLimits,
        file
      };

      if (rateLimits.limit_id === 'codex') {
        preferredMatch = match;
        break;
      }
      if (!fallbackMatch) {
        fallbackMatch = match;
      }
    }

    if (preferredMatch) break;
  }

  const chosen = preferredMatch ?? fallbackMatch;
  if (!chosen) {
    return {
      providerId: 'codex',
      planLabel: null,
      buckets: [],
      source: 'unavailable',
      sourceDetail: null,
      fetchedAt,
      snapshotAt: null,
      error: '暂无本地会话额度记录（调用一次 Codex 后自动同步）'
    };
  }

  const { rateLimits, eventTimestamp, file } = chosen;
  const buckets: QuotaBucket[] = [];

  const primary = mapCodexWindowBucket(rateLimits.primary, 'codex_primary', '5小时窗口', nowMs);
  if (primary) buckets.push(primary);

  const secondary = mapCodexWindowBucket(rateLimits.secondary, 'codex_secondary', '周窗口', nowMs);
  if (secondary) buckets.push(secondary);

  const credits = rateLimits.credits as Record<string, unknown> | undefined;
  if (credits && credits.has_credits === true) {
    const balance = Number(credits.balance);
    if (Number.isFinite(balance) && balance > 0) {
      buckets.push({
        id: 'codex_credits',
        label: 'Credits 余额',
        kind: 'balance',
        balanceAmount: balance,
        currency: 'USD',
        resetPolicyNote: '附加额度'
      });
    }
  }

  let snapshotAt: string | null = null;
  if (eventTimestamp) {
    const parsedTs = Date.parse(eventTimestamp);
    snapshotAt = Number.isFinite(parsedTs) ? new Date(parsedTs).toISOString() : null;
  }
  if (!snapshotAt) {
    snapshotAt = new Date(file.mtimeMs).toISOString();
  }

  return {
    providerId: 'codex',
    planLabel: mapCodexPlanLabel(rateLimits.plan_type),
    buckets,
    source: 'local_session_telemetry',
    sourceDetail: basename(file.path),
    fetchedAt,
    snapshotAt,
    error: null
  };
}

export function formatCodexQuotaSummary(snapshot: ProviderQuotaSnapshot): string | null {
  if (snapshot.source === 'unavailable' || snapshot.buckets.length === 0) {
    return null;
  }

  const parts: string[] = [];
  for (const b of snapshot.buckets) {
    if (b.kind === 'percentage' && typeof b.remainingPercent === 'number') {
      const shortLabel = b.id === 'codex_primary' ? '5h' : b.id === 'codex_secondary' ? '周' : b.label;
      if (b.resetPassed) {
        parts.push(`${shortLabel} 已重置`);
      } else {
        parts.push(`${shortLabel} ${Math.round(b.remainingPercent)}%`);
      }
    }
  }

  return parts.length > 0 ? parts.join(' / ') : null;
}

function formatLocalDateYmd(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Zero-token DSH balance & daily usage reader from `<dshHome>/.dshw-usage.json`.
 */
export function readDshQuotaFromUsageFile(
  dshHome?: string,
  now: Date = new Date(),
  readTextFile?: (filePath: string) => string | null
): ProviderQuotaSnapshot {
  const fetchedAt = now.toISOString();
  const resolvedHome = dshHome?.trim() || process.env.DSH_HOME?.trim() || join(homedir(), '.dsh');
  const filePath = join(resolvedHome, '.dshw-usage.json');

  const raw = readTextFile ? readTextFile(filePath) : defaultReadTextFile(filePath);
  if (!raw) {
    return {
      providerId: 'dsh',
      planLabel: null,
      buckets: [],
      source: 'unavailable',
      sourceDetail: null,
      fetchedAt,
      snapshotAt: null,
      error: '未检测到本地 DSH 用量记录'
    };
  }

  let parsed: {
    lastBalance?: unknown;
    date?: unknown;
    todayUsage?: unknown;
    history?: Record<string, unknown>;
    accounting?: {
      active?: unknown;
      books?: Record<string, { currency?: unknown }>;
    };
  };

  try {
    parsed = JSON.parse(raw) as typeof parsed;
  } catch {
    return {
      providerId: 'dsh',
      planLabel: null,
      buckets: [],
      source: 'unavailable',
      sourceDetail: '.dshw-usage.json',
      fetchedAt,
      snapshotAt: null,
      error: 'DSH 用量文件 JSON 解析失败'
    };
  }

  const balanceAmount = Number(parsed.lastBalance);
  if (parsed.lastBalance === null || parsed.lastBalance === undefined || !Number.isFinite(balanceAmount)) {
    return {
      providerId: 'dsh',
      planLabel: null,
      buckets: [],
      source: 'unavailable',
      sourceDetail: '.dshw-usage.json',
      fetchedAt,
      snapshotAt: null,
      error: 'DSH 用量文件缺少有效余额字段'
    };
  }

  const activeBookId = typeof parsed.accounting?.active === 'string' ? parsed.accounting.active : '';
  const bookCurrency =
    activeBookId && parsed.accounting?.books?.[activeBookId]?.currency
      ? String(parsed.accounting.books[activeBookId].currency).trim()
      : '';
  const suffixMatch = /-([A-Za-z]{3,5})$/.exec(activeBookId);
  const currency = bookCurrency || (suffixMatch ? suffixMatch[1].toUpperCase() : 'CNY');

  const todayStr = formatLocalDateYmd(now);
  const fileDate = typeof parsed.date === 'string' ? parsed.date.trim() : '';
  const rawUsage =
    fileDate === todayStr
      ? Number(parsed.todayUsage)
      : Number(parsed.history?.[todayStr]);
  const effectiveTodayUsage = Number.isFinite(rawUsage) ? rawUsage : 0;

  let snapshotAt: string | null = null;
  if (!readTextFile && existsSync(filePath)) {
    try {
      snapshotAt = statSync(filePath).mtime.toISOString();
    } catch {
      snapshotAt = null;
    }
  }
  if (!snapshotAt) {
    snapshotAt = fetchedAt;
  }

  return {
    providerId: 'dsh',
    planLabel: null,
    buckets: [
      {
        id: 'dsh_balance',
        label: '账户余额',
        kind: 'balance',
        balanceAmount,
        currency,
        todayUsage: effectiveTodayUsage,
        resetPolicyNote: '按量计费 · 无固定周期重置'
      }
    ],
    source: 'local_usage_file',
    sourceDetail: '.dshw-usage.json',
    fetchedAt,
    snapshotAt,
    error: null
  };
}

export function formatDshQuotaSummary(snapshot: ProviderQuotaSnapshot): string | null {
  const bucket = snapshot.buckets.find((b) => b.kind === 'balance' && typeof b.balanceAmount === 'number');
  if (!bucket || typeof bucket.balanceAmount !== 'number') return null;
  const symbol = bucket.currency === 'USD' ? '$' : '¥';
  return `账户余额 ${symbol}${bucket.balanceAmount.toFixed(2)}`;
}

export interface QuotaPollerOptions {
  refreshOne: (providerId: CliProviderId) => Promise<unknown>;
  refreshAll: () => Promise<unknown>;
  getIntervalSec: () => number;
  onError?: (err: unknown) => void;
}

/**
 * Coalesced periodic quota poller with pause/resume support and zero overlapping spawns.
 */
export class QuotaPoller {
  private readonly opts: QuotaPollerOptions;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private paused = false;
  private lastRefreshAtMs = 0;
  private inFlightAll: Promise<void> | null = null;
  private inFlightOne = new Map<CliProviderId, Promise<void>>();

  constructor(options: QuotaPollerOptions) {
    this.opts = options;
  }

  start(): void {
    this.running = true;
    this.reschedule();
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
  }

  pause(): void {
    this.paused = true;
    this.clearTimer();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (!this.running) return;

    const intervalSec = this.opts.getIntervalSec();
    if (intervalSec > 0) {
      const elapsedMs = Date.now() - this.lastRefreshAtMs;
      if (this.lastRefreshAtMs === 0 || elapsedMs >= intervalSec * 1000) {
        void this.refreshAll().catch((err) => this.opts.onError?.(err));
      }
      this.reschedule();
    }
  }

  setIntervalSec(_sec: number): void {
    this.reschedule();
  }

  refreshOne(providerId: CliProviderId): Promise<void> {
    const existing = this.inFlightOne.get(providerId);
    if (existing) return existing;

    const p = (async () => {
      try {
        await this.opts.refreshOne(providerId);
      } catch (err) {
        this.opts.onError?.(err);
      } finally {
        this.inFlightOne.delete(providerId);
      }
    })();

    this.inFlightOne.set(providerId, p);
    return p;
  }

  refreshAll(): Promise<void> {
    if (this.inFlightAll) return this.inFlightAll;

    const p = (async () => {
      try {
        await this.opts.refreshAll();
        this.lastRefreshAtMs = Date.now();
      } catch (err) {
        this.opts.onError?.(err);
      } finally {
        this.inFlightAll = null;
      }
    })();

    this.inFlightAll = p;
    return p;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private reschedule(): void {
    this.clearTimer();
    if (!this.running || this.paused) return;

    const intervalSec = this.opts.getIntervalSec();
    if (!Number.isFinite(intervalSec) || intervalSec <= 0) return;

    const delayMs = Math.max(1_000, Math.round(intervalSec * 1000));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refreshAll().finally(() => {
        if (this.running && !this.paused) {
          this.reschedule();
        }
      });
    }, delayMs);
    this.timer.unref?.();
  }
}
