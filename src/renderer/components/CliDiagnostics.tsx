import React, { useState, useMemo } from 'react';
import {
  RefreshCw,
  FolderSearch,
  FileSearch,
  RotateCcw,
  Terminal,
  Zap,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  PowerOff,
  Server,
  Copy,
  Check,
  ChevronRight,
  Cpu,
  ScanSearch,
  Database,
  FolderOpen,
  X,
  ArrowRightLeft,
  Sparkles
} from 'lucide-react';
import type {
  CliDiscoverySource,
  CliProviderId,
  CliProviderRecord,
  CliStatus,
  DiscoveredAgentSoftware,
  RegistryScanReport,
  RegistrySourceKind
} from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard, formatLatency, formatMessageDividerTime } from '../utils/format';

const EMPTY_FOLDERS: string[] = [];

const STATUS_BADGE: Record<
  CliStatus,
  { label: string; cls: string; icon: React.FC<{ className?: string }> }
> = {
  ready: {
    label: '已就绪',
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    icon: CheckCircle2
  },
  needs_auth: {
    label: '需登录/配置',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: AlertTriangle
  },
  not_found: {
    label: '未找到',
    cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
    icon: XCircle
  },
  checking: {
    label: '检测中',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    icon: Loader2
  },
  disabled: {
    label: '已停用',
    cls: 'bg-neutral-500/15 text-neutral-600 dark:text-neutral-400 border-neutral-500/30',
    icon: PowerOff
  }
};

const SOURCE_LABEL: Record<CliDiscoverySource, string> = {
  configured: '手动指定',
  path: 'PATH',
  known_dir: '自动扫描',
  registry: '注册表',
  none: '未发现'
};

const REGISTRY_ORIGIN_LABEL: Record<RegistryScanReport['origin'], string> = {
  installer: '安装自动扫描',
  first_launch: '首次启动自动扫描',
  manual: '手动扫描',
  startup: '启动扫描'
};

const REGISTRY_SOURCE_LABEL: Record<RegistrySourceKind, string> = {
  uninstall_hkcu: 'HKCU 卸载项',
  uninstall_hklm: 'HKLM 卸载项',
  uninstall_wow64: 'WOW64 卸载项',
  app_paths: 'App Paths',
  registry_env_path: '注册表 PATH'
};

function normalizePathKey(p?: string | null): string {
  if (!p) return '';
  return p.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
}

