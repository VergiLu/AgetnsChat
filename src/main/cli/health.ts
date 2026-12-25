import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  AgyServerStatus,
  CliAuthStatus,
  CliModelInfo,
  CliPingResult,
  CliProviderId,
  CliProviderRecord,
  CliStatus,
  ProviderQuotaSnapshot,
  ResolvedRuntimeInfo
} from '../../shared/types';
import { agyAdapter } from './adapters/agy';
import { codexAdapter } from './adapters/codex';
import { dshAdapter, inspectDshCredentialMetadata } from './adapters/dsh';
import { AdapterError, type CliAdapter } from './adapters/types';
import {
  discoverAllProviders,
  discoverProvider,
  type DiscoveryDeps,
  type DiscoveryResult,
  type RegistryAppEntry
} from './discovery';
import {
  resolveSpawnSpec,
  runProcess,
  stripAnsi,
  type RunProcessResult
} from './process-runner';
import {
  formatCodexQuotaSummary,
  formatDshQuotaSummary,
  parseAgyUsageQuota,
  readCodexQuotaFromSessions,
  readDshQuotaFromUsageFile
} from './quota';

export const LAYER1_TIMEOUT_MS = 5_000;
export const LAYER2_TIMEOUT_MS = 10_000;
export const LAYER3_PING_TIMEOUT_MS = 30_000;

export const PROVIDER_DISPLAY_NAMES: Record<CliProviderId, string> = {
  agy: 'AGY (Antigravity)',
  codex: 'Codex CLI',
  dsh: 'DSH (DeepSeek Harness)'
};

export interface HealthExecOptions {
  timeoutMs: number;
  cwd?: string | null;
  extraEnv?: Record<string, string>;
}

export interface HealthInspectorDeps {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  now?: () => string;
  discoveryDeps?: DiscoveryDeps;
  discoverProvider?: (
    providerId: CliProviderId,
    configuredPath: string | null,
    preloadedRegistry?: RegistryAppEntry[]
  ) => Promise<DiscoveryResult>;
  execRuntime?: (
    runtime: ResolvedRuntimeInfo,
    cliArgs: string[],
    options: HealthExecOptions
  ) => Promise<RunProcessResult>;
  getAdapter?: (providerId: CliProviderId) => CliAdapter;
  checkFileNonEmpty?: (filePath: string) => boolean;
  readTextFile?: (filePath: string) => string | null;
}

export interface InspectProviderInput {
  providerId: CliProviderId;
  displayName?: string;
  configuredPath?: string | null;
  enabled?: boolean;
  preloadedRegistry?: RegistryAppEntry[];
}

export interface LoginCommandInfo {
  providerId: CliProviderId;
  command: string;
  args: string[];
  displayCommand: string;
  terminalCommand: string;
  instructions: string;
}

function defaultCheckFileNonEmpty(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).size > 2;
  } catch {
    return false;
  }
}

function defaultReadTextFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

export async function defaultExecRuntime(
  runtime: ResolvedRuntimeInfo,
  cliArgs: string[],
  options: HealthExecOptions
): Promise<RunProcessResult> {
  const spec = resolveSpawnSpec(runtime, cliArgs, options.extraEnv);
  return runProcess({
    command: spec.command,
    args: spec.args,
    cwd: options.cwd,
    env: spec.env,
    shell: spec.shell,
    timeoutMs: options.timeoutMs
  });
}

export function getBuiltinAdapter(providerId: CliProviderId): CliAdapter {
  switch (providerId) {
    case 'codex':
      return codexAdapter;
    case 'agy':
      return agyAdapter;
    case 'dsh':
      return dshAdapter;
  }
}

export function parseVersion(rawOutput: string): string | null {
  const clean = stripAnsi(rawOutput).trim();
  if (!clean) return null;
  const semver = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)\b/.exec(clean);
  if (semver) return semver[1];
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim().length > 0);
  return firstLine ? firstLine.trim().slice(0, 64) : null;
}

