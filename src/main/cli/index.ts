import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  AgyServerStatus,
  AppSettings,
  AppStreamEvent,
  CliAdapter,
  CliPingResult,
  CliProviderId,
  CliProviderRecord,
  DiscoveredAgentSoftware,
  FolderInspectionResult,
  FolderVerifiedAgentMatch,
  ProviderQuotaSnapshot,
  QuotaBucket,
  QuotaBucketKind,
  RegistryScanReport,
  RegistrySourceKind
} from '../../shared/types';
import { agyAdapter, AgyStreamParser, buildAgyInvocation } from './adapters/agy';
import { codexAdapter, CodexStreamParser, buildCodexArgs } from './adapters/codex';
import {
  dshAdapter,
  DshStreamParser,
  buildDshArgs,
  inspectDshCredentialMetadata
} from './adapters/dsh';
import { AdapterError } from './adapters/types';
import {
  discoverAllProviders,
  discoverProvider,
  resolveRuntimeForPath,
  type DiscoveryDeps,
  type DiscoveryResult,
  type RegistryAppEntry
} from './discovery';
import {
  DEFAULT_FOLDER_MAX_DEPTH,
  DEFAULT_FOLDER_MAX_DIRS,
  inspectAgentFolder,
  type DirEntryLike,
  type FolderInspectorDeps,
  type InspectFolderOptions
} from './folder-inspector';
import {
  LAYER2_TIMEOUT_MS,
  PROVIDER_DISPLAY_NAMES,
  defaultExecRuntime,
  getBuiltinAdapter,
  getLoginCommand,
  inspectAllProviders,
  inspectProviderHealth,
  parseAgyModels,
  parseAgyServerStatus,
  parseAgyUsage,
  parseVersion,
  pingProvider,
  toggleAgyServer,
  type HealthInspectorDeps,
  type LoginCommandInfo
} from './health';
import {
  QuotaPoller,
  formatCodexQuotaSummary,
  formatDshQuotaSummary,
  parseAgyUsageQuota,
  readCodexQuotaFromSessions,
  readDshQuotaFromUsageFile,
  type ParsedAgyUsageResult,
  type QuotaPollerOptions
} from './quota';
import {
  AGENTSCHAT_HEADLESS_PROFILE,
  AGENTSCHAT_WEB_PROFILE,
  BRIDGE_MCP_MARKER_BEGIN,
  BRIDGE_MCP_MARKER_END,
  HarnessWebManager,
  decodeDshWorkspaceSlug,
  formatBridgeMcpPatchBlock,
  isGlobalDshBridgeMcpRegistered,
  listHarnessSessions,
  registerGlobalDshBridgeMcp,
  resolveBridgeMcpScriptPath,
  syncHarnessProfiles,
  upsertBridgeMcpInPatchYaml,
  type HarnessWebManagerDeps,
  type RegisterGlobalDshBridgeOptions,
  type SyncHarnessProfilesOptions,
  type SyncedHarnessProfiles
} from './harness-service';
import {
  LineSplitter,
  killProcessTree,
  resolveSpawnSpec,
  runProcess,
  stripAnsi,
  type RunProcessOptions,
  type RunProcessResult,
  type SpawnSpec
} from './process-runner';
import {
  buildRegistryScanReport,
  extractInstallDirFromUninstallEntry,
  getInstallerScanSnapshotPath,
  readInstallerScanSnapshot,
  resolveRegistryScanScriptPath,
  runRawRegistryScan,
  scanWindowsRegistry,
  type RawAppPathEntry,
  type RawEnvPathDir,
  type RawRegistryScanPayload,
  type RawUninstallEntry,
  type RegistryScannerDeps
} from './registry-scanner';

