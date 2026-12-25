import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, resolve } from 'node:path';
import type {
  CliProviderId,
  DiscoveredAgentSoftware,
  RegistryScanReport,
  RegistrySourceKind
} from '../../shared/types';
import { runProcess, type RunProcessResult } from './process-runner';

export interface RawUninstallEntry {
  displayName?: string | null;
  displayVersion?: string | null;
  publisher?: string | null;
  installLocation?: string | null;
  displayIcon?: string | null;
  uninstallString?: string | null;
  registryKey?: string | null;
  registrySource?: string | null;
}

export interface RawAppPathEntry {
  name?: string | null;
  executablePath?: string | null;
  path?: string | null;
  registryKey?: string | null;
}

export interface RawEnvPathDir {
  dir?: string | null;
  scope?: 'user' | 'machine' | string | null;
}

export interface RawRegistryScanPayload {
  scannedAt?: string;
  scannedKeysCount?: number;
  uninstallEntries?: RawUninstallEntry[];
  appPathEntries?: RawAppPathEntry[];
  envPathDirs?: RawEnvPathDir[];
}

export interface RegistryScannerDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  resourcesPath?: string | null;
  now?: () => string;
  existsSync?: (targetPath: string) => boolean;
  isFile?: (targetPath: string) => boolean;
  isDir?: (targetPath: string) => boolean;
  readTextFile?: (targetPath: string) => string | null;
  runPowerShell?: (args: string[], timeoutMs: number) => Promise<RunProcessResult>;
}

