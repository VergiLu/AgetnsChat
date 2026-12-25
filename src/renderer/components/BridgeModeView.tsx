import React, { useMemo, useState, useEffect } from 'react';
import {
  Link2,
  Columns2,
  Activity,
  Maximize2,
  ShieldCheck,
  ShieldAlert,
  OctagonX,
  Check,
  X,
  Copy,
  Send,
  Trash2,
  ChevronRight,
  Cog,
  Wrench,
  Zap,
  Loader2,
  FolderOpen,
  Paperclip,
  RefreshCw,
  BarChart3,
  MessageSquare,
  PlugZap,
  Sparkles,
  FileText
} from 'lucide-react';
import type {
  BridgeLayoutMode,
  BridgeRelayRecord,
  CliProviderId,
  CliProviderRecord,
  MessageAttachment,
  ResolvedFileTarget
} from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { MarkdownContent } from './MarkdownContent';
import { FileTraceChip } from './FileTraceChip';
import {
  copyToClipboard,
  formatCountdown,
  formatLatency,
  formatListTime,
  getFolderBasename
} from '../utils/format';

const BRIDGE_TARGETS: CliProviderId[] = ['codex', 'agy'];
const EMPTY_TARGETS: CliProviderId[] = [];
const EMPTY_WRITE_TARGETS: CliProviderId[] = [];

const TARGET_LABEL: Record<CliProviderId, string> = {
  codex: 'Codex',
  agy: 'AGY',
  dsh: 'DSH'
};

const TARGET_COLOR: Record<CliProviderId, string> = {
  codex: '#10A37F',
  agy: '#2563EB',
  dsh: '#7C3AED'
};

function getMiniQuotaText(provider?: CliProviderRecord): string {
  const buckets = provider?.quota?.buckets ?? [];
  if (buckets.length === 0) {
    return provider?.quotaSummary?.split('\n')[0]?.slice(0, 24) || '待采样';
  }
  const first = buckets[0];
  if (first.kind === 'balance' && typeof first.balanceAmount === 'number') {
    return `¥${first.balanceAmount.toFixed(2)}`;
  }
  if (typeof first.remainingPercent === 'number') {
    const pct = first.resetPassed && provider?.id === 'codex' ? 100 : Math.round(first.remainingPercent);
    return `${first.label.slice(0, 8)} ${pct}%`;
  }
  return '已连接';
}

function buildResolvedTarget(rawPath: string): ResolvedFileTarget {
  const normalized = rawPath.trim();
  const lastDot = normalized.lastIndexOf('.');
  const lastSlash = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  const ext = lastDot > lastSlash ? normalized.slice(lastDot + 1).toLowerCase() : null;
  return {
    rawText: normalized,
    resolvedPath: normalized,
    exists: true,
    isDirectory: !ext,
    ext
  };
}

