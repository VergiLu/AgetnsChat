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
import type { AgentRecord, CliProviderId, DmBridgeInfo } from '../../shared/types';
import type { DirectMessageService } from './dm-service';

const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export interface DmBridgeConfigFile {
  url: string;
  port: number;
  token: string;
  pid: number;
  startedAt: string;
}

export interface DmBridgeServerOptions {
  dataDir: string;
  dmService: DirectMessageService;
  enabled?: boolean;
  cliScriptPath?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  maxBodyBytes?: number;
  now?: () => number;
}

export interface ResolveCliScriptPathOptions {
  isPackaged?: boolean;
  resourcesPath?: string;
  cwd?: string;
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

export function resolveDmCliScriptPath(options: ResolveCliScriptPathOptions = {}): string {
  const isPackaged = options.isPackaged ?? detectElectronPackaged();
  if (isPackaged) {
    const resPath =
      options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ??
      '';
    return join(resPath, 'bin', 'agentschat-dm.mjs');
  }

  const here =
    typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const cwd = options.cwd ?? process.cwd();
  const candidates = [
    resolve(here, '../../../resources/bin/agentschat-dm.mjs'),
    resolve(here, '../../resources/bin/agentschat-dm.mjs'),
    resolve(here, '../resources/bin/agentschat-dm.mjs'),
    resolve(cwd, 'resources/bin/agentschat-dm.mjs')
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(cwd, 'resources/bin/agentschat-dm.mjs');
}

export class DmBridgeServer {
  readonly dataDir: string;
  readonly configFilePath: string;
  readonly cliScriptPath: string;

  private readonly dmService: DirectMessageService;
  private readonly rateLimitMax: number;
  private readonly rateLimitWindowMs: number;
  private readonly maxBodyBytes: number;
  private readonly now: () => number;

  private enabled: boolean;
  private server: Server | null = null;
  private port: number | null = null;
  private token: string | null = null;
  private readonly rateMap = new Map<string, number[]>();

  constructor(options: DmBridgeServerOptions) {
    this.dataDir = options.dataDir;
    this.configFilePath = join(options.dataDir, 'dm-bridge.json');
    this.cliScriptPath = options.cliScriptPath ?? resolveDmCliScriptPath();
    this.dmService = options.dmService;
    this.enabled = options.enabled ?? true;
    this.rateLimitMax = Math.max(1, options.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX);
    this.rateLimitWindowMs = Math.max(1000, options.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS);
    this.maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
    this.now = options.now ?? Date.now;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isRunning(): boolean {
    return Boolean(this.server && this.port !== null && this.token !== null);
  }

  async start(): Promise<DmBridgeInfo> {
    this.enabled = true;
    if (this.isRunning()) {
      return this.getInfo();
    }

    mkdirSync(this.dataDir, { recursive: true });
    const token = randomBytes(32).toString('hex');
    const server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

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
      throw new Error('Failed to bind DM bridge server on 127.0.0.1');
    }

    this.server = server;
    this.port = address.port;
    this.token = token;

    this.writeConfigAtomic({
      url: `http://127.0.0.1:${this.port}`,
      port: this.port,
      token: this.token,
      pid: process.pid,
      startedAt: new Date().toISOString()
    });

    return this.getInfo();
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.port = null;
    this.token = null;
    this.rateMap.clear();

    if (server) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }

    this.cleanupOwnedConfig();
  }

  getSubprocessEnv(agentId: string): Record<string, string> {
    if (!this.isRunning() || this.port === null || !this.token) {
      return {};
    }
    const url = `http://127.0.0.1:${this.port}`;
    return {
      AGENTSCHAT_DM_URL: url,
      AGENTSCHAT_DM_TOKEN: this.token,
      AGENTSCHAT_AGENT_ID: agentId,
      AGENTSCHAT_DM_CLI: this.cliScriptPath,
      // Legacy aliases for backward compatibility with older external helper scripts
      AGENTWECHAT_DM_URL: url,
      AGENTWECHAT_DM_TOKEN: this.token,
      AGENTWECHAT_AGENT_ID: agentId,
      AGENTWECHAT_DM_CLI: this.cliScriptPath
    };
  }

  getInfo(): DmBridgeInfo {
    const running = this.isRunning();
    return {
      enabled: this.enabled,
      running,
      url: running && this.port !== null ? `http://127.0.0.1:${this.port}` : null,
      port: running ? this.port : null,
      cliScriptPath: this.cliScriptPath,
      configFilePath: this.configFilePath,
      tokenPreview: this.token ? `${this.token.slice(0, 6)}...${this.token.slice(-4)}` : null
    };
  }

  private writeConfigAtomic(payload: DmBridgeConfigFile): void {
    const tmpPath = `${this.configFilePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const json = JSON.stringify(payload, null, 2);
    writeFileSync(tmpPath, json, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    renameSync(tmpPath, this.configFilePath);
    try {
      chmodSync(this.configFilePath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
  }

  private cleanupOwnedConfig(): void {
    if (!existsSync(this.configFilePath)) return;
    try {
      const raw = readFileSync(this.configFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DmBridgeConfigFile>;
      if (parsed.pid === process.pid) {
        unlinkSync(this.configFilePath);
      }
    } catch {
      // ignore stale or unreadable config cleanup errors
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

  private checkRateLimit(agentId: string): boolean {
    const nowMs = this.now();
    const cutoff = nowMs - this.rateLimitWindowMs;

    // Periodically prune stale entries
    for (const [key, list] of this.rateMap) {
      const recent = list.filter((ts) => ts > cutoff);
      if (recent.length === 0) this.rateMap.delete(key);
      else if (recent.length !== list.length) this.rateMap.set(key, recent);
    }

    const existing = this.rateMap.get(agentId) ?? [];
    if (existing.length >= this.rateLimitMax) {
      return false;
    }
    existing.push(nowMs);
    this.rateMap.set(agentId, existing);
    return true;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isValidHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden host' });
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    const pathname = (req.url || '/').split('?')[0];

    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, pid: process.pid });
      return;
    }

    if (method === 'POST' && pathname === '/api/dm') {
      const providedToken =
        req.headers['x-agentschat-token'] ?? req.headers['x-agentwechat-token'];
      if (!this.isValidToken(providedToken)) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBodyLimited(req, this.maxBodyBytes);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          res.setHeader('Connection', 'close');
          sendJson(res, 413, { error: 'Payload too large (max 64KB)' });
          return;
        }
        sendJson(res, 400, { error: 'Failed to read request body' });
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' });
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendJson(res, 400, { error: 'JSON body must be an object' });
        return;
      }

      const payload = parsed as Record<string, unknown>;
      const content = typeof payload.content === 'string' ? payload.content.trim() : '';
      if (!content) {
        sendJson(res, 400, { error: 'content is required' });
        return;
      }

      const agentId = typeof payload.agentId === 'string' ? payload.agentId : undefined;
      const providerId = typeof payload.providerId === 'string' ? payload.providerId : undefined;
      const title =
        typeof payload.title === 'string' && payload.title.trim()
          ? payload.title.trim()
          : null;

      let priority: 'normal' | 'urgent' = 'normal';
      if (payload.priority !== undefined && payload.priority !== null) {
        if (payload.priority !== 'normal' && payload.priority !== 'urgent') {
          sendJson(res, 400, { error: 'priority must be "normal" or "urgent"' });
          return;
        }
        priority = payload.priority;
      }

      let resolved: AgentRecord;
      try {
        resolved = this.dmService.resolveAgent({
          agentId,
          providerId: providerId as CliProviderId | undefined
        });
      } catch {
        sendJson(res, 404, { error: 'Agent not found' });
        return;
      }

      if (!this.checkRateLimit(resolved.id)) {
        sendJson(res, 429, { error: 'Rate limit exceeded (max 10/min)' });
        return;
      }

      try {
        const { group, message } = this.dmService.deliverAgentDm({
          agentId: resolved.id,
          content,
          title,
          priority,
          origin: {
            kind: 'bridge_push',
            title,
            priority
          }
        });
        sendJson(res, 200, {
          ok: true,
          groupId: group.id,
          messageId: message.messageId
        });
      } catch (err) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Failed to deliver DM'
        });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  }
}

class PayloadTooLargeError extends Error {}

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
