import { spawn, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  AppStreamEvent,
  CliProviderRecord,
  HarnessServerStatus,
  HarnessSessionEntry,
  ResolvedRuntimeInfo
} from '../../shared/types';
import { killProcessTree, resolveSpawnSpec, stripAnsi } from './process-runner';

export const AGENTSCHAT_WEB_PROFILE = 'agentschat-web';
export const AGENTSCHAT_HEADLESS_PROFILE = 'agentschat-headless';
export const BRIDGE_MCP_MARKER_BEGIN = '# BEGIN AGENTSCHAT_BRIDGE_MCP';
export const BRIDGE_MCP_MARKER_END = '# END AGENTSCHAT_BRIDGE_MCP';

export interface SyncHarnessProfilesOptions {
  bridgeMcpScriptPath?: string | null;
  bridgeDataDir?: string | null;
  nodeCommand?: string | null;
}

export interface SyncedHarnessProfiles {
  webProfile: string;
  headlessProfile: string;
  webPlugins: string[];
  headlessPlugins: string[];
  desktopModel: string | null;
  desktopReasoningEffort: string | null;
  bridgeMcpInjected: boolean;
}

export interface RegisterGlobalDshBridgeOptions {
  bridgeMcpScriptPath?: string | null;
  bridgeDataDir?: string | null;
  nodeCommand?: string | null;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

const UI_ONLY_PLUGIN_RE = /(?:theme|widget|market|ui-)/i;

interface DesktopProfilePkg {
  dependencies?: Record<string, string>;
  dsh?: {
    profile?: {
      bundles?: string[];
    };
  };
}

interface PluginPackageJson {
  dsh?: {
    bundle?: { patch?: string };
    client?: { platform?: string };
  };
  peerDependencies?: Record<string, string>;
}

function resolveDshHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  return env.DSH_HOME?.trim() || join(home, '.dsh');
}

