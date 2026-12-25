/**
 * BridgeHttpServer — strictly loopback (127.0.0.1:0) authenticated HTTP bridge used by
 * `agentschat-bridge-mcp.mjs` and `agentschat-bridge-cli.mjs` so Primary DeepSeek Harness can
 * consult Codex / AGY through AgentsChat.
 *
 * Security:
 *  - Binds exclusively on 127.0.0.1 ephemeral port
 *  - Random 256-bit hex token persisted atomically to <dataDir>/bridge-runtime.json (0600)
 *  - Host header check (127.0.0.1 / localhost) + constant-time X-AgentsChat-Bridge-Token check
 *  - 256 KB body limit + sliding-window rate limit (30 req/min)
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BridgeServerInfo,
  CliProviderId,
  SandboxMode
} from '../../shared/types';
import type { BridgeRelayEngine } from './bridge-relay';

const DEFAULT_MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_RATE_LIMIT_MAX = 30;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 320_000;

export interface BridgeRuntimeFile {
  url: string;
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export interface ResolveBridgeScriptPathOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
  cwd?: string;
}

export interface BridgeHttpServerOptions {
  dataDir: string;
  engine: BridgeRelayEngine;
  mcpScriptPath?: string;
  cliScriptPath?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxBodyBytes?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

function detectElectronPackaged(): boolean {
  if (!('electron' in process.versions)) return false;
  try {
    const req = typeof require === 'function' ? require : createRequire(import.meta.url);
    const electronMod = req('electron') as { app?: { isPackaged?: boolean } };
    return Boolean(electronMod?.app?.isPackaged);
  } catch {
    return false;
  }
}

function resolveBinScript(
  filename: string,
  options: ResolveBridgeScriptPathOptions = {}
): string {
  const isPackaged = options.isPackaged ?? detectElectronPackaged();
  if (isPackaged) {
    const resPath =
      options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
      '';
    return join(resPath, 'bin', filename);
  }

  const here =
    typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const cwd = options.cwd ?? process.cwd();
  const candidates = [
    resolve(here, `../../../resources/bin/${filename}`),
    resolve(here, `../../resources/bin/${filename}`),
    resolve(here, `../resources/bin/${filename}`),
    resolve(cwd, `resources/bin/${filename}`)
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(cwd, `resources/bin/${filename}`);
}

export function resolveBridgeMcpScriptPath(
  options: ResolveBridgeScriptPathOptions = {}
): string {
  return resolveBinScript('agentschat-bridge-mcp.mjs', options);
}

export function resolveBridgeCliScriptPath(
  options: ResolveBridgeScriptPathOptions = {}
): string {
  return resolveBinScript('agentschat-bridge-cli.mjs', options);
}

export class BridgeHttpServer {
  readonly dataDir: string;
  readonly runtimeFilePath: string;
  readonly mcpScriptPath: string;
  readonly cliScriptPath: string;

  private readonly engine: BridgeRelayEngine;
  private readonly rateLimitMax: number;
  private readonly rateLimitWindowMs: number;
  private readonly maxBodyBytes: number;
  private readonly requestTimeoutMs: number;
  private readonly now: () => number;

  private server: Server | null = null;
  private port: number | null = null;
  private token: string | null = null;
  private rateTimestamps: number[] = [];

  constructor(options: BridgeHttpServerOptions) {
    this.dataDir = options.dataDir;
    this.runtimeFilePath = join(options.dataDir, 'bridge-runtime.json');
    this.mcpScriptPath = options.mcpScriptPath ?? resolveBridgeMcpScriptPath();
    this.cliScriptPath = options.cliScriptPath ?? resolveBridgeCliScriptPath();
    this.engine = options.engine;
    this.rateLimitMax = Math.max(1, options.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX);
    this.rateLimitWindowMs = Math.max(
      1000,
      options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS
    );
    this.maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
    this.requestTimeoutMs = Math.max(
      5000,
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    );
    this.now = options.now ?? Date.now;

    this.engine.setServerStatusProvider(
      () => ({
        running: this.isRunning(),
        url: this.getUrl(),
        port: this.port,
        mcpScriptPath: this.mcpScriptPath,
        cliScriptPath: this.cliScriptPath
      }),
      {
        mcpScriptPath: this.mcpScriptPath,
        cliScriptPath: this.cliScriptPath
      }
    );
  }

  isRunning(): boolean {
    return Boolean(this.server && this.port !== null && this.token !== null);
  }

  getUrl(): string | null {
    return this.isRunning() && this.port !== null ? `http://127.0.0.1:${this.port}` : null;
  }

  getToken(): string | null {
    return this.token;
  }

  getInfo(): BridgeServerInfo {
    return this.engine.getServerInfo();
  }

  getSubprocessEnv(): Record<string, string> {
    const url = this.getUrl();
    if (!url || !this.token) {
      return { AGENTSCHAT_DATA_DIR: this.dataDir };
    }
    return {
      AGENTSCHAT_BRIDGE_URL: url,
      AGENTSCHAT_BRIDGE_TOKEN: this.token,
      AGENTSCHAT_DATA_DIR: this.dataDir
    };
  }

  async start(): Promise<BridgeServerInfo> {
    if (this.isRunning()) {
      return this.getInfo();
    }

    mkdirSync(this.dataDir, { recursive: true });
    const token = randomBytes(32).toString('hex');
    const server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    server.requestTimeout = this.requestTimeoutMs;
    server.headersTimeout = Math.min(60_000, this.requestTimeoutMs);

    await new Promise<void>((resolveStart, rejectStart) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        rejectStart(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolveStart();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(0, '127.0.0.1');
    });

    const address = server.address() as AddressInfo | null;
    if (!address || typeof address === 'string') {
      server.close();
      throw new Error('Failed to bind Bridge HTTP server on 127.0.0.1');
    }

    this.server = server;
    this.port = address.port;
    this.token = token;

    this.writeRuntimeAtomic({
      url: `http://127.0.0.1:${this.port}`,
      port: this.port,
      token: this.token,
      pid: process.pid,
      startedAt: new Date(this.now()).toISOString()
    });

    this.engine.emitStatusUpdated();
    return this.getInfo();
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = null;
    this.token = null;
    this.rateTimestamps = [];

    if (server) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }

    this.cleanupOwnedRuntime();
    this.engine.emitStatusUpdated();
  }

  private writeRuntimeAtomic(payload: BridgeRuntimeFile): void {
    const tmpPath = `${this.runtimeFilePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const json = JSON.stringify(payload, null, 2);
    writeFileSync(tmpPath, json, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // ignore on Windows
    }
    renameSync(tmpPath, this.runtimeFilePath);
    try {
      chmodSync(this.runtimeFilePath, 0o600);
    } catch {
      // ignore on Windows
    }
  }

  private cleanupOwnedRuntime(): void {
    if (!existsSync(this.runtimeFilePath)) return;
    try {
      const raw = readFileSync(this.runtimeFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<BridgeRuntimeFile>;
      if (parsed.pid === process.pid) {
        unlinkSync(this.runtimeFilePath);
      }
    } catch {
      // ignore cleanup errors
    }
  }

  private isValidHost(hostHeader: string | undefined): boolean {
    if (!hostHeader || this.port === null) return false;
    const normalized = hostHeader.trim().toLowerCase();
    return (
      normalized === `127.0.0.1:${this.port}` || normalized === `localhost:${this.port}`
    );
  }

  private isValidToken(provided: string | string[] | undefined): boolean {
    if (!this.token || typeof provided !== 'string' || !provided) return false;
    const expectedBuf = Buffer.from(this.token, 'utf8');
    const providedBuf = Buffer.from(provided.trim(), 'utf8');
    if (expectedBuf.length !== providedBuf.length) return false;
    return timingSafeEqual(expectedBuf, providedBuf);
  }

  private checkRateLimit(): boolean {
    const nowMs = this.now();
    const cutoff = nowMs - this.rateLimitWindowMs;
    this.rateTimestamps = this.rateTimestamps.filter((ts) => ts > cutoff);
    if (this.rateTimestamps.length >= this.rateLimitMax) {
      return false;
    }
    this.rateTimestamps.push(nowMs);
    return true;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isValidHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: 'Forbidden host' });
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${this.port ?? 80}`);
    const pathname = parsedUrl.pathname;

    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        activeCount: this.engine.getActiveCount(),
        pendingApprovalCount: this.engine.getPendingApprovalCount()
      });
      return;
    }

    // All /api/bridge/* routes require authentication + rate limit
    if (!pathname.startsWith('/api/bridge/')) {
      sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }

    const providedToken = req.headers['x-agentschat-bridge-token'];
    if (!this.isValidToken(providedToken)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (!this.checkRateLimit()) {
      sendJson(res, 429, {
        ok: false,
        error: `Rate limit exceeded (max ${this.rateLimitMax}/min)`
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/bridge/clis') {
      sendJson(res, 200, {
        ok: true,
        clis: this.engine.listAvailableClis()
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/bridge/history') {
      const sessionKey = parsedUrl.searchParams.get('sessionKey')?.trim() || null;
      const rawLimit = Number(parsedUrl.searchParams.get('limit') || 20);
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
        : 20;
      const all = this.engine.listRelays(sessionKey ? Math.min(200, limit * 4) : limit);
      const relays = sessionKey
        ? all.filter((r) => r.sessionKey === sessionKey).slice(0, limit)
        : all.slice(0, limit);
      sendJson(res, 200, { ok: true, relays });
      return;
    }

    if (method === 'POST' && pathname === '/api/bridge/ask') {
      const payload = await this.readJsonBody(req, res);
      if (!payload) return;

      res.setTimeout(this.requestTimeoutMs);
      const rawTarget =
        (typeof payload.targetProvider === 'string' && payload.targetProvider) ||
        (typeof payload.target === 'string' && payload.target) ||
        '';
      const targetProvider = rawTarget.trim().toLowerCase() as CliProviderId;
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      if (!targetProvider || !prompt) {
        sendJson(res, 400, { ok: false, error: 'targetProvider (or target) and prompt are required' });
        return;
      }

      const workspacePath =
        (typeof payload.workspacePath === 'string' && payload.workspacePath.trim()) ||
        (typeof payload.workspace === 'string' && payload.workspace.trim()) ||
        null;
      const sandboxMode = parseSandboxMode(payload.sandboxMode);
      const files = Array.isArray(payload.files)
        ? payload.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : undefined;

      try {
        const relay = await this.engine.ask({
          targetProvider,
          targetAgentId:
            typeof payload.targetAgentId === 'string' ? payload.targetAgentId : null,
          prompt,
          sessionKey:
            typeof payload.sessionKey === 'string' ? payload.sessionKey : undefined,
          workspacePath,
          sandboxMode,
          files,
          fromAgent:
            typeof payload.fromAgent === 'string' ? payload.fromAgent : 'harness',
          skipApproval: payload.skipApproval === true
        });
        sendJson(res, 200, { ok: relay.status === 'done', relay });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { ok: false, error: msg });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/bridge/broadcast') {
      const payload = await this.readJsonBody(req, res);
      if (!payload) return;

      res.setTimeout(this.requestTimeoutMs);
      const targets = Array.isArray(payload.targets)
        ? payload.targets
            .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
            .map((t) => t.trim().toLowerCase() as CliProviderId)
        : [];
      const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
      if (targets.length === 0 || !prompt) {
        sendJson(res, 400, { ok: false, error: 'targets[] and prompt are required' });
        return;
      }

      const workspacePath =
        (typeof payload.workspacePath === 'string' && payload.workspacePath.trim()) ||
        (typeof payload.workspace === 'string' && payload.workspace.trim()) ||
        null;
      const sandboxMode = parseSandboxMode(payload.sandboxMode);
      const files = Array.isArray(payload.files)
        ? payload.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        : undefined;

      try {
        const relays = await this.engine.broadcast({
          targets,
          prompt,
          sessionKey:
            typeof payload.sessionKey === 'string' ? payload.sessionKey : undefined,
          workspacePath,
          sandboxMode,
          files,
          fromAgent:
            typeof payload.fromAgent === 'string' ? payload.fromAgent : 'harness',
          skipApproval: payload.skipApproval === true
        });
        sendJson(res, 200, {
          ok: relays.some((r) => r.status === 'done'),
          relays
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { ok: false, error: msg });
      }
      return;
    }

    if (method === 'POST' && pathname === '/api/bridge/notify') {
      const payload = await this.readJsonBody(req, res);
      if (!payload) return;

      const message = typeof payload.message === 'string' ? payload.message.trim() : '';
      if (!message) {
        sendJson(res, 400, { ok: false, error: 'message is required' });
        return;
      }
      const title =
        typeof payload.title === 'string' && payload.title.trim()
          ? payload.title.trim()
          : null;
      const priority: 'normal' | 'urgent' =
        payload.priority === 'urgent' ? 'urgent' : 'normal';
      const fromAgent =
        typeof payload.fromAgent === 'string' && payload.fromAgent.trim()
          ? payload.fromAgent.trim()
          : 'harness';

      try {
        const result = await this.engine.notifyUser({
          title,
          message,
          priority,
          fromAgent
        });
        sendJson(res, result.ok ? 200 : 500, result);
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  }

  private async readJsonBody(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<Record<string, unknown> | null> {
    let rawBody: string;
    try {
      rawBody = await readBodyLimited(req, this.maxBodyBytes);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        res.setHeader('Connection', 'close');
        sendJson(res, 413, { ok: false, error: 'Payload too large (max 256KB)' });
        return null;
      }
      sendJson(res, 400, { ok: false, error: 'Failed to read request body' });
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
      return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { ok: false, error: 'JSON body must be an object' });
      return null;
    }
    return parsed as Record<string, unknown>;
  }
}

class PayloadTooLargeError extends Error {}

function parseSandboxMode(raw: unknown): SandboxMode | undefined {
  if (raw === 'read-only' || raw === 'workspace-write' || raw === 'danger-full-access') {
    return raw;
  }
  return undefined;
}

function readBodyLimited(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        rejectBody(new PayloadTooLargeError('Payload exceeds max size'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolveBody(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.writableEnded) return;
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json, 'utf8')
  });
  res.end(json);
}
