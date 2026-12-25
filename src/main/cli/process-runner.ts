import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import type { ResolvedRuntimeInfo } from '../../shared/types';

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

export function stripAnsi(text: string): string {
  return String(text ?? '').replace(ANSI_ESCAPE_RE, '');
}

/**
 * Incremental UTF-8 line splitter that handles chunks split mid-line and both CRLF / LF endings.
 */
export class LineSplitter {
  private buffer = '';

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: string): void {
    if (!chunk) return;
    this.buffer += chunk;

    let start = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      if (this.buffer.charCodeAt(i) === 10) {
        let line = this.buffer.slice(start, i);
        if (line.endsWith('\r')) {
          line = line.slice(0, -1);
        }
        this.onLine(line);
        start = i + 1;
      }
    }

    if (start > 0) {
      this.buffer = this.buffer.slice(start);
    }
  }

  flush(): void {
    if (this.buffer.length > 0) {
      const trailing = this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = '';
      if (trailing.length > 0) {
        this.onLine(trailing);
      }
    }
  }
}

/**
 * Force-kills a child process and all of its descendants.
 * Uses `taskkill /PID <pid> /T /F` on Windows so spawned shells/runtimes never leak orphan processes.
 */
export function killProcessTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (!Number.isInteger(pid) || pid <= 0) return;

  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
      killer.on('error', () => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already exited
        }
      });
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process already exited
      }
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited
    }
  }
}

export interface SpawnSpec {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  shell: boolean;
  commandSummary: string;
}

function summarizeArg(arg: string): string {
  const singleLine = arg.replace(/\s+/g, ' ').trim();
  const clipped = singleLine.length > 80 ? `${singleLine.slice(0, 77)}...` : singleLine;
  return /\s/.test(clipped) ? `"${clipped}"` : clipped;
}

export function buildCommandSummary(displayBinary: string, cliArgs: string[]): string {
  const safeArgs = cliArgs.map((arg, idx) => {
    const prev = idx > 0 ? cliArgs[idx - 1] : '';
    if (prev === '-p' || prev === '--print' || prev === '--prompt') {
      return `"<prompt:${arg.length} chars>"`;
    }
    return summarizeArg(arg);
  });
  return [basename(displayBinary), ...safeArgs].join(' ').trim();
}

export function resolveSpawnSpec(
  runtime: ResolvedRuntimeInfo,
  cliArgs: string[],
  extraEnv: Record<string, string> = {},
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): SpawnSpec {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...(runtime.extraEnv ?? {}),
    ...extraEnv
  };

  if (runtime.runnerPath) {
    const prefixArgs = [
      ...(runtime.extraArgs ?? []),
      ...(runtime.scriptPath ? [runtime.scriptPath] : [])
    ];
    return {
      command: runtime.runnerPath,
      args: [...prefixArgs, ...cliArgs],
      env,
      shell: false,
      commandSummary: buildCommandSummary(runtime.executablePath, cliArgs)
    };
  }

  if (platform === 'win32' && /\.(cmd|bat)$/i.test(runtime.executablePath)) {
    const comSpec = baseEnv.ComSpec || process.env.ComSpec || 'cmd.exe';
    return {
      command: comSpec,
      args: ['/d', '/c', runtime.executablePath, ...(runtime.extraArgs ?? []), ...cliArgs],
      env,
      shell: false,
      commandSummary: buildCommandSummary(runtime.executablePath, cliArgs)
    };
  }

  return {
    command: runtime.executablePath,
    args: [...(runtime.extraArgs ?? []), ...cliArgs],
    env,
    shell: false,
    commandSummary: buildCommandSummary(runtime.executablePath, cliArgs)
  };
}

export interface RunProcessOptions {
  command: string;
  args?: string[];
  cwd?: string | null;
  env?: NodeJS.ProcessEnv;
  stdinText?: string | null;
  timeoutMs?: number;
  signal?: AbortSignal;
  shell?: boolean;
  maxCaptureBytes?: number;
  onPid?: (pid: number) => void;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
}

export interface RunProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  latencyMs: number;
  aborted: boolean;
  timedOut: boolean;
  spawnError?: string;
}

export function runProcess(options: RunProcessOptions): Promise<RunProcessResult> {
  const {
    command,
    args = [],
    cwd,
    env = process.env,
    stdinText = null,
    timeoutMs = 120_000,
    signal,
    shell = false,
    maxCaptureBytes = 512 * 1024,
    onPid,
    onStdoutLine,
    onStderrLine,
    onStdoutChunk,
    onStderrChunk
  } = options;

  const startedAt = Date.now();

  return new Promise<RunProcessResult>((resolve) => {
    if (signal?.aborted) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        latencyMs: 0,
        aborted: true,
        timedOut: false
      });
      return;
    }

    const safeCwd = cwd && existsSync(cwd) ? cwd : process.cwd();
    const useStdinPipe = stdinText !== null && stdinText !== undefined;

    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        cwd: safeCwd,
        env,
        shell,
        windowsHide: true,
        stdio: [useStdinPipe ? 'pipe' : 'ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        latencyMs: Date.now() - startedAt,
        aborted: false,
        timedOut: false,
        spawnError: err instanceof Error ? err.message : String(err)
      });
      return;
    }

    if (child.pid && onPid) {
      onPid(child.pid);
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let aborted = false;
    let timedOut = false;
    let spawnError: string | undefined;

    const stdoutSplitter = onStdoutLine ? new LineSplitter(onStdoutLine) : null;
    const stderrSplitter = onStderrLine ? new LineSplitter(onStderrLine) : null;

    let timer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const finish = (exitCode: number | null, exitSignal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      stdoutSplitter?.flush();
      stderrSplitter?.flush();
      resolve({
        exitCode,
        signal: exitSignal,
        stdout,
        stderr,
        latencyMs: Date.now() - startedAt,
        aborted,
        timedOut,
        spawnError
      });
    };

    const terminateChild = () => {
      if (child.pid) {
        killProcessTree(child.pid);
      } else {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      terminateChild();
      // Give the OS a brief window to close stdio before forcefully resolving
      setTimeout(() => finish(null, 'SIGTERM'), 250).unref();
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminateChild();
        setTimeout(() => finish(null, 'SIGTERM'), 250).unref();
      }, timeoutMs);
      timer.unref?.();
    }

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');

    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < maxCaptureBytes) {
        stdout += chunk.slice(0, maxCaptureBytes - stdout.length);
      }
      onStdoutChunk?.(chunk);
      stdoutSplitter?.push(chunk);
    });

    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < maxCaptureBytes) {
        stderr += chunk.slice(0, maxCaptureBytes - stderr.length);
      }
      onStderrChunk?.(chunk);
      stderrSplitter?.push(chunk);
    });

    child.on('error', (err) => {
      spawnError = err instanceof Error ? err.message : String(err);
      finish(null, null);
    });

    child.on('close', (code, exitSignal) => {
      finish(code, exitSignal);
    });

    if (useStdinPipe && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when child closes before consuming full stdin
      });
      child.stdin.end(String(stdinText), 'utf8');
    }
  });
}
