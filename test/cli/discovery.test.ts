import { describe, expect, it } from 'vitest';
import {
  discoverAllProviders,
  discoverProvider,
  extractInstallRootFromRegistryEntry,
  resolveRuntimeForPath,
  scoreWindowsExecutable,
  type DiscoveryDeps,
  type RegistryAppEntry
} from '../../src/main/cli/discovery';

function makeFakeDeps(options: {
  files?: string[];
  dirs?: Record<string, string[]>;
  whereMap?: Record<string, string[]>;
  registry?: RegistryAppEntry[];
  env?: Record<string, string>;
  cwd?: string;
  homeDir?: string;
  nodeExe?: string | null;
}): DiscoveryDeps {
  const fileSet = new Set((options.files ?? []).map((p) => p.toLowerCase()));
  const dirMap = new Map<string, string[]>(
    Object.entries(options.dirs ?? {}).map(([k, v]) => [k.toLowerCase(), v])
  );
  const whereMap = options.whereMap ?? {};

  return {
    platform: 'win32',
    env: options.env ?? {
      APPDATA: 'C:\\Users\\Tester\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Tester\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    },
    cwd: options.cwd ?? 'D:\\Agents\\AgentsChat',
    homeDir: options.homeDir ?? 'C:\\Users\\Tester',
    existsSync: (p) => fileSet.has(p.toLowerCase()),
    isFile: (p) => fileSet.has(p.toLowerCase()),
    listSubdirs: (dir) => dirMap.get(dir.toLowerCase()) ?? [],
    whereLookup: async (bin) => whereMap[bin] ?? [],
    queryUninstallRegistry: async () => options.registry ?? [],
    resolveNodeExecutable: async () =>
      options.nodeExe === undefined ? 'E:\\Node\\node.exe' : options.nodeExe
  };
}

describe('CLI Discovery (4-tier pipeline)', () => {
  it('ranks Windows executables preferring .exe and .cmd over .ps1', () => {
    expect(scoreWindowsExecutable('C:\\bin\\agy.exe')).toBeGreaterThan(
      scoreWindowsExecutable('C:\\bin\\agy.cmd')
    );
    expect(scoreWindowsExecutable('C:\\bin\\codex.cmd')).toBeGreaterThan(
      scoreWindowsExecutable('C:\\bin\\codex.ps1')
    );
    expect(scoreWindowsExecutable('C:\\bin\\codex')).toBeGreaterThan(
      scoreWindowsExecutable('C:\\bin\\codex.ps1')
    );
  });

  it('Tier 1: prioritizes user-configured path over PATH and known dirs', async () => {
    const custom = 'E:\\CustomTools\\agy.exe';
    const pathAgy = 'C:\\Users\\Tester\\AppData\\Local\\agy\\bin\\agy.exe';
    const deps = makeFakeDeps({
      files: [custom, pathAgy],
      whereMap: { agy: [pathAgy] }
    });

    const result = await discoverProvider('agy', custom, deps);
    expect(result.source).toBe('configured');
    expect(result.detectedPath).toBe(custom);
    expect(result.runtime?.executablePath).toBe(custom);
    expect(result.candidates.length).toBeGreaterThanOrEqual(2);
  });

  it('Tier 1: reports not_found when user-configured path is broken while preserving auto candidates', async () => {
    const broken = 'Z:\\Missing\\codex.cmd';
    const pathCodex = 'C:\\Users\\Tester\\AppData\\Roaming\\npm\\codex.cmd';
    const deps = makeFakeDeps({
      files: [pathCodex],
      whereMap: { codex: [pathCodex] }
    });

    const result = await discoverProvider('codex', broken, deps);
    expect(result.detectedPath).toBeNull();
    expect(result.runtime).toBeNull();
    expect(result.source).toBe('configured');
    expect(result.candidates.some((c) => c.path === broken && !c.exists)).toBe(true);
    expect(result.candidates.some((c) => c.path === pathCodex && c.exists)).toBe(true);
  });

  it('Tier 2: resolves codex.cmd from PATH into direct node.exe + codex.js runtime', async () => {
    const cmdPath = 'C:\\Users\\Tester\\AppData\\Roaming\\npm\\codex.cmd';
    const jsPath =
      'C:\\Users\\Tester\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
    const deps = makeFakeDeps({
      files: [cmdPath, jsPath],
      whereMap: { codex: [cmdPath] },
      nodeExe: 'E:\\Node\\node.exe'
    });

    const result = await discoverProvider('codex', null, deps);
    expect(result.source).toBe('path');
    expect(result.detectedPath).toBe(cmdPath);
    expect(result.runtime?.runnerPath).toBe('E:\\Node\\node.exe');
    expect(result.runtime?.scriptPath).toBe(jsPath);
  });

  it('Tier 3: finds DSH via sibling workspace scan (D:\\Agents\\DSH) when NOT in PATH and resolves DeepSeek Harness.exe runtime', async () => {
    const dshCmd = 'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const harnessExe = 'D:\\Agents\\DSH\\DeepSeek Harness.exe';
    const appAsar = 'D:\\Agents\\DSH\\resources\\app.asar';
    const deps = makeFakeDeps({
      files: [dshCmd, harnessExe, appAsar],
      dirs: { 'D:\\Agents': ['D:\\Agents\\AgentsChat', 'D:\\Agents\\DSH'] },
      whereMap: { dsh: [] }
    });

    const result = await discoverProvider('dsh', null, deps);
    expect(result.source).toBe('known_dir');
    expect(result.detectedPath).toBe(dshCmd);
    expect(result.runtime?.runnerPath).toBe(harnessExe);
    expect(result.runtime?.extraArgs).toEqual(['--expose-internals']);
    expect(result.runtime?.extraEnv).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    expect(result.runtime?.scriptPath).toContain('@deepseek-ai\\dsh-desktop-host\\lib\\cli.js');
  });

  it('Tier 4: falls back to Windows Uninstall Registry when DSH is installed on a non-standard drive', async () => {
    const regDshCmd = 'F:\\MyApps\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const regHarnessExe = 'F:\\MyApps\\DeepSeek Harness\\DeepSeek Harness.exe';
    const regAsar = 'F:\\MyApps\\DeepSeek Harness\\resources\\app.asar';
    const deps = makeFakeDeps({
      files: [regDshCmd, regHarnessExe, regAsar],
      whereMap: { dsh: [] },
      registry: [
        {
          displayName: 'DeepSeek Harness',
          installLocation: 'F:\\MyApps\\DeepSeek Harness'
        }
      ]
    });

    const result = await discoverProvider('dsh', null, deps);
    expect(result.source).toBe('registry');
    expect(result.detectedPath).toBe(regDshCmd);
    expect(result.runtime?.runnerPath).toBe(regHarnessExe);
  });

  it('extracts install root from DisplayIcon or UninstallString when InstallLocation is empty', () => {
    expect(
      extractInstallRootFromRegistryEntry({
        displayName: 'Antigravity 2.43.1',
        installLocation: '',
        displayIcon: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe,0'
      })
    ).toBe('C:\\Users\\Admin\\AppData\\Local\\Programs\\antigravity');

    expect(
      extractInstallRootFromRegistryEntry({
        displayName: 'DeepSeek Harness',
        uninstallString: '"E:\\Tools\\DSH\\Uninstall.exe" /currentuser'
      })
    ).toBe('E:\\Tools\\DSH');
  });

  it('discovers all 3 providers in parallel sharing a single registry lookup', async () => {
    let regCalls = 0;
    const baseDeps = makeFakeDeps({
      files: [
        'C:\\Users\\Tester\\AppData\\Local\\agy\\bin\\agy.exe',
        'C:\\Users\\Tester\\AppData\\Roaming\\npm\\codex.cmd',
        'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd'
      ],
      whereMap: {
        agy: ['C:\\Users\\Tester\\AppData\\Local\\agy\\bin\\agy.exe'],
        codex: ['C:\\Users\\Tester\\AppData\\Roaming\\npm\\codex.cmd']
      }
    });
    const deps: DiscoveryDeps = {
      ...baseDeps,
      queryUninstallRegistry: async () => {
        regCalls += 1;
        return [];
      }
    };

    const all = await discoverAllProviders({}, deps);
    expect(regCalls).toBe(1);
    expect(all.agy.source).toBe('path');
    expect(all.codex.source).toBe('path');
    expect(all.dsh.source).toBe('known_dir');
  });

  it('resolves codex runtime with ELECTRON_RUN_AS_NODE fallback when system node is unavailable', async () => {
    const cmdPath = 'C:\\Users\\Tester\\AppData\\Roaming\\npm\\codex.cmd';
    const jsPath =
      'C:\\Users\\Tester\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
    const deps = makeFakeDeps({
      files: [cmdPath, jsPath],
      nodeExe: null
    });

    const runtime = await resolveRuntimeForPath('codex', cmdPath, 'path', [], deps);
    expect(runtime.scriptPath).toBe(jsPath);
    expect(runtime.extraEnv).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
  });
});