export const CliDiagnostics: React.FC = () => {
  const providers = useAppStore((s) => s.providers);
  const agents = useAppStore((s) => s.agents);
  const cliCheckingAll = useAppStore((s) => s.cliCheckingAll);
  const cliCheckingIds = useAppStore((s) => s.cliCheckingIds);
  const pingResults = useAppStore((s) => s.pingResults);
  const pingLoading = useAppStore((s) => s.pingLoading);
  const registryScanReport = useAppStore((s) => s.registryScanReport);
  const registryScanning = useAppStore((s) => s.registryScanning);
  const customAgentFolders = useAppStore((s) => s.settings.customAgentFolders ?? EMPTY_FOLDERS);

  const checkAllClis = useAppStore((s) => s.checkAllClis);
  const checkOneCli = useAppStore((s) => s.checkOneCli);
  const setCliCustomPath = useAppStore((s) => s.setCliCustomPath);
  const setCliEnabled = useAppStore((s) => s.setCliEnabled);
  const pingCli = useAppStore((s) => s.pingCli);
  const openLoginTerminal = useAppStore((s) => s.openLoginTerminal);
  const toggleAgyServer = useAppStore((s) => s.toggleAgyServer);
  const pickFiles = useAppStore((s) => s.pickFiles);
  const updateAgent = useAppStore((s) => s.updateAgent);
  const scanRegistry = useAppStore((s) => s.scanRegistry);
  const pickAndInspectFolder = useAppStore((s) => s.pickAndInspectFolder);
  const inspectFolder = useAppStore((s) => s.inspectFolder);
  const applyFolderMatch = useAppStore((s) => s.applyFolderMatch);
  const removeCustomFolder = useAppStore((s) => s.removeCustomFolder);

  const [serverBusy, setServerBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedCandidates, setExpandedCandidates] = useState<Record<string, boolean>>({});
  const [registryPanelOpen, setRegistryPanelOpen] = useState(true);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);

  const readyCount = providers.filter((p) => p.enabled && p.status === 'ready').length;
  const attentionCount = providers.filter(
    (p) => p.enabled && (p.status === 'needs_auth' || p.status === 'not_found')
  ).length;

  const registrySummary = useMemo(() => {
    const list = registryScanReport?.software ?? [];
    const direct = list.filter((s) => s.supportLevel === 'supported_cli');
    const other = list.filter((s) => s.supportLevel !== 'supported_cli');
    return { total: list.length, directCount: direct.length, otherCount: other.length };
  }, [registryScanReport]);

  const handleManualPickFile = async (provider: CliProviderRecord) => {
    const picked = await pickFiles({
      title: `手动选择 ${provider.displayName} 可执行文件`,
      filters: [
        { name: '可执行文件 / 脚本', extensions: ['exe', 'cmd', 'bat', 'js', 'mjs'] },
        { name: '所有文件', extensions: ['*'] }
      ],
      defaultPath: provider.detectedPath || undefined,
      multi: false
    });
    if (picked.length > 0) {
      await setCliCustomPath(provider.id, picked[0]);
    }
  };

  const handleCopyPath = async (id: string, targetPath: string) => {
    const ok = await copyToClipboard(targetPath);
    if (ok) {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    }
  };

  const handleToggleAgyServer = async (current: CliProviderRecord['serverStatus']) => {
    setServerBusy(true);
    await toggleAgyServer(current === 'active' ? 'stop' : 'start');
    setServerBusy(false);
  };

  const handleSelectRegistrySoftware = async (sw: DiscoveredAgentSoftware) => {
    if (!sw.matchedProviderId || !sw.executablePath) return;
    const key = `reg:${sw.id}`;
    setSwitchingKey(key);
    await applyFolderMatch(sw.matchedProviderId, sw.executablePath, sw.installDir || undefined);
    setSwitchingKey(null);
  };

  const handleSwitchCandidate = async (providerId: CliProviderId, candidatePath: string) => {
    const key = `cand:${providerId}:${candidatePath}`;
    setSwitchingKey(key);
    await setCliCustomPath(providerId, candidatePath);
    setSwitchingKey(null);
  };

  const getBuiltinAgent = (providerId: CliProviderId) =>
    agents.find((a) => a.providerId === providerId && a.isBuiltin);

  return (
    <main
      className="flex flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* Header */}
      <header
        className="flex min-h-[56px] shrink-0 flex-wrap items-center justify-between gap-2 border-b px-6 py-2"
        style={{
          backgroundColor: 'var(--wx-header-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex items-center gap-3">
          <Cpu className="h-5 w-5 shrink-0 text-[#07C160]" />
          <div>
            <h1 className="text-[15px] font-semibold text-[var(--wx-text-primary)]">
              CLI 环境与可用性诊断中心
            </h1>
          </div>
          <div className="hidden lg:flex items-center gap-1.5 ml-1">
            <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              {readyCount} 已就绪
            </span>
            {attentionCount > 0 && (
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                {attentionCount} 需处理
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={registryScanning}
            onClick={() => scanRegistry({ autoApply: true })}
            className="wx-pressable inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-55 cursor-pointer"
            style={{ borderColor: 'var(--wx-border-strong)' }}
            title="深度扫描 Windows 注册表（Uninstall / App Paths / 环境变量 PATH）查找本机 Agent 软件"
          >
            {registryScanning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#07C160]" />
            ) : (
              <ScanSearch className="h-3.5 w-3.5 text-[#07C160]" />
            )}
            <span>{registryScanning ? '扫描注册表中...' : '扫描注册表'}</span>
          </button>

          <button
            type="button"
            onClick={() => pickAndInspectFolder(null)}
            className="wx-pressable inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            style={{ borderColor: 'var(--wx-border-strong)' }}
            title="手动选择一个本地文件夹，自动查验其中是否包含可运行的 Agent CLI 或软件"
          >
            <FolderSearch className="h-3.5 w-3.5 text-[#07C160]" />
            <span>选择文件夹查验 Agent</span>
          </button>

          <button
            type="button"
            disabled={cliCheckingAll}
            onClick={() => checkAllClis()}
            className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-55 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cliCheckingAll ? 'animate-spin' : ''}`} />
            <span>{cliCheckingAll ? '全面扫描中...' : '重新扫描全部'}</span>
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-[960px] space-y-4">
          <p className="text-xs leading-relaxed text-[var(--wx-text-muted)]">
            启动自动执行 Windows 注册表多源查找 + Layer 1（二进制与版本）与 Layer 2（登录态、配额与可用模型，零
            Token 消耗）；也支持手动选择本地文件夹执行实测 `--version` 查验。
          </p>

          {/* Collapsible Windows Registry Auto-Discovery Report */}
          <section
            className="wx-card overflow-hidden rounded-lg border"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <div
              onClick={() => setRegistryPanelOpen((v) => !v)}
              className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
            >
              <div className="flex flex-wrap items-center gap-2.5">
                <ChevronRight
                  className={`h-4 w-4 text-[var(--wx-text-muted)] transition-transform duration-200 ${
                    registryPanelOpen ? 'rotate-90' : ''
                  }`}
                />
                <Database className="h-4 w-4 text-[#07C160]" />
                <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">
                  Windows 注册表自动发现报告
                </h2>

                {registryScanReport ? (
                  <>
                    <span className="rounded-full bg-[#07C160]/12 px-2 py-0.5 text-[10.5px] font-medium text-[#059669] dark:text-[#4ADE80]">
                      {REGISTRY_ORIGIN_LABEL[registryScanReport.origin] || registryScanReport.origin}
                    </span>
                    <span className="rounded bg-black/[0.05] dark:bg-white/[0.08] px-1.5 py-0.5 text-[11px] text-[var(--wx-text-secondary)]">
                      可直连 {registrySummary.directCount} · 其他软件 {registrySummary.otherCount}
                    </span>
                  </>
                ) : (
                  <span className="text-[11px] text-[var(--wx-text-muted)]">尚未扫描</span>
                )}
              </div>

              <div className="flex items-center gap-2.5 text-[11px] text-[var(--wx-text-muted)]">
                {registryScanReport && (
                  <span>
                    已扫 {registryScanReport.scannedKeysCount} 项键 ·{' '}
                    {formatLatency(registryScanReport.durationMs) || `${registryScanReport.durationMs}ms`} ·{' '}
                    {formatMessageDividerTime(registryScanReport.scannedAt)}
                  </span>
                )}
              </div>
            </div>

            <div className="wx-collapse" data-open={registryPanelOpen ? 'true' : 'false'}>
              <div className="wx-collapse-inner">
              <div
                className="space-y-3.5 border-t px-5 py-4 text-xs"
                style={{ borderColor: 'var(--wx-border)' }}
              >
                {registryScanning ? (
                  <div className="flex items-center gap-2 py-3 text-[var(--wx-text-secondary)]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#07C160]" />
                    <span>正在只读扫描 HKCU / HKLM / WOW6432Node Uninstall、App Paths 与环境变量 PATH...</span>
                  </div>
                ) : !registryScanReport ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 py-1">
                    <span className="text-[var(--wx-text-muted)]">
                      点击「扫描注册表」自动检索电脑已安装的 AGY、Codex、DSH 及 Cursor、Grok Bot 等本机 Agent 软件。
                    </span>
                    <button
                      type="button"
                      onClick={() => scanRegistry({ autoApply: true })}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
                    >
                      <ScanSearch className="h-3.5 w-3.5" />
                      <span>立即扫描注册表</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {registryScanReport.error && (
                      <div className="rounded-md border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-700 dark:text-amber-300">
                        扫描提示：{registryScanReport.error}
                      </div>
                    )}

                    {registryScanReport.software.length === 0 ? (
                      <div className="rounded-md border border-dashed px-4 py-5 text-center text-xs text-[var(--wx-text-muted)]" style={{ borderColor: 'var(--wx-border-strong)' }}>
                        注册表中未发现已知 Agent 软件，可点击上方「选择文件夹查验 Agent」手动定位安装目录。
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {registryScanReport.software.map((sw) => {
                          const isDirect = sw.supportLevel === 'supported_cli';
                          const targetProvider = sw.matchedProviderId
                            ? providers.find((p) => p.id === sw.matchedProviderId)
                            : undefined;
                          const targetActivePath = targetProvider
                            ? targetProvider.configuredPath || targetProvider.detectedPath
                            : null;
                          const isAlreadySelected =
                            Boolean(sw.executablePath) &&
                            normalizePathKey(sw.executablePath) === normalizePathKey(targetActivePath);
                          const displayPath = sw.executablePath || sw.installDir || sw.registryKey;
                          const swKey = `reg:${sw.id}`;
                          const canSelect =
                            isDirect && Boolean(sw.matchedProviderId) && Boolean(sw.executablePath) && sw.existsOnDisk;

                          return (
                            <div
                              key={sw.id}
                              className={`flex flex-wrap items-center justify-between gap-3 rounded-md border px-3.5 py-2.5 transition-colors ${
                                !sw.existsOnDisk ? 'opacity-60' : ''
                              }`}
                              style={{
                                backgroundColor: 'var(--wx-card-subtle)',
                                borderColor: 'var(--wx-border)'
                              }}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {isDirect ? (
                                    <Terminal className="h-3.5 w-3.5 shrink-0 text-[#07C160]" />
                                  ) : (
                                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                                  )}
                                  <span className="font-semibold text-[var(--wx-text-primary)]">
                                    {sw.name}
                                  </span>

                                  {sw.version && (
                                    <span className="rounded bg-black/[0.06] dark:bg-white/[0.09] px-1.5 py-[1px] font-mono text-[10.5px] text-[var(--wx-text-secondary)]">
                                      v{sw.version.replace(/^v/i, '')}
                                    </span>
                                  )}

                                  <span
                                    className={`rounded-full px-2 py-[1px] text-[10px] font-medium ${
                                      isDirect
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                    }`}
                                  >
                                    {isDirect
                                      ? `可直连 · ${sw.matchedProviderId?.toUpperCase()}`
                                      : '已发现 · 暂未内置对话适配器'}
                                  </span>

                                  <span className="rounded bg-black/[0.05] dark:bg-white/[0.07] px-1.5 py-[1px] text-[10px] text-[var(--wx-text-muted)]">
                                    {REGISTRY_SOURCE_LABEL[sw.registrySource] || sw.registrySource}
                                  </span>

                                  {sw.publisher && (
                                    <span className="text-[10.5px] text-[var(--wx-text-muted)]">
                                      {sw.publisher}
                                    </span>
                                  )}

                                  {!sw.existsOnDisk && (
                                    <span className="rounded bg-rose-500/15 px-1.5 py-[1px] text-[10px] text-rose-600 dark:text-rose-300">
                                      磁盘路径不存在
                                    </span>
                                  )}
                                </div>

                                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--wx-text-muted)]">
                                  <span className="min-w-0 truncate font-mono" title={displayPath}>
                                    {displayPath}
                                  </span>
                                  {displayPath && (
                                    <button
                                      type="button"
                                      onClick={() => handleCopyPath(swKey, displayPath)}
                                      className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                      title="复制路径"
                                    >
                                      {copiedId === swKey ? (
                                        <Check className="h-3 w-3 text-[#07C160]" />
                                      ) : (
                                        <Copy className="h-3 w-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {canSelect && (
                                isAlreadySelected ? (
                                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                                    <Check className="h-3 w-3" />
                                    <span>当前使用中</span>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={switchingKey === swKey}
                                    onClick={() => handleSelectRegistrySoftware(sw)}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#07C160]/45 bg-[#07C160]/10 px-2.5 py-1 text-[11px] font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/20 disabled:opacity-50 transition-colors cursor-pointer"
                                  >
                                    {switchingKey === swKey ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <ArrowRightLeft className="h-3 w-3" />
                                    )}
                                    <span>选用此路径</span>
                                  </button>
                                )
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}

                {/* Saved Custom Agent Folders */}
                {customAgentFolders.length > 0 && (
                  <div
                    className="border-t pt-3"
                    style={{ borderColor: 'var(--wx-border)' }}
                  >
                    <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--wx-text-muted)]">
                      <span className="font-medium text-[var(--wx-text-secondary)]">
                        已记住的自定义 Agent 文件夹 ({customAgentFolders.length})
                      </span>
                      <span>点击目录可重新查验</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {customAgentFolders.map((folder) => (
                        <div
                          key={folder}
                          className="inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                          style={{
                            backgroundColor: 'var(--wx-card-subtle)',
                            borderColor: 'var(--wx-border-strong)'
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => inspectFolder(folder, null)}
                            className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[var(--wx-text-primary)] hover:text-[#07C160] transition-colors cursor-pointer"
                            title={`点击重新查验目录: ${folder}`}
                          >
                            <FolderOpen className="h-3 w-3 shrink-0 text-[#07C160]" />
                            <span className="max-w-[340px] truncate">{folder}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => removeCustomFolder(folder)}
                            className="ml-0.5 rounded p-0.5 text-[var(--wx-text-muted)] hover:bg-rose-500/10 hover:text-rose-500 transition-colors cursor-pointer"
                            title="从自定义目录列表移除"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              </div>
            </div>
          </section>

          {/* 3 Core CLI Provider Cards */}
          {providers.map((provider) => {
            const checking =
              cliCheckingAll || Boolean(cliCheckingIds[provider.id]) || provider.status === 'checking';
            const badge =
              STATUS_BADGE[checking ? 'checking' : provider.status] || STATUS_BADGE.checking;
            const BadgeIcon = badge.icon;
            const ping = pingResults[provider.id];
            const isPinging = Boolean(pingLoading[provider.id]);
            const builtinAgent = getBuiltinAgent(provider.id);
            const activePath = provider.configuredPath || provider.detectedPath;
            const activePathNorm = normalizePathKey(activePath);
            const showCandidates = Boolean(expandedCandidates[provider.id]);

            return (
              <section
                key={provider.id}
                className="wx-card wx-card-interactive overflow-hidden rounded-lg border"
                style={{
                  backgroundColor: 'var(--wx-card-bg)',
                  borderColor: 'var(--wx-border)'
                }}
              >
                {/* Card Top Header */}
                <div
                  className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
                  style={{ borderColor: 'var(--wx-border)' }}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-lg font-mono text-sm font-bold text-white shadow-sm"
                      style={{
                        backgroundColor:
                          builtinAgent?.color ||
                          (provider.id === 'codex'
                            ? '#10A37F'
                            : provider.id === 'agy'
                              ? '#2563EB'
                              : '#7C3AED')
                      }}
                    >
                      {provider.id.toUpperCase().slice(0, 3)}
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">
                          {provider.displayName}
                        </h2>

                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                        >
                          <BadgeIcon className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
                          <span>{badge.label}</span>
                        </span>

                        {provider.version && (
                          <span className="rounded bg-black/[0.06] dark:bg-white/[0.08] px-1.5 py-0.5 font-mono text-[11px] text-[var(--wx-text-secondary)]">
                            v{provider.version.replace(/^v/i, '')}
                          </span>
                        )}

                        <span className="rounded bg-black/[0.05] dark:bg-white/[0.07] px-1.5 py-0.5 text-[10.5px] text-[var(--wx-text-muted)]">
                          来源: {SOURCE_LABEL[provider.discoverySource] || provider.discoverySource}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--wx-text-muted)]">
                        <span className="max-w-[520px] truncate font-mono">
                          {activePath || '未检测到可执行路径'}
                        </span>
                        {activePath && (
                          <button
                            type="button"
                            onClick={() => handleCopyPath(provider.id, activePath)}
                            className="rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                            title="复制路径"
                          >
                            {copiedId === provider.id ? (
                              <Check className="h-3 w-3 text-[#07C160]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Enable / Disable Toggle */}
                  <div className="flex items-center gap-2.5">
                    <span className="text-[11.5px] text-[var(--wx-text-muted)]">
                      {provider.enabled ? '已启用' : '已停用'}
                    </span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={provider.enabled}
                      onClick={() => setCliEnabled(provider.id, !provider.enabled)}
                      className={`relative h-5 w-9 rounded-full transition-colors cursor-pointer ${
                        provider.enabled ? 'bg-[#07C160]' : 'bg-black/20 dark:bg-white/20'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                          provider.enabled ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Card Details Body */}
                <div className="space-y-3.5 px-5 py-4 text-xs">
                  {/* Auth & Quota + AGY Server Info */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div
                      className="rounded-md border p-3"
                      style={{
                        backgroundColor: 'var(--wx-card-subtle)',
                        borderColor: 'var(--wx-border)'
                      }}
                    >
                      <div className="text-[11px] font-medium text-[var(--wx-text-muted)]">
                        鉴权与配额状态
                      </div>
                      <div className="mt-1 text-xs font-medium text-[var(--wx-text-primary)]">
                        {provider.authDetail ||
                          (provider.authStatus === 'authenticated'
                            ? '已登录认证'
                            : provider.authStatus === 'unauthenticated'
                              ? '未登录或缺少凭证'
                              : '未知')}
                      </div>
                      {provider.quotaSummary && (
                        <div className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                          {provider.quotaSummary}
                        </div>
                      )}
                      {provider.lastError && (
                        <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 font-mono text-[11px] text-rose-600 dark:text-rose-300">
                          {provider.lastError}
                        </div>
                      )}
                    </div>

                    {/* Right detail box: Models selector + AGY Server toggle */}
                    <div
                      className="rounded-md border p-3 space-y-2.5"
                      style={{
                        backgroundColor: 'var(--wx-card-subtle)',
                        borderColor: 'var(--wx-border)'
                      }}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[var(--wx-text-muted)]">
                          可用模型 ({provider.models.length})
                        </span>
                        {builtinAgent && provider.models.length > 0 && (
                          <span className="text-[10.5px] text-[var(--wx-text-muted)]">
                            内置 {builtinAgent.name} 默认模型
                          </span>
                        )}
                      </div>

                      {provider.models.length > 0 ? (
                        <select
                          value={builtinAgent?.model || ''}
                          onChange={(e) => {
                            if (builtinAgent) {
                              updateAgent(builtinAgent.id, { model: e.target.value || null });
                            }
                          }}
                          className="w-full rounded-md border bg-[var(--wx-card-bg)] px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                          style={{ borderColor: 'var(--wx-border-strong)' }}
                        >
                          <option value="">CLI 默认模型</option>
                          {provider.models.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.label} ({m.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="text-[11.5px] text-[var(--wx-text-muted)]">
                          使用 CLI 默认模型配置（可在 Agent 通讯录手动指定模型名）
                        </div>
                      )}

                      {/* AGY Local Server Toggle */}
                      {provider.id === 'agy' && (
                        <div
                          className="flex items-center justify-between border-t pt-2.5"
                          style={{ borderColor: 'var(--wx-border)' }}
                        >
                          <div className="flex items-center gap-1.5">
                            <Server className="h-3.5 w-3.5 text-sky-500" />
                            <span className="text-[11.5px] font-medium text-[var(--wx-text-primary)]">
                              agy 常驻服务
                            </span>
                            <span
                              className={`rounded px-1.5 py-[1px] text-[10px] font-medium ${
                                provider.serverStatus === 'active'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-black/10 dark:bg-white/10 text-[var(--wx-text-muted)]'
                              }`}
                            >
                              {provider.serverStatus === 'active'
                                ? '运行中 (低延迟)'
                                : provider.serverStatus === 'inactive'
                                  ? '未启动'
                                  : '未知'}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={serverBusy || provider.status === 'not_found'}
                            onClick={() => handleToggleAgyServer(provider.serverStatus)}
                            className="rounded border px-2 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 cursor-pointer"
                            style={{ borderColor: 'var(--wx-border-strong)' }}
                          >
                            {serverBusy
                              ? '处理中...'
                              : provider.serverStatus === 'active'
                                ? '停止服务'
                                : '启动加速'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Candidates Collapsible List with 1-click Switch */}
                  {provider.candidates && provider.candidates.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCandidates((prev) => ({
                            ...prev,
                            [provider.id]: !prev[provider.id]
                          }))
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--wx-text-muted)] hover:text-[var(--wx-text-primary)] transition-colors cursor-pointer"
                      >
                        <ChevronRight
                          className={`h-3.5 w-3.5 transition-transform duration-200 ${
                            showCandidates ? 'rotate-90' : ''
                          }`}
                        />
                        <span>已探测候选路径 ({provider.candidates.length})</span>
                      </button>

                      <div className="wx-collapse" data-open={showCandidates ? 'true' : 'false'}>
                        <div className="wx-collapse-inner">
                        <div
                          className="mt-1.5 space-y-1.5 rounded-md border p-2.5 text-[11px]"
                          style={{ borderColor: 'var(--wx-border)' }}
                        >
                          {provider.candidates.map((c, idx) => {
                            const isCurrent = normalizePathKey(c.path) === activePathNorm;
                            const candKey = `cand:${provider.id}:${c.path}`;
                            return (
                              <div
                                key={`${c.path}-${idx}`}
                                className="flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-mono text-[var(--wx-text-secondary)]" title={c.path}>
                                    {c.path}
                                  </div>
                                  {c.notes && (
                                    <div className="truncate text-[10px] text-[var(--wx-text-muted)]">
                                      {c.notes}
                                    </div>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-1.5">
                                  <span className="rounded bg-black/5 dark:bg-white/10 px-1.5 py-[1px] text-[10px] text-[var(--wx-text-muted)]">
                                    {SOURCE_LABEL[c.source]}
                                  </span>

                                  {isCurrent ? (
                                    <span className="rounded bg-emerald-500/15 px-1.5 py-[1px] text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                      当前
                                    </span>
                                  ) : c.exists ? (
                                    <button
                                      type="button"
                                      disabled={switchingKey === candKey || checking}
                                      onClick={() => handleSwitchCandidate(provider.id, c.path)}
                                      className="inline-flex items-center gap-1 rounded border border-[#07C160]/45 bg-[#07C160]/10 px-2 py-[1px] text-[10.5px] font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/20 disabled:opacity-50 transition-colors cursor-pointer"
                                    >
                                      {switchingKey === candKey ? '切换中...' : '切换'}
                                    </button>
                                  ) : (
                                    <span className="text-[10px] text-rose-500">不存在</span>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Live Ping Result Readout */}
                  {ping && (
                    <div
                      className={`rounded-md border px-3 py-2 text-xs ${
                        ping.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                        <span>
                          {ping.ok ? '✓ Live Ping 连通测试通过' : '✕ Live Ping 测试失败'}
                        </span>
                        <span className="font-mono text-[11px]">
                          {ping.ttftMs != null ? `首字 ${formatLatency(ping.ttftMs)} · ` : ''}
                          总耗时 {formatLatency(ping.totalMs)}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[11px] opacity-90">
                        {ping.ok ? `回复: ${ping.replyText || 'OK'}` : ping.error || '无详细错误'}
                      </p>
                    </div>
                  )}

                  {/* Action Buttons Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={checking}
                        onClick={() => checkOneCli(provider.id)}
                        className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 cursor-pointer"
                        style={{ borderColor: 'var(--wx-border-strong)' }}
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                        <span>重新检测</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          pickAndInspectFolder(provider.id, activePath || undefined)
                        }
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#07C160]/45 bg-[#07C160]/8 px-2.5 py-1.5 text-xs font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/15 transition-colors cursor-pointer"
                        title={`选择 ${provider.displayName} 所在文件夹并自动查验版本与可用性`}
                      >
                        <FolderSearch className="h-3.5 w-3.5" />
                        <span>选择所在文件夹</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleManualPickFile(provider)}
                        className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                        style={{ borderColor: 'var(--wx-border-strong)' }}
                        title="直接指定单个可执行文件 (.exe / .cmd / .js)"
                      >
                        <FileSearch className="h-3.5 w-3.5" />
                        <span>选择可执行文件</span>
                      </button>

                      {provider.configuredPath && (
                        <button
                          type="button"
                          onClick={() => setCliCustomPath(provider.id, null)}
                          className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                          style={{ borderColor: 'var(--wx-border-strong)' }}
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>恢复自动查找</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openLoginTerminal(provider.id)}
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors cursor-pointer ${
                          provider.status === 'needs_auth'
                            ? 'border-amber-500 bg-amber-500 text-white hover:bg-amber-600'
                            : 'hover:bg-black/5 dark:hover:bg-white/10'
                        }`}
                        style={
                          provider.status === 'needs_auth'
                            ? undefined
                            : { borderColor: 'var(--wx-border-strong)' }
                        }
                      >
                        <Terminal className="h-3.5 w-3.5" />
                        <span>打开终端登录</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isPinging || !provider.enabled || provider.status === 'not_found'}
                      onClick={() => pingCli(provider.id)}
                      className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-45 cursor-pointer"
                    >
                      {isPinging ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Zap className="h-3.5 w-3.5" />
                      )}
                      <span>{isPinging ? '测试对话中...' : '发送测试消息 (Live Ping)'}</span>
                    </button>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </main>
  );
};
