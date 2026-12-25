import { describe, expect, it } from 'vitest';
import type {
  AppSettings,
  AppStreamEvent,
  CliProviderId,
  CliProviderRecord,
  RegistryScanReport
} from '../../src/shared/types';
import { discoverProvider } from '../../src/main/cli/discovery';
import { CliManager, type CliProviderStore } from '../../src/main/cli/index';
import type { RunProcessResult } from '../../src/main/cli/process-runner';
import {
  buildRegistryScanReport,
  extractInstallDirFromUninstallEntry,
  readInstallerScanSnapshot,
  resolveRegistryScanScriptPath,
  scanWindowsRegistry,
  type RawRegistryScanPayload,
  type RegistryScannerDeps
} from '../../src/main/cli/registry-scanner';

function makeRealWindowsRegistryFixture(): RawRegistryScanPayload {
  return {
    scannedAt: '2026-12-24T16:55:25.990Z',
    scannedKeysCount: 207,
    uninstallEntries: [
      {
        displayName: 'Antigravity 2.43.1',
        displayVersion: '2.43.1',
        publisher: 'Google',
        installLocation: null,
        displayIcon: 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe,0',
        uninstallString:
          '"C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity\\Uninstall Antigravity.exe" /currentuser',
        registryKey: 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\ag-guid',
        registrySource: 'uninstall_hkcu'
      },
      {
        displayName: 'DeepSeek Harness',
        displayVersion: '0.3.0-rc.4',
        publisher: 'Hangzhou DeepSeek Artificial Intelligence Co., Ltd.',
        installLocation: 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness',
        displayIcon:
          'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe,0',
        uninstallString:
          '"C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\Uninstall DeepSeek Harness.exe" /currentuser',
        registryKey: 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\dsh-guid',
        registrySource: 'uninstall_hkcu'
      },
      {
        displayName: 'Cursor (User)',
        displayVersion: '3.29.15',
        publisher: 'Anysphere',
        installLocation: 'D:\\Agents\\cursor\\',
        displayIcon: 'D:\\Agents\\cursor\\Cursor.exe',
        uninstallString: '"D:\\Agents\\cursor\\unins000.exe"',
        registryKey: 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\cursor-guid',
        registrySource: 'uninstall_hkcu'
      },
      {
        displayName: 'Grok Bot 1.15.1',
        displayVersion: '1.15.1',
        publisher: 'SpaceXAI',
        installLocation: null,
        displayIcon: 'D:\\Agents\\Grok\\Grok Bot\\Grok Bot.exe,0',
        uninstallString: '"D:\\Agents\\Grok\\Grok Bot\\Uninstall Grok Bot.exe" /allusers',
        registryKey: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\grok-guid',
        registrySource: 'uninstall_hklm'
      },
      {
        displayName: 'Copilot',
        displayVersion: '159.0.4402.78',
        publisher: 'Microsoft Corporation',
        installLocation: 'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application',
        displayIcon: 'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\159.0.4402.78\\copilotapp.exe,0',
        uninstallString: '"C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\159.0.4402.78\\Installer\\copilot_setup.exe" --uninstall',
        registryKey: 'HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Microsoft Copilot',
        registrySource: 'uninstall_wow64'
      }
    ],
    appPathEntries: [
      {
        name: 'copilotapp.exe',
        executablePath: 'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\copilotapp.exe',
        path: 'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application',
        registryKey: 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\copilotapp.exe'
      }
    ],
    envPathDirs: [
      { dir: 'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin', scope: 'user' },
      { dir: 'C:\\Users\\Administrator\\AppData\\Roaming\\npm', scope: 'user' },
      { dir: 'D:\\Agents\\cursor\\resources\\app\\bin', scope: 'user' },
      { dir: 'C:\\WINDOWS\\system32', scope: 'machine' }
    ]
  };
}

function makeFakeFsDeps(files: string[], dirs: string[] = []): RegistryScannerDeps {
  const fileSet = new Set(files.map((p) => p.toLowerCase()));
  const dirSet = new Set(dirs.map((p) => p.toLowerCase()));
  return {
    platform: 'win32',
    now: () => '2026-12-24T17:00:00.000Z',
    existsSync: (p) => fileSet.has(p.toLowerCase()) || dirSet.has(p.toLowerCase()),
    isFile: (p) => fileSet.has(p.toLowerCase()),
    isDir: (p) => dirSet.has(p.toLowerCase())
  };
}