export function parseAgyUsage(rawOutput: string): {
  quotaSummary: string | null;
  isUnauthenticated: boolean;
} {
  const parsed = parseAgyUsageQuota(rawOutput);
  return {
    quotaSummary: parsed.quotaSummary,
    isUnauthenticated: parsed.isUnauthenticated
  };
}

export function parseAgyModels(rawOutput: string): CliModelInfo[] {
  const clean = stripAnsi(rawOutput);
  const models: CliModelInfo[] = [];
  const seen = new Set<string>();

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const parts = line.split('\t').map((p) => p.trim());
    if (parts.length >= 2 && parts[0] && !seen.has(parts[0])) {
      seen.add(parts[0]);
      models.push({
        id: parts[0],
        label: parts[1]
      });
    }
  }

  return models;
}

export function parseAgyServerStatus(rawOutput: string): AgyServerStatus {
  const clean = stripAnsi(rawOutput);
  if (/status\s*:\s*(?:active|running)\b/i.test(clean)) return 'active';
  if (/status\s*:\s*(?:inactive|stopped|not running)\b/i.test(clean)) return 'inactive';
  return 'unknown';
}

function buildCodexModels(configToml: string | null): CliModelInfo[] {
  let defaultModel: string | null = null;
  if (configToml) {
    const match = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(configToml);
    if (match) defaultModel = match[1].trim();
  }

  const preset: CliModelInfo[] = [
    ...(defaultModel ? [{ id: defaultModel, label: `${defaultModel} (默认)`, isDefault: true }] : []),
    { id: 'gpt-5.4', label: 'GPT-5.4' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    { id: 'o3', label: 'o3' },
    { id: 'o4-mini', label: 'o4-mini' }
  ];

  const seen = new Set<string>();
  return preset.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
}

function buildDshModels(defaultModel: string | null): CliModelInfo[] {
  const chosenDefault = defaultModel || 'deepseek-flash';
  const preset: CliModelInfo[] = [
    {
      id: 'deepseek-flash',
      label: 'DeepSeek Flash',
      isDefault: chosenDefault === 'deepseek-flash'
    },
    {
      id: 'deepseek-chat',
      label: 'DeepSeek Chat',
      isDefault: chosenDefault === 'deepseek-chat'
    },
    {
      id: 'deepseek-reasoner',
      label: 'DeepSeek Reasoner',
      isDefault: chosenDefault === 'deepseek-reasoner'
    }
  ];

  if (!preset.some((m) => m.id === chosenDefault)) {
    preset.unshift({ id: chosenDefault, label: chosenDefault, isDefault: true });
  }
  return preset;
}

function parseNowDate(iso: string): Date {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : new Date();
}

/**
 * Runs Layer 1 (binary + version, 5s timeout) and Layer 2 (zero-token auth/quota/models/server, 10s timeout)
 * for a single CLI provider and maps cleanly to the 5 CliStatus states.
 */
export async function inspectProviderHealth(
  input: InspectProviderInput,
  deps: HealthInspectorDeps = {}
): Promise<CliProviderRecord> {
  const {
    providerId,
    displayName = PROVIDER_DISPLAY_NAMES[providerId],
    configuredPath = null,
    enabled = true,
    preloadedRegistry
  } = input;

  const env = deps.env ?? process.env;
  const home = deps.homeDir ?? homedir();
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const nowDate = parseNowDate(now);
  const execRuntime = deps.execRuntime ?? defaultExecRuntime;
  const checkFileNonEmpty = deps.checkFileNonEmpty ?? defaultCheckFileNonEmpty;
  const readTextFile = deps.readTextFile ?? defaultReadTextFile;
  const runDiscover =
    deps.discoverProvider ??
    ((id: CliProviderId, cfgPath: string | null, reg?: RegistryAppEntry[]) =>
      discoverProvider(id, cfgPath, deps.discoveryDeps, reg));

  const discovery = await runDiscover(providerId, configuredPath, preloadedRegistry);

  if (!enabled) {
    return {
      id: providerId,
      displayName,
      configuredPath,
      detectedPath: discovery.detectedPath,
      discoverySource: discovery.source,
      resolvedRuntime: discovery.runtime,
      version: null,
      status: 'disabled',
      authStatus: 'unknown',
      authDetail: '已停用',
      quotaSummary: null,
      quota: null,
      models: [],
      serverStatus: providerId === 'agy' ? 'unknown' : null,
      lastCheckedAt: now,
      lastError: null,
      enabled: false,
      candidates: discovery.candidates
    };
  }

  if (!discovery.runtime || !discovery.detectedPath) {
    const brokenCustom = Boolean(configuredPath && configuredPath.trim().length > 0);
    return {
      id: providerId,
      displayName,
      configuredPath,
      detectedPath: null,
      discoverySource: discovery.source,
      resolvedRuntime: null,
      version: null,
      status: 'not_found',
      authStatus: 'unknown',
      authDetail: brokenCustom
        ? `自定义路径不存在: ${configuredPath}`
        : `未在本机找到 ${displayName} 可执行文件`,
      quotaSummary: null,
      quota: null,
      models: [],
      serverStatus: providerId === 'agy' ? 'unknown' : null,
      lastCheckedAt: now,
      lastError: brokenCustom
        ? `配置的路径无效: ${configuredPath}`
        : '可执行文件未找到，请手动选择路径或重新扫描',
      enabled: true,
      candidates: discovery.candidates
    };
  }

  // Layer 1: Binary execution + version probe (5s timeout)
  const versionRun = await execRuntime(discovery.runtime, ['--version'], {
    timeoutMs: LAYER1_TIMEOUT_MS
  });

  if (versionRun.spawnError || versionRun.timedOut || versionRun.exitCode !== 0) {
    const errDetail = versionRun.spawnError
      ? `无法启动可执行文件: ${versionRun.spawnError}`
      : versionRun.timedOut
        ? `版本检测超时 (${LAYER1_TIMEOUT_MS / 1000}s)`
        : `版本检测失败 (exit=${versionRun.exitCode}): ${stripAnsi(versionRun.stderr || versionRun.stdout).trim().slice(0, 240)}`;
    return {
      id: providerId,
      displayName,
      configuredPath,
      detectedPath: discovery.detectedPath,
      discoverySource: discovery.source,
      resolvedRuntime: discovery.runtime,
      version: null,
      status: 'not_found',
      authStatus: 'error',
      authDetail: errDetail,
      quotaSummary: null,
      quota: null,
      models: [],
      serverStatus: providerId === 'agy' ? 'unknown' : null,
      lastCheckedAt: now,
      lastError: errDetail,
      enabled: true,
      candidates: discovery.candidates
    };
  }

  const version = parseVersion(`${versionRun.stdout}\n${versionRun.stderr}`);

  // Layer 2: Zero-token auth, quota, model catalog, and server status (10s timeout)
  let status: CliStatus = 'ready';
  let authStatus: CliAuthStatus = 'unknown';
  let authDetail: string | null = null;
  let quotaSummary: string | null = null;
  let quota: ProviderQuotaSnapshot | null = null;
  let models: CliModelInfo[] = [];
  let serverStatus: AgyServerStatus | null = providerId === 'agy' ? 'unknown' : null;
  let lastError: string | null = null;

  if (providerId === 'codex') {
    const loginRun = await execRuntime(discovery.runtime, ['login', 'status'], {
      timeoutMs: LAYER2_TIMEOUT_MS
    });
    // codex login status writes "Logged in using ChatGPT" to stderr (exit 0)
    const combined = stripAnsi(`${loginRun.stdout}\n${loginRun.stderr}`).trim();
    const hasApiKey = Boolean(env.OPENAI_API_KEY && env.OPENAI_API_KEY.trim().length > 0);
    const codexHome = env.CODEX_HOME?.trim() || join(home, '.codex');
    const hasAuthJson = checkFileNonEmpty(join(codexHome, 'auth.json'));
    models = buildCodexModels(readTextFile(join(codexHome, 'config.toml')));
    quota = readCodexQuotaFromSessions(codexHome, nowDate);
    quotaSummary = formatCodexQuotaSummary(quota);

    const loggedInViaCli =
      loginRun.exitCode === 0 &&
      /logged in/i.test(combined) &&
      !/not logged in/i.test(combined);

    if (loggedInViaCli) {
      authStatus = 'authenticated';
      status = 'ready';
      authDetail = combined.split(/\r?\n/)[0]?.trim() || 'Codex 已登录';
    } else if (hasApiKey) {
      authStatus = 'authenticated';
      status = 'ready';
      authDetail = 'OPENAI_API_KEY 已配置';
    } else if (hasAuthJson && loginRun.exitCode === 0) {
      authStatus = 'authenticated';
      status = 'ready';
      authDetail = '检测到 ~/.codex/auth.json 本地凭证';
    } else {
      authStatus = 'unauthenticated';
      status = 'needs_auth';
      authDetail = '未登录 Codex，请点击「打开终端登录」运行 codex login';
      lastError = combined.slice(0, 240) || '未检测到有效 Codex 登录态';
    }
  } else if (providerId === 'agy') {
    const [usageRun, modelsRun, serverRun] = await Promise.all([
      execRuntime(discovery.runtime, ['usage'], { timeoutMs: LAYER2_TIMEOUT_MS }),
      execRuntime(discovery.runtime, ['models'], { timeoutMs: LAYER2_TIMEOUT_MS }),
      execRuntime(discovery.runtime, ['server', 'status'], { timeoutMs: LAYER2_TIMEOUT_MS })
    ]);

    const usageCombined = `${usageRun.stdout}\n${usageRun.stderr}`;
    const parsedUsage = parseAgyUsageQuota(usageCombined, nowDate);
    quotaSummary = parsedUsage.quotaSummary;
    models = modelsRun.exitCode === 0 ? parseAgyModels(modelsRun.stdout) : [];
    serverStatus = parseAgyServerStatus(`${serverRun.stdout}\n${serverRun.stderr}`);

    if (usageRun.exitCode === 0 && !parsedUsage.isUnauthenticated) {
      quota = parsedUsage.quota;
      authStatus = 'authenticated';
      status = 'ready';
      authDetail =
        models.length > 0
          ? `Antigravity 已登录 (${models.length} 个可用模型)`
          : 'Antigravity 已登录';
    } else {
      authStatus = 'unauthenticated';
      status = 'needs_auth';
      authDetail = '未登录 Antigravity，请点击「打开终端登录」运行 agy login';
      lastError =
        stripAnsi(usageRun.stderr || usageRun.stdout).trim().slice(0, 240) ||
        'agy usage 检测未通过';
    }
  } else if (providerId === 'dsh') {
    const helpRun = await execRuntime(discovery.runtime, ['--profile', 'headless', '--help'], {
      timeoutMs: LAYER2_TIMEOUT_MS
    });
    const dshHome = env.DSH_HOME?.trim() || join(home, '.dsh');
    const credMeta = inspectDshCredentialMetadata(env, home);
    const hasCredFile =
      credMeta.hasCredentialsFile || checkFileNonEmpty(join(dshHome, '.credentials.yaml'));
    const hasAuth = credMeta.hasApiKeyEnv || hasCredFile;

    models = buildDshModels(credMeta.desktopDefaultModel);
    quota = readDshQuotaFromUsageFile(dshHome, nowDate, readTextFile);
    quotaSummary = formatDshQuotaSummary(quota);

    if (helpRun.exitCode !== 0 || helpRun.spawnError || helpRun.timedOut) {
      authStatus = 'error';
      status = 'needs_auth';
      authDetail = 'DSH headless 模式启动异常';
      lastError =
        helpRun.spawnError ||
        (helpRun.timedOut ? 'dsh --profile headless --help 超时' : stripAnsi(helpRun.stderr).trim().slice(0, 240)) ||
        `exit=${helpRun.exitCode}`;
    } else if (hasAuth) {
      authStatus = 'authenticated';
      status = 'ready';
      if (credMeta.hasApiKeyEnv) {
        authDetail = 'DEEPSEEK_API_KEY 已配置';
      } else if (credMeta.hasAccountPlatformToken) {
        authDetail = 'DeepSeek 账号已登录 (本地凭证)';
      } else {
        authDetail = '检测到 ~/.dsh/.credentials.yaml 本地凭证';
      }
    } else {
      authStatus = 'unauthenticated';
      status = 'needs_auth';
      authDetail = '未检测到 DeepSeek 凭证，请打开 DeepSeek Harness 登录或配置 DEEPSEEK_API_KEY';
      lastError = '缺少 DeepSeek 认证凭证';
    }
  }

  return {
    id: providerId,
    displayName,
    configuredPath,
    detectedPath: discovery.detectedPath,
    discoverySource: discovery.source,
    resolvedRuntime: discovery.runtime,
    version,
    status,
    authStatus,
    authDetail,
    quotaSummary,
    quota,
    models,
    serverStatus,
    lastCheckedAt: now,
    lastError,
    enabled: true,
    candidates: discovery.candidates
  };
}

/**
 * Runs Layer 1 + Layer 2 health inspection for all providers in parallel (sharing one Registry scan).
 */
export async function inspectAllProviders(
  providers: Array<Pick<CliProviderRecord, 'id' | 'displayName' | 'configuredPath' | 'enabled'>>,
  deps: HealthInspectorDeps = {},
  onEachComplete?: (record: CliProviderRecord) => void
): Promise<CliProviderRecord[]> {
  // Share a single Windows Uninstall Registry query across all providers
  let preloadedRegistry: RegistryAppEntry[] | undefined;
  if (!deps.discoverProvider) {
    const discovered = await discoverAllProviders(
      Object.fromEntries(providers.map((p) => [p.id, p.configuredPath])) as Partial<
        Record<CliProviderId, string | null>
      >,
      deps.discoveryDeps
    );
    const wrappedDeps: HealthInspectorDeps = {
      ...deps,
      discoverProvider: async (id) => discovered[id]
    };
    const results = await Promise.all(
      providers.map(async (p) => {
        const rec = await inspectProviderHealth(
          {
            providerId: p.id,
            displayName: p.displayName,
            configuredPath: p.configuredPath,
            enabled: p.enabled
          },
          wrappedDeps
        );
        onEachComplete?.(rec);
        return rec;
      })
    );
    return results;
  }

  const results = await Promise.all(
    providers.map(async (p) => {
      const rec = await inspectProviderHealth(
        {
          providerId: p.id,
          displayName: p.displayName,
          configuredPath: p.configuredPath,
          enabled: p.enabled,
          preloadedRegistry
        },
        deps
      );
      onEachComplete?.(rec);
      return rec;
    })
  );
  return results;
}

/**
 * Layer 3: On-demand live end-to-end ping through the real streaming adapter (30s timeout).
 */
export async function pingProvider(
  providerId: CliProviderId,
  runtime: ResolvedRuntimeInfo | null,
  options: {
    model?: string | null;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
  deps: Pick<HealthInspectorDeps, 'getAdapter'> = {}
): Promise<CliPingResult> {
  const startedAt = Date.now();
  if (!runtime) {
    return {
      providerId,
      ok: false,
      replyText: '',
      ttftMs: null,
      totalMs: 0,
      error: `未找到可用的 ${PROVIDER_DISPLAY_NAMES[providerId]} 运行时`
    };
  }

  const adapter = (deps.getAdapter ?? getBuiltinAdapter)(providerId);
  let ttftMs: number | null = null;

  try {
    const result = await adapter.run(
      {
        prompt: 'Reply with just OK',
        runtime,
        sandboxMode: 'read-only',
        model: options.model ?? null,
        timeoutMs: options.timeoutMs ?? LAYER3_PING_TIMEOUT_MS,
        signal: options.signal
      },
      (event) => {
        if (ttftMs === null && (event.type === 'text_delta' || event.type === 'thinking')) {
          ttftMs = Date.now() - startedAt;
        }
      }
    );

    const totalMs = Date.now() - startedAt;
    if (result.aborted) {
      return {
        providerId,
        ok: false,
        replyText: result.text,
        ttftMs,
        totalMs,
        sessionId: result.sessionId,
        exitCode: result.exitCode,
        error: '测试请求已中止'
      };
    }

    return {
      providerId,
      ok: result.exitCode === 0 && result.text.trim().length > 0,
      replyText: result.text.trim(),
      ttftMs,
      totalMs,
      sessionId: result.sessionId,
      exitCode: result.exitCode,
      error: result.exitCode === 0 ? null : result.rawStderr || `exit=${result.exitCode}`
    };
  } catch (err) {
    const totalMs = Date.now() - startedAt;
    const adapterErr = err instanceof AdapterError ? err : null;
    return {
      providerId,
      ok: false,
      replyText: adapterErr?.partialText?.trim() ?? '',
      ttftMs,
      totalMs,
      exitCode: adapterErr?.exitCode ?? null,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

/**
 * Generates platform-safe terminal login commands for Needs Auth remediation.
 */
export function getLoginCommand(
  providerId: CliProviderId,
  runtime?: ResolvedRuntimeInfo | null
): LoginCommandInfo {
  const quote = (p: string) => (/\s/.test(p) ? `"${p}"` : p);

  if (providerId === 'codex') {
    const exe = runtime?.executablePath || 'codex';
    return {
      providerId,
      command: exe,
      args: ['login'],
      displayCommand: 'codex login',
      terminalCommand: `${quote(exe)} login`,
      instructions: '在打开的终端中完成 ChatGPT 或 OpenAI API Key 登录，完成后点击「重新检测」。'
    };
  }

  if (providerId === 'agy') {
    const exe = runtime?.executablePath || 'agy';
    return {
      providerId,
      command: exe,
      args: ['login'],
      displayCommand: 'agy login',
      terminalCommand: `${quote(exe)} login`,
      instructions: '在打开的终端中完成 Antigravity 账号登录，完成后点击「重新检测」。'
    };
  }

  // dsh: launches DeepSeek Harness desktop app or shows DEEPSEEK_API_KEY hint
  const harnessExe =
    runtime?.runnerPath ||
    (runtime?.executablePath?.toLowerCase().endsWith('deepseek harness.exe')
      ? runtime.executablePath
      : runtime?.executablePath
        ? join(dirname(runtime.executablePath), '..', '..', '..', '..', 'DeepSeek Harness.exe')
        : 'DeepSeek Harness.exe');

  return {
    providerId,
    command: harnessExe,
    args: [],
    displayCommand: 'DeepSeek Harness (或设置 DEEPSEEK_API_KEY)',
    terminalCommand: `echo 请启动 DeepSeek Harness 完成账号登录，或执行 setx DEEPSEEK_API_KEY "你的Key" & start "" ${quote(harnessExe)}`,
    instructions: '请打开 DeepSeek Harness 客户端登录账号，或配置 DEEPSEEK_API_KEY 环境变量后点击「重新检测」。'
  };
}

/**
 * Controls the shared local AGY daemon (`agy server start | stop | status`).
 */
export async function toggleAgyServer(
  runtime: ResolvedRuntimeInfo | null,
  action: 'start' | 'stop' | 'status',
  deps: Pick<HealthInspectorDeps, 'execRuntime'> = {}
): Promise<{ ok: boolean; status: AgyServerStatus; output: string }> {
  if (!runtime) {
    return {
      ok: false,
      status: 'unknown',
      output: '未找到 AGY CLI 可执行文件'
    };
  }

  const execRuntime = deps.execRuntime ?? defaultExecRuntime;
  const actionRun = await execRuntime(runtime, ['server', action], { timeoutMs: 15_000 });
  const actionOutput = stripAnsi(`${actionRun.stdout}\n${actionRun.stderr}`).trim();

  if (action === 'status') {
    const status = parseAgyServerStatus(actionOutput);
    return {
      ok: actionRun.exitCode === 0,
      status,
      output: actionOutput
    };
  }

  // Re-verify live server status after start/stop
  const statusRun = await execRuntime(runtime, ['server', 'status'], { timeoutMs: 8_000 });
  const statusOutput = stripAnsi(`${statusRun.stdout}\n${statusRun.stderr}`).trim();
  const status = parseAgyServerStatus(statusOutput);

  return {
    ok: actionRun.exitCode === 0,
    status,
    output: actionOutput || statusOutput
  };
}