function isFileSafe(targetPath: string): boolean {
  try {
    return statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolves `agentschat-bridge-mcp.mjs` cleanly across both packaged Electron (`resourcesPath/bin`)
 * and development (`<projectRoot>/resources/bin`) layouts.
 */
export function resolveBridgeMcpScriptPath(
  options: {
    resourcesPath?: string | null;
    cwd?: string;
    isFile?: (targetPath: string) => boolean;
  } = {}
): string {
  const isFile = options.isFile ?? isFileSafe;
  const cwd = options.cwd ?? process.cwd();
  const resPath =
    options.resourcesPath !== undefined
      ? options.resourcesPath
      : (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? null;

  const candidates: string[] = [];
  if (resPath) {
    candidates.push(join(resPath, 'bin', 'agentschat-bridge-mcp.mjs'));
    candidates.push(join(resPath, 'resources', 'bin', 'agentschat-bridge-mcp.mjs'));
  }

  candidates.push(
    join(cwd, 'resources', 'bin', 'agentschat-bridge-mcp.mjs'),
    resolve(cwd, '..', 'resources', 'bin', 'agentschat-bridge-mcp.mjs')
  );

  if (typeof __dirname === 'string') {
    candidates.push(
      resolve(__dirname, '..', '..', 'resources', 'bin', 'agentschat-bridge-mcp.mjs'),
      resolve(__dirname, '..', '..', '..', 'resources', 'bin', 'agentschat-bridge-mcp.mjs')
    );
  }

  for (const cand of candidates) {
    if (isFile(cand)) return cand;
  }

  return resPath
    ? join(resPath, 'bin', 'agentschat-bridge-mcp.mjs')
    : join(cwd, 'resources', 'bin', 'agentschat-bridge-mcp.mjs');
}

function resolveDefaultNodeCommand(env: NodeJS.ProcessEnv = process.env): string {
  const pathVal = env.PATH || env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';

  for (const rawDir of pathVal.split(sep)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '');
    if (!dir) continue;
    const cand = join(dir, exeName);
    if (isFileSafe(cand)) return cand;
  }

  if (!('electron' in process.versions) && isFileSafe(process.execPath)) {
    return process.execPath;
  }

  return 'node';
}

export function formatBridgeMcpPatchBlock(options: {
  bridgeMcpScriptPath: string;
  bridgeDataDir?: string | null;
  nodeCommand?: string | null;
}): string {
  const nodeCmd = options.nodeCommand?.trim() || 'node';
  const lines = [
    BRIDGE_MCP_MARKER_BEGIN,
    '- insert:',
    '    - id: mcp-agentschat-bridge',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: agentschat_bridge',
    '        transport: stdio',
    `        command: ${JSON.stringify(nodeCmd)}`,
    '        args:',
    `          - ${JSON.stringify(options.bridgeMcpScriptPath)}`
  ];

  if (options.bridgeDataDir && options.bridgeDataDir.trim()) {
    lines.push(
      '        env:',
      `          AGENTSCHAT_DATA_DIR: ${JSON.stringify(options.bridgeDataDir.trim())}`
    );
  }

  lines.push(BRIDGE_MCP_MARKER_END);
  return lines.join('\n');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MARKER_BLOCK_RE = new RegExp(
  `(?:\\r?\\n)*${escapeRegExp(BRIDGE_MCP_MARKER_BEGIN)}[\\s\\S]*?${escapeRegExp(BRIDGE_MCP_MARKER_END)}\\r?\\n?`,
  'g'
);

/**
 * Strips any previously injected `# BEGIN AGENTSCHAT_BRIDGE_MCP ... # END AGENTSCHAT_BRIDGE_MCP` block.
 */
function stripBridgeMcpBlock(content: string): string {
  return content.replace(MARKER_BLOCK_RE, '\n').replace(/\n{3,}/g, '\n\n');
}

function isEmptyYamlPatchBody(content: string): boolean {
  const nonComment = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .join('\n')
    .trim();
  return nonComment === '' || nonComment === '[]';
}

function extractLeadingComments(content: string): string {
  const lines = content.split(/\r?\n/);
  const comments: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      comments.push(line);
    } else {
      break;
    }
  }
  return comments.join('\n').trimEnd();
}

/**
 * Idempotently merges (or removes) the marked `mcp-agentschat-bridge` block inside a Cordis YAML patch file,
 * gracefully handling empty `[]` patch files without corrupting YAML syntax or user comments/plugins.
 */
export function upsertBridgeMcpInPatchYaml(
  existingContent: string,
  block: string | null
): string {
  const stripped = stripBridgeMcpBlock(existingContent);
  const emptyBody = isEmptyYamlPatchBody(stripped);

  if (!block) {
    if (emptyBody) {
      const comments = extractLeadingComments(stripped);
      return comments ? `${comments}\n[]\n` : '[]\n';
    }
    return `${stripped.trimEnd()}\n`;
  }

  if (emptyBody) {
    const comments = extractLeadingComments(stripped);
    return comments ? `${comments}\n${block}\n` : `${block}\n`;
  }

  return `${stripped.trimEnd()}\n${block}\n`;
}

/**
 * Checks whether `mcp-agentschat-bridge` is registered in the user's global `~/.dsh/cordis.patch.yml`.
 */
export function isGlobalDshBridgeMcpRegistered(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): boolean {
  const patchPath = join(resolveDshHome(env, home), 'cordis.patch.yml');
  if (!existsSync(patchPath)) return false;
  try {
    const raw = readFileSync(patchPath, 'utf8');
    return raw.includes(BRIDGE_MCP_MARKER_BEGIN) || /id:\s*mcp-agentschat-bridge\b/.test(raw);
  } catch {
    return false;
  }
}

/**
 * Safely registers or unregisters `mcp-agentschat-bridge` in `~/.dsh/cordis.patch.yml` ONLY when
 * explicitly requested by the user. Creates `~/.dsh/cordis.patch.yml.bak` before any modification
 * and uses clear markers so unregister is 100% lossless and leaves existing entries (e.g. `mcp-codegraph`) intact.
 */
export function registerGlobalDshBridgeMcp(
  enable: boolean,
  options: RegisterGlobalDshBridgeOptions = {}
): { ok: boolean; registered: boolean; backupPath?: string | null; error?: string | null } {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const dshHome = resolveDshHome(env, home);
  const patchPath = join(dshHome, 'cordis.patch.yml');
  const backupPath = `${patchPath}.bak`;

  try {
    mkdirSync(dshHome, { recursive: true });
    const hadExisting = existsSync(patchPath);
    const current = hadExisting ? readFileSync(patchPath, 'utf8') : '';

    let createdBackup: string | null = null;
    if (hadExisting) {
      copyFileSync(patchPath, backupPath);
      createdBackup = backupPath;
    }

    if (enable) {
      const scriptPath = options.bridgeMcpScriptPath?.trim() || resolveBridgeMcpScriptPath();
      const nodeCmd = options.nodeCommand?.trim() || resolveDefaultNodeCommand(env);
      const block = formatBridgeMcpPatchBlock({
        bridgeMcpScriptPath: scriptPath,
        bridgeDataDir: options.bridgeDataDir,
        nodeCommand: nodeCmd
      });
      const updated = upsertBridgeMcpInPatchYaml(current, block);
      writeFileSync(patchPath, updated, 'utf8');
      return {
        ok: true,
        registered: true,
        backupPath: createdBackup,
        error: null
      };
    }

    if (!hadExisting) {
      return {
        ok: true,
        registered: false,
        backupPath: null,
        error: null
      };
    }

    const updated = upsertBridgeMcpInPatchYaml(current, null);
    writeFileSync(patchPath, updated, 'utf8');
    return {
      ok: true,
      registered: false,
      backupPath: createdBackup,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      registered: isGlobalDshBridgeMcpRegistered(env, home),
      backupPath: null,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

function parseDesktopModelMeta(patchText: string): {
  model: string | null;
  reasoningEffort: string | null;
  modelBlock: string | null;
} {
  const sectionMatch = /-\s+id:\s*agent-default-model[\s\S]*?(?=\r?\n-\s+id:|$)/.exec(patchText);
  if (!sectionMatch) {
    return { model: null, reasoningEffort: null, modelBlock: null };
  }
  const block = sectionMatch[0].trim();
  const modelMatch = /^\s*model:\s*['"]?([a-zA-Z0-9._-]+)['"]?/m.exec(block);
  const effortMatch = /^\s*reasoningEffort:\s*['"]?([a-zA-Z0-9._-]+)['"]?/m.exec(block);
  return {
    model: modelMatch ? modelMatch[1] : null,
    reasoningEffort: effortMatch ? effortMatch[1] : null,
    modelBlock: block
  };
}

function ensureNodeModulesJunction(sourceNm: string, targetNm: string): boolean {
  if (!existsSync(sourceNm)) return false;
  try {
    if (existsSync(targetNm)) {
      const st = lstatSync(targetNm);
      if (st.isSymbolicLink() || st.isDirectory()) return true;
    }
    symlinkSync(sourceNm, targetNm, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

function isHeadlessCompatiblePlugin(bundleName: string, desktopNm: string): boolean {
  if (bundleName.startsWith('@deepseek-ai/')) return false;
  if (UI_ONLY_PLUGIN_RE.test(bundleName)) return false;

  const pkgPath = join(desktopNm, ...bundleName.split('/'), 'package.json');
  if (!existsSync(pkgPath)) return false;

  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as PluginPackageJson;
    if (!pkg.dsh?.bundle) return false;
    if (pkg.dsh?.client?.platform === 'web') return false;
    const peers = Object.keys(pkg.peerDependencies ?? {});
    const needsWebClient = peers.some(
      (p) => p.startsWith('@deepseek-ai/dsh-client-') || p === 'react' || p === 'react-dom'
    );
    return !needsWebClient;
  } catch {
    return false;
  }
}

/**
 * Non-destructively mirrors the user's DeepSeek Harness `desktop` profile plugins & config
 * into dedicated `agentschat-web` and `agentschat-headless` profiles (NEVER modifies `desktop`),
 * and automatically injects `mcp-agentschat-bridge` when `bridgeMcpScriptPath` is provided or resolvable.
 */
export function syncHarnessProfiles(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  options: SyncHarnessProfilesOptions = {}
): SyncedHarnessProfiles {
  const dshHome = resolveDshHome(env, home);
  const desktopDir = join(dshHome, 'profiles', 'desktop');
  const desktopPkgPath = join(desktopDir, 'package.json');
  const desktopPatchPath = join(desktopDir, 'cordis.patch.yml');
  const desktopNm = join(desktopDir, 'node_modules');

  if (!existsSync(desktopPkgPath)) {
    return {
      webProfile: 'web',
      headlessProfile: 'headless',
      webPlugins: [],
      headlessPlugins: [],
      desktopModel: null,
      desktopReasoningEffort: null,
      bridgeMcpInjected: false
    };
  }

  try {
    const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, 'utf8')) as DesktopProfilePkg;
    const desktopPatch = existsSync(desktopPatchPath)
      ? readFileSync(desktopPatchPath, 'utf8')
      : '[]\n';
    const desktopBundles = Array.isArray(desktopPkg.dsh?.profile?.bundles)
      ? desktopPkg.dsh!.profile!.bundles!
      : [];
    const { model: desktopModel, reasoningEffort: desktopReasoningEffort, modelBlock } =
      parseDesktopModelMeta(desktopPatch);

    // Prepare idempotent bridge MCP insert block when script path is provided (or exists on disk)
    const explicitScript = options.bridgeMcpScriptPath;
    let resolvedScript: string | null = null;
    if (explicitScript === null) {
      resolvedScript = null;
    } else if (typeof explicitScript === 'string' && explicitScript.trim()) {
      resolvedScript = explicitScript.trim();
    } else {
      const candidate = resolveBridgeMcpScriptPath();
      if (isFileSafe(candidate)) {
        resolvedScript = candidate;
      }
    }

    const bridgeBlock = resolvedScript
      ? formatBridgeMcpPatchBlock({
          bridgeMcpScriptPath: resolvedScript,
          bridgeDataDir: options.bridgeDataDir,
          nodeCommand: options.nodeCommand?.trim() || resolveDefaultNodeCommand(env)
        })
      : null;

    // 1) agentschat-web: mirrors ALL desktop bundles minus @deepseek-ai/dsh-desktop-host
    const webDir = join(dshHome, 'profiles', AGENTSCHAT_WEB_PROFILE);
    mkdirSync(webDir, { recursive: true });
    const webBundles = desktopBundles.filter((b) => b !== '@deepseek-ai/dsh-desktop-host');
    if (!webBundles.includes('@deepseek-ai/dsh-base')) webBundles.unshift('@deepseek-ai/dsh-base');
    if (!webBundles.includes('@deepseek-ai/dsh-web-app')) {
      webBundles.splice(1, 0, '@deepseek-ai/dsh-web-app');
    }
    const webUserPlugins = webBundles.filter((b) => !b.startsWith('@deepseek-ai/'));
    const webLinked = webUserPlugins.length === 0 || ensureNodeModulesJunction(desktopNm, join(webDir, 'node_modules'));

    let webProfile = 'web';
    let effectiveWebPlugins: string[] = [];
    let bridgeMcpInjected = false;

    if (webLinked) {
      writeFileSync(
        join(webDir, 'package.json'),
        JSON.stringify(
          {
            name: `dsh-profile-${AGENTSCHAT_WEB_PROFILE}`,
            private: true,
            dependencies: desktopPkg.dependencies ?? {},
            dsh: { profile: { bundles: webBundles } }
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      writeFileSync(join(webDir, 'cordis.yml'), '[]\n', 'utf8');
      const webPatchContent = upsertBridgeMcpInPatchYaml(desktopPatch, bridgeBlock);
      writeFileSync(join(webDir, 'cordis.patch.yml'), webPatchContent, 'utf8');
      webProfile = AGENTSCHAT_WEB_PROFILE;
      effectiveWebPlugins = webUserPlugins;
      if (bridgeBlock) bridgeMcpInjected = true;
    }

    // 2) agentschat-headless: mirrors backend-safe tool bundles (e.g. dsh-office-tools) + agent-default-model + bridge MCP
    const hlDir = join(dshHome, 'profiles', AGENTSCHAT_HEADLESS_PROFILE);
    mkdirSync(hlDir, { recursive: true });
    const hlUserPlugins = desktopBundles.filter((b) => isHeadlessCompatiblePlugin(b, desktopNm));
    const hlBundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', ...hlUserPlugins];
    const hlDeps: Record<string, string> = {};
    for (const p of hlUserPlugins) {
      if (desktopPkg.dependencies?.[p]) {
        hlDeps[p] = desktopPkg.dependencies[p];
      }
    }
    const hlLinked = hlUserPlugins.length === 0 || ensureNodeModulesJunction(desktopNm, join(hlDir, 'node_modules'));

    let headlessProfile = 'headless';
    let effectiveHlPlugins: string[] = [];
    if (hlLinked && (hlUserPlugins.length > 0 || modelBlock || bridgeBlock)) {
      writeFileSync(
        join(hlDir, 'package.json'),
        JSON.stringify(
          {
            name: `dsh-profile-${AGENTSCHAT_HEADLESS_PROFILE}`,
            private: true,
            dependencies: hlDeps,
            dsh: { profile: { bundles: hlBundles } }
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      writeFileSync(join(hlDir, 'cordis.yml'), '[]\n', 'utf8');
      const baseHlPatch = modelBlock ? `${modelBlock}\n` : '[]\n';
      const hlPatchContent = upsertBridgeMcpInPatchYaml(baseHlPatch, bridgeBlock);
      writeFileSync(join(hlDir, 'cordis.patch.yml'), hlPatchContent, 'utf8');
      headlessProfile = AGENTSCHAT_HEADLESS_PROFILE;
      effectiveHlPlugins = hlUserPlugins;
      if (bridgeBlock) bridgeMcpInjected = true;
    }

    return {
      webProfile,
      headlessProfile,
      webPlugins: effectiveWebPlugins,
      headlessPlugins: effectiveHlPlugins,
      desktopModel,
      desktopReasoningEffort,
      bridgeMcpInjected
    };
  } catch {
    return {
      webProfile: 'web',
      headlessProfile: 'headless',
      webPlugins: [],
      headlessPlugins: [],
      desktopModel: null,
      desktopReasoningEffort: null,
      bridgeMcpInjected: false
    };
  }
}

export function decodeDshWorkspaceSlug(slug: string): string {
  // Decode ~XXXX unicode escapes used by DSH folder slugs (e.g. ~684C~9762 -> 桌面)
  const unescaped = slug
    .replace(/^--|--$/g, '')
    .replace(/~([0-9A-Fa-f]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  // Drive prefix pattern like "D-Agents-AgentsChat" -> "D:\\Agents\\AgentsChat"
  const driveMatch = /^([A-Za-z])-(.+)$/.exec(unescaped);
  if (driveMatch) {
    return `${driveMatch[1]}:\\${driveMatch[2].replace(/-/g, '\\')}`;
  }
  return unescaped;
}

function readSessionTitleAndWorkspace(sessionDir: string): {
  title: string | null;
  workspacePath: string | null;
} {
  try {
    const files = readdirSync(sessionDir).filter((f) => f.endsWith('.jsonl') || f.endsWith('.json'));
    for (const file of files) {
      const full = join(sessionDir, file);
      const raw = readFileSync(full, 'utf8').slice(0, 8192);
      const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
      let title: string | null = null;
      let workspacePath: string | null = null;
      for (const line of lines.slice(0, 12)) {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (!workspacePath && typeof obj.cwd === 'string' && obj.cwd.trim()) {
            workspacePath = obj.cwd.trim();
          }
          if (!title && typeof obj.title === 'string' && obj.title.trim()) {
            title = obj.title.trim().slice(0, 80);
          }
          if (!title && obj.role === 'user' && typeof obj.content === 'string' && obj.content.trim()) {
            title = obj.content.replace(/\s+/g, ' ').trim().slice(0, 64);
          }
          if (!title && typeof obj.text === 'string' && obj.type === 'user' && obj.text.trim()) {
            title = obj.text.replace(/\s+/g, ' ').trim().slice(0, 64);
          }
        } catch {
          // ignore non-json line
        }
      }
      if (title || workspacePath) {
        return { title, workspacePath };
      }
    }
  } catch {
    // ignore unreadable session dir
  }
  return { title: null, workspacePath: null };
}

/**
 * Lists recent persisted DeepSeek Harness sessions from `~/.dsh/sessions/` (read-only).
 */
export function listHarnessSessions(
  workspaceFilter?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  limit = 30
): HarnessSessionEntry[] {
  const dshHome = resolveDshHome(env, home);
  const sessionsRoot = join(dshHome, 'sessions');
  if (!existsSync(sessionsRoot)) return [];

  const entries: HarnessSessionEntry[] = [];
  const normalizedFilter = workspaceFilter?.trim().toLowerCase() || null;

  try {
    const wsDirs = readdirSync(sessionsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const wsDir of wsDirs) {
      const wsFull = join(sessionsRoot, wsDir.name);
      const fallbackWorkspaceLabel = decodeDshWorkspaceSlug(wsDir.name);
      let sessDirs;
      try {
        sessDirs = readdirSync(wsFull, { withFileTypes: true }).filter(
          (d) => d.isDirectory() && d.name.startsWith('session-')
        );
      } catch {
        continue;
      }

      for (const sd of sessDirs) {
        const sFull = join(wsFull, sd.name);
        let updatedAt: string;
        try {
          updatedAt = statSync(sFull).mtime.toISOString();
        } catch {
          continue;
        }
        const meta = readSessionTitleAndWorkspace(sFull);
        const wsPath = meta.workspacePath || (existsSync(fallbackWorkspaceLabel) ? fallbackWorkspaceLabel : null);
        if (
          normalizedFilter &&
          wsPath &&
          wsPath.toLowerCase() !== normalizedFilter &&
          !fallbackWorkspaceLabel.toLowerCase().includes(normalizedFilter)
        ) {
          continue;
        }
        entries.push({
          sessionId: sd.name,
          workspacePath: wsPath,
          workspaceLabel: wsPath || fallbackWorkspaceLabel,
          updatedAt,
          title: meta.title
        });
      }
    }
  } catch {
    return [];
  }

  return entries
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, Math.max(1, limit));
}

export interface HarnessWebManagerDeps {
  getDshProvider: () => CliProviderRecord | null;
  ensureDshChecked: () => Promise<CliProviderRecord | null>;
  emit: (event: AppStreamEvent) => void;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  bridgeMcpScriptPath?: string | null;
  dataDir?: string | null;
}

export class HarnessWebManager {
  private readonly deps: HarnessWebManagerDeps;
  private child: ChildProcess | null = null;
  private startInFlight: Promise<HarnessServerStatus> | null = null;
  private status: HarnessServerStatus;

  constructor(deps: HarnessWebManagerDeps) {
    this.deps = deps;
    const synced = syncHarnessProfiles(deps.env, deps.homeDir, {
      bridgeMcpScriptPath: deps.bridgeMcpScriptPath,
      bridgeDataDir: deps.dataDir
    });
    this.status = {
      state: 'stopped',
      url: null,
      port: null,
      version: null,
      profileName: synced.webProfile,
      syncedPlugins: synced.webPlugins,
      headlessPlugins: synced.headlessPlugins,
      desktopModel: synced.desktopModel,
      desktopReasoningEffort: synced.desktopReasoningEffort,
      startedAt: null,
      error: null
    };
  }

  getStatus(): HarnessServerStatus {
    return { ...this.status };
  }

  getAllowedOrigin(): string | null {
    if (!this.status.port) return null;
    return `http://127.0.0.1:${this.status.port}`;
  }

  syncProfiles(): SyncedHarnessProfiles {
    const synced = syncHarnessProfiles(this.deps.env, this.deps.homeDir, {
      bridgeMcpScriptPath: this.deps.bridgeMcpScriptPath,
      bridgeDataDir: this.deps.dataDir
    });
    this.updateStatus({
      profileName: synced.webProfile,
      syncedPlugins: synced.webPlugins,
      headlessPlugins: synced.headlessPlugins,
      desktopModel: synced.desktopModel,
      desktopReasoningEffort: synced.desktopReasoningEffort
    });
    return synced;
  }

  private updateStatus(patch: Partial<HarnessServerStatus>): HarnessServerStatus {
    this.status = { ...this.status, ...patch };
    this.deps.emit({
      type: 'harness.status_updated',
      status: this.getStatus()
    });
    return this.getStatus();
  }

  async start(options: { syncPlugins?: boolean } = {}): Promise<HarnessServerStatus> {
    if (this.status.state === 'running' && this.child && !this.child.killed && this.status.url) {
      return this.getStatus();
    }
    if (this.startInFlight) {
      return this.startInFlight;
    }

    const run = this._startInternal(options);
    this.startInFlight = run;
    try {
      return await run;
    } finally {
      this.startInFlight = null;
    }
  }

  private async _startInternal(options: { syncPlugins?: boolean }): Promise<HarnessServerStatus> {
    let provider = this.deps.getDshProvider();
    if (!provider?.resolvedRuntime) {
      provider = await this.deps.ensureDshChecked();
    }
    if (!provider?.resolvedRuntime) {
      return this.updateStatus({
        state: 'error',
        url: null,
        port: null,
        error: '未在本机找到 DeepSeek Harness (dsh.cmd)，请先在「CLI 诊断中心」检查或选择 DSH 路径。'
      });
    }

    const synced =
      options.syncPlugins !== false
        ? syncHarnessProfiles(this.deps.env, this.deps.homeDir, {
            bridgeMcpScriptPath: this.deps.bridgeMcpScriptPath,
            bridgeDataDir: this.deps.dataDir
          })
        : this.syncProfiles();

    const runtime: ResolvedRuntimeInfo = provider.resolvedRuntime;
    const profileToUse = synced.webProfile;

    this.updateStatus({
      state: 'starting',
      url: null,
      port: null,
      version: provider.version,
      profileName: profileToUse,
      syncedPlugins: synced.webPlugins,
      headlessPlugins: synced.headlessPlugins,
      desktopModel: synced.desktopModel,
      desktopReasoningEffort: synced.desktopReasoningEffort,
      error: null
    });

    const launchProfile = (profile: string): Promise<HarnessServerStatus> =>
      new Promise((resolve) => {
        const cliArgs = [
          '--profile',
          profile,
          '--host',
          '127.0.0.1',
          '--port',
          '0',
          '--no-open'
        ];
        const extraEnv: Record<string, string> = {};
        if (this.deps.dataDir && this.deps.dataDir.trim()) {
          extraEnv.AGENTSCHAT_DATA_DIR = this.deps.dataDir.trim();
        }
        const spec = resolveSpawnSpec(runtime, cliArgs, extraEnv);
        const child = spawn(spec.command, spec.args, {
          env: spec.env,
          shell: spec.shell,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        this.child = child;

        let settled = false;
        let stdoutBuf = '';
        let stderrBuf = '';

        const finish = (next: HarnessServerStatus) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(next);
        };

        const timer = setTimeout(() => {
          if (child.pid) killProcessTree(child.pid);
          if (this.child === child) this.child = null;
          finish(
            this.updateStatus({
              state: 'error',
              url: null,
              port: null,
              error: `启动 DeepSeek Harness Web 服务超时 (${stderrBuf.trim().slice(0, 260) || '无输出'})`
            })
          );
        }, 18_000);

        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');

        child.stdout?.on('data', (chunk: string) => {
          stdoutBuf += chunk;
          const clean = stripAnsi(stdoutBuf);
          const match = /(http:\/\/127\.0\.0\.1:(\d+)\/[^\s]*)/.exec(clean);
          if (match) {
            const url = match[1];
            const port = Number(match[2]);
            finish(
              this.updateStatus({
                state: 'running',
                url,
                port,
                profileName: profile,
                startedAt: new Date().toISOString(),
                error: null
              })
            );
          }
        });

        child.stderr?.on('data', (chunk: string) => {
          stderrBuf = (stderrBuf + stripAnsi(chunk)).slice(-4000);
        });

        child.on('error', (err) => {
          if (this.child === child) this.child = null;
          finish(
            this.updateStatus({
              state: 'error',
              url: null,
              port: null,
              error: `无法启动 Harness 进程: ${err.message}`
            })
          );
        });

        child.on('close', (code) => {
          if (this.child === child) this.child = null;
          if (!settled) {
            finish(
              this.updateStatus({
                state: 'error',
                url: null,
                port: null,
                error: `Harness 服务异常退出 (exit=${code}): ${stderrBuf.trim().slice(0, 320) || '无详细日志'}`
              })
            );
          } else if (this.status.state === 'running') {
            this.updateStatus({
              state: 'stopped',
              url: null,
              port: null,
              error: code && code !== 0 ? `Harness 服务已退出 (exit=${code})` : null
            });
          }
        });
      });

    const firstTry = await launchProfile(profileToUse);
    if (firstTry.state === 'running') {
      return firstTry;
    }

    // Fallback to clean built-in `web` profile if synced desktop plugins fail (e.g. on older DSH 0.2.x)
    if (profileToUse !== 'web') {
      return launchProfile('web');
    }

    return firstTry;
  }

  async stop(): Promise<HarnessServerStatus> {
    const proc = this.child;
    this.child = null;
    if (proc?.pid) {
      killProcessTree(proc.pid);
    }
    return this.updateStatus({
      state: 'stopped',
      url: null,
      port: null,
      startedAt: null,
      error: null
    });
  }

  async restart(options: { syncPlugins?: boolean } = {}): Promise<HarnessServerStatus> {
    await this.stop();
    return this.start(options);
  }
}