describe('Windows Registry Scanner', () => {
  it('extracts installDir from DisplayIcon and UninstallString when InstallLocation is empty', () => {
    const fromIcon = extractInstallDirFromUninstallEntry({
      installLocation: null,
      displayIcon: 'C:\\Users\\Admin\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe,0'
    });
    expect(fromIcon.installDir).toBe('C:\\Users\\Admin\\AppData\\Local\\Programs\\antigravity');
    expect(fromIcon.iconExe).toBe('C:\\Users\\Admin\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe');

    const fromUninstall = extractInstallDirFromUninstallEntry({
      installLocation: '',
      displayIcon: '',
      uninstallString: '"D:\\Agents\\Grok\\Grok Bot\\Uninstall Grok Bot.exe" /allusers'
    });
    expect(fromUninstall.installDir).toBe('D:\\Agents\\Grok\\Grok Bot');
  });

  it('classifies Uninstall, App Paths, and Registry PATH without putting GUI Antigravity.exe into matchedProviders.agy', () => {
    const raw = makeRealWindowsRegistryFixture();
    const deps = makeFakeFsDeps(
      [
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe',
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd',
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe',
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar',
        'D:\\Agents\\cursor\\Cursor.exe',
        'D:\\Agents\\cursor\\resources\\app\\bin\\cursor.cmd',
        'D:\\Agents\\Grok\\Grok Bot\\Grok Bot.exe',
        'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\copilotapp.exe',
        'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe',
        'C:\\Users\\Administrator\\AppData\\Roaming\\npm\\codex.cmd'
      ],
      [
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity',
        'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness',
        'D:\\Agents\\cursor',
        'D:\\Agents\\Grok\\Grok Bot',
        'C:\\Program Files (x86)\\Microsoft\\Copilot\\Application'
      ]
    );

    const report = buildRegistryScanReport(raw, { origin: 'manual', durationMs: 420 }, deps);

    expect(report.scannedKeysCount).toBe(207);
    expect(report.origin).toBe('manual');
    expect(report.error).toBeNull();

    // matchedProviders must contain ONLY real CLI entrypoints (NOT GUI Antigravity.exe!)
    expect(report.matchedProviders.agy).toEqual([
      'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe'
    ]);
    expect(report.matchedProviders.codex).toEqual([
      'C:\\Users\\Administrator\\AppData\\Roaming\\npm\\codex.cmd'
    ]);
    expect(report.matchedProviders.dsh).toEqual([
      'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'
    ]);

    // Antigravity Desktop app is listed as detected_agent_app, NOT supported_cli
    const antigravityApp = report.software.find((s) => s.name.startsWith('Antigravity'));
    expect(antigravityApp).toMatchObject({
      version: '2.43.1',
      publisher: 'Google',
      installDir: 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity',
      supportLevel: 'detected_agent_app',
      matchedProviderId: null,
      existsOnDisk: true
    });

    // Cursor, Grok Bot, Copilot are all listed cleanly & deduplicated (no duplicate Cursor CLI or Copilot)
    const names = report.software.map((s) => s.name);
    expect(names).toContain('Cursor (User)');
    expect(names).not.toContain('Cursor CLI');
    expect(names).toContain('Grok Bot 1.15.1');
    expect(names.filter((n) => /copilot/i.test(n))).toHaveLength(1);

    const dshItem = report.software.find((s) => s.matchedProviderId === 'dsh');
    expect(dshItem).toMatchObject({
      name: 'DeepSeek Harness',
      version: '0.3.0-rc.4',
      supportLevel: 'supported_cli',
      existsOnDisk: true
    });
  });

  it('imports installer pre-scan snapshot when fresh, supports legacy fallback, and rejects stale snapshots', () => {
    const raw = makeRealWindowsRegistryFixture();
    const freshJson = JSON.stringify(raw);
    const snapshot = readInstallerScanSnapshot('C:\\Users\\Admin\\AppData\\Local', {
      now: () => '2026-12-24T17:00:00.000Z',
      readTextFile: (p) =>
        p.endsWith('AgentsChat\\install-registry-scan.json') ? `\uFEFF${freshJson}` : null
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.raw.scannedKeysCount).toBe(207);

    // Falls back to legacy AgentWeChat path when AgentsChat snapshot is absent
    const legacySnapshot = readInstallerScanSnapshot('C:\\Users\\Admin\\AppData\\Local', {
      now: () => '2026-12-24T17:00:00.000Z',
      readTextFile: (p) =>
        p.endsWith('AgentWeChat\\install-registry-scan.json') ? freshJson : null
    });
    expect(legacySnapshot).not.toBeNull();
    expect(legacySnapshot?.filePath).toContain('AgentWeChat\\install-registry-scan.json');

    // Snapshot older than 7 days is rejected
    const stale = readInstallerScanSnapshot('C:\\Users\\Admin\\AppData\\Local', {
      now: () => '2027-01-10T00:00:00.000Z',
      readTextFile: () => freshJson
    });
    expect(stale).toBeNull();
  });

  it('prefers installer snapshot when preferInstallerSnapshot=true and skips spawning PowerShell', async () => {
    let psCalled = false;
    const raw = makeRealWindowsRegistryFixture();
    const baseDeps = makeFakeFsDeps([
      'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe'
    ]);

    const report = await scanWindowsRegistry(
      {
        origin: 'first_launch',
        preferInstallerSnapshot: true,
        localAppData: 'C:\\Users\\Admin\\AppData\\Local'
      },
      {
        ...baseDeps,
        readTextFile: () => JSON.stringify(raw),
        runPowerShell: async () => {
          psCalled = true;
          return {
            exitCode: 0,
            signal: null,
            stdout: '{}',
            stderr: '',
            latencyMs: 1,
            aborted: false,
            timedOut: false
          };
        }
      }
    );

    expect(psCalled).toBe(false);
    expect(report.origin).toBe('installer');
    expect(report.matchedProviders.agy).toEqual([
      'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe'
    ]);
  });

  it('resolves registry-scan.ps1 in packaged resourcesPath before dev fallback', () => {
    const packagedScript = 'C:\\Program Files\\AgentsChat\\resources\\scripts\\registry-scan.ps1';
    const found = resolveRegistryScanScriptPath({
      resourcesPath: 'C:\\Program Files\\AgentsChat\\resources',
      cwd: 'D:\\Agents\\AgentsChat',
      isFile: (p) => p.toLowerCase() === packagedScript.toLowerCase()
    });
    expect(found).toBe(packagedScript);
  });

  it('integrates RegistryScanReport and customAgentFolders into discoverProvider', async () => {
    const regDsh = 'C:\\Apps\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const regHarness = 'C:\\Apps\\DSH\\DeepSeek Harness.exe';
    const regAsar = 'C:\\Apps\\DSH\\resources\\app.asar';
    const customAgy = 'E:\\MyAgents\\AGY\\bin\\agy.exe';

    const report: RegistryScanReport = {
      scannedAt: '2026-12-24T17:00:00.000Z',
      origin: 'manual',
      durationMs: 100,
      scannedKeysCount: 10,
      software: [],
      matchedProviders: { dsh: [regDsh] }
    };

    const files = new Set([regDsh, regHarness, regAsar, customAgy].map((p) => p.toLowerCase()));
    const commonDeps = {
      platform: 'win32' as const,
      env: { APPDATA: 'Z:\\Empty', LOCALAPPDATA: 'Z:\\Empty' },
      cwd: 'Z:\\EmptyWork',
      homeDir: 'Z:\\EmptyHome',
      existsSync: (p: string) => files.has(p.toLowerCase()),
      isFile: (p: string) => files.has(p.toLowerCase()),
      listSubdirs: () => [],
      whereLookup: async () => [],
      extraSearchDirs: ['E:\\MyAgents\\AGY'],
      registryScanReport: report
    };

    const dshRes = await discoverProvider('dsh', null, commonDeps);
    expect(dshRes.source).toBe('registry');
    expect(dshRes.detectedPath).toBe(regDsh);

    const agyRes = await discoverProvider('agy', null, commonDeps);
    expect(agyRes.source).toBe('known_dir');
    expect(agyRes.detectedPath).toBe(customAgy);
  });

  it('CliManager.scanRegistry saves report, emits cli.registry_scan_updated, and auto-applies checkAll', async () => {
    let savedReport: RegistryScanReport | null = null;
    const settings: AppSettings = {
      theme: 'light',
      defaultMaxAutoTurns: 4,
      defaultTimeoutSec: 120,
      enableNotifications: true,
      minimizeToTray: false,
      sendOnEnter: true,
      quotaRefreshIntervalSec: 60,
      quotaPanelOpen: true,
      allowAgentGroupDm: true,
      enableLocalDmBridge: true,
      dshNativePassthrough: true,
      customAgentFolders: [],
      initialRegistryScanCompleted: false,
      appMode: 'group',
      bridgeLayout: 'split',
      fileClickAction: 'reveal_in_explorer',
      bridgeRequireApproval: false,
      bridgeEnabledTargets: ['codex', 'agy'],
      bridgeAllowWriteTargets: [],
      bridgeGlobalDshRegistered: false
    };

    const map = new Map<CliProviderId, CliProviderRecord>();
    for (const id of ['agy', 'codex', 'dsh'] as CliProviderId[]) {
      map.set(id, {
        id,
        displayName: id.toUpperCase(),
        configuredPath: null,
        detectedPath: null,
        discoverySource: 'none',
        resolvedRuntime: null,
        version: null,
        status: 'checking',
        authStatus: 'unknown',
        authDetail: null,
        quotaSummary: null,
        quota: null,
        models: [],
        serverStatus: id === 'agy' ? 'unknown' : null,
        lastCheckedAt: null,
        lastError: null,
        enabled: true,
        candidates: []
      });
    }

    const store: CliProviderStore = {
      listCliProviders: () => Array.from(map.values()),
      getCliProvider: (id) => map.get(id) ?? null,
      upsertCliProvider: (id, patch) => {
        const next = { ...map.get(id)!, ...patch, id };
        map.set(id, next);
        return next;
      },
      getSettings: () => ({ ...settings, customAgentFolders: [...settings.customAgentFolders] }),
      getRegistryScanReport: () => savedReport,
      saveRegistryScanReport: (r) => {
        savedReport = r;
      },
      addCustomAgentFolder: (f) => {
        if (!settings.customAgentFolders.includes(f)) settings.customAgentFolders.push(f);
        return { ...settings, customAgentFolders: [...settings.customAgentFolders] };
      },
      removeCustomAgentFolder: (f) => {
        settings.customAgentFolders = settings.customAgentFolders.filter((x) => x !== f);
        return { ...settings, customAgentFolders: [...settings.customAgentFolders] };
      }
    };

    const events: AppStreamEvent[] = [];
    const okRun: RunProcessResult = {
      exitCode: 0,
      signal: null,
      stdout: '1.6.4\n',
      stderr: '',
      latencyMs: 10,
      aborted: false,
      timedOut: false
    };

    const manager = new CliManager(store, {
      onEvent: (ev) => events.push(ev),
      registryDeps: {
        ...makeFakeFsDeps(['C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe']),
        runPowerShell: async () => ({
          ...okRun,
          stdout: JSON.stringify(makeRealWindowsRegistryFixture())
        })
      },
      healthDeps: {
        env: { OPENAI_API_KEY: 'k', DEEPSEEK_API_KEY: 'k' },
        homeDir: 'Z:\\EmptyHome',
        discoverProvider: async (id) => ({
          providerId: id,
          detectedPath: `C:\\bin\\${id}.exe`,
          source: 'registry',
          runtime: { executablePath: `C:\\bin\\${id}.exe`, source: 'registry' },
          candidates: [{ path: `C:\\bin\\${id}.exe`, source: 'registry', exists: true }]
        }),
        execRuntime: async (_rt, args) => {
          if (args[0] === 'usage') {
            return { ...okRun, stdout: 'Gemini Models\tFive Hour Limit Remaining\t99%\t\n' };
          }
          if (args[0] === 'server') {
            return { ...okRun, stdout: 'Status: inactive\n' };
          }
          return okRun;
        }
      }
    });

    const { report, providers } = await manager.scanRegistry({ origin: 'manual', autoApply: true });
    expect(report.scannedKeysCount).toBe(207);
    expect(savedReport).not.toBeNull();
    expect(manager.getRegistryScan()?.scannedKeysCount).toBe(207);
    expect(events.some((e) => e.type === 'cli.registry_scan_updated')).toBe(true);
    expect(providers.every((p) => p.status === 'ready')).toBe(true);

    // Apply folder match & remove custom folder
    await manager.applyFolderMatch('dsh', 'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd', 'D:\\Agents\\DSH');
    expect(settings.customAgentFolders).toEqual(['D:\\Agents\\DSH']);
    const afterRemove = manager.removeCustomFolder('D:\\Agents\\DSH');
    expect(afterRemove.customAgentFolders).toEqual([]);
  });
});