export {
  AGENTSCHAT_HEADLESS_PROFILE,
  AGENTSCHAT_WEB_PROFILE,
  AdapterError,
  AgyStreamParser,
  BRIDGE_MCP_MARKER_BEGIN,
  BRIDGE_MCP_MARKER_END,
  CodexStreamParser,
  DEFAULT_FOLDER_MAX_DEPTH,
  DEFAULT_FOLDER_MAX_DIRS,
  DshStreamParser,
  HarnessWebManager,
  LineSplitter,
  PROVIDER_DISPLAY_NAMES,
  QuotaPoller,
  agyAdapter,
  buildAgyInvocation,
  buildCodexArgs,
  buildDshArgs,
  buildRegistryScanReport,
  codexAdapter,
  decodeDshWorkspaceSlug,
  discoverAllProviders,
  discoverProvider,
  dshAdapter,
  extractInstallDirFromUninstallEntry,
  formatBridgeMcpPatchBlock,
  formatCodexQuotaSummary,
  formatDshQuotaSummary,
  getBuiltinAdapter,
  getInstallerScanSnapshotPath,
  getLoginCommand,
  inspectAgentFolder,
  inspectAllProviders,
  inspectDshCredentialMetadata,
  inspectProviderHealth,
  isGlobalDshBridgeMcpRegistered,
  killProcessTree,
  listHarnessSessions,
  parseAgyModels,
  parseAgyServerStatus,
  parseAgyUsage,
  parseAgyUsageQuota,
  parseVersion,
  pingProvider,
  readCodexQuotaFromSessions,
  readDshQuotaFromUsageFile,
  readInstallerScanSnapshot,
  registerGlobalDshBridgeMcp,
  resolveBridgeMcpScriptPath,
  resolveRegistryScanScriptPath,
  resolveRuntimeForPath,
  resolveSpawnSpec,
  runProcess,
  runRawRegistryScan,
  scanWindowsRegistry,
  stripAnsi,
  syncHarnessProfiles,
  toggleAgyServer,
  upsertBridgeMcpInPatchYaml
};

export type {
  DirEntryLike,
  DiscoveredAgentSoftware,
  DiscoveryDeps,
  DiscoveryResult,
  FolderInspectionResult,
  FolderInspectorDeps,
  FolderVerifiedAgentMatch,
  HarnessWebManagerDeps,
  HealthInspectorDeps,
  InspectFolderOptions,
  LoginCommandInfo,
  ParsedAgyUsageResult,
  ProviderQuotaSnapshot,
  QuotaBucket,
  QuotaBucketKind,
  QuotaPollerOptions,
  RawAppPathEntry,
  RawEnvPathDir,
  RawRegistryScanPayload,
  RawUninstallEntry,
  RegisterGlobalDshBridgeOptions,
  RegistryAppEntry,
  RegistryScanReport,
  RegistryScannerDeps,
  RegistrySourceKind,
  RunProcessOptions,
  RunProcessResult,
  SpawnSpec,
  SyncHarnessProfilesOptions,
  SyncedHarnessProfiles
};

export function getAdapter(providerId: CliProviderId): CliAdapter {
  return getBuiltinAdapter(providerId);
}

export function getAllAdapters(): Record<CliProviderId, CliAdapter> {
  return {
    agy: agyAdapter,
    codex: codexAdapter,
    dsh: dshAdapter
  };
}

/**
 * Minimal store contract required by CliManager (satisfied directly by AppStore).
 */
export interface CliProviderStore {
  listCliProviders(): CliProviderRecord[];
  getCliProvider(id: CliProviderId): CliProviderRecord | null;
  upsertCliProvider(
    id: CliProviderId,
    patch: Partial<Omit<CliProviderRecord, 'id'>>
  ): CliProviderRecord;
  updateProviderQuota?(
    providerId: CliProviderId,
    quota: ProviderQuotaSnapshot | null,
    quotaSummary: string | null
  ): CliProviderRecord | null;
  getSettings?(): AppSettings;
  updateSettings?(patch: Partial<AppSettings>): AppSettings;
  getRegistryScanReport?(): RegistryScanReport | null;
  saveRegistryScanReport?(report: RegistryScanReport): void;
  addCustomAgentFolder?(folderPath: string): AppSettings;
  removeCustomAgentFolder?(folderPath: string): AppSettings;
}

