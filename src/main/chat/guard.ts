/**
 * ChatGuard — safety rails for multi-agent group chat.
 *
 *  - maxAutoTurns hard cap per user-triggered discussion (default 4, clamp 1–12)
 *  - per-(groupId, agentId) serialization so one CLI session never runs concurrently in a group
 *  - self-mention prevention and A <-> B ping-pong damping
 *  - read-only sandbox by default; workspace-write only when member.allow_write AND the group
 *    workspace path is non-empty and exists
 *  - active run tracking with AbortController, per-group Stop and global Stop-All (kill switch)
 */
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { SandboxMode } from '../../shared/types';

export type { SandboxMode };

export const DEFAULT_MAX_AUTO_TURNS = 4;
export const MIN_AUTO_TURNS = 1;
export const MAX_AUTO_TURNS = 12;
/** Number of consecutive alternating A <-> B handoffs that triggers ping-pong damping (4 => A,B,A,B,A blocked). */
export const DEFAULT_PING_PONG_THRESHOLD = 4;

export function clampMaxAutoTurns(value: unknown, fallback = DEFAULT_MAX_AUTO_TURNS): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_AUTO_TURNS, Math.max(MIN_AUTO_TURNS, Math.floor(n)));
}

export class GuardAbortError extends Error {
  readonly code = 'ABORTED';
  constructor(message = '已被用户中止') {
    super(message);
    this.name = 'AbortError';
  }
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string };
  return e.name === 'AbortError' || e.code === 'ABORTED' || e.code === 'ABORT_ERR';
}

/* ------------------------------------------------------------------ */
/* Discussion budget (maxAutoTurns)                                    */
/* ------------------------------------------------------------------ */

export interface Discussion {
  id: string;
  groupId: string;
  /** Max number of agent turns this discussion may consume. */
  maxTurns: number;
  /** Turns consumed so far. */
  usedTurns: number;
  /** Speaker sequence (agent ids) in this discussion, in completion order. */
  speakers: string[];
  /** Handoff edges recorded as "from>to". */
  handoffs: string[];
  stopped: boolean;
  createdAt: number;
}

export interface HandoffDecision {
  allowed: string[];
  blocked: Array<{ agentId: string; reason: 'self_mention' | 'ping_pong' | 'budget' | 'stopped' }>;
}

/* ------------------------------------------------------------------ */
/* Active runs                                                         */
/* ------------------------------------------------------------------ */

export interface ActiveRun {
  runId: string;
  groupId: string;
  agentId: string;
  messageId?: string;
  discussionId?: string;
  startedAt: number;
  controller: AbortController;
  pids: Set<number>;
}

export interface ActiveRunInfo {
  runId: string;
  groupId: string;
  agentId: string;
  messageId?: string;
  discussionId?: string;
  elapsedMs: number;
}

export interface ChatGuardOptions {
  defaultMaxAutoTurns?: number;
  pingPongThreshold?: number;
  /** Injectable for tests. */
  pathExists?: (p: string) => boolean;
  /** Injectable for tests. */
  killProcessTree?: (pid: number) => void;
  now?: () => number;
}

export interface SandboxDecision {
  sandbox: SandboxMode;
  workspacePath: string | null;
  /** Explanation when write was requested but downgraded. */
  reason?: string;
}

