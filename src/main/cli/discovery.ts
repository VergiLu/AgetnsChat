import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import type {
  CliCandidate,
  CliDiscoverySource,
  CliProviderId,
  RegistryScanReport,
  ResolvedRuntimeInfo
} from '../../shared/types';
import { runProcess } from './process-runner';
import { scanWindowsRegistry } from './registry-scanner';

export interface RegistryAppEntry {
  displayName: string;
  installLocation?: string;
  displayIcon?: string;
  uninstallString?: string;
}

export interface DiscoveryDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  /** Additional user-verified agent directories (e.g. from AppSettings.customAgentFolders) */
  extraSearchDirs?: string[];
  /** Optional pre-scanned Windows Registry report to incorporate matchedProviders without re-querying */
  registryScanReport?: RegistryScanReport | null;
  existsSync?: (targetPath: string) => boolean;
  isFile?: (targetPath: string) => boolean;
  listSubdirs?: (dirPath: string) => string[];
  whereLookup?: (binaryName: string) => Promise<string[]>;
  queryUninstallRegistry?: () => Promise<RegistryAppEntry[]>;
  resolveNodeExecutable?: () => Promise<string | null>;
}

export interface DiscoveryResult {
  providerId: CliProviderId;
  detectedPath: string | null;
  source: CliDiscoverySource;
  runtime: ResolvedRuntimeInfo | null;
  candidates: CliCandidate[];
}

const DEFAULT_PROVIDERS: CliProviderId[] = ['agy', 'codex', 'dsh'];

function defaultIsFile(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function defaultListSubdirs(dirPath: string): string[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dirPath, entry.name));
  } catch {
    return [];
  }
}

function normalizePathKey(targetPath: string, platform: NodeJS.Platform): string {
  const norm = normalize(targetPath);
  return platform === 'win32' ? norm.toLowerCase() : norm;
}

/**
 * Ranks Windows executable extensions so .exe / .cmd are always preferred over .ps1 or extensionless shims.
 */
export function scoreWindowsExecutable(targetPath: string): number {
  const ext = extname(targetPath).toLowerCase();
  switch (ext) {
    case '.exe':
      return 100;
    case '.cmd':
      return 90;
    case '.bat':
      return 80;
    case '.js':
    case '.mjs':
    case '.cjs':
      return 70;
    case '':
      return 50;
    case '.ps1':
      return 10;
    default:
      return 40;
  }
}

export async function defaultWhereLookup(
  binaryName: string,
  platform: NodeJS.Platform = process.platform
): Promise<string[]> {
  const cmd = platform === 'win32' ? 'where.exe' : 'which';
  const result = await runProcess({
    command: cmd,
    args: [binaryName],
    timeoutMs: 4000
  });
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    return [];
  }
  const lines = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('INFO:'));

  if (platform === 'win32') {
    return lines
      .filter((line) => extname(line).toLowerCase() !== '.ps1')
      .sort((a, b) => scoreWindowsExecutable(b) - scoreWindowsExecutable(a));
  }
  return lines;
}

/**
 * Queries Windows Uninstall Registry keys (HKCU + HKLM + WOW6432Node) for DeepSeek Harness & Antigravity.
 */
export async function defaultQueryUninstallRegistry(
  platform: NodeJS.Platform = process.platform
): Promise<RegistryAppEntry[]> {
  if (platform !== 'win32') return [];

  const psScript = [
    "$paths = @(",
    "  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
    ");",
    "$items = Get-ItemProperty -Path $paths -ErrorAction SilentlyContinue |",
    "  Where-Object { $_.DisplayName -match 'DeepSeek|Antigravity|Codex' } |",
    "  ForEach-Object {",
    "    [PSCustomObject]@{",
    "      displayName = [string]$_.DisplayName;",
    "      installLocation = [string]$_.InstallLocation;",
    "      displayIcon = [string]$_.DisplayIcon;",
    "      uninstallString = [string]$_.UninstallString",
    "    }",
    "  };",
    "if ($null -eq $items) { '[]' } else { @($items) | ConvertTo-Json -Compress }"
  ].join(' ');

  const result = await runProcess({
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-Command', psScript],
    timeoutMs: 5000
  });

  if (result.exitCode !== 0 || !result.stdout.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(result.stdout.trim()) as RegistryAppEntry | RegistryAppEntry[];
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

export function extractInstallRootFromRegistryEntry(entry: RegistryAppEntry): string | null {
  const loc = entry.installLocation?.trim();
  if (loc) {
    return loc.replace(/^"+|"+$/g, '');
  }

  const icon = entry.displayIcon?.trim();
  if (icon) {
    // Example: "C:\Users\...\Antigravity.exe,0"
    const cleaned = icon.replace(/,\s*-?\d+$/, '').replace(/^"+|"+$/g, '').trim();
    if (cleaned) {
      return dirname(cleaned);
    }
  }

  const uninstall = entry.uninstallString?.trim();
  if (uninstall) {
    const quotedMatch = /^"([^"]+)"/.exec(uninstall);
    const exePath = quotedMatch ? quotedMatch[1] : uninstall.split(/\s+/)[0];
    if (exePath) {
      return dirname(exePath);
    }
  }

  return null;
}

