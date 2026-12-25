import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import type {
  CliProviderId,
  FolderInspectionResult,
  FolderVerifiedAgentMatch,
  ResolvedRuntimeInfo
} from '../../shared/types';
import { resolveRuntimeForPath, type DiscoveryDeps } from './discovery';
import {
  LAYER1_TIMEOUT_MS,
  PROVIDER_DISPLAY_NAMES,
  defaultExecRuntime,
  parseVersion,
  type HealthExecOptions
} from './health';
import { stripAnsi, type RunProcessResult } from './process-runner';

export const DEFAULT_FOLDER_MAX_DEPTH = 4;
export const DEFAULT_FOLDER_MAX_DIRS = 400;

export interface DirEntryLike {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
}

export interface FolderInspectorDeps {
  platform?: NodeJS.Platform;
  existsSync?: (targetPath: string) => boolean;
  isFile?: (targetPath: string) => boolean;
  isDir?: (targetPath: string) => boolean;
  readDir?: (dirPath: string) => DirEntryLike[];
  readTextFile?: (filePath: string) => string | null;
  discoveryDeps?: DiscoveryDeps;
  resolveRuntime?: (
    providerId: CliProviderId,
    executablePath: string
  ) => Promise<ResolvedRuntimeInfo>;
  execRuntime?: (
    runtime: ResolvedRuntimeInfo,
    cliArgs: string[],
    options: HealthExecOptions
  ) => Promise<RunProcessResult>;
}

export interface InspectFolderOptions {
  targetProviderId?: CliProviderId | null;
  maxDepth?: number;
  maxDirs?: number;
}

interface CandidateHit {
  providerId: CliProviderId | null;
  name: string;
  executablePath: string;
  supportLevel: 'supported_cli' | 'detected_agent_app';
  priority: number;
  rootDir: string;
}

const SKIPPED_DIR_NAMES = new Set([
  '.git',
  '.svn',
  '.hg',
  'locales',
  'cache',
  'caches',
  '__pycache__',
  'dist',
  'build',
  'out',
  '.venv',
  'venv',
  '.next',
  '.nuxt',
  'coverage',
  'logs',
  'temp',
  'tmp',
  'crashpad',
  'gpucache',
  'code cache',
  'swiftshader'
]);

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