export interface CliManagerOptions {
  onEvent?: (event: AppStreamEvent) => void;
  healthDeps?: HealthInspectorDeps;
  registryDeps?: RegistryScannerDeps;
  folderDeps?: FolderInspectorDeps;
}

export interface ScanRegistryOptions {
  origin?: RegistryScanReport['origin'];
  autoApply?: boolean;
  preferInstallerSnapshot?: boolean;
  localAppData?: string | null;
}

/**
 * Stateful coordinator for CLI discovery, Windows registry scanning, folder verification,
 * startup health checks, custom paths, live pings, login terminal launching, and AGY daemon control.
 */
export class CliManager {
  private readonly store: CliProviderStore;
  private readonly onEvent?: (event: AppStreamEvent) => void;
  private readonly healthDeps: HealthInspectorDeps;
  private readonly registryDeps: RegistryScannerDeps;
  private readonly folderDeps: FolderInspectorDeps;
  private checkAllInFlight: Promise<CliProviderRecord[]> | null = null;
  private scanRegistryInFlight: Promise<{
    report: RegistryScanReport;
    providers: CliProviderRecord[];
  }> | null = null;
  private quotaInFlight = new Map<CliProviderId, Promise<CliProviderRecord | null>>();
  private cachedRegistryReport: RegistryScanReport | null = null;

  constructor(store: CliProviderStore, options: CliManagerOptions = {}) {
    this.store = store;
    this.onEvent = options.onEvent;
    this.healthDeps = options.healthDeps ?? {};
    this.registryDeps = options.registryDeps ?? {};
    this.folderDeps = options.folderDeps ?? {};
    this.cachedRegistryReport = store.getRegistryScanReport?.() ?? null;
  }

  private emit(event: AppStreamEvent): void {
    this.onEvent?.(event);
  }

  private buildEffectiveHealthDeps(
    overrideReport?: RegistryScanReport | null
  ): HealthInspectorDeps {
    const customFolders = this.store.getSettings?.().customAgentFolders ?? [];
    const report =
      overrideReport !== undefined
        ? overrideReport
        : (this.store.getRegistryScanReport?.() ?? this.cachedRegistryReport);

    const existingDiscoveryDeps = this.healthDeps.discoveryDeps ?? {};
    const mergedExtraDirs = [
      ...(existingDiscoveryDeps.extraSearchDirs ?? []),
      ...customFolders
    ];

    const discoveryDeps: DiscoveryDeps = {
      ...existingDiscoveryDeps,
      ...(mergedExtraDirs.length > 0 ? { extraSearchDirs: mergedExtraDirs } : {}),
      ...(report ? { registryScanReport: report } : {})
    };

    return {
      ...this.healthDeps,
      discoveryDeps
    };
  }

  listProviders(): CliProviderRecord[] {
    return this.store.listCliProviders();
  }

  getProvider(providerId: CliProviderId): CliProviderRecord | null {
    return this.store.getCliProvider(providerId);
  }

  getAdapter(providerId: CliProviderId): CliAdapter {
    return getAdapter(providerId);
  }

  isProviderReady(providerId: CliProviderId): boolean {
    const provider = this.store.getCliProvider(providerId);
    return Boolean(provider && provider.enabled && provider.status === 'ready' && provider.resolvedRuntime);
  }

  getRegistryScan(): RegistryScanReport | null {
    const persisted = this.store.getRegistryScanReport?.();
    if (persisted) {
      this.cachedRegistryReport = persisted;
      return persisted;
    }
    return this.cachedRegistryReport;
  }