async function defaultResolveNodeExecutable(
  platform: NodeJS.Platform,
  whereLookup: (name: string) => Promise<string[]>,
  isFileFn: (p: string) => boolean
): Promise<string | null> {
  const fromPath = await whereLookup('node');
  for (const cand of fromPath) {
    if (isFileFn(cand)) return cand;
  }

  // If running under standard Node (not Electron), process.execPath is already node.exe
  if (!('electron' in process.versions) && isFileFn(process.execPath)) {
    return process.execPath;
  }

  if (platform === 'win32') {
    const commonNodes = [
      join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
      join(process.env.LOCALAPPDATA || '', 'nodejs', 'node.exe')
    ];
    for (const p of commonNodes) {
      if (p && isFileFn(p)) return p;
    }
  }

  return null;
}

function getKnownDirCandidates(
  providerId: CliProviderId,
  env: NodeJS.ProcessEnv,
  cwd: string,
  home: string,
  listSubdirs: (dirPath: string) => string[]
): string[] {
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const programFiles = env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  if (providerId === 'codex') {
    const results = [
      join(appData, 'npm', 'codex.cmd'),
      join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
      join(localAppData, 'pnpm', 'codex.cmd'),
      join(home, '.volta', 'bin', 'codex.cmd'),
      join(home, '.volta', 'bin', 'codex.exe'),
      join(home, '.npm-global', 'codex.cmd')
    ];

    const nvmDir = join(appData, 'nvm');
    for (const sub of listSubdirs(nvmDir)) {
      results.push(join(sub, 'codex.cmd'));
    }
    return results;
  }

  if (providerId === 'agy') {
    return [
      join(localAppData, 'agy', 'bin', 'agy.exe'),
      join(home, '.local', 'bin', 'agy.exe'),
      join(localAppData, 'Programs', 'antigravity', 'bin', 'agy.exe'),
      join(localAppData, 'Programs', 'Antigravity', 'bin', 'agy.exe'),
      join(localAppData, 'Programs', 'antigravity', 'agy.exe'),
      join(localAppData, 'Programs', 'Antigravity', 'agy.exe'),
      join(programFiles, 'Antigravity', 'bin', 'agy.exe')
    ];
  }

  // dsh (DeepSeek Harness — frequently NOT in PATH)
  // Prefer official installed DeepSeek Harness (typically newest 0.3.x+) before sibling workspace folders.
  const results: string[] = [];
  const dshSubPath = join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');

  if (env.DSH_HOME) {
    results.push(join(env.DSH_HOME, dshSubPath));
  }

  results.push(
    join(localAppData, 'Programs', 'DeepSeek Harness', dshSubPath),
    join(programFiles, 'DeepSeek Harness', dshSubPath),
    join(programFilesX86, 'DeepSeek Harness', dshSubPath),
    join(home, 'DeepSeek Harness', dshSubPath)
  );

  // Sibling and parent workspace scan (e.g. D:\Agents\AgentsChat -> D:\Agents\DSH\...)
  const workspaceParents = new Set<string>([
    cwd,
    dirname(cwd),
    dirname(dirname(cwd)),
    'D:\\Agents'
  ]);
  for (const parent of workspaceParents) {
    if (!parent || parent.length < 3) continue;
    results.push(join(parent, 'DSH', dshSubPath));
    for (const sibling of listSubdirs(parent)) {
      results.push(join(sibling, dshSubPath));
    }
  }

  return results;
}