function defaultPathExists(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function killProcessTree(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

interface LockTail {
  tail: Promise<void>;
  pending: number;
}

export class ChatGuard {
  readonly defaultMaxAutoTurns: number;
  readonly pingPongThreshold: number;
  private readonly pathExists: (p: string) => boolean;
  private readonly killTree: (pid: number) => void;
  private readonly now: () => number;

  private readonly locks = new Map<string, LockTail>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly discussions = new Map<string, Discussion>();
  /** Latest discussion per group (used by continueDiscussion). */
  private readonly latestDiscussionByGroup = new Map<string, string>();
  /** Group-level abort generation: bumped on Stop so queued work can detect it. */
  private readonly groupGeneration = new Map<string, number>();
  private globalGeneration = 0;

  constructor(opts: ChatGuardOptions = {}) {
    this.defaultMaxAutoTurns = clampMaxAutoTurns(opts.defaultMaxAutoTurns ?? DEFAULT_MAX_AUTO_TURNS);
    this.pingPongThreshold = Math.max(2, Math.floor(opts.pingPongThreshold ?? DEFAULT_PING_PONG_THRESHOLD));
    this.pathExists = opts.pathExists ?? defaultPathExists;
    this.killTree = opts.killProcessTree ?? killProcessTree;
    this.now = opts.now ?? Date.now;
  }

  /* ---------------------------- sandbox ---------------------------- */

  /**
   * Resolve sandbox mode for a member. Defaults to read-only; workspace-write requires
   * `allowWrite === true` AND a non-empty, existing workspace directory.
   */
  resolveSandbox(input: { allowWrite?: boolean | number | null; workspacePath?: string | null }): SandboxDecision {
    const ws = typeof input.workspacePath === 'string' ? input.workspacePath.trim() : '';
    const wsValid = ws.length > 0 && this.pathExists(ws);
    const wantsWrite = input.allowWrite === true || input.allowWrite === 1;
    if (!wantsWrite) {
      return { sandbox: 'read-only', workspacePath: wsValid ? ws : null };
    }
    if (!ws) {
      return { sandbox: 'read-only', workspacePath: null, reason: '未绑定工作区，已降级为只读模式' };
    }
    if (!wsValid) {
      return { sandbox: 'read-only', workspacePath: null, reason: `工作区路径不存在：${ws}，已降级为只读模式` };
    }
    return { sandbox: 'workspace-write', workspacePath: ws };
  }

  /* ------------------------- serialization ------------------------- */

  private lockKey(groupId: string, agentId: string): string {
    return `${groupId}\u0000${agentId}`;
  }

  /** True when the agent is running or has queued work in the group. */
  isAgentBusy(groupId: string, agentId: string): boolean {
    const l = this.locks.get(this.lockKey(groupId, agentId));
    return !!l && l.pending > 0;
  }

  /** Number of jobs (running + queued) for the (group, agent) pair. */
  queueDepth(groupId: string, agentId: string): number {
    return this.locks.get(this.lockKey(groupId, agentId))?.pending ?? 0;
  }

  /**
   * Serialize work per (groupId, agentId). If `signal` aborts (or the group is stopped) while the
   * job is still queued, the job is skipped and the promise rejects with an AbortError.
   */
  runExclusive<T>(groupId: string, agentId: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const key = this.lockKey(groupId, agentId);
    let entry = this.locks.get(key);
    if (!entry) {
      entry = { tail: Promise.resolve(), pending: 0 };
      this.locks.set(key, entry);
    }
    const lock = entry;
    lock.pending++;
    const genAtQueue = this.generationOf(groupId);

    const run = async (): Promise<T> => {
      if (signal?.aborted || this.generationOf(groupId) !== genAtQueue) {
        throw new GuardAbortError('排队中的发言已被中止');
      }
      return fn();
    };

    const result = lock.tail.then(run, run);
    lock.tail = result.then(
      () => undefined,
      () => undefined,
    );
    const cleanup = (): void => {
      lock.pending--;
      if (lock.pending <= 0 && this.locks.get(key) === lock) this.locks.delete(key);
    };
    result.then(cleanup, cleanup);
    return result;
  }

  private generationOf(groupId: string): string {
    return `${this.globalGeneration}:${this.groupGeneration.get(groupId) ?? 0}`;
  }

  /** Opaque token that changes whenever the group (or everything) is stopped. */
  stopToken(groupId: string): string {
    return this.generationOf(groupId);
  }

  /* -------------------------- discussions -------------------------- */

  startDiscussion(groupId: string, maxTurns?: number): Discussion {
    const d: Discussion = {
      id: `disc_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      groupId,
      maxTurns: clampMaxAutoTurns(maxTurns ?? this.defaultMaxAutoTurns, this.defaultMaxAutoTurns),
      usedTurns: 0,
      speakers: [],
      handoffs: [],
      stopped: false,
      createdAt: this.now(),
    };
    // Drop previous discussions of this group to avoid unbounded growth.
    const prev = this.latestDiscussionByGroup.get(groupId);
    if (prev) this.discussions.delete(prev);
    this.discussions.set(d.id, d);
    this.latestDiscussionByGroup.set(groupId, d.id);
    return d;
  }

  getDiscussion(id: string): Discussion | undefined {
    return this.discussions.get(id);
  }

  getLatestDiscussion(groupId: string): Discussion | undefined {
    const id = this.latestDiscussionByGroup.get(groupId);
    return id ? this.discussions.get(id) : undefined;
  }

  remainingTurns(d: Discussion): number {
    return Math.max(0, d.maxTurns - d.usedTurns);
  }

  /** Try to consume one turn. Returns false if the cap is reached or the discussion stopped. */
  tryConsumeTurn(d: Discussion): boolean {
    if (d.stopped) return false;
    if (d.usedTurns >= d.maxTurns) return false;
    d.usedTurns++;
    return true;
  }

  /** Give back a turn that was consumed but never executed (e.g. agent offline / aborted while queued). */
  refundTurn(d: Discussion): void {
    if (d.usedTurns > 0) d.usedTurns--;
  }

  /** Extend the cap (used by "继续讨论 N 轮"). Clears the stopped flag. */
  extendDiscussion(d: Discussion, extraTurns: number): Discussion {
    const extra = Math.min(MAX_AUTO_TURNS, Math.max(1, Math.floor(Number(extraTurns) || 0)));
    d.maxTurns = d.usedTurns + extra;
    d.stopped = false;
    return d;
  }

  recordSpeaker(d: Discussion, agentId: string): void {
    d.speakers.push(agentId);
  }

  /**
   * Detect A <-> B ping-pong: the last `threshold + 1` speakers (i.e. `threshold` consecutive
   * transitions) alternate strictly between two distinct agents when `next` is appended.
   */
  detectPingPong(speakers: string[], next: string, threshold = this.pingPongThreshold): boolean {
    const seq = [...speakers, next];
    const window = Math.max(3, threshold + 1);
    if (seq.length < window) return false;
    const tail = seq.slice(-window);
    const a = tail[0];
    const b = tail[1];
    if (!a || !b || a === b) return false;
    for (let i = 0; i < tail.length; i++) {
      if (tail[i] !== (i % 2 === 0 ? a : b)) return false;
    }
    return true;
  }

  /**
   * Filter handoff targets mentioned by `fromAgentId` in an auto-discussion.
   * Blocks self-mentions and ping-pong loops. Does not consume budget.
   */
  filterHandoffTargets(d: Discussion, fromAgentId: string, targets: string[]): HandoffDecision {
    const decision: HandoffDecision = { allowed: [], blocked: [] };
    const unique = [...new Set(targets)];
    for (const t of unique) {
      if (d.stopped) {
        decision.blocked.push({ agentId: t, reason: 'stopped' });
        continue;
      }
      if (t === fromAgentId) {
        decision.blocked.push({ agentId: t, reason: 'self_mention' });
        continue;
      }
      if (this.detectPingPong(d.speakers, t)) {
        decision.blocked.push({ agentId: t, reason: 'ping_pong' });
        continue;
      }
      decision.allowed.push(t);
    }
    return decision;
  }

  /* --------------------------- active runs -------------------------- */

  registerRun(input: { groupId: string; agentId: string; messageId?: string; discussionId?: string; runId?: string }): ActiveRun {
    const run: ActiveRun = {
      runId: input.runId ?? `run_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      groupId: input.groupId,
      agentId: input.agentId,
      messageId: input.messageId,
      discussionId: input.discussionId,
      startedAt: this.now(),
      controller: new AbortController(),
      pids: new Set(),
    };
    this.runs.set(run.runId, run);
    return run;
  }

  registerPid(runId: string, pid: number): void {
    const r = this.runs.get(runId);
    if (r && Number.isInteger(pid) && pid > 0) r.pids.add(pid);
  }

  finishRun(runId: string): void {
    this.runs.delete(runId);
  }

  getRun(runId: string): ActiveRun | undefined {
    return this.runs.get(runId);
  }

  listActiveRuns(groupId?: string): ActiveRunInfo[] {
    const now = this.now();
    return [...this.runs.values()]
      .filter((r) => !groupId || r.groupId === groupId)
      .map((r) => ({
        runId: r.runId,
        groupId: r.groupId,
        agentId: r.agentId,
        messageId: r.messageId,
        discussionId: r.discussionId,
        elapsedMs: now - r.startedAt,
      }));
  }

  hasActiveRuns(groupId?: string): boolean {
    for (const r of this.runs.values()) if (!groupId || r.groupId === groupId) return true;
    return false;
  }

  abortRun(runId: string, reason = '已被用户中止'): boolean {
    const r = this.runs.get(runId);
    if (!r) return false;
    if (!r.controller.signal.aborted) r.controller.abort(new GuardAbortError(reason));
    for (const pid of r.pids) this.killTree(pid);
    this.runs.delete(runId);
    return true;
  }

  /** Stop everything in one group: abort active runs, cancel queued work, stop discussions. */
  stopGroup(groupId: string, reason = '已停止本群全部发言'): number {
    this.groupGeneration.set(groupId, (this.groupGeneration.get(groupId) ?? 0) + 1);
    for (const d of this.discussions.values()) if (d.groupId === groupId) d.stopped = true;
    let count = 0;
    for (const r of [...this.runs.values()]) {
      if (r.groupId === groupId && this.abortRun(r.runId, reason)) count++;
    }
    return count;
  }

  /** Global kill switch. Returns number of aborted runs. */
  stopAll(reason = '急停：已中止全部 Agent 运行'): number {
    this.globalGeneration++;
    for (const d of this.discussions.values()) d.stopped = true;
    let count = 0;
    for (const r of [...this.runs.values()]) {
      if (this.abortRun(r.runId, reason)) count++;
    }
    return count;
  }
}