const REGISTRY_SCAN_TIMEOUT_MS = 8_000;
const INSTALLER_SNAPSHOT_FILENAME = 'install-registry-scan.json';
/** Treat installer snapshots older than 7 days as stale unless no live scan is available */
const DEFAULT_SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const INLINE_REGISTRY_SCAN_PS1 = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$pattern = '(?i)(antigravity|agy|codex|openai|deepseek|harness|dsh|cursor|claude|gemini|grok|copilot|windsurf|cline|aider|opencode|closure)'
$scannedKeysCount = 0
$uninstallEntries = New-Object System.Collections.ArrayList
$appPathEntries = New-Object System.Collections.ArrayList
$envPathDirs = New-Object System.Collections.ArrayList
$uninstallRoots = @(
  @{ Path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Source = 'uninstall_hkcu' },
  @{ Path = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Source = 'uninstall_hklm' },
  @{ Path = 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Source = 'uninstall_wow64' }
)
foreach ($root in $uninstallRoots) {
  $items = Get-ItemProperty -Path $root.Path -ErrorAction SilentlyContinue
  if ($null -eq $items) { continue }
  foreach ($item in $items) {
    $scannedKeysCount++
    $displayName = if ($null -ne $item.DisplayName) { [string]$item.DisplayName } else { '' }
    $publisher = if ($null -ne $item.Publisher) { [string]$item.Publisher } else { '' }
    $installLocation = if ($null -ne $item.InstallLocation) { [string]$item.InstallLocation } else { '' }
    $displayIcon = if ($null -ne $item.DisplayIcon) { [string]$item.DisplayIcon } else { '' }
    $uninstallString = if ($null -ne $item.UninstallString) { [string]$item.UninstallString } else { '' }
    $displayVersion = if ($null -ne $item.DisplayVersion) { [string]$item.DisplayVersion } else { '' }
    $keyName = if ($null -ne $item.PSChildName) { [string]$item.PSChildName } else { '' }
    $psPath = if ($null -ne $item.PSPath) { ([string]$item.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', '') } else { '' }
    $combined = "$displayName|$publisher|$installLocation|$displayIcon|$uninstallString|$keyName"
    if ($combined -match $pattern) {
      [void]$uninstallEntries.Add([PSCustomObject]@{
        displayName     = if ($displayName) { $displayName } else { $null }
        displayVersion  = if ($displayVersion) { $displayVersion } else { $null }
        publisher       = if ($publisher) { $publisher } else { $null }
        installLocation = if ($installLocation) { $installLocation } else { $null }
        displayIcon     = if ($displayIcon) { $displayIcon } else { $null }
        uninstallString = if ($uninstallString) { $uninstallString } else { $null }
        registryKey     = $psPath
        registrySource  = $root.Source
      })
    }
  }
}
$appPathRoots = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*'
)
foreach ($apRoot in $appPathRoots) {
  $items = Get-ItemProperty -Path $apRoot -ErrorAction SilentlyContinue
  if ($null -eq $items) { continue }
  foreach ($item in $items) {
    $scannedKeysCount++
    $name = if ($null -ne $item.PSChildName) { [string]$item.PSChildName } else { '' }
    $exePath = if ($null -ne $item.'(default)') { [string]$item.'(default)' } else { '' }
    $dirPath = if ($null -ne $item.Path) { [string]$item.Path } else { '' }
    $psPath = if ($null -ne $item.PSPath) { ([string]$item.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', '') } else { '' }
    $combined = "$name|$exePath|$dirPath"
    if ($combined -match $pattern) {
      [void]$appPathEntries.Add([PSCustomObject]@{
        name           = if ($name) { $name } else { $null }
        executablePath = if ($exePath) { $exePath } else { $null }
        path           = if ($dirPath) { $dirPath } else { $null }
        registryKey    = $psPath
      })
    }
  }
}
$envTargets = @(
  @{ Path = 'HKCU:\\Environment'; Scope = 'user' },
  @{ Path = 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'; Scope = 'machine' }
)
$seenEnvDirs = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
foreach ($target in $envTargets) {
  $regItem = Get-Item -Path $target.Path -ErrorAction SilentlyContinue
  if ($null -eq $regItem) { continue }
  $scannedKeysCount++
  $rawPath = $regItem.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::None)
  if ([string]::IsNullOrWhiteSpace($rawPath)) { continue }
  foreach ($part in (([string]$rawPath) -split ';')) {
    $trimmed = $part.Trim().Trim('"')
    if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
    $expanded = [Environment]::ExpandEnvironmentVariables($trimmed)
    if ($seenEnvDirs.Add("$($target.Scope)|$expanded")) {
      [void]$envPathDirs.Add([PSCustomObject]@{ dir = $expanded; scope = $target.Scope })
    }
  }
}
[PSCustomObject]@{
  scannedAt        = (Get-Date).ToUniversalTime().ToString('o')
  scannedKeysCount = $scannedKeysCount
  uninstallEntries = @($uninstallEntries)
  appPathEntries   = @($appPathEntries)
  envPathDirs      = @($envPathDirs)
} | ConvertTo-Json -Depth 6 -Compress | Write-Output
`.trim();

function defaultIsFile(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function defaultIsDir(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function defaultReadTextFile(targetPath: string): string | null {
  try {
    if (!existsSync(targetPath)) return null;
    return readFileSync(targetPath, 'utf8');
  } catch {
    return null;
  }
}

function defaultRunPowerShell(args: string[], timeoutMs: number): Promise<RunProcessResult> {
  return runProcess({
    command: 'powershell.exe',
    args,
    timeoutMs
  });
}

function cleanPathString(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^"+|"+$/g, '').trim();
  if (!trimmed) return null;
  const norm = normalize(trimmed);
  if (/^[A-Za-z]:\\?$/.test(norm)) {
    return `${norm.slice(0, 2)}\\`;
  }
  return norm.replace(/[\\/]+$/, '');
}

function pathKey(p: string | null | undefined, platform: NodeJS.Platform): string {
  if (!p) return '';
  const cleaned = cleanPathString(p) ?? '';
  return platform === 'win32' ? cleaned.toLowerCase() : cleaned;
}

function extractExecutableFromIconOrUninstall(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;

  // Strip trailing icon index like ",0" or ",-101"
  text = text.replace(/,\s*-?\d+$/, '').trim();

  // Extract quoted executable path if present (e.g. "\"C:\\...\\Uninstall.exe\" /allusers")
  const quoted = /^"([^"]+)"/.exec(text);
  if (quoted && quoted[1]) {
    return cleanPathString(quoted[1]);
  }

  // Match up to .exe / .cmd / .bat / .msi if arguments follow
  const exeMatch = /^([^\s"].*?\.(?:exe|cmd|bat|msi))(?:\s|$)/i.exec(text);
  if (exeMatch && exeMatch[1]) {
    return cleanPathString(exeMatch[1]);
  }

  // Plain unquoted path
  return cleanPathString(text.split(/\s+/)[0]);
}

export function extractInstallDirFromUninstallEntry(entry: RawUninstallEntry): {
  installDir: string | null;
  iconExe: string | null;
} {
  const iconExe = extractExecutableFromIconOrUninstall(entry.displayIcon);
  const loc = cleanPathString(entry.installLocation);
  if (loc) {
    return { installDir: loc, iconExe };
  }

  if (iconExe) {
    return { installDir: cleanPathString(dirname(iconExe)), iconExe };
  }

  const uninstallExe = extractExecutableFromIconOrUninstall(entry.uninstallString);
  if (uninstallExe) {
    return { installDir: cleanPathString(dirname(uninstallExe)), iconExe };
  }

  return { installDir: null, iconExe };
}

/**
 * Resolves `resources/scripts/registry-scan.ps1` across both development and packaged Electron layouts.
 */
export function resolveRegistryScanScriptPath(deps: RegistryScannerDeps = {}): string | null {
  const isFile = deps.isFile ?? defaultIsFile;
  const cwd = deps.cwd ?? process.cwd();
  const resPath =
    deps.resourcesPath !== undefined
      ? deps.resourcesPath
      : (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? null;

  const candidates: string[] = [];

  if (resPath) {
    candidates.push(join(resPath, 'scripts', 'registry-scan.ps1'));
    candidates.push(join(resPath, 'resources', 'scripts', 'registry-scan.ps1'));
  }

  candidates.push(
    join(cwd, 'resources', 'scripts', 'registry-scan.ps1'),
    resolve(cwd, '..', 'resources', 'scripts', 'registry-scan.ps1')
  );

  // Relative to compiled main output (`out/main/index.js`) or source (`src/main/cli/registry-scanner.ts`)
  if (typeof __dirname === 'string') {
    candidates.push(
      resolve(__dirname, '..', '..', 'resources', 'scripts', 'registry-scan.ps1'),
      resolve(__dirname, '..', '..', '..', 'resources', 'scripts', 'registry-scan.ps1')
    );
  }

  for (const cand of candidates) {
    if (isFile(cand)) return cand;
  }
  return null;
}

function normalizeRawPayload(raw: unknown): RawRegistryScanPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const asArray = <T>(val: unknown): T[] => {
    if (Array.isArray(val)) return val as T[];
    if (val && typeof val === 'object') return [val as T];
    return [];
  };

  return {
    scannedAt: typeof obj.scannedAt === 'string' ? obj.scannedAt : undefined,
    scannedKeysCount:
      typeof obj.scannedKeysCount === 'number' && Number.isFinite(obj.scannedKeysCount)
        ? obj.scannedKeysCount
        : 0,
    uninstallEntries: asArray<RawUninstallEntry>(obj.uninstallEntries),
    appPathEntries: asArray<RawAppPathEntry>(obj.appPathEntries),
    envPathDirs: asArray<RawEnvPathDir>(obj.envPathDirs)
  };
}

function parseJsonWithBomStrip(text: string): unknown {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return null;
  return JSON.parse(trimmed);
}

/**
 * Executes `registry-scan.ps1` (with inline PowerShell fallback if script file is missing)
 * to collect Windows Uninstall, App Paths, and HKCU/HKLM Environment Path registry entries.
 */
export async function runRawRegistryScan(
  deps: RegistryScannerDeps = {}
): Promise<{ raw: RawRegistryScanPayload | null; durationMs: number; error: string | null }> {
  const platform = deps.platform ?? process.platform;
  const startedAt = Date.now();

  if (platform !== 'win32') {
    return {
      raw: {
        scannedAt: (deps.now ?? (() => new Date().toISOString()))(),
        scannedKeysCount: 0,
        uninstallEntries: [],
        appPathEntries: [],
        envPathDirs: []
      },
      durationMs: Date.now() - startedAt,
      error: null
    };
  }

  const runPs = deps.runPowerShell ?? defaultRunPowerShell;
  const scriptPath = resolveRegistryScanScriptPath(deps);
  const psArgs = scriptPath
    ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath]
    : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', INLINE_REGISTRY_SCAN_PS1];

  const result = await runPs(psArgs, REGISTRY_SCAN_TIMEOUT_MS);
  const durationMs = Date.now() - startedAt;

  if (result.spawnError) {
    return { raw: null, durationMs, error: `无法启动 PowerShell 扫描注册表: ${result.spawnError}` };
  }
  if (result.timedOut) {
    return { raw: null, durationMs, error: `Windows 注册表扫描超时 (${REGISTRY_SCAN_TIMEOUT_MS / 1000}s)` };
  }
  if (result.exitCode !== 0 && !result.stdout.trim()) {
    return {
      raw: null,
      durationMs,
      error: `注册表扫描失败 (exit=${result.exitCode}): ${result.stderr.trim().slice(0, 240) || '无输出'}`
    };
  }

  try {
    const parsed = parseJsonWithBomStrip(result.stdout);
    const normalized = normalizeRawPayload(parsed);
    if (!normalized) {
      return { raw: null, durationMs, error: '注册表扫描返回 JSON 结构无效' };
    }
    return { raw: normalized, durationMs, error: null };
  } catch (err) {
    return {
      raw: null,
      durationMs,
      error: `注册表扫描输出解析失败: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function getInstallerScanSnapshotPath(
  localAppData?: string | null,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const base = localAppData?.trim() || env.LOCALAPPDATA?.trim();
  if (!base) return null;
  return join(base, 'AgentsChat', INSTALLER_SNAPSHOT_FILENAME);
}

function getLegacyInstallerScanSnapshotPath(
  localAppData?: string | null,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const base = localAppData?.trim() || env.LOCALAPPDATA?.trim();
  if (!base) return null;
  return join(base, 'AgentWeChat', INSTALLER_SNAPSHOT_FILENAME);
}

/**
 * Reads and validates the pre-scan snapshot written by NSIS `customInstall`
 * (`%LOCALAPPDATA%\AgentsChat\install-registry-scan.json`, with legacy `AgentWeChat` fallback).
 */
export function readInstallerScanSnapshot(
  localAppData?: string | null,
  deps: RegistryScannerDeps = {},
  maxAgeMs: number = DEFAULT_SNAPSHOT_MAX_AGE_MS
): { raw: RawRegistryScanPayload; filePath: string } | null {
  const env = deps.env ?? process.env;
  const readText = deps.readTextFile ?? defaultReadTextFile;
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();
  const primaryPath = getInstallerScanSnapshotPath(localAppData, env);
  const legacyPath = getLegacyInstallerScanSnapshotPath(localAppData, env);
  if (!primaryPath) return null;

  let filePath = primaryPath;
  let content = readText(primaryPath);
  if (!content && legacyPath) {
    content = readText(legacyPath);
    if (content) {
      filePath = legacyPath;
    }
  }
  if (!content) return null;

  try {
    const parsed = parseJsonWithBomStrip(content);
    const normalized = normalizeRawPayload(parsed);
    if (!normalized) return null;

    if (maxAgeMs > 0 && normalized.scannedAt) {
      const scannedMs = Date.parse(normalized.scannedAt);
      const nowMs = Date.parse(nowIso);
      if (Number.isFinite(scannedMs) && Number.isFinite(nowMs) && nowMs - scannedMs > maxAgeMs) {
        return null;
      }
    }

    return { raw: normalized, filePath };
  } catch {
    return null;
  }
}

interface EnvPathCliSignature {
  fileNames: string[];
  name: string;
  providerId: CliProviderId | null;
  supportLevel: 'supported_cli' | 'detected_agent_app';
  publisher: string | null;
}

const ENV_PATH_CLI_SIGNATURES: EnvPathCliSignature[] = [
  {
    fileNames: ['agy.exe', 'agy.cmd'],
    name: 'AGY CLI',
    providerId: 'agy',
    supportLevel: 'supported_cli',
    publisher: 'Google'
  },
  {
    fileNames: ['codex.cmd', 'codex.exe'],
    name: 'Codex CLI',
    providerId: 'codex',
    supportLevel: 'supported_cli',
    publisher: 'OpenAI'
  },
  {
    fileNames: ['dsh.cmd', 'dsh.exe'],
    name: 'DSH CLI (DeepSeek Harness)',
    providerId: 'dsh',
    supportLevel: 'supported_cli',
    publisher: 'DeepSeek'
  },
  {
    fileNames: ['cursor.cmd', 'cursor.exe'],
    name: 'Cursor CLI',
    providerId: null,
    supportLevel: 'detected_agent_app',
    publisher: 'Anysphere'
  },
  {
    fileNames: ['claude.cmd', 'claude.exe'],
    name: 'Claude Code CLI',
    providerId: null,
    supportLevel: 'detected_agent_app',
    publisher: 'Anthropic'
  },
  {
    fileNames: ['gemini.cmd', 'gemini.exe'],
    name: 'Gemini CLI',
    providerId: null,
    supportLevel: 'detected_agent_app',
    publisher: 'Google'
  },
  {
    fileNames: ['aider.exe', 'aider.cmd'],
    name: 'Aider CLI',
    providerId: null,
    supportLevel: 'detected_agent_app',
    publisher: null
  },
  {
    fileNames: ['opencode.exe', 'opencode.cmd'],
    name: 'OpenCode CLI',
    providerId: null,
    supportLevel: 'detected_agent_app',
    publisher: null
  }
];

function isValidDshHarnessExe(
  harnessExePath: string,
  isFile: (p: string) => boolean,
  exists: (p: string) => boolean
): boolean {
  if (!isFile(harnessExePath)) return false;
  const root = dirname(harnessExePath);
  const appAsar = join(root, 'resources', 'app.asar');
  return exists(appAsar);
}

function classifyUninstallEntry(
  entry: RawUninstallEntry,
  isFile: (p: string) => boolean,
  isDir: (p: string) => boolean,
  exists: (p: string) => boolean
): {
  software: DiscoveredAgentSoftware;
  matchedProviderPath: { providerId: CliProviderId; path: string } | null;
} | null {
  const displayName = entry.displayName?.trim() || '';
  if (!displayName) return null;

  // Exclude AgentsChat (and legacy AgentWeChat) itself so we don't list ourselves as an external agent
  if (/^(?:agentschat|agentwechat)\b/i.test(displayName)) return null;

  const version = entry.displayVersion?.trim() || null;
  const publisher = entry.publisher?.trim() || null;
  const { installDir, iconExe } = extractInstallDirFromUninstallEntry(entry);
  const regKey = entry.registryKey?.trim() || '';
  const regSource = normalizeRegistrySource(entry.registrySource);

  const lowerName = displayName.toLowerCase();
  const combined = `${displayName} ${publisher ?? ''} ${installDir ?? ''}`.toLowerCase();

  // 1. DeepSeek Harness (DSH)
  if (/deepseek\s*harness|\bdsh\b/i.test(combined)) {
    let cliPath: string | null = null;
    if (installDir) {
      const cmdCand = join(installDir, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
      const exeCand = join(installDir, 'resources', 'runtime', 'cli', 'bin', 'dsh.exe');
      const harnessCand = join(installDir, 'DeepSeek Harness.exe');
      if (isFile(cmdCand)) {
        cliPath = cmdCand;
      } else if (isFile(exeCand)) {
        cliPath = exeCand;
      } else if (isValidDshHarnessExe(harnessCand, isFile, exists)) {
        cliPath = harnessCand;
      }
    }
    if (!cliPath && iconExe && isValidDshHarnessExe(iconExe, isFile, exists)) {
      cliPath = iconExe;
    }

    const existsOnDisk = Boolean(
      (cliPath && isFile(cliPath)) || (installDir && isDir(installDir))
    );

    return {
      software: {
        id: '',
        name: displayName,
        version,
        publisher,
        installDir,
        executablePath: cliPath ?? (iconExe && isFile(iconExe) ? iconExe : null),
        registryKey: regKey,
        registrySource: regSource,
        matchedProviderId: 'dsh',
        supportLevel: 'supported_cli',
        existsOnDisk
      },
      matchedProviderPath: cliPath ? { providerId: 'dsh', path: cliPath } : null
    };
  }

  // 2. Antigravity (Desktop app vs bundled agy.exe CLI — NEVER register GUI Antigravity.exe as agy CLI!)
  if (/\bantigravity\b|\bagy\b/i.test(lowerName)) {
    let agyCliPath: string | null = null;
    if (installDir) {
      const cliCands = [
        join(installDir, 'bin', 'agy.exe'),
        join(installDir, 'agy.exe'),
        join(installDir, 'resources', 'cli', 'bin', 'agy.exe')
      ];
      for (const cand of cliCands) {
        if (isFile(cand)) {
          agyCliPath = cand;
          break;
        }
      }
    }

    const desktopExe =
      (iconExe && isFile(iconExe) ? iconExe : null) ||
      (installDir && isFile(join(installDir, 'Antigravity.exe'))
        ? join(installDir, 'Antigravity.exe')
        : null);

    const existsOnDisk = Boolean(
      (agyCliPath && isFile(agyCliPath)) ||
        (desktopExe && isFile(desktopExe)) ||
        (installDir && isDir(installDir))
    );

    if (agyCliPath) {
      return {
        software: {
          id: '',
          name: displayName,
          version,
          publisher,
          installDir,
          executablePath: agyCliPath,
          registryKey: regKey,
          registrySource: regSource,
          matchedProviderId: 'agy',
          supportLevel: 'supported_cli',
          existsOnDisk
        },
        matchedProviderPath: { providerId: 'agy', path: agyCliPath }
      };
    }

    // Desktop-only Antigravity.exe: display informatively as detected_agent_app, NOT in matchedProviders.agy
    return {
      software: {
        id: '',
        name: displayName,
        version,
        publisher,
        installDir,
        executablePath: desktopExe,
        registryKey: regKey,
        registrySource: regSource,
        matchedProviderId: null,
        supportLevel: 'detected_agent_app',
        existsOnDisk
      },
      matchedProviderPath: null
    };
  }

  // 3. OpenAI Codex
  if (/\bcodex\b/i.test(lowerName)) {
    let codexCliPath: string | null = null;
    if (installDir) {
      const cands = [
        join(installDir, 'codex.cmd'),
        join(installDir, 'codex.exe'),
        join(installDir, 'bin', 'codex.exe'),
        join(installDir, 'bin', 'codex.cmd'),
        join(installDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      ];
      for (const cand of cands) {
        if (isFile(cand)) {
          codexCliPath = cand;
          break;
        }
      }
    }

    const desktopExe = iconExe && isFile(iconExe) ? iconExe : null;
    const existsOnDisk = Boolean(
      (codexCliPath && isFile(codexCliPath)) ||
        desktopExe ||
        (installDir && isDir(installDir))
    );

    if (codexCliPath) {
      return {
        software: {
          id: '',
          name: displayName,
          version,
          publisher,
          installDir,
          executablePath: codexCliPath,
          registryKey: regKey,
          registrySource: regSource,
          matchedProviderId: 'codex',
          supportLevel: 'supported_cli',
          existsOnDisk
        },
        matchedProviderPath: { providerId: 'codex', path: codexCliPath }
      };
    }

    return {
      software: {
        id: '',
        name: displayName,
        version,
        publisher,
        installDir,
        executablePath: desktopExe,
        registryKey: regKey,
        registrySource: regSource,
        matchedProviderId: null,
        supportLevel: 'detected_agent_app',
        existsOnDisk
      },
      matchedProviderPath: null
    };
  }

  // 4. Other recognized Agent desktop/CLI software (Cursor, Grok Bot, Copilot, Claude, Gemini, Windsurf, Cline, Aider, OpenCode, Closure)
  if (
    /\b(cursor|grok|copilot|claude|gemini|windsurf|cline|aider|opencode|closure)\b/i.test(
      displayName
    ) ||
    /\b(anysphere|anthropic|spacexai|deepseek|openai)\b/i.test(publisher ?? '')
  ) {
    let exePath: string | null = iconExe && isFile(iconExe) ? iconExe : null;
    if (!exePath && installDir) {
      const probeNames = [
        'Cursor.exe',
        join('resources', 'app', 'bin', 'cursor.cmd'),
        'Grok Bot.exe',
        'Windsurf.exe',
        'Claude.exe',
        'copilotapp.exe'
      ];
      for (const rel of probeNames) {
        const full = join(installDir, rel);
        if (isFile(full)) {
          exePath = full;
          break;
        }
      }
    }
    const existsOnDisk = Boolean(
      (exePath && isFile(exePath)) || (installDir && isDir(installDir))
    );

    return {
      software: {
        id: '',
        name: displayName,
        version,
        publisher,
        installDir,
        executablePath: exePath,
        registryKey: regKey,
        registrySource: regSource,
        matchedProviderId: null,
        supportLevel: 'detected_agent_app',
        existsOnDisk
      },
      matchedProviderPath: null
    };
  }

  return null;
}

function normalizeRegistrySource(raw: string | null | undefined): RegistrySourceKind {
  switch (raw) {
    case 'uninstall_hkcu':
    case 'uninstall_hklm':
    case 'uninstall_wow64':
    case 'app_paths':
    case 'registry_env_path':
      return raw;
    default:
      return 'uninstall_hkcu';
  }
}

function classifyAppPathEntry(
  entry: RawAppPathEntry,
  isFile: (p: string) => boolean,
  isDir: (p: string) => boolean,
  exists: (p: string) => boolean
): {
  software: DiscoveredAgentSoftware;
  matchedProviderPath: { providerId: CliProviderId; path: string } | null;
} | null {
  const exePath = cleanPathString(entry.executablePath);
  const rawName = entry.name?.trim() || '';
  const installDir = cleanPathString(entry.path) ?? (exePath ? cleanPathString(dirname(exePath)) : null);
  const regKey = entry.registryKey?.trim() || `App Paths\\${rawName}`;
  const lower = `${rawName} ${exePath ?? ''}`.toLowerCase();

  if (/agentschat|agentwechat/i.test(lower)) return null;

  let matchedProviderId: CliProviderId | null = null;
  let supportLevel: 'supported_cli' | 'detected_agent_app' = 'detected_agent_app';
  let displayName = rawName.replace(/\.exe$/i, '') || 'Unknown Agent App';
  let matchedPath: string | null = null;

  if (/(?:^|\\)agy\.exe$/i.test(exePath ?? '') || /^agy\.exe$/i.test(rawName)) {
    matchedProviderId = 'agy';
    supportLevel = 'supported_cli';
    displayName = 'AGY CLI';
    if (exePath && isFile(exePath)) matchedPath = exePath;
  } else if (/(?:^|\\)codex\.(?:exe|cmd)$/i.test(exePath ?? '') || /^codex\.(?:exe|cmd)$/i.test(rawName)) {
    matchedProviderId = 'codex';
    supportLevel = 'supported_cli';
    displayName = 'Codex CLI';
    if (exePath && isFile(exePath)) matchedPath = exePath;
  } else if (
    /(?:^|\\)dsh\.(?:exe|cmd)$/i.test(exePath ?? '') ||
    (/^deepseek harness\.exe$/i.test(rawName) && exePath && isValidDshHarnessExe(exePath, isFile, exists))
  ) {
    matchedProviderId = 'dsh';
    supportLevel = 'supported_cli';
    displayName = 'DSH (DeepSeek Harness)';
    if (exePath && isFile(exePath)) matchedPath = exePath;
  } else if (/copilot/i.test(lower)) {
    displayName = 'Microsoft Copilot';
  } else if (/cursor/i.test(lower)) {
    displayName = 'Cursor';
  } else if (/grok/i.test(lower)) {
    displayName = 'Grok Bot';
  } else if (/claude/i.test(lower)) {
    displayName = 'Claude';
  } else if (/windsurf/i.test(lower)) {
    displayName = 'Windsurf';
  } else if (/antigravity/i.test(lower)) {
    displayName = 'Antigravity';
  } else {
    return null;
  }

  const existsOnDisk = Boolean((exePath && isFile(exePath)) || (installDir && isDir(installDir)));
  return {
    software: {
      id: '',
      name: displayName,
      version: null,
      publisher: null,
      installDir,
      executablePath: exePath,
      registryKey: regKey,
      registrySource: 'app_paths',
      matchedProviderId,
      supportLevel,
      existsOnDisk
    },
    matchedProviderPath: matchedProviderId && matchedPath ? { providerId: matchedProviderId, path: matchedPath } : null
  };
}

/**
 * Transforms raw Windows registry output into a normalized, deduplicated `RegistryScanReport`.
 */
export function buildRegistryScanReport(
  raw: RawRegistryScanPayload,
  meta: {
    origin: RegistryScanReport['origin'];
    durationMs: number;
    error?: string | null;
  },
  deps: RegistryScannerDeps = {}
): RegistryScanReport {
  const platform = deps.platform ?? process.platform;
  const isFile = deps.isFile ?? defaultIsFile;
  const isDir = deps.isDir ?? defaultIsDir;
  const exists = deps.existsSync ?? existsSync;
  const scannedAt = raw.scannedAt || (deps.now ?? (() => new Date().toISOString()))();

  const softwareList: DiscoveredAgentSoftware[] = [];
  const matchedSets: Record<CliProviderId, Set<string>> = {
    agy: new Set<string>(),
    codex: new Set<string>(),
    dsh: new Set<string>()
  };
  const matchedLists: Record<CliProviderId, string[]> = {
    agy: [],
    codex: [],
    dsh: []
  };

  const recordProviderPath = (providerId: CliProviderId, rawPath: string): void => {
    const cleaned = cleanPathString(rawPath);
    if (!cleaned || !isFile(cleaned)) return;
    const key = pathKey(cleaned, platform);
    if (matchedSets[providerId].has(key)) return;
    matchedSets[providerId].add(key);
    matchedLists[providerId].push(cleaned);
  };

  const dedupeMap = new Map<string, DiscoveredAgentSoftware>();

  const addSoftware = (item: DiscoveredAgentSoftware): void => {
    const normExe = pathKey(item.executablePath, platform);
    const normDir = pathKey(item.installDir, platform);
    const normName = item.name.toLowerCase().replace(/\s+\d[\d.a-z-]*$/i, '').trim();

    // Merge key: prefer matchedProviderId + executablePath/installDir;
    // for apps, merge Uninstall + App Paths entries sharing the same installDir (e.g. "Copilot" & "Microsoft Copilot")
    let dedupeKey: string;
    if (item.matchedProviderId) {
      dedupeKey = `provider:${item.matchedProviderId}:${normExe || normDir || normName}`;
    } else if (normDir) {
      dedupeKey = `app-dir:${normDir}`;
    } else {
      dedupeKey = `app:${normName}:${normExe || item.registryKey.toLowerCase()}`;
    }

    const existing = dedupeMap.get(dedupeKey);
    if (!existing) {
      dedupeMap.set(dedupeKey, item);
      softwareList.push(item);
      return;
    }

    // Prefer richer metadata (Uninstall entry has version/publisher over App Paths or Env Path)
    if (!existing.version && item.version) existing.version = item.version;
    if (!existing.publisher && item.publisher) existing.publisher = item.publisher;
    if (!existing.executablePath && item.executablePath) existing.executablePath = item.executablePath;
    if (!existing.existsOnDisk && item.existsOnDisk) existing.existsOnDisk = true;
    if (existing.supportLevel !== 'supported_cli' && item.supportLevel === 'supported_cli') {
      existing.supportLevel = 'supported_cli';
      existing.matchedProviderId = item.matchedProviderId;
    }
  };

  // 1. Uninstall entries (HKCU / HKLM / WOW6432Node)
  for (const entry of raw.uninstallEntries ?? []) {
    const classified = classifyUninstallEntry(entry, isFile, isDir, exists);
    if (!classified) continue;
    addSoftware(classified.software);
    if (classified.matchedProviderPath) {
      recordProviderPath(classified.matchedProviderPath.providerId, classified.matchedProviderPath.path);
    }
  }

  // 2. App Paths entries
  for (const entry of raw.appPathEntries ?? []) {
    const classified = classifyAppPathEntry(entry, isFile, isDir, exists);
    if (!classified) continue;
    addSoftware(classified.software);
    if (classified.matchedProviderPath) {
      recordProviderPath(classified.matchedProviderPath.providerId, classified.matchedProviderPath.path);
    }
  }

  // 3. Registry Environment PATH directories (HKCU\Environment + HKLM\...\Environment)
  const seenEnvDirKeys = new Set<string>();
  for (const dirEntry of raw.envPathDirs ?? []) {
    const dirPath = cleanPathString(dirEntry.dir);
    if (!dirPath) continue;
    const dirKey = pathKey(dirPath, platform);
    if (seenEnvDirKeys.has(dirKey)) continue;
    seenEnvDirKeys.add(dirKey);

    const scopeLabel = dirEntry.scope === 'machine' ? 'HKLM\\...\\Environment\\Path' : 'HKCU\\Environment\\Path';

    for (const sig of ENV_PATH_CLI_SIGNATURES) {
      let foundFile: string | null = null;
      for (const fileName of sig.fileNames) {
        const candidate = join(dirPath, fileName);
        if (isFile(candidate)) {
          foundFile = candidate;
          break;
        }
      }
      if (!foundFile) continue;

      if (sig.providerId) {
        recordProviderPath(sig.providerId, foundFile);
      }

      // Skip duplicating Cursor CLI under Env PATH if Cursor desktop app was already found in same parent tree
      if (!sig.providerId && sig.name === 'Cursor CLI') {
        const alreadyHasCursor = softwareList.some(
          (s) =>
            /^cursor\b/i.test(s.name) &&
            s.installDir &&
            pathKey(foundFile, platform).startsWith(pathKey(s.installDir, platform))
        );
        if (alreadyHasCursor) continue;
      }

      addSoftware({
        id: '',
        name: sig.name,
        version: null,
        publisher: sig.publisher,
        installDir: dirPath,
        executablePath: foundFile,
        registryKey: scopeLabel,
        registrySource: 'registry_env_path',
        matchedProviderId: sig.providerId,
        supportLevel: sig.supportLevel,
        existsOnDisk: true
      });
    }
  }

  // Assign stable IDs and sort supported CLIs first, then existing apps, then alphabetical
  const sorted = [...softwareList].sort((a, b) => {
    if (a.supportLevel !== b.supportLevel) {
      return a.supportLevel === 'supported_cli' ? -1 : 1;
    }
    if (a.existsOnDisk !== b.existsOnDisk) {
      return a.existsOnDisk ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  sorted.forEach((item, idx) => {
    item.id = `reg-${idx + 1}-${(item.matchedProviderId ?? item.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}`;
  });

  const matchedProviders: Partial<Record<CliProviderId, string[]>> = {};
  for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
    if (matchedLists[id].length > 0) {
      matchedProviders[id] = matchedLists[id];
    }
  }

  return {
    scannedAt,
    origin: meta.origin,
    durationMs: meta.durationMs,
    scannedKeysCount: raw.scannedKeysCount ?? 0,
    software: sorted,
    matchedProviders,
    error: meta.error ?? null
  };
}

/**
 * High-level Windows registry scan entrypoint.
 * Optionally prefers the NSIS installer pre-scan snapshot when present and fresh,
 * re-validating every discovered path against the live filesystem.
 */
export async function scanWindowsRegistry(
  options: {
    origin?: RegistryScanReport['origin'];
    preferInstallerSnapshot?: boolean;
    localAppData?: string | null;
  } = {},
  deps: RegistryScannerDeps = {}
): Promise<RegistryScanReport> {
  const startedAt = Date.now();
  const requestedOrigin = options.origin ?? 'manual';

  if (options.preferInstallerSnapshot) {
    const snapshot = readInstallerScanSnapshot(options.localAppData, deps);
    if (snapshot) {
      return buildRegistryScanReport(
        snapshot.raw,
        {
          origin: 'installer',
          durationMs: Math.max(1, Date.now() - startedAt)
        },
        deps
      );
    }
  }

  const { raw, durationMs, error } = await runRawRegistryScan(deps);
  if (!raw) {
    return {
      scannedAt: (deps.now ?? (() => new Date().toISOString()))(),
      origin: requestedOrigin,
      durationMs,
      scannedKeysCount: 0,
      software: [],
      matchedProviders: {},
      error: error ?? '注册表扫描失败'
    };
  }

  return buildRegistryScanReport(
    raw,
    {
      origin: requestedOrigin,
      durationMs,
      error
    },
    deps
  );
}