function getExtraSearchDirCandidates(
  providerId: CliProviderId,
  extraSearchDirs: string[] | undefined,
  listSubdirs: (dirPath: string) => string[]
): string[] {
  if (!extraSearchDirs || extraSearchDirs.length === 0) return [];
  const results: string[] = [];

  const appendForRoot = (root: string): void => {
    if (providerId === 'agy') {
      results.push(
        join(root, 'agy.exe'),
        join(root, 'agy.cmd'),
        join(root, 'bin', 'agy.exe'),
        join(root, 'resources', 'cli', 'bin', 'agy.exe')
      );
    } else if (providerId === 'codex') {
      results.push(
        join(root, 'codex.cmd'),
        join(root, 'codex.exe'),
        join(root, 'bin', 'codex.cmd'),
        join(root, 'bin', 'codex.exe'),
        join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
        join(root, 'bin', 'codex.js')
      );
    } else if (providerId === 'dsh') {
      const dshSub = join('resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
      results.push(
        join(root, 'dsh.cmd'),
        join(root, 'dsh.exe'),
        join(root, dshSub),
        join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.exe'),
        join(root, 'DeepSeek Harness.exe')
      );
    }
  };

  for (const rawDir of extraSearchDirs) {
    const dir = rawDir?.trim();
    if (!dir) continue;
    appendForRoot(dir);
    for (const sub of listSubdirs(dir)) {
      appendForRoot(sub);
    }
  }

  return results;
}

function getRegistryCandidates(
  providerId: CliProviderId,
  entries: RegistryAppEntry[]
): string[] {
  const results: string[] = [];

  for (const entry of entries) {
    const name = entry.displayName || '';
    const root = extractInstallRootFromRegistryEntry(entry);
    if (!root) continue;

    if (providerId === 'dsh' && /deepseek/i.test(name)) {
      results.push(
        join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
        join(root, 'resources', 'runtime', 'cli', 'bin', 'dsh.exe'),
        join(root, 'DeepSeek Harness.exe')
      );
    } else if (providerId === 'agy' && /antigravity/i.test(name)) {
      results.push(
        join(root, 'bin', 'agy.exe'),
        join(root, 'agy.exe'),
        join(root, 'resources', 'cli', 'bin', 'agy.exe')
      );
    } else if (providerId === 'codex' && /codex/i.test(name)) {
      results.push(join(root, 'codex.exe'), join(root, 'bin', 'codex.exe'));
    }
  }

  return results;
}

/**
 * Resolves the optimal direct execution runtime for a discovered CLI path.
 * - For codex.cmd: resolves underlying @openai/codex/bin/codex.js via node.exe (avoids cmd.exe quoting issues).
 * - For dsh.cmd / DeepSeek Harness.exe: resolves DeepSeek Harness.exe + --expose-internals + cli.js with ELECTRON_RUN_AS_NODE=1.
 * - For agy.exe: invokes directly without shell.
 */
export async function resolveRuntimeForPath(
  providerId: CliProviderId,
  executablePath: string,
  source: CliDiscoverySource,
  candidates: CliCandidate[] = [],
  deps: DiscoveryDeps = {}
): Promise<ResolvedRuntimeInfo> {
  const platform = deps.platform ?? process.platform;
  const exists = deps.existsSync ?? existsSync;
  const isFile = deps.isFile ?? defaultIsFile;
  const whereLookup = deps.whereLookup ?? ((name: string) => defaultWhereLookup(name, platform));
  const resolveNode =
    deps.resolveNodeExecutable ??
    (() => defaultResolveNodeExecutable(platform, whereLookup, isFile));

  const lower = executablePath.toLowerCase();

  if (providerId === 'codex') {
    let codexJs: string | null = null;
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      codexJs = executablePath;
    } else if (lower.endsWith('.cmd') || extname(executablePath) === '') {
      const candidateJs = join(
        dirname(executablePath),
        'node_modules',
        '@openai',
        'codex',
        'bin',
        'codex.js'
      );
      if (isFile(candidateJs)) {
        codexJs = candidateJs;
      }
    }

    if (codexJs) {
      const localNode = join(dirname(executablePath), 'node.exe');
      const nodeExe = isFile(localNode) ? localNode : await resolveNode();
      if (nodeExe) {
        return {
          executablePath,
          runnerPath: nodeExe,
          scriptPath: codexJs,
          source,
          candidates
        };
      }
      // Fallback inside packaged Electron if system node.exe is absent from PATH
      return {
        executablePath,
        runnerPath: process.execPath,
        scriptPath: codexJs,
        extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
        source,
        candidates
      };
    }

    return { executablePath, source, candidates };
  }

  if (providerId === 'dsh') {
    let dshRoot: string | null = null;
    if (lower.endsWith('dsh.cmd') || lower.endsWith('dsh.exe') || lower.endsWith('dsh')) {
      const maybeRoot = resolve(dirname(executablePath), '..', '..', '..', '..');
      if (isFile(join(maybeRoot, 'DeepSeek Harness.exe'))) {
        dshRoot = maybeRoot;
      }
    } else if (lower.endsWith('deepseek harness.exe')) {
      dshRoot = dirname(executablePath);
    }

    if (dshRoot) {
      const harnessExe = join(dshRoot, 'DeepSeek Harness.exe');
      const appAsar = join(dshRoot, 'resources', 'app.asar');
      const cliJs = join(
        appAsar,
        'dsh',
        'node_modules',
        '@deepseek-ai',
        'dsh-desktop-host',
        'lib',
        'cli.js'
      );
      if (isFile(harnessExe) && exists(appAsar)) {
        return {
          executablePath,
          runnerPath: harnessExe,
          scriptPath: cliJs,
          extraArgs: ['--expose-internals'],
          extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
          source,
          candidates
        };
      }
    }

    return { executablePath, source, candidates };
  }

  // agy or direct binary
  return {
    executablePath,
    source,
    candidates
  };
}