export const BridgeModeHeader: React.FC = () => {
  const bridgeLayout = useAppStore((s) => s.settings.bridgeLayout);
  const bridgeRequireApproval = useAppStore((s) => s.settings.bridgeRequireApproval);
  const bridgeGlobalDshRegistered = useAppStore((s) => s.settings.bridgeGlobalDshRegistered);
  const bridgeInfo = useAppStore((s) => s.bridgeInfo);
  const bridgeRelays = useAppStore((s) => s.bridgeRelays);
  const setBridgeLayout = useAppStore((s) => s.setBridgeLayout);
  const setAppMode = useAppStore((s) => s.setAppMode);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const bridgeStopAll = useAppStore((s) => s.bridgeStopAll);
  const bridgeSetGlobalDshRegistered = useAppStore((s) => s.bridgeSetGlobalDshRegistered);

  const [togglingGlobal, setTogglingGlobal] = useState(false);

  const activeCount = useMemo(
    () =>
      Math.max(
        bridgeInfo?.activeCount ?? 0,
        bridgeRelays.filter((r) => r.status === 'running').length
      ),
    [bridgeInfo?.activeCount, bridgeRelays]
  );

  const pendingCount = useMemo(
    () =>
      Math.max(
        bridgeInfo?.pendingApprovalCount ?? 0,
        bridgeRelays.filter((r) => r.status === 'pending_approval').length
      ),
    [bridgeInfo?.pendingApprovalCount, bridgeRelays]
  );

  const isGlobalRegistered = Boolean(
    bridgeInfo?.globalDshRegistered ?? bridgeGlobalDshRegistered
  );

  const handleToggleGlobal = async () => {
    setTogglingGlobal(true);
    await bridgeSetGlobalDshRegistered(!isGlobalRegistered);
    setTogglingGlobal(false);
  };

  const layouts: Array<{ id: BridgeLayoutMode; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'split', label: '分屏协同', icon: Columns2 },
    { id: 'monitor_only', label: '纯桥接监视器', icon: Activity },
    { id: 'harness_full', label: '全屏 Harness', icon: Maximize2 }
  ];

  return (
    <header
      className="flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 backdrop-blur-md select-none"
      style={{
        backgroundColor: 'var(--wx-header-bg)',
        borderColor: 'var(--wx-border)'
      }}
    >
      {/* Left: Bridge Mode Title & Status */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="inline-flex items-center gap-1.5 rounded-full border border-[#07C160]/35 bg-[#07C160]/12 px-2.5 py-1 text-xs font-semibold text-[#059669] dark:text-[#4ADE80]">
          <Link2 className="h-3.5 w-3.5" />
          <span>桥接模式</span>
          <span className="hidden md:inline font-normal opacity-80">· 主控 Harness 辅助传话</span>
        </div>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${
            activeCount > 0
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : pendingCount > 0
                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : bridgeInfo?.running
                  ? 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--wx-text-secondary)]'
                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
          }`}
          title={bridgeInfo?.url ? `本地桥接服务: ${bridgeInfo.url}` : '本地桥接服务状态'}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              activeCount > 0
                ? 'bg-[#07C160] animate-ping'
                : pendingCount > 0
                  ? 'bg-amber-400 animate-pulse'
                  : bridgeInfo?.running
                    ? 'bg-[#07C160]'
                    : 'bg-rose-500'
            }`}
          />
          <span>
            {activeCount > 0
              ? `${activeCount} 条传话运行中`
              : pendingCount > 0
                ? `${pendingCount} 条待审批`
                : bridgeInfo?.running
                  ? `MCP 就绪${bridgeInfo.port ? ` :${bridgeInfo.port}` : ''}`
                  : '桥接服务未运行'}
          </span>
        </span>
      </div>

      {/* Center: Layout Switcher */}
      <div
        className="flex items-center rounded-md p-0.5"
        style={{ backgroundColor: 'var(--wx-search-bg)' }}
      >
        {layouts.map((item) => {
          const Icon = item.icon;
          const active = bridgeLayout === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => void setBridgeLayout(item.id)}
              className={`wx-pressable inline-flex items-center gap-1 rounded-[4px] px-2.5 py-1 text-[11.5px] font-medium cursor-pointer ${
                active
                  ? 'bg-[var(--wx-card-bg)] text-[#07C160] shadow-sm'
                  : 'text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Right: External Harness MCP Registration + Approval Gate + Stop All + Back to Group */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          disabled={togglingGlobal}
          onClick={() => void handleToggleGlobal()}
          title={
            isGlobalRegistered
              ? '已将 agentschat_bridge MCP 注册到全局 ~/.dsh/cordis.patch.yml（点击安全移除）'
              : '一键注册 agentschat_bridge MCP 到全局 ~/.dsh/cordis.patch.yml（自动创建 .bak 备份），供外部独立 DeepSeek Harness 桌面端直接调用 Codex/AGY'
          }
          className={`wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium disabled:opacity-50 cursor-pointer ${
            isGlobalRegistered
              ? 'border-[#07C160]/40 bg-[#07C160]/12 text-[#059669] dark:text-[#4ADE80]'
              : 'border-[var(--wx-border-strong)] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          {togglingGlobal ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <PlugZap className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">
            {isGlobalRegistered ? '已接入独立 Harness' : '接入外部 Harness'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void updateSettings({ bridgeRequireApproval: !bridgeRequireApproval })}
          title={
            bridgeRequireApproval
              ? '审批闸门已开启：所有 Harness 桥接调用需人工放行'
              : '审批闸门关闭：只读桥接调用自动放行，写入调用仍需审批'
          }
          className={`wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
            bridgeRequireApproval
              ? 'border-amber-500/45 bg-amber-500/15 text-amber-700 dark:text-amber-300'
              : 'border-[var(--wx-border-strong)] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          {bridgeRequireApproval ? (
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 text-[#07C160]" />
          )}
          <span className="hidden md:inline">
            {bridgeRequireApproval ? '严格审批' : '自动放行只读'}
          </span>
        </button>

        {activeCount > 0 && (
          <button
            type="button"
            onClick={() => void bridgeStopAll()}
            className="wx-pressable inline-flex items-center gap-1 rounded-md bg-[#FA5151] px-2.5 py-1 text-xs font-semibold text-white shadow-sm hover:bg-[#E04343] cursor-pointer"
          >
            <OctagonX className="h-3.5 w-3.5 animate-pulse" />
            <span>中断全部</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => void setAppMode('group')}
          title="切回微信群聊模式"
          className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          style={{ borderColor: 'var(--wx-border-strong)' }}
        >
          <MessageSquare className="h-3.5 w-3.5 text-[#07C160]" />
          <span className="hidden xl:inline">群聊模式</span>
        </button>
      </div>
    </header>
  );
};

interface BridgeModeViewProps {
  layout: BridgeLayoutMode;
}

export const BridgeModeView: React.FC<BridgeModeViewProps> = ({ layout }) => {
  const providers = useAppStore((s) => s.providers);
  const bridgeInfo = useAppStore((s) => s.bridgeInfo);
  const bridgeRelays = useAppStore((s) => s.bridgeRelays);
  const bridgeAsking = useAppStore((s) => s.bridgeAsking);
  const quotaRefreshing = useAppStore((s) => s.quotaRefreshing);
  const bridgeEnabledTargets = useAppStore(
    (s) => s.settings.bridgeEnabledTargets ?? EMPTY_TARGETS
  );
  const bridgeAllowWriteTargets = useAppStore(
    (s) => s.settings.bridgeAllowWriteTargets ?? EMPTY_WRITE_TARGETS
  );
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const groups = useAppStore((s) => s.groups);

  const updateSettings = useAppStore((s) => s.updateSettings);
  const bridgeAsk = useAppStore((s) => s.bridgeAsk);
  const bridgeApprove = useAppStore((s) => s.bridgeApprove);
  const bridgeReject = useAppStore((s) => s.bridgeReject);
  const bridgeAbort = useAppStore((s) => s.bridgeAbort);
  const bridgeClearRelays = useAppStore((s) => s.bridgeClearRelays);
  const refreshQuotas = useAppStore((s) => s.refreshQuotas);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const pickDirectory = useAppStore((s) => s.pickDirectory);
  const pickFiles = useAppStore((s) => s.pickFiles);
  const pushToast = useAppStore((s) => s.pushToast);

  const [quickTarget, setQuickTarget] = useState<CliProviderId>('codex');
  const [quickPrompt, setQuickPrompt] = useState('');
  const [quickWorkspace, setQuickWorkspace] = useState<string>('');
  const [quickFiles, setQuickFiles] = useState<MessageAttachment[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [quotaStripOpen, setQuotaStripOpen] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Seed default workspace from active group if empty
  useEffect(() => {
    if (quickWorkspace) return;
    const activeGroup = groups.find((g) => g.id === activeGroupId);
    if (activeGroup?.workspacePath) {
      setQuickWorkspace(activeGroup.workspacePath);
    }
  }, [activeGroupId, groups, quickWorkspace]);

  useEffect(() => {
    if (!quotaStripOpen) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [quotaStripOpen]);

  const providerMap = useMemo(() => {
    const map = new Map<CliProviderId, CliProviderRecord>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const pendingRelays = useMemo(
    () => bridgeRelays.filter((r) => r.status === 'pending_approval'),
    [bridgeRelays]
  );

  const runningRelays = useMemo(
    () => bridgeRelays.filter((r) => r.status === 'running'),
    [bridgeRelays]
  );

  const feedRelays = useMemo(
    () => bridgeRelays.filter((r) => r.status !== 'pending_approval'),
    [bridgeRelays]
  );

  const toggleTargetEnabled = async (target: CliProviderId) => {
    const enabled = bridgeEnabledTargets.includes(target);
    const next = enabled
      ? bridgeEnabledTargets.filter((t) => t !== target)
      : [...bridgeEnabledTargets, target];
    await updateSettings({ bridgeEnabledTargets: next });
  };

  const toggleTargetWrite = async (target: CliProviderId) => {
    const allowed = bridgeAllowWriteTargets.includes(target);
    if (!allowed) {
      const ok = window.confirm(
        `确定允许主控 Harness 通过桥接向 ${TARGET_LABEL[target]} 授予工作区写入权限吗？（默认推荐保持只读）`
      );
      if (!ok) return;
    }
    const next = allowed
      ? bridgeAllowWriteTargets.filter((t) => t !== target)
      : [...bridgeAllowWriteTargets, target];
    await updateSettings({ bridgeAllowWriteTargets: next });
  };

  const handleQuickSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = quickPrompt.trim();
    if (!text || bridgeAsking) return;
    setQuickPrompt('');
    const filesToSend = quickFiles.map((f) => f.path);
    setQuickFiles([]);
    await bridgeAsk({
      targetProvider: quickTarget,
      prompt: text,
      sessionKey: 'manual-bridge',
      workspacePath: quickWorkspace || null,
      files: filesToSend.length > 0 ? filesToSend : undefined,
      fromAgent: 'manual',
      skipApproval: true
    });
  };

  const handleAttachQuickFiles = async () => {
    const paths = await pickFiles({ title: '选择要附带给下游 CLI 的文件', multi: true });
    if (paths.length === 0) return;
    const inspected = window.agentChat?.files?.inspectPaths
      ? await window.agentChat.files.inspectPaths(paths).catch(() => [])
      : paths.map<MessageAttachment>((p) => ({
          name: getFolderBasename(p),
          path: p,
          kind: 'file'
        }));
    setQuickFiles((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      return [...prev, ...inspected.filter((a) => !seen.has(a.path))];
    });
  };

  const handleQuickDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const droppedFiles = Array.from(e.dataTransfer.files || []);
    if (droppedFiles.length === 0) return;
    const rawPaths = droppedFiles
      .map((f) => window.agentChat?.files?.getPathForFile?.(f) || '')
      .filter(Boolean);
    if (rawPaths.length === 0) return;
    const inspected = window.agentChat?.files?.inspectPaths
      ? await window.agentChat.files.inspectPaths(rawPaths).catch(() => [])
      : rawPaths.map<MessageAttachment>((p) => ({
          name: getFolderBasename(p),
          path: p,
          kind: 'file',
          source: 'drop'
        }));
    setQuickFiles((prev) => {
      const seen = new Set(prev.map((a) => a.path));
      return [...prev, ...inspected.filter((a) => !seen.has(a.path))];
    });
  };

  const handleCopyCliCmd = async () => {
    const script = bridgeInfo?.cliScriptPath || 'resources/bin/agentschat-bridge-cli.mjs';
    const cmd = `node "${script}" ask codex "请审查当前变更风险"`;
    const ok = await copyToClipboard(cmd);
    if (ok) pushToast('success', '已复制桥接 CLI 命令');
  };

  const isSplit = layout === 'split';
  const activeTargetLabel = runningRelays
    .map((r) => TARGET_LABEL[r.targetProvider] || r.targetProvider)
    .join(' / ');

  return (
    <section
      className={`wx-view-enter flex min-h-0 flex-col overflow-hidden ${
        isSplit ? 'w-[460px] xl:w-[530px] shrink-0' : 'min-w-0 flex-1'
      }`}
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* 1. Live Route Pulse Bar */}
      <div
        className="shrink-0 border-b px-4 py-3"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5 font-medium text-[var(--wx-text-secondary)]">
            <Sparkles className="h-3.5 w-3.5 text-[#2563EB]" />
            <span>主控 Harness</span>
          </div>

          <div className="relative flex flex-1 items-center px-2">
            <div className="relative h-[2px] w-full overflow-hidden rounded-full bg-[var(--wx-border-strong)]">
              {runningRelays.length > 0 && (
                <div className="wx-bridge-beam absolute inset-y-0 w-1/2 rounded-full bg-[#07C160]" />
              )}
            </div>
            <Zap
              className={`mx-1.5 h-3.5 w-3.5 shrink-0 ${
                runningRelays.length > 0 ? 'text-[#07C160] animate-pulse' : 'text-[var(--wx-text-muted)]'
              }`}
            />
            <div className="relative h-[2px] w-full overflow-hidden rounded-full bg-[var(--wx-border-strong)]">
              {runningRelays.length > 0 && (
                <div className="wx-bridge-beam absolute inset-y-0 w-1/2 rounded-full bg-[#07C160]" />
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                runningRelays.length > 0
                  ? 'wx-bridge-pulse bg-[#07C160]/15 text-[#059669] dark:text-[#4ADE80]'
                  : 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--wx-text-secondary)]'
              }`}
            >
              {runningRelays.length > 0 ? activeTargetLabel : 'Codex / AGY 待命'}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyCliCmd()}
              title="复制命令行桥接调用示例"
              className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <Copy className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* 2. Downstream CLI Control Strip */}
        <div className="mt-2.5 grid grid-cols-2 gap-2">
          {BRIDGE_TARGETS.map((targetId) => {
            const provider = providerMap.get(targetId);
            const enabledForBridge = bridgeEnabledTargets.includes(targetId);
            const allowWrite = bridgeAllowWriteTargets.includes(targetId);
            const ready = provider?.enabled && provider.status === 'ready';

            return (
              <div
                key={targetId}
                className="flex flex-col gap-1.5 rounded-md border px-2.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--wx-card-subtle)',
                  borderColor: enabledForBridge ? 'rgba(7,193,96,0.32)' : 'var(--wx-border)'
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor: ready ? '#07C160' : '#F59E0B'
                      }}
                    />
                    <span className="truncate font-semibold text-[var(--wx-text-primary)]">
                      {TARGET_LABEL[targetId]}
                    </span>
                    <span className="truncate font-mono text-[10px] text-[var(--wx-text-muted)]">
                      {getMiniQuotaText(provider)}
                    </span>
                  </div>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabledForBridge}
                    onClick={() => void toggleTargetEnabled(targetId)}
                    title={enabledForBridge ? '点击暂停桥接转发给该 CLI' : '点击允许桥接转发给该 CLI'}
                    className={`relative h-4 w-7 shrink-0 rounded-full transition-colors cursor-pointer ${
                      enabledForBridge ? 'bg-[#07C160]' : 'bg-black/20 dark:bg-white/20'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${
                        enabledForBridge ? 'translate-x-3' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between gap-1 text-[10.5px]">
                  <span className="text-[var(--wx-text-muted)]">
                    {ready ? '在线可用' : provider?.status || '未就绪'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void toggleTargetWrite(targetId)}
                    className={`rounded px-1.5 py-[1px] font-medium transition-colors cursor-pointer ${
                      allowWrite
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--wx-text-secondary)] hover:bg-black/10'
                    }`}
                  >
                    {allowWrite ? '可写工作区' : '仅只读'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Pending Approvals + Live Relay Feed */}
      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        {/* Pending Approval Cards */}
        {pendingRelays.map((relay) => (
          <div
            key={relay.id}
            className="wx-msg-enter-system rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-xs shadow-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-500" />
                <span>
                  待审批：Harness 请求调用 {TARGET_LABEL[relay.targetProvider]}
                </span>
              </div>
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-200">
                {relay.sandboxMode === 'read-only' ? '只读' : '写入请求'}
              </span>
            </div>

            <p className="mt-2 whitespace-pre-wrap rounded bg-black/[0.04] dark:bg-white/[0.06] p-2 text-[12px] text-[var(--wx-text-primary)]">
              {relay.prompt}
            </p>

            {relay.referencedFiles.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {relay.referencedFiles.map((fp) => (
                  <FileTraceChip
                    key={fp}
                    target={buildResolvedTarget(fp)}
                    compact
                    onPreview={(path, line, endLine) => openFilePreview({ path, line, endLine })}
                  />
                ))}
              </div>
            )}

            <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => void bridgeReject(relay.id, '用户拒绝放行')}
                className="wx-pressable inline-flex items-center gap-1 rounded border border-rose-500/40 px-2.5 py-1 text-[11px] font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
              >
                <X className="h-3 w-3" />
                <span>拒绝</span>
              </button>
              <button
                type="button"
                onClick={() => void bridgeApprove(relay.id, { alwaysAllowTarget: true })}
                className="wx-pressable inline-flex items-center gap-1 rounded border border-[#07C160]/45 px-2.5 py-1 text-[11px] font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/10 cursor-pointer"
              >
                <span>始终放行</span>
              </button>
              <button
                type="button"
                onClick={() => void bridgeApprove(relay.id)}
                className="wx-pressable inline-flex items-center gap-1 rounded bg-[#07C160] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#06AD56] cursor-pointer"
              >
                <Check className="h-3 w-3" />
                <span>放行本次</span>
              </button>
            </div>
          </div>
        ))}

        {/* Feed Header */}
        <div className="flex items-center justify-between px-0.5 text-[11px] text-[var(--wx-text-muted)]">
          <span className="font-medium text-[var(--wx-text-secondary)]">
            实时传话流 ({feedRelays.length})
          </span>
          {feedRelays.length > 0 && (
            <button
              type="button"
              onClick={() => void bridgeClearRelays()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 hover:text-rose-500 transition-colors cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>清空记录</span>
            </button>
          )}
        </div>

        {feedRelays.length === 0 ? (
          <div
            className="flex flex-col items-center justify-center rounded-lg border border-dashed px-5 py-10 text-center"
            style={{
              backgroundColor: 'var(--wx-card-subtle)',
              borderColor: 'var(--wx-border-strong)'
            }}
          >
            <Link2 className="h-7 w-7 text-[#07C160] opacity-75" />
            <p className="mt-2.5 text-xs font-medium text-[var(--wx-text-primary)]">
              桥接通道已就绪，等待主控 Harness 发起传话
            </p>
            <p className="mt-1 max-w-sm text-[11px] leading-relaxed text-[var(--wx-text-muted)]">
              左侧 DeepSeek Harness 已自动挂载 <code className="font-mono">agentschat_bridge</code>{' '}
              MCP 工具，可在对话中随时咨询 Codex / AGY；你也可以在下方手动发一条测试传话。
            </p>
          </div>
        ) : (
          feedRelays.map((relay) => (
            <BridgeRelayCard
              key={relay.id}
              relay={relay}
              onAbort={() => void bridgeAbort(relay.id)}
              onPreviewFile={(path, line, endLine) => openFilePreview({ path, line, endLine })}
            />
          ))
        )}
      </div>

      {/* 4. Collapsible Compact Quota Strip */}
      <div
        className="shrink-0 border-t"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex items-center justify-between px-3.5 py-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => setQuotaStripOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 font-medium text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)] cursor-pointer"
          >
            <ChevronRight
              className={`h-3.5 w-3.5 transition-transform duration-200 ${
                quotaStripOpen ? 'rotate-90' : ''
              }`}
            />
            <BarChart3 className="h-3.5 w-3.5 text-[#07C160]" />
            <span>三端剩余额度</span>
          </button>
          <button
            type="button"
            disabled={quotaRefreshing}
            onClick={() => void refreshQuotas()}
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 cursor-pointer"
            title="刷新额度"
          >
            <RefreshCw className={`h-3 w-3 ${quotaRefreshing ? 'animate-spin text-[#07C160]' : ''}`} />
          </button>
        </div>

        <div className="wx-collapse" data-open={quotaStripOpen ? 'true' : 'false'}>
          <div className="wx-collapse-inner">
            <div className="grid grid-cols-3 gap-1.5 px-3.5 pb-2.5 text-[10.5px]">
              {(['agy', 'codex', 'dsh'] as CliProviderId[]).map((pid) => {
                const prov = providerMap.get(pid);
                const first = prov?.quota?.buckets?.[0];
                const countdown = first?.resetsAt ? formatCountdown(first.resetsAt, nowMs) : null;
                return (
                  <div
                    key={pid}
                    className="rounded border px-2 py-1"
                    style={{
                      backgroundColor: 'var(--wx-card-subtle)',
                      borderColor: 'var(--wx-border)'
                    }}
                  >
                    <div className="flex items-center justify-between font-medium">
                      <span style={{ color: TARGET_COLOR[pid] }}>{TARGET_LABEL[pid]}</span>
                      <span className="truncate font-mono text-[var(--wx-text-primary)]">
                        {getMiniQuotaText(prov)}
                      </span>
                    </div>
                    {countdown && (
                      <div className="mt-0.5 truncate text-[9.5px] text-[var(--wx-text-muted)]">
                        {countdown.resetPassed ? '已重置' : countdown.text}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Bottom Quick Relay / Test Bar */}
      <form
        onSubmit={(e) => void handleQuickSend(e)}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => void handleQuickDrop(e)}
        className={`relative shrink-0 border-t p-3 transition-colors ${
          dragOver ? 'bg-[#07C160]/10' : ''
        }`}
        style={{
          backgroundColor: dragOver ? undefined : 'var(--wx-composer-bg)',
          borderColor: dragOver ? '#07C160' : 'var(--wx-border)'
        }}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="text-[var(--wx-text-muted)]">传话目标:</span>
            {BRIDGE_TARGETS.map((tid) => (
              <button
                key={tid}
                type="button"
                onClick={() => setQuickTarget(tid)}
                className={`wx-pressable rounded px-2 py-0.5 font-medium cursor-pointer ${
                  quickTarget === tid
                    ? 'bg-[#07C160] text-white'
                    : 'bg-black/[0.06] dark:bg-white/[0.08] text-[var(--wx-text-secondary)]'
                }`}
              >
                {TARGET_LABEL[tid]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={async () => {
                const dir = await pickDirectory(quickWorkspace || undefined);
                if (dir) setQuickWorkspace(dir);
              }}
              className="inline-flex max-w-[140px] items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
              title={quickWorkspace || '选择传话工作区目录'}
            >
              <FolderOpen className="h-3 w-3 shrink-0 text-[#07C160]" />
              <span className="truncate">
                {quickWorkspace ? getFolderBasename(quickWorkspace) : '工作区'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleAttachQuickFiles()}
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
              title="附带文件"
            >
              <Paperclip className="h-3 w-3" />
              <span>文件</span>
            </button>
          </div>
        </div>

        {quickFiles.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {quickFiles.map((att) => (
              <span
                key={att.path}
                className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px]"
                style={{
                  backgroundColor: 'var(--wx-card-bg)',
                  borderColor: 'var(--wx-border-strong)'
                }}
              >
                <FileText className="h-3 w-3 text-[#07C160]" />
                <span className="max-w-[140px] truncate">{att.name}</span>
                <button
                  type="button"
                  onClick={() => setQuickFiles((prev) => prev.filter((f) => f.path !== att.path))}
                  className="text-[var(--wx-text-muted)] hover:text-rose-500 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleQuickSend();
              }
            }}
            placeholder={`向 ${TARGET_LABEL[quickTarget]} 发起快捷桥接传话（可拖入文件，Enter 发送）...`}
            className="min-h-[46px] max-h-[110px] flex-1 resize-none rounded-md border bg-[var(--wx-card-bg)] px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:border-[#07C160] focus:outline-none"
            style={{ borderColor: 'var(--wx-border-strong)' }}
          />
          <button
            type="submit"
            disabled={!quickPrompt.trim() || bridgeAsking}
            className="wx-pressable inline-flex h-[46px] shrink-0 items-center gap-1.5 rounded-md bg-[#07C160] px-3.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-45 cursor-pointer"
          >
            {bridgeAsking ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span>发起桥接传话</span>
          </button>
        </div>
      </form>
    </section>
  );
};

const BridgeRelayCard: React.FC<{
  relay: BridgeRelayRecord;
  onAbort: () => void;
  onPreviewFile: (path: string, line?: number | null, endLine?: number | null) => void;
}> = ({ relay, onAbort, onPreviewFile }) => {
  const [traceOpen, setTraceOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const isRunning = relay.status === 'running';
  const hasTrace = Boolean(relay.thinkingText?.trim()) || relay.toolEvents.length > 0;

  const statusMeta =
    relay.status === 'running'
      ? { label: '传话中...', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
      : relay.status === 'done'
        ? { label: '已完成', cls: 'bg-black/[0.06] dark:bg-white/[0.09] text-[var(--wx-text-secondary)]' }
        : relay.status === 'aborted'
          ? { label: '已中止', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
          : relay.status === 'rejected'
            ? { label: '已拒绝', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-300' }
            : { label: '失败', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-300' };

  const handleCopy = async () => {
    const ok = await copyToClipboard(relay.responseText || relay.prompt);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <article
      className="wx-card wx-msg-enter-left overflow-hidden rounded-lg border text-xs"
      style={{
        backgroundColor: 'var(--wx-card-bg)',
        borderColor: isRunning ? 'rgba(7, 193, 96, 0.45)' : 'var(--wx-border)'
      }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"
        style={{
          backgroundColor: 'var(--wx-card-subtle)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-semibold text-[var(--wx-text-primary)]">
            {relay.fromAgent === 'manual' ? '手动测试' : 'Harness'}
          </span>
          <span className="text-[var(--wx-text-muted)]">→</span>
          <span
            className="rounded px-1.5 py-[1px] font-semibold text-white text-[10.5px]"
            style={{ backgroundColor: TARGET_COLOR[relay.targetProvider] || '#07C160' }}
          >
            {TARGET_LABEL[relay.targetProvider] || relay.targetProvider}
          </span>
          <span className={`rounded px-1.5 py-[1px] text-[10px] font-medium ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
          {relay.sessionKey && (
            <span className="hidden sm:inline truncate max-w-[110px] font-mono text-[10px] text-[var(--wx-text-muted)]">
              #{relay.sessionKey}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--wx-text-muted)]">
          {relay.latencyMs != null && (
            <span className="font-mono">{formatLatency(relay.latencyMs)}</span>
          )}
          <span>{formatListTime(relay.createdAt)}</span>
          {isRunning ? (
            <button
              type="button"
              onClick={onAbort}
              className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/25 cursor-pointer"
            >
              中止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="复制回复"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-[#07C160]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="space-y-2.5 p-3">
        {/* Prompt */}
        <div
          className="rounded-[5px] border-l-[2.5px] border-[#2563EB]/65 px-2.5 py-1.5 text-[11.5px] text-[var(--wx-text-secondary)]"
          style={{ backgroundColor: 'var(--wx-card-subtle)' }}
        >
          <div className="line-clamp-3 whitespace-pre-wrap break-words">{relay.prompt}</div>
        </div>

        {/* Collapsible Thinking / Tools */}
        {(hasTrace || (isRunning && !relay.responseText)) && (
          <div
            className="overflow-hidden rounded-[5px] border text-[11px]"
            style={{
              backgroundColor: 'var(--wx-card-subtle)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <button
              type="button"
              onClick={() => setTraceOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[var(--wx-text-secondary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Cog className={`h-3 w-3 text-[#07C160] ${isRunning ? 'animate-spin' : ''}`} />
                <span>
                  {isRunning
                    ? '思考与工具执行中...'
                    : `思考与工具调用${relay.toolEvents.length > 0 ? ` (${relay.toolEvents.length})` : ''}`}
                </span>
              </span>
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
                  traceOpen ? 'rotate-90' : ''
                }`}
              />
            </button>

            <div className="wx-collapse" data-open={traceOpen ? 'true' : 'false'}>
              <div className="wx-collapse-inner">
                <div
                  className="max-h-[160px] space-y-1.5 overflow-y-auto border-t px-2.5 py-2 font-mono text-[10.5px]"
                  style={{ borderColor: 'var(--wx-border)' }}
                >
                  {relay.toolEvents.map((t) => (
                    <div key={t.id} className="flex items-center gap-1.5 text-[var(--wx-text-secondary)]">
                      <Wrench className="h-3 w-3 shrink-0" />
                      <span className="font-semibold text-[var(--wx-text-primary)]">{t.name}</span>
                      <span className="truncate">{t.summary || t.input || ''}</span>
                    </div>
                  ))}
                  {relay.thinkingText?.trim() && (
                    <pre className="whitespace-pre-wrap break-words text-[var(--wx-text-secondary)]">
                      {relay.thinkingText}
                    </pre>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Markdown Response */}
        {relay.responseText ? (
          <div>
            <MarkdownContent
              content={relay.responseText}
              workspacePath={relay.workspacePath}
              onPreviewFile={onPreviewFile}
              variant="agent"
            />
            {isRunning && <span className="wx-stream-cursor" />}
          </div>
        ) : isRunning ? (
          <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--wx-text-muted)]">
            <span>等待 {TARGET_LABEL[relay.targetProvider]} 返回...</span>
            <span className="wx-stream-cursor" />
          </div>
        ) : null}

        {relay.error && (
          <div className="rounded bg-rose-500/10 px-2.5 py-1.5 font-mono text-[11px] text-rose-600 dark:text-rose-300">
            {relay.error}
          </div>
        )}

        {/* Referenced Files Trace Strip */}
        {relay.referencedFiles.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 border-t pt-2"
            style={{ borderColor: 'var(--wx-border)' }}
          >
            <span className="text-[10.5px] text-[var(--wx-text-muted)]">涉及文件:</span>
            {relay.referencedFiles.slice(0, 8).map((fp) => (
              <FileTraceChip
                key={fp}
                target={buildResolvedTarget(fp)}
                compact
                onPreview={onPreviewFile}
              />
            ))}
          </div>
        )}
      </div>
    </article>
  );
};