  async scanRegistry(
    options: ScanRegistryOptions = {}
  ): Promise<{ report: RegistryScanReport; providers: CliProviderRecord[] }> {
    if (this.scanRegistryInFlight) {
      return this.scanRegistryInFlight;
    }

    const run = (async () => {
      const origin = options.origin ?? 'manual';
      const autoApply = options.autoApply !== false;

      const report = await scanWindowsRegistry(
        {
          origin,
          preferInstallerSnapshot: options.preferInstallerSnapshot,
          localAppData: options.localAppData
        },
        this.registryDeps
      );

      this.cachedRegistryReport = report;
      this.store.saveRegistryScanReport?.(report);
      this.emit({ type: 'cli.registry_scan_updated', report });

      let providers: CliProviderRecord[];
      if (autoApply) {
        providers = await this.checkAllWithReport(report);
      } else {
        providers = this.store.listCliProviders();
      }

      return { report, providers };
    })();

    this.scanRegistryInFlight = run;
    try {
      return await run;
    } finally {
      this.scanRegistryInFlight = null;
    }
  }

  async inspectFolder(
    folderPath: string,
    targetProviderId: CliProviderId | null = null,
    options: Omit<InspectFolderOptions, 'targetProviderId'> = {}
  ): Promise<FolderInspectionResult> {
    const effectiveFolderDeps: FolderInspectorDeps = {
      ...this.folderDeps,
      discoveryDeps: this.folderDeps.discoveryDeps ?? this.healthDeps.discoveryDeps,
      execRuntime: this.folderDeps.execRuntime ?? this.healthDeps.execRuntime
    };

    return inspectAgentFolder(
      folderPath,
      {
        ...options,
        targetProviderId
      },
      effectiveFolderDeps
    );
  }

  async applyFolderMatch(
    providerId: CliProviderId,
    executablePath: string,
    folderPath?: string
  ): Promise<CliProviderRecord> {
    const cleanedExe = executablePath.trim();
    if (folderPath && folderPath.trim()) {
      this.store.addCustomAgentFolder?.(folderPath.trim());
    }
    this.store.upsertCliProvider(providerId, {
      configuredPath: cleanedExe || null,
      enabled: true
    });
    return this.checkOne(providerId);
  }

  removeCustomFolder(folderPath: string): AppSettings {
    if (this.store.removeCustomAgentFolder) {
      return this.store.removeCustomAgentFolder(folderPath);
    }
    const current = this.store.getSettings?.();
    if (current) {
      const target = folderPath.trim().toLowerCase();
      const nextFolders = current.customAgentFolders.filter(
        (p) => p.trim().toLowerCase() !== target
      );
      return (
        this.store.updateSettings?.({ customAgentFolders: nextFolders }) ?? {
          ...current,
          customAgentFolders: nextFolders
        }
      );
    }
    throw new Error('Store does not support customAgentFolders settings');
  }

  async checkAll(): Promise<CliProviderRecord[]> {
    return this.checkAllWithReport(undefined);
  }

  private async checkAllWithReport(
    overrideReport: RegistryScanReport | null | undefined
  ): Promise<CliProviderRecord[]> {
    if (this.checkAllInFlight) {
      return this.checkAllInFlight;
    }

    const run = (async () => {
      const current = this.store.listCliProviders();

      // Mark enabled providers as 'checking' immediately for non-blocking startup UI feedback
      const checkingSnapshots = current.map((p) => {
        if (!p.enabled) return p;
        const updated = this.store.upsertCliProvider(p.id, {
          status: 'checking',
          lastError: null
        });
        this.emit({ type: 'cli.status_updated', provider: updated });
        return updated;
      });

      this.emit({
        type: 'cli.check_all_state',
        checking: true,
        providers: checkingSnapshots
      });

      await inspectAllProviders(
        current,
        this.buildEffectiveHealthDeps(overrideReport),
        (inspected) => {
          const saved = this.store.upsertCliProvider(inspected.id, inspected);
          this.emit({ type: 'cli.status_updated', provider: saved });
        }
      );

      const finalProviders = this.store.listCliProviders();
      this.emit({
        type: 'cli.check_all_state',
        checking: false,
        providers: finalProviders
      });

      return finalProviders;
    })();

    this.checkAllInFlight = run;
    try {
      return await run;
    } finally {
      this.checkAllInFlight = null;
    }
  }