function defaultReadDir(dirPath: string): DirEntryLike[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile()
    }));
  } catch {
    return [];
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

function normalizePath(raw: string): string {
  const cleaned = raw.trim().replace(/^"+|"+$/g, '');
  if (!cleaned) return '';
  const norm = normalize(cleaned);
  if (/^[A-Za-z]:\\?$/.test(norm)) {
    return `${norm.slice(0, 2)}\\`;
  }
  return norm.replace(/[\\/]+$/, '');
}

function pathKey(p: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? p.toLowerCase() : p;
}

function tryReadSiblingAppVersion(
  appRootDir: string,
  readText: (filePath: string) => string | null
): string | null {
  // Check resources/app/package.json (Electron apps such as Cursor, Antigravity)
  const pkgPaths = [
    join(appRootDir, 'resources', 'app', 'package.json'),
    join(appRootDir, 'package.json')
  ];
  for (const pkgPath of pkgPaths) {
    const raw = readText(pkgPath);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // Check plain `version` or `VERSION` file next to the executable
  for (const name of ['version', 'VERSION', 'version.txt']) {
    const raw = readText(join(appRootDir, name));
    if (raw) {
      const ver = parseVersion(raw);
      if (ver) return ver;
    }
  }

  return null;
}

/**
 * Inspects a single directory for known `supported_cli` and `detected_agent_app` entrypoints.
 */
function detectHitsInDirectory(
  dirPath: string,
  entries: DirEntryLike[],
  isFile: (p: string) => boolean,
  exists: (p: string) => boolean
): CandidateHit[] {
  const hits: CandidateHit[] = [];
  const fileLookup = new Map<string, string>();
  for (const e of entries) {
    if (e.isFile) {
      fileLookup.set(e.name.toLowerCase(), join(dirPath, e.name));
    }
  }

  const pickFile = (...names: string[]): string | null => {
    for (const n of names) {
      const found = fileLookup.get(n.toLowerCase());
      if (found) return found;
    }
    return null;
  };

  // --- Supported CLIs ---

  // 1. AGY CLI
  const agyDirect = pickFile('agy.exe', 'agy.cmd');
  if (agyDirect) {
    hits.push({
      providerId: 'agy',
      name: PROVIDER_DISPLAY_NAMES.agy,
      executablePath: agyDirect,
      supportLevel: 'supported_cli',
      priority: 100,
      rootDir: dirPath
    });
  } else {
    const agyNested = [
      join(dirPath, 'bin', 'agy.exe'),
      join(dirPath, 'resources', 'cli', 'bin', 'agy.exe')
    ];
    for (const cand of agyNested) {
      if (isFile(cand)) {
        hits.push({
          providerId: 'agy',
          name: PROVIDER_DISPLAY_NAMES.agy,
          executablePath: cand,
          supportLevel: 'supported_cli',
          priority: 95,
          rootDir: dirPath
        });
        break;
      }
    }
  }

  // 2. Codex CLI
  const codexDirect = pickFile('codex.cmd', 'codex.exe');
  if (codexDirect) {
    hits.push({
      providerId: 'codex',
      name: PROVIDER_DISPLAY_NAMES.codex,
      executablePath: codexDirect,
      supportLevel: 'supported_cli',
      priority: 100,
      rootDir: dirPath
    });
  } else {
    const codexJsDirect =
      fileLookup.get('codex.js') &&
      /[\\/]@openai[\\/]codex[\\/]bin$/i.test(dirPath)
        ? fileLookup.get('codex.js')!
        : null;
    const codexNested = [
      codexJsDirect,
      join(dirPath, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
      join(dirPath, 'bin', 'codex.js')
    ].filter((x): x is string => Boolean(x));

    for (const cand of codexNested) {
      if (isFile(cand)) {
        // Ensure bin/codex.js actually belongs to @openai/codex when not inside @openai/codex path
        const looksLikeCodex =
          /codex/i.test(cand) &&
          (/[\\/]@openai[\\/]codex[\\/]/i.test(cand) || isFile(join(dirname(cand), '..', 'package.json')));
        if (looksLikeCodex) {
          hits.push({
            providerId: 'codex',
            name: PROVIDER_DISPLAY_NAMES.codex,
            executablePath: cand,
            supportLevel: 'supported_cli',
            priority: 90,
            rootDir: dirPath
          });
          break;
        }
      }
    }
  }

  // 3. DSH (DeepSeek Harness)
  const dshDirect = pickFile('dsh.cmd', 'dsh.exe');
  if (dshDirect) {
    hits.push({
      providerId: 'dsh',
      name: PROVIDER_DISPLAY_NAMES.dsh,
      executablePath: dshDirect,
      supportLevel: 'supported_cli',
      priority: 100,
      rootDir: dirPath
    });
  } else {
    const dshNestedCmd = join(dirPath, 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd');
    const dshNestedExe = join(dirPath, 'resources', 'runtime', 'cli', 'bin', 'dsh.exe');
    const harnessExe = fileLookup.get('deepseek harness.exe') ?? null;

    if (isFile(dshNestedCmd)) {
      hits.push({
        providerId: 'dsh',
        name: PROVIDER_DISPLAY_NAMES.dsh,
        executablePath: dshNestedCmd,
        supportLevel: 'supported_cli',
        priority: 98,
        rootDir: dirPath
      });
    } else if (isFile(dshNestedExe)) {
      hits.push({
        providerId: 'dsh',
        name: PROVIDER_DISPLAY_NAMES.dsh,
        executablePath: dshNestedExe,
        supportLevel: 'supported_cli',
        priority: 96,
        rootDir: dirPath
      });
    } else if (harnessExe && exists(join(dirPath, 'resources', 'app.asar'))) {
      hits.push({
        providerId: 'dsh',
        name: PROVIDER_DISPLAY_NAMES.dsh,
        executablePath: harnessExe,
        supportLevel: 'supported_cli',
        priority: 85,
        rootDir: dirPath
      });
    }
  }

  // --- Other detected Agent software (informational — NEVER launched!) ---

  const otherApps: Array<{
    name: string;
    files: string[];
    nested?: string[];
  }> = [
    {
      name: 'Cursor',
      files: ['cursor.exe', 'cursor.cmd'],
      nested: [join('resources', 'app', 'bin', 'cursor.cmd')]
    },
    {
      name: 'Grok Bot',
      files: ['grok bot.exe']
    },
    {
      name: 'Antigravity',
      files: ['antigravity.exe']
    },
    {
      name: 'Claude Code',
      files: ['claude.exe', 'claude.cmd']
    },
    {
      name: 'Gemini CLI',
      files: ['gemini.cmd', 'gemini.exe']
    },
    {
      name: 'Microsoft Copilot',
      files: ['copilotapp.exe']
    },
    {
      name: 'Windsurf',
      files: ['windsurf.exe', 'windsurf.cmd']
    },
    {
      name: 'Aider',
      files: ['aider.exe', 'aider.cmd']
    },
    {
      name: 'OpenCode',
      files: ['opencode.exe', 'opencode.cmd']
    }
  ];

  for (const app of otherApps) {
    let foundPath = pickFile(...app.files);
    if (!foundPath && app.nested) {
      for (const rel of app.nested) {
        const cand = join(dirPath, rel);
        if (isFile(cand)) {
          foundPath = cand;
          break;
        }
      }
    }
    if (foundPath) {
      hits.push({
        providerId: null,
        name: app.name,
        executablePath: foundPath,
        supportLevel: 'detected_agent_app',
        priority: 50,
        rootDir: dirPath
      });
    }
  }

  return hits;
}

function shouldTraverseSubdir(parentDir: string, childName: string): boolean {
  const lower = childName.toLowerCase();
  if (SKIPPED_DIR_NAMES.has(lower)) return false;

  // Skip `node_modules` everywhere EXCEPT allowing traversal into `@openai/codex`
  if (lower === 'node_modules') {
    return false;
  }

  // Avoid descending into Cursor's giant Electron resource subtrees once Cursor.exe is at parent
  if (lower === 'resources' && /cursor|grok bot|antigravity/i.test(basename(parentDir))) {
    return false;
  }

  return true;
}

function buildSummary(params: {
  targetProviderId: CliProviderId | null;
  targetMatched: boolean;
  matches: FolderVerifiedAgentMatch[];
  scannedDirsCount: number;
  durationMs: number;
}): string {
  const { targetProviderId, targetMatched, matches, scannedDirsCount, durationMs } = params;
  const supportedVerified = matches.filter((m) => m.supportLevel === 'supported_cli' && m.verified);
  const supportedFailed = matches.filter((m) => m.supportLevel === 'supported_cli' && !m.verified);
  const otherApps = matches.filter((m) => m.supportLevel === 'detected_agent_app');

  if (targetProviderId) {
    const targetName = PROVIDER_DISPLAY_NAMES[targetProviderId];
    if (targetMatched) {
      const hit = supportedVerified.find((m) => m.providerId === targetProviderId)!;
      const verStr = hit.version ? ` v${hit.version}` : '';
      return `已查验通过：检测到 ${targetName}${verStr}（${hit.executablePath}）`;
    }

    const failedTarget = supportedFailed.find((m) => m.providerId === targetProviderId);
    if (failedTarget) {
      return `在文件夹中发现了疑似 ${targetName} 文件，但实测 --version 验证未通过：${failedTarget.verifyDetail}`;
    }

    if (supportedVerified.length > 0) {
      const others = supportedVerified
        .map((m) => `${m.name}${m.version ? ` v${m.version}` : ''}`)
        .join('、');
      return `该文件夹中未找到 ${targetName}，但查验到可直连的 ${others}，可直接改绑或重新选择目录。`;
    }

    if (otherApps.length > 0) {
      const others = otherApps.map((m) => m.name).join('、');
      return `该文件夹中未找到 ${targetName}，仅检测到其他 Agent 软件（${others}，暂未内置对话适配器）。`;
    }

    return `该文件夹内未查验到 ${targetName} 或其他已知 Agent（已扫描 ${scannedDirsCount} 个目录，耗时 ${durationMs}ms）。`;
  }

  // Global folder scan summary
  if (matches.length === 0) {
    return `该文件夹内未查验到已知 Agent 软件或 CLI（已扫描 ${scannedDirsCount} 个目录，耗时 ${durationMs}ms）。`;
  }

  const parts: string[] = [];
  if (supportedVerified.length > 0) {
    parts.push(`${supportedVerified.length} 个可直连 CLI 已验证通过`);
  }
  if (supportedFailed.length > 0) {
    parts.push(`${supportedFailed.length} 个 CLI 探针验证失败`);
  }
  if (otherApps.length > 0) {
    parts.push(`${otherApps.length} 款其他 Agent 软件`);
  }
  return `查验完成：共发现 ${parts.join('，')}（已扫描 ${scannedDirsCount} 个目录，耗时 ${durationMs}ms）。`;
}

/**
 * Inspects a user-selected folder using bounded BFS + real `--version` binary verification
 * to confirm whether supported CLIs (`agy`, `codex`, `dsh`) or other Agent software exist inside.
 */
export async function inspectAgentFolder(
  rawFolderPath: string,
  options: InspectFolderOptions = {},
  deps: FolderInspectorDeps = {}
): Promise<FolderInspectionResult> {
  const startedAt = Date.now();
  const platform = deps.platform ?? process.platform;
  const exists = deps.existsSync ?? existsSync;
  const isFile = deps.isFile ?? defaultIsFile;
  const isDir = deps.isDir ?? defaultIsDir;
  const readDir = deps.readDir ?? defaultReadDir;
  const readTextFile = deps.readTextFile ?? defaultReadTextFile;
  const execRuntime = deps.execRuntime ?? defaultExecRuntime;
  const resolveRuntime =
    deps.resolveRuntime ??
    ((providerId: CliProviderId, exePath: string) =>
      resolveRuntimeForPath(providerId, exePath, 'configured', [], deps.discoveryDeps));

  const targetProviderId = options.targetProviderId ?? null;
  const maxDepth = Math.max(0, options.maxDepth ?? DEFAULT_FOLDER_MAX_DEPTH);
  const maxDirs = Math.max(1, options.maxDirs ?? DEFAULT_FOLDER_MAX_DIRS);

  const normalizedInput = normalizePath(rawFolderPath);
  if (!normalizedInput) {
    return {
      folderPath: '',
      exists: false,
      targetProviderId,
      found: false,
      targetMatched: false,
      matches: [],
      scannedDirsCount: 0,
      truncated: false,
      durationMs: Date.now() - startedAt,
      summary: '未提供有效的文件夹路径。',
      error: '路径为空'
    };
  }

  // If user accidentally passes a file path, inspect its parent directory gracefully
  let folderPath = normalizedInput;
  if (isFile(folderPath) && !isDir(folderPath)) {
    folderPath = normalizePath(dirname(folderPath));
  }

  if (!isDir(folderPath)) {
    return {
      folderPath,
      exists: false,
      targetProviderId,
      found: false,
      targetMatched: false,
      matches: [],
      scannedDirsCount: 0,
      truncated: false,
      durationMs: Date.now() - startedAt,
      summary: `所选文件夹不存在或无法访问：${folderPath}`,
      error: '文件夹不存在'
    };
  }

  // Bounded BFS traversal
  const queue: Array<{ dir: string; depth: number }> = [{ dir: folderPath, depth: 0 }];
  const visitedDirs = new Set<string>([pathKey(folderPath, platform)]);
  const rawHits: CandidateHit[] = [];
  let scannedDirsCount = 0;
  let truncated = false;

  while (queue.length > 0) {
    if (scannedDirsCount >= maxDirs) {
      truncated = true;
      break;
    }

    const current = queue.shift()!;
    scannedDirsCount += 1;

    const entries = readDir(current.dir);
    const hits = detectHitsInDirectory(current.dir, entries, isFile, exists);
    rawHits.push(...hits);

    if (current.depth >= maxDepth) {
      if (entries.some((e) => e.isDirectory && shouldTraverseSubdir(current.dir, e.name))) {
        truncated = true;
      }
      continue;
    }

    // Special exception: if `node_modules/@openai/codex/bin` exists under current dir, enqueue it directly
    const codexBinInNodeModules = join(current.dir, 'node_modules', '@openai', 'codex', 'bin');
    if (
      entries.some((e) => e.isDirectory && e.name.toLowerCase() === 'node_modules') &&
      isDir(codexBinInNodeModules)
    ) {
      const key = pathKey(codexBinInNodeModules, platform);
      if (!visitedDirs.has(key)) {
        visitedDirs.add(key);
        queue.push({ dir: codexBinInNodeModules, depth: current.depth + 1 });
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      if (!shouldTraverseSubdir(current.dir, entry.name)) continue;

      const childPath = join(current.dir, entry.name);
      const key = pathKey(childPath, platform);
      if (visitedDirs.has(key)) continue;
      visitedDirs.add(key);
      queue.push({ dir: childPath, depth: current.depth + 1 });
    }
  }

  // Deduplicate hits:
  // - Exact same executable path -> keep highest priority
  // - Multiple files for the same DSH installation root (e.g. root `DeepSeek Harness.exe` + nested `dsh.cmd`) -> prefer `dsh.cmd`
  // - Multiple files for the same app name within the same folder subtree (e.g. `Cursor.exe` + `resources/app/bin/cursor.cmd`) -> keep primary app exe
  const sortedRawHits = [...rawHits].sort((a, b) => b.priority - a.priority);
  const dedupedHits: CandidateHit[] = [];
  const seenExe = new Set<string>();
  const seenProviderRoots = new Set<string>();
  const seenAppNamesPerRoot = new Set<string>();

  for (const hit of sortedRawHits) {
    const exeKey = pathKey(hit.executablePath, platform);
    if (seenExe.has(exeKey)) continue;

    if (hit.providerId === 'dsh') {
      // Collapse `dsh.cmd` and `DeepSeek Harness.exe` from the exact same installation directory
      const dshRoot = /[\\/]resources[\\/]runtime[\\/]cli[\\/]bin$/i.test(dirname(hit.executablePath))
        ? normalizePath(join(dirname(hit.executablePath), '..', '..', '..', '..'))
        : normalizePath(dirname(hit.executablePath));
      const rootKey = `dsh:${pathKey(dshRoot, platform)}`;
      if (seenProviderRoots.has(rootKey)) continue;
      seenProviderRoots.add(rootKey);
    } else if (hit.providerId === 'codex') {
      // Collapse `codex.cmd` and `node_modules/@openai/codex/bin/codex.js` from the same npm prefix
      const codexRoot = /[\\/]node_modules[\\/]@openai[\\/]codex[\\/]bin$/i.test(dirname(hit.executablePath))
        ? normalizePath(join(dirname(hit.executablePath), '..', '..', '..', '..'))
        : normalizePath(dirname(hit.executablePath));
      const rootKey = `codex:${pathKey(codexRoot, platform)}`;
      if (seenProviderRoots.has(rootKey)) continue;
      seenProviderRoots.add(rootKey);
    } else if (!hit.providerId) {
      const appKey = `${hit.name.toLowerCase()}:${pathKey(hit.rootDir, platform)}`;
      if (seenAppNamesPerRoot.has(appKey)) continue;
      // Also collapse nested `resources/app/bin/cursor.cmd` when parent already found `Cursor.exe`
      const parentAlreadyFound = dedupedHits.some(
        (prev) =>
          !prev.providerId &&
          prev.name === hit.name &&
          pathKey(hit.executablePath, platform).startsWith(pathKey(prev.rootDir, platform))
      );
      if (parentAlreadyFound) continue;
      seenAppNamesPerRoot.add(appKey);
    }

    seenExe.add(exeKey);
    dedupedHits.push(hit);
  }

  // Verify all hits in parallel:
  // - supported_cli: resolve runtime & run real `['--version']` (5s timeout)
  // - detected_agent_app: NEVER spawn GUI exe; read sibling package.json/version file only
  const matches: FolderVerifiedAgentMatch[] = await Promise.all(
    dedupedHits.map(async (hit): Promise<FolderVerifiedAgentMatch> => {
      if (hit.supportLevel === 'supported_cli' && hit.providerId) {
        const runtime = await resolveRuntime(hit.providerId, hit.executablePath);
        const probe = await execRuntime(runtime, ['--version'], {
          timeoutMs: LAYER1_TIMEOUT_MS
        });

        if (!probe.spawnError && !probe.timedOut && probe.exitCode === 0) {
          const version = parseVersion(`${probe.stdout}\n${probe.stderr}`);
          return {
            providerId: hit.providerId,
            name: hit.name,
            executablePath: hit.executablePath,
            supportLevel: 'supported_cli',
            verified: true,
            version,
            verifyDetail: version
              ? `已通过 --version 实测验证 · v${version}`
              : '已通过 --version 实测验证',
            runtime
          };
        }

        const reason = probe.spawnError
          ? `无法启动可执行文件: ${probe.spawnError}`
          : probe.timedOut
            ? `执行 --version 超时 (${LAYER1_TIMEOUT_MS / 1000}s)`
            : `执行 --version 失败 (exit=${probe.exitCode}): ${stripAnsi(probe.stderr || probe.stdout).trim().slice(0, 160) || '无输出'}`;

        return {
          providerId: hit.providerId,
          name: hit.name,
          executablePath: hit.executablePath,
          supportLevel: 'supported_cli',
          verified: false,
          version: null,
          verifyDetail: reason,
          runtime
        };
      }

      // Informational detected_agent_app — NEVER spawn GUI executables
      const version = tryReadSiblingAppVersion(hit.rootDir, readTextFile);
      return {
        providerId: null,
        name: hit.name,
        executablePath: hit.executablePath,
        supportLevel: 'detected_agent_app',
        verified: true,
        version,
        verifyDetail: '已检测到本机 Agent 软件（暂未内置对话适配器）',
        runtime: null
      };
    })
  );

  // Order: targetProvider verified first -> other supported_cli verified -> failed supported_cli -> detected_agent_app
  matches.sort((a, b) => {
    const score = (m: FolderVerifiedAgentMatch): number => {
      if (targetProviderId && m.providerId === targetProviderId && m.verified) return 400;
      if (m.supportLevel === 'supported_cli' && m.verified) return 300;
      if (m.supportLevel === 'supported_cli' && !m.verified) return 200;
      return 100;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return a.name.localeCompare(b.name);
  });

  const targetMatched = Boolean(
    targetProviderId &&
      matches.some(
        (m) =>
          m.providerId === targetProviderId &&
          m.supportLevel === 'supported_cli' &&
          m.verified
      )
  );
  const found = matches.length > 0;
  const durationMs = Date.now() - startedAt;
  const summary = buildSummary({
    targetProviderId,
    targetMatched,
    matches,
    scannedDirsCount,
    durationMs
  });

  return {
    folderPath,
    exists: true,
    targetProviderId,
    found,
    targetMatched,
    matches,
    scannedDirsCount,
    truncated,
    durationMs,
    summary,
    error: null
  };
}