/**
 * 4-tier CLI discovery pipeline:
 *   1. User-configured path
 *   2. PATH via where.exe / which (preferring .exe/.cmd over .ps1)
 *   3. Known install directories & sibling scan
 *   4. Windows Uninstall Registry (HKCU/HKLM)
 */
export async function discoverProvider(
  providerId: CliProviderId,
  configuredPath: string | null = null,
  deps: DiscoveryDeps = {},
  preloadedRegistryEntries?: RegistryAppEntry[]
): Promise<DiscoveryResult> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const home = deps.homeDir ?? homedir();
  const isFile = deps.isFile ?? defaultIsFile;
  const listSubdirs = deps.listSubdirs ?? defaultListSubdirs;
  const whereLookup = deps.whereLookup ?? ((name: string) => defaultWhereLookup(name, platform));
  const queryRegistry =
    deps.queryUninstallRegistry ?? (() => defaultQueryUninstallRegistry(platform));

  const seen = new Set<string>();
  const candidates: CliCandidate[] = [];

  const addCandidate = (
    rawPath: string | null | undefined,
    source: Exclude<CliDiscoverySource, 'none'>,
    notes?: string,
    recordMissing = false
  ): CliCandidate | null => {
    const trimmed = rawPath?.trim();
    if (!trimmed) return null;
    const normalized = normalize(trimmed);
    const key = normalizePathKey(normalized, platform);
    if (seen.has(key)) return null;

    const exists = isFile(normalized);
    if (!exists && !recordMissing) {
      return null;
    }

    seen.add(key);
    const cand: CliCandidate = {
      path: normalized,
      source,
      exists,
      ...(notes ? { notes } : {})
    };
    candidates.push(cand);
    return cand;
  };

  // Tier 1: User-configured path (record even if missing so Diagnostics can show broken custom path)
  if (configuredPath && configuredPath.trim().length > 0) {
    addCandidate(configuredPath, 'configured', '用户手动配置路径', true);
  }

  // Tier 2: PATH via where.exe
  const pathMatches = await whereLookup(providerId);
  for (const match of pathMatches) {
    addCandidate(match, 'path', '系统 PATH');
  }

  // Tier 3: Known install directories, sibling scan & user-verified custom agent folders
  const extraDirPaths = getExtraSearchDirCandidates(providerId, deps.extraSearchDirs, listSubdirs);
  for (const extraPath of extraDirPaths) {
    addCandidate(extraPath, 'known_dir', '自定义 Agent 文件夹');
  }

  const knownPaths = getKnownDirCandidates(providerId, env, cwd, home, listSubdirs);
  for (const known of knownPaths) {
    addCandidate(known, 'known_dir', '常见安装目录/同级扫描');
  }

  // Tier 4: Windows Registry (prefer pre-scanned RegistryScanReport matchedProviders; fall back to Uninstall Registry query)
  const reportPaths = deps.registryScanReport?.matchedProviders?.[providerId] ?? [];
  for (const regPath of reportPaths) {
    addCandidate(regPath, 'registry', 'Windows 注册表扫描');
  }

  if (deps.registryScanReport && !deps.queryUninstallRegistry && !preloadedRegistryEntries) {
    // RegistryScanReport already covered Uninstall + App Paths + Registry PATH
  } else {
    const regEntries = preloadedRegistryEntries ?? (await queryRegistry());
    const regPaths = getRegistryCandidates(providerId, regEntries);
    for (const regPath of regPaths) {
      addCandidate(regPath, 'registry', 'Windows 卸载注册表');
    }
  }

  // Pick the first existing candidate by strict tier order:
  // configured > path > known_dir > registry
  const tierPriority: Record<Exclude<CliDiscoverySource, 'none'>, number> = {
    configured: 0,
    path: 1,
    known_dir: 2,
    registry: 3
  };

  const existingCandidates = candidates
    .filter((c) => c.exists)
    .sort((a, b) => {
      const tierDiff = tierPriority[a.source] - tierPriority[b.source];
      if (tierDiff !== 0) return tierDiff;
      if (platform === 'win32' && a.source === 'path' && b.source === 'path') {
        return scoreWindowsExecutable(b.path) - scoreWindowsExecutable(a.path);
      }
      return 0;
    });

  // If user configured a custom path that DOES NOT exist, do not silently pretend configured succeeded;
  // wait: should a broken configuredPath cause not_found or fall back?
  // Design plan: "模拟删除/改错某 CLI 路径时，界面准确标红并允许手动选回路径后恢复绿灯。"
  // Therefore, if configuredPath is explicitly set and does NOT exist, respect the explicit override
  // and report not_found (while still returning auto-discovered candidates so the user can restore!).
  if (configuredPath && configuredPath.trim().length > 0) {
    const configuredCand = candidates.find((c) => c.source === 'configured');
    if (configuredCand && !configuredCand.exists) {
      return {
        providerId,
        detectedPath: null,
        source: 'configured',
        runtime: null,
        candidates
      };
    }
  }

  const chosen = existingCandidates[0] ?? null;
  if (!chosen) {
    return {
      providerId,
      detectedPath: null,
      source: 'none',
      runtime: null,
      candidates
    };
  }

  const runtime = await resolveRuntimeForPath(
    providerId,
    chosen.path,
    chosen.source,
    candidates,
    deps
  );

  return {
    providerId,
    detectedPath: chosen.path,
    source: chosen.source,
    runtime,
    candidates
  };
}