  async checkOne(providerId: CliProviderId): Promise<CliProviderRecord> {
    const existing = this.store.getCliProvider(providerId);
    const enabled = existing?.enabled ?? true;
    const configuredPath = existing?.configuredPath ?? null;
    const displayName = existing?.displayName ?? PROVIDER_DISPLAY_NAMES[providerId];

    if (enabled) {
      const checking = this.store.upsertCliProvider(providerId, {
        status: 'checking',
        lastError: null
      });
      this.emit({ type: 'cli.status_updated', provider: checking });
    }

    const inspected = await inspectProviderHealth(
      {
        providerId,
        displayName,
        configuredPath,
        enabled
      },
      this.buildEffectiveHealthDeps()
    );

    const saved = this.store.upsertCliProvider(providerId, inspected);
    this.emit({ type: 'cli.status_updated', provider: saved });
    return saved;
  }

  async refreshQuotas(providerId?: CliProviderId): Promise<CliProviderRecord[]> {
    const targets: CliProviderId[] = providerId
      ? [providerId]
      : this.store.listCliProviders().map((p) => p.id);

    await Promise.all(targets.map((id) => this.refreshQuotaOne(id)));
    return this.store.listCliProviders();
  }

  private refreshQuotaOne(providerId: CliProviderId): Promise<CliProviderRecord | null> {
    const existing = this.quotaInFlight.get(providerId);
    if (existing) {
      return existing;
    }

    const run = (async () => {
      const provider = this.store.getCliProvider(providerId);
      if (!provider || !provider.enabled || provider.status === 'disabled' || provider.status === 'not_found') {
        return provider;
      }

      const nowIso = (this.healthDeps.now ?? (() => new Date().toISOString()))();
      const parsedNowMs = Date.parse(nowIso);
      const nowDate = Number.isFinite(parsedNowMs) ? new Date(parsedNowMs) : new Date();
      const env = this.healthDeps.env ?? process.env;
      const home = this.healthDeps.homeDir ?? homedir();

      let quota: ProviderQuotaSnapshot | null = provider.quota;
      let quotaSummary: string | null = provider.quotaSummary;
      let shouldUpdate = false;

      if (providerId === 'agy') {
        if (provider.status === 'ready' && provider.resolvedRuntime) {
          const execRuntime = this.healthDeps.execRuntime ?? defaultExecRuntime;
          const usageRun = await execRuntime(provider.resolvedRuntime, ['usage'], {
            timeoutMs: LAYER2_TIMEOUT_MS
          });
          const usageCombined = `${usageRun.stdout}\n${usageRun.stderr}`;
          const parsed = parseAgyUsageQuota(usageCombined, nowDate);
          if (usageRun.exitCode === 0 && !parsed.isUnauthenticated) {
            quota = parsed.quota;
            quotaSummary = parsed.quotaSummary;
            shouldUpdate = true;
          } else if (parsed.isUnauthenticated) {
            quota = parsed.quota;
            quotaSummary = null;
            shouldUpdate = true;
          } else if (!provider.quota) {
            quota = parsed.quota;
            quotaSummary = null;
            shouldUpdate = true;
          }
        }
      } else if (providerId === 'codex') {
        const codexHome = env.CODEX_HOME?.trim() || join(home, '.codex');
        quota = readCodexQuotaFromSessions(codexHome, nowDate);
        quotaSummary = formatCodexQuotaSummary(quota);
        shouldUpdate = true;
      } else if (providerId === 'dsh') {
        const dshHome = env.DSH_HOME?.trim() || join(home, '.dsh');
        quota = readDshQuotaFromUsageFile(dshHome, nowDate, this.healthDeps.readTextFile);
        quotaSummary = formatDshQuotaSummary(quota);
        shouldUpdate = true;
      }

      if (!shouldUpdate) {
        return provider;
      }

      const saved = this.store.updateProviderQuota
        ? this.store.updateProviderQuota(providerId, quota, quotaSummary)
        : this.store.upsertCliProvider(providerId, { quota, quotaSummary });

      this.emit({
        type: 'cli.quota_updated',
        providerId,
        quota,
        quotaSummary
      });

      return saved;
    })();

    this.quotaInFlight.set(providerId, run);
    return run.finally(() => {
      this.quotaInFlight.delete(providerId);
    });
  }

