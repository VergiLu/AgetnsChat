import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ChatGuard,
  clampMaxAutoTurns,
  DEFAULT_MAX_AUTO_TURNS,
  GuardAbortError,
  isAbortError
} from '../../src/main/chat/guard';

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('ChatGuard', () => {
  describe('clampMaxAutoTurns', () => {
    it('clamps values to [1, 12] with default 4', () => {
      expect(clampMaxAutoTurns(undefined)).toBe(DEFAULT_MAX_AUTO_TURNS);
      expect(clampMaxAutoTurns(Number.NaN)).toBe(4);
      expect(clampMaxAutoTurns(0)).toBe(1);
      expect(clampMaxAutoTurns(-5)).toBe(1);
      expect(clampMaxAutoTurns(1)).toBe(1);
      expect(clampMaxAutoTurns(6.9)).toBe(6);
      expect(clampMaxAutoTurns(12)).toBe(12);
      expect(clampMaxAutoTurns(99)).toBe(12);
    });
  });

  describe('resolveSandbox', () => {
    it('defaults to read-only when allowWrite is false or omitted', () => {
      const guard = new ChatGuard();
      const existingDir = tmpdir();
      expect(guard.resolveSandbox({ allowWrite: false, workspacePath: existingDir })).toEqual({
        sandbox: 'read-only',
        workspacePath: existingDir
      });
      expect(guard.resolveSandbox({ workspacePath: existingDir })).toEqual({
        sandbox: 'read-only',
        workspacePath: existingDir
      });
    });

    it('downgrades to read-only when allowWrite is true but workspacePath is empty or missing', () => {
      const guard = new ChatGuard();
      const missingDir = join(tmpdir(), 'agentschat-definitely-nonexistent-dir-999999');

      const emptyRes = guard.resolveSandbox({ allowWrite: true, workspacePath: '   ' });
      expect(emptyRes.sandbox).toBe('read-only');
      expect(emptyRes.workspacePath).toBeNull();
      expect(emptyRes.reason).toContain('未绑定工作区');

      const missingRes = guard.resolveSandbox({ allowWrite: true, workspacePath: missingDir });
      expect(missingRes.sandbox).toBe('read-only');
      expect(missingRes.workspacePath).toBeNull();
      expect(missingRes.reason).toContain('工作区路径不存在');
    });

    it('grants workspace-write only when allowWrite is true AND workspace exists', () => {
      const guard = new ChatGuard();
      const existingDir = tmpdir();
      const res = guard.resolveSandbox({ allowWrite: true, workspacePath: existingDir });
      expect(res).toEqual({
        sandbox: 'workspace-write',
        workspacePath: existingDir
      });
    });
  });

  describe('per-(groupId, agentId) concurrency serialization', () => {
    it('serializes concurrent work for the same (groupId, agentId) in FIFO order', async () => {
      const guard = new ChatGuard();
      const events: string[] = [];
      const gate1 = deferred<void>();
      const gate2 = deferred<void>();

      const p1 = guard.runExclusive('g1', 'a1', async () => {
        events.push('start-1');
        await gate1.promise;
        events.push('end-1');
        return 'r1';
      });
      const p2 = guard.runExclusive('g1', 'a1', async () => {
        events.push('start-2');
        await gate2.promise;
        events.push('end-2');
        return 'r2';
      });

      expect(guard.queueDepth('g1', 'a1')).toBe(2);
      expect(guard.isAgentBusy('g1', 'a1')).toBe(true);

      await Promise.resolve();
      expect(events).toEqual(['start-1']);

      gate1.resolve();
      expect(await p1).toBe('r1');
      await Promise.resolve();
      expect(events).toEqual(['start-1', 'end-1', 'start-2']);

      gate2.resolve();
      expect(await p2).toBe('r2');
      expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
      expect(guard.queueDepth('g1', 'a1')).toBe(0);
      expect(guard.isAgentBusy('g1', 'a1')).toBe(false);
    });

    it('allows different agents in the same group and same agent in different groups to run concurrently', async () => {
      const guard = new ChatGuard();
      let active = 0;
      let peak = 0;
      const gate = deferred<void>();

      const makeTask = (g: string, a: string) =>
        guard.runExclusive(g, a, async () => {
          active++;
          peak = Math.max(peak, active);
          await gate.promise;
          active--;
        });

      const all = Promise.all([makeTask('g1', 'a1'), makeTask('g1', 'a2'), makeTask('g2', 'a1')]);
      await Promise.resolve();
      expect(peak).toBe(3);
      gate.resolve();
      await all;
      expect(active).toBe(0);
    });

    it('aborts queued tasks when stopGroup is called before they start', async () => {
      const guard = new ChatGuard();
      const started1 = deferred<void>();
      const gate = deferred<void>();
      const ranSecond = vi.fn();

      const p1 = guard.runExclusive('g1', 'a1', async () => {
        started1.resolve();
        await gate.promise;
        return 'first';
      });
      const p2 = guard.runExclusive('g1', 'a1', async () => {
        ranSecond();
        return 'second';
      });

      await started1.promise;
      guard.stopGroup('g1');
      gate.resolve();

      expect(await p1).toBe('first');
      await expect(p2).rejects.toThrow(GuardAbortError);
      expect(ranSecond).not.toHaveBeenCalled();
    });
  });

  describe('discussion budget, self-mention prevention, and ping-pong damping', () => {
    it('enforces maxAutoTurns and supports refund and extension', () => {
      const guard = new ChatGuard({ defaultMaxAutoTurns: 4 });
      const d = guard.startDiscussion('g1', 2);
      expect(d.maxTurns).toBe(2);
      expect(guard.remainingTurns(d)).toBe(2);

      expect(guard.tryConsumeTurn(d)).toBe(true);
      expect(guard.tryConsumeTurn(d)).toBe(true);
      expect(guard.tryConsumeTurn(d)).toBe(false);
      expect(guard.remainingTurns(d)).toBe(0);

      guard.refundTurn(d);
      expect(guard.remainingTurns(d)).toBe(1);
      expect(guard.tryConsumeTurn(d)).toBe(true);

      guard.extendDiscussion(d, 3);
      expect(d.maxTurns).toBe(5);
      expect(guard.remainingTurns(d)).toBe(3);
    });

    it('blocks self-mentions and detects A <-> B ping-pong loops', () => {
      const guard = new ChatGuard({ pingPongThreshold: 4 });
      const d = guard.startDiscussion('g1', 10);

      // Self-mention is always blocked
      const selfRes = guard.filterHandoffTargets(d, 'agent-a', ['agent-a', 'agent-b']);
      expect(selfRes.allowed).toEqual(['agent-b']);
      expect(selfRes.blocked).toEqual([{ agentId: 'agent-a', reason: 'self_mention' }]);

      // Sequence A -> B -> A -> B (3 transitions): still allowed up to 4th speaker
      guard.recordSpeaker(d, 'agent-a');
      expect(guard.filterHandoffTargets(d, 'agent-a', ['agent-b']).allowed).toEqual(['agent-b']);
      guard.recordSpeaker(d, 'agent-b');
      expect(guard.filterHandoffTargets(d, 'agent-b', ['agent-a']).allowed).toEqual(['agent-a']);
      guard.recordSpeaker(d, 'agent-a');
      expect(guard.filterHandoffTargets(d, 'agent-a', ['agent-b']).allowed).toEqual(['agent-b']);
      guard.recordSpeaker(d, 'agent-b');

      // Next B -> A would make [A, B, A, B, A] (4 consecutive alternations) -> damped!
      const damped = guard.filterHandoffTargets(d, 'agent-b', ['agent-a', 'agent-c']);
      expect(damped.allowed).toEqual(['agent-c']);
      expect(damped.blocked).toEqual([{ agentId: 'agent-a', reason: 'ping_pong' }]);
    });
  });

  describe('active run tracking, stopGroup, and global stopAll', () => {
    it('tracks active runs, kills registered PIDs, and returns exact aborted count', () => {
      const killed: number[] = [];
      const guard = new ChatGuard({ killProcessTree: (pid) => killed.push(pid) });

      const r1 = guard.registerRun({ groupId: 'g1', agentId: 'a1', messageId: 'm1' });
      const r2 = guard.registerRun({ groupId: 'g1', agentId: 'a2', messageId: 'm2' });
      const r3 = guard.registerRun({ groupId: 'g2', agentId: 'a1', messageId: 'm3' });
      guard.registerPid(r1.runId, 1001);
      guard.registerPid(r2.runId, 1002);
      guard.registerPid(r3.runId, 2001);

      expect(guard.listActiveRuns()).toHaveLength(3);
      expect(guard.listActiveRuns('g1')).toHaveLength(2);

      // Stop only g1
      const stoppedG1 = guard.stopGroup('g1');
      expect(stoppedG1).toBe(2);
      expect(r1.controller.signal.aborted).toBe(true);
      expect(isAbortError(r1.controller.signal.reason)).toBe(true);
      expect(r2.controller.signal.aborted).toBe(true);
      expect(r3.controller.signal.aborted).toBe(false);
      expect(killed).toEqual([1001, 1002]);
      expect(guard.hasActiveRuns('g1')).toBe(false);
      expect(guard.hasActiveRuns('g2')).toBe(true);

      // Stop all remaining
      const stoppedAll = guard.stopAll();
      expect(stoppedAll).toBe(1);
      expect(r3.controller.signal.aborted).toBe(true);
      expect(killed).toEqual([1001, 1002, 2001]);
      expect(guard.hasActiveRuns()).toBe(false);
    });
  });
});