/**
 * Discovers all built-in CLI providers in parallel, sharing a single Windows Registry query.
 */
export async function discoverAllProviders(
  configuredPaths: Partial<Record<CliProviderId, string | null>> = {},
  deps: DiscoveryDeps = {}
): Promise<Record<CliProviderId, DiscoveryResult>> {
  const platform = deps.platform ?? process.platform;
  let effectiveDeps = deps;
  let registryEntries: RegistryAppEntry[] | undefined;

  if (deps.registryScanReport) {
    // Already have a comprehensive RegistryScanReport; only run queryUninstallRegistry if explicitly injected
    if (deps.queryUninstallRegistry) {
      registryEntries = await deps.queryUninstallRegistry();
    }
  } else if (deps.queryUninstallRegistry) {
    registryEntries = await deps.queryUninstallRegistry();
  } else if (platform === 'win32') {
    const report = await scanWindowsRegistry(
      { origin: 'startup' },
      {
        platform,
        env: deps.env,
        cwd: deps.cwd,
        existsSync: deps.existsSync,
        isFile: deps.isFile
      }
    );
    effectiveDeps = { ...deps, registryScanReport: report };
  } else {
    registryEntries = [];
  }

  const entries = await Promise.all(
    DEFAULT_PROVIDERS.map(async (id) => {
      const res = await discoverProvider(
        id,
        configuredPaths[id] ?? null,
        effectiveDeps,
        registryEntries
      );
      return [id, res] as const;
    })
  );

  return Object.fromEntries(entries) as Record<CliProviderId, DiscoveryResult>;
}