  async setCustomPath(
    providerId: CliProviderId,
    executablePath: string | null
  ): Promise<CliProviderRecord> {
    const cleaned = executablePath?.trim() || null;
    this.store.upsertCliProvider(providerId, { configuredPath: cleaned });
    return this.checkOne(providerId);
  }

  async setEnabled(providerId: CliProviderId, enabled: boolean): Promise<CliProviderRecord> {
    if (!enabled) {
      const saved = this.store.upsertCliProvider(providerId, {
        enabled: false,
        status: 'disabled',
        authDetail: '已停用'
      });
      this.emit({ type: 'cli.status_updated', provider: saved });
      return saved;
    }

    this.store.upsertCliProvider(providerId, { enabled: true });
    return this.checkOne(providerId);
  }

  async ping(
    providerId: CliProviderId,
    options: { model?: string | null; timeoutMs?: number; signal?: AbortSignal } = {}
  ): Promise<CliPingResult> {
    let provider = this.store.getCliProvider(providerId);
    if (!provider || !provider.resolvedRuntime) {
      provider = await this.checkOne(providerId);
    }

    const chosenModel =
      options.model ??
      provider.models.find((m) => m.isDefault)?.id ??
      null;

    return pingProvider(
      providerId,
      provider.resolvedRuntime,
      {
        model: chosenModel,
        timeoutMs: options.timeoutMs,
        signal: options.signal
      },
      this.healthDeps
    );
  }

  getLoginCommand(providerId: CliProviderId): LoginCommandInfo {
    const provider = this.store.getCliProvider(providerId);
    return getLoginCommand(providerId, provider?.resolvedRuntime ?? null);
  }

  async openLoginTerminal(
    providerId: CliProviderId
  ): Promise<{ ok: boolean; command: string; error?: string }> {
    const info = this.getLoginCommand(providerId);

    if (process.platform === 'win32') {
      try {
        const comSpec = process.env.ComSpec || 'cmd.exe';
        const child = spawn(
          comSpec,
          ['/c', 'start', `AgentsChat - ${providerId.toUpperCase()} Login`, 'cmd', '/k', info.terminalCommand],
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: false
          }
        );
        child.unref();
        return { ok: true, command: info.displayCommand };
      } catch (err) {
        return {
          ok: false,
          command: info.displayCommand,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    }

    return {
      ok: false,
      command: info.displayCommand,
      error: `请在终端中手动运行: ${info.displayCommand}`
    };
  }

  async toggleAgyServer(action: 'start' | 'stop' | 'status'): Promise<{
    ok: boolean;
    status: AgyServerStatus;
    output: string;
  }> {
    let agy = this.store.getCliProvider('agy');
    if (!agy?.resolvedRuntime) {
      agy = await this.checkOne('agy');
    }

    const res = await toggleAgyServer(agy.resolvedRuntime, action, this.healthDeps);
    const updated = this.store.upsertCliProvider('agy', {
      serverStatus: res.status
    });
    this.emit({ type: 'cli.status_updated', provider: updated });
    return res;
  }
}
