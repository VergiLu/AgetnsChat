import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  MessageSquare,
  RefreshCw,
  ExternalLink,
  Clock,
  Wallet,
  X
} from 'lucide-react';
import type {
  AgentRecord,
  CliProviderId,
  CliProviderRecord,
  GroupWithDetails,
  QuotaBucket
} from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar, STATUS_LABEL } from './AgentAvatar';
import { GroupInfoDrawer } from './GroupInfoDrawer';
import { ChatFilesDrawer } from './ChatFilesDrawer';
import { formatCountdown, formatListTime, formatResetClock } from '../utils/format';

interface AgentQuotaSidebarProps {
  group: GroupWithDetails;
  open?: boolean;
}

const PROVIDER_ORDER: CliProviderId[] = ['agy', 'codex', 'dsh'];

const PROVIDER_SHORT_LABEL: Record<CliProviderId, string> = {
  agy: 'AGY',
  codex: 'Codex',
  dsh: 'DSH'
};

function getPercentBarColor(percent: number): string {
  if (percent > 40) return '#07C160';
  if (percent > 15) return '#F59E0B';
  return '#FA5151';
}

function getPercentTextClass(percent: number): string {
  if (percent > 40) return 'text-[#059669] dark:text-[#4ADE80]';
  if (percent > 15) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

function formatCurrencySymbol(currency?: string | null): string {
  if (!currency) return '¥';
  const upper = currency.toUpperCase();
  if (upper === 'USD') return '$';
  if (upper === 'EUR') return '€';
  return '¥';
}

export const AgentQuotaSidebar: React.FC<AgentQuotaSidebarProps> = ({ group, open = true }) => {
  const providers = useAppStore((s) => s.providers);
  const agents = useAppStore((s) => s.agents);
  const rightPanelTab = useAppStore((s) => s.rightPanelTab);
  const groupDrawerOpen = useAppStore((s) => s.groupDrawerOpen);
  const quotaRefreshing = useAppStore((s) => s.quotaRefreshing);
  const toggleRightPanelTab = useAppStore((s) => s.toggleRightPanelTab);
  const toggleGroupDrawer = useAppStore((s) => s.toggleGroupDrawer);
  const setQuotaPanelOpen = useAppStore((s) => s.setQuotaPanelOpen);
  const refreshQuotas = useAppStore((s) => s.refreshQuotas);
  const openDirect = useAppStore((s) => s.openDirect);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const setForwardAttachments = useAppStore((s) => s.setForwardAttachments);
  const attachPathsToGroup = useAppStore((s) => s.attachPathsToGroup);
  const pushToast = useAppStore((s) => s.pushToast);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const activeTab: 'quota' | 'info' | 'files' =
    rightPanelTab === 'files'
      ? 'files'
      : groupDrawerOpen || rightPanelTab === 'info'
        ? 'info'
        : 'quota';
  const activeTabIndex = activeTab === 'quota' ? 0 : activeTab === 'info' ? 1 : 2;
  const isDirect = group.kind === 'direct';

  const providerMap = useMemo(() => {
    const map = new Map<CliProviderId, CliProviderRecord>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  // Detect if any bucket countdown is < 5 minutes so we can tick every 1s instead of 30s
  const hasUrgentCountdown = useMemo(() => {
    for (const p of providers) {
      for (const b of p.quota?.buckets ?? []) {
        if (!b.resetsAt) continue;
        const ms = Date.parse(b.resetsAt);
        if (!Number.isNaN(ms) && ms > nowMs && ms - nowMs <= 5 * 60_000) {
          return true;
        }
      }
    }
    return false;
  }, [providers, nowMs]);

  useEffect(() => {
    if (!open || activeTab !== 'quota') return;
    const intervalMs = hasUrgentCountdown ? 1_000 : 30_000;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [open, activeTab, hasUrgentCountdown]);

  const latestFetchedAt = useMemo(() => {
    let latest: string | null = null;
    for (const p of providers) {
      const ts = p.quota?.fetchedAt;
      if (ts && (!latest || ts > latest)) {
        latest = ts;
      }
    }
    return latest;
  }, [providers]);

  const getBuiltinAgent = (providerId: CliProviderId): AgentRecord | undefined =>
    agents.find((a) => a.providerId === providerId && a.isBuiltin) ??
    agents.find((a) => a.providerId === providerId);

  const getCustomCount = (providerId: CliProviderId): number =>
    agents.filter((a) => a.providerId === providerId && !a.isBuiltin).length;

  return (
    <aside
      aria-hidden={!open}
      className={`wx-panel-slide flex h-full shrink-0 flex-col select-none ${
        open ? 'w-[286px] border-l opacity-100' : 'w-0 border-l-0 opacity-0 pointer-events-none'
      }`}
      style={{
        backgroundColor: 'var(--wx-drawer-bg)',
        borderColor: 'var(--wx-border)'
      }}
    >
      <div className="flex h-full w-[286px] shrink-0 flex-col overflow-hidden">
      {/* Shared Top Bar: [额度 | 详情 | 文件] + actions */}
      <div
        className="flex h-[56px] shrink-0 items-center justify-between gap-1.5 border-b px-2.5"
        style={{
          backgroundColor: 'var(--wx-sidebar-header)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div
          className="relative grid min-w-0 flex-1 grid-cols-3 rounded-md p-0.5"
          style={{ backgroundColor: 'var(--wx-search-bg)' }}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-[4px] shadow-sm transition-transform duration-200"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              transitionTimingFunction: 'var(--wx-ease-out)',
              transform: `translateX(${activeTabIndex * 100}%)`
            }}
          />
          <button
            type="button"
            onClick={() => toggleRightPanelTab('quota')}
            className={`relative z-10 truncate rounded-[4px] px-1.5 py-1 text-[11.5px] font-medium transition-colors duration-200 cursor-pointer ${
              activeTab === 'quota'
                ? 'text-[#07C160]'
                : 'text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)]'
            }`}
          >
            额度
          </button>
          <button
            type="button"
            onClick={() => toggleRightPanelTab('info')}
            className={`relative z-10 truncate rounded-[4px] px-1.5 py-1 text-[11.5px] font-medium transition-colors duration-200 cursor-pointer ${
              activeTab === 'info'
                ? 'text-[#07C160]'
                : 'text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)]'
            }`}
          >
            {isDirect ? '私聊' : '详情'}
          </button>
          <button
            type="button"
            onClick={() => toggleRightPanelTab('files')}
            className={`relative z-10 truncate rounded-[4px] px-1.5 py-1 text-[11.5px] font-medium transition-colors duration-200 cursor-pointer ${
              activeTab === 'files'
                ? 'text-[#07C160]'
                : 'text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)]'
            }`}
          >
            文件
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {activeTab === 'quota' ? (
            <>
              <button
                type="button"
                onClick={() => void refreshQuotas()}
                disabled={quotaRefreshing}
                title="立即刷新所有本地额度快照"
                className="flex h-7 w-7 items-center justify-center rounded text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${quotaRefreshing ? 'animate-spin text-[#07C160]' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => void setQuotaPanelOpen(false)}
                title="收起右侧面板"
                className="flex h-7 w-7 items-center justify-center rounded text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => toggleGroupDrawer(false)}
              title="关闭详情面板"
              className="flex h-7 w-7 items-center justify-center rounded text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Tab Body (smooth crossfade on tab switch) */}
      {activeTab === 'info' ? (
        <div key="info" className="wx-view-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <GroupInfoDrawer group={group} embedded />
        </div>
      ) : activeTab === 'files' ? (
        <div key="files" className="wx-view-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          <ChatFilesDrawer
            embedded
            groupId={group.id}
            groupName={group.name}
            workspacePath={group.workspacePath}
            onPreview={(path) => openFilePreview({ path })}
            onOpenLightbox={(item) => openLightbox(item)}
            onForward={(att) => setForwardAttachments([att])}
            onAttachPath={(path) => {
              void attachPathsToGroup(group.id, [path]).then((added) => {
                if (added.length > 0) {
                  pushToast('success', `已将 ${added[0].name} 附带到输入框`);
                }
              });
            }}
          />
        </div>
      ) : (
        <div key="quota" className="wx-view-enter flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Sub-header timestamp strip */}
          <div
            className="flex shrink-0 items-center justify-between border-b px-3 py-1.5 text-[10.5px] text-[var(--wx-text-muted)]"
            style={{
              backgroundColor: 'var(--wx-card-subtle)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3 text-[#07C160]" />
              零 Token 本地采样
            </span>
            <span>
              {latestFetchedAt ? `更新于 ${formatListTime(latestFetchedAt)}` : '待同步'}
            </span>
          </div>

          {/* Scrollable Provider Cards */}
          <div className="flex-1 space-y-2.5 overflow-y-auto p-2.5">
            {PROVIDER_ORDER.map((providerId) => {
              const provider = providerMap.get(providerId);
              const builtinAgent = getBuiltinAgent(providerId);
              const customCount = getCustomCount(providerId);
              const quota = provider?.quota ?? null;
              const status = provider ? (provider.enabled ? provider.status : 'disabled') : 'checking';
              const isOfflineOrAuth =
                !provider ||
                !provider.enabled ||
                status === 'not_found' ||
                status === 'needs_auth' ||
                status === 'disabled';

              return (
                <div
                  key={providerId}
                  className="wx-card wx-card-interactive rounded-lg border p-2.5"
                  style={{
                    backgroundColor: 'var(--wx-card-bg)',
                    borderColor: 'var(--wx-border)'
                  }}
                >
                  {/* Card Header */}
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <AgentAvatar
                        name={builtinAgent?.name || PROVIDER_SHORT_LABEL[providerId]}
                        color={builtinAgent?.color}
                        size="xs"
                        status={status}
                        showStatusDot
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-xs font-semibold text-[var(--wx-text-primary)]">
                            {PROVIDER_SHORT_LABEL[providerId]}
                          </span>
                          {customCount > 0 && (
                            <span
                              className="shrink-0 rounded bg-black/[0.06] dark:bg-white/10 px-1 py-[1px] text-[9.5px] font-medium text-[var(--wx-text-muted)]"
                              title={`包含 ${customCount} 个自定义分身`}
                            >
                              +{customCount} 分身
                            </span>
                          )}
                        </div>
                        <div className="truncate text-[10px] text-[var(--wx-text-muted)]">
                          {STATUS_LABEL[status]}
                          {quota?.planLabel ? ` · ${quota.planLabel}` : ''}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => void openDirect(builtinAgent?.id || `agent-${providerId}`)}
                      title={`与 ${builtinAgent?.name || PROVIDER_SHORT_LABEL[providerId]} 1对1私聊`}
                      className="wx-pressable inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] font-medium text-[#07C160] hover:bg-[#07C160]/10 cursor-pointer"
                      style={{ borderColor: 'rgba(7, 193, 96, 0.35)' }}
                    >
                      <MessageSquare className="h-3 w-3" />
                      <span>私聊</span>
                    </button>
                  </div>

                  {/* Diagnostic quick link when offline or needs auth */}
                  {isOfflineOrAuth && (
                    <div
                      className="mt-2 flex items-center justify-between gap-2 rounded px-2 py-1.5 text-[10.5px]"
                      style={{ backgroundColor: 'var(--wx-card-subtle)' }}
                    >
                      <span className="truncate text-amber-600 dark:text-amber-400">
                        {status === 'needs_auth'
                          ? 'CLI 尚未登录'
                          : status === 'disabled'
                            ? 'Provider 已停用'
                            : '未检测到本地 CLI'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab('diagnostics')}
                        className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[#07C160] hover:underline cursor-pointer"
                      >
                        <span>CLI 诊断中心</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  )}

                  {/* Quota Buckets */}
                  <div className="mt-2.5 space-y-2">
                    {quota && quota.buckets.length > 0 ? (
                      <>
                        {providerId === 'codex' && quota.snapshotAt && (
                          <div className="flex items-center justify-between text-[10px] text-[var(--wx-text-muted)]">
                            <span>会话采样</span>
                            <span>{formatListTime(quota.snapshotAt)}</span>
                          </div>
                        )}

                        {quota.buckets.map((bucket) => {
                          if (bucket.kind === 'balance') {
                            return (
                              <BalanceBucketView
                                key={bucket.id}
                                bucket={bucket}
                              />
                            );
                          }
                          return (
                            <PercentageBucketView
                              key={bucket.id}
                              providerId={providerId}
                              bucket={bucket}
                              nowMs={nowMs}
                            />
                          );
                        })}
                      </>
                    ) : (
                      !isOfflineOrAuth && (
                        <div
                          className="rounded px-2 py-1.5 text-[10.5px] leading-relaxed text-[var(--wx-text-muted)]"
                          style={{ backgroundColor: 'var(--wx-card-subtle)' }}
                        >
                          {quota?.error || '暂无本地额度快照，点击右上角刷新'}
                        </div>
                      )
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      </div>
    </aside>
  );
};

const PercentageBucketView: React.FC<{
  providerId: CliProviderId;
  bucket: QuotaBucket;
  nowMs: number;
}> = ({ providerId, bucket, nowMs }) => {
  const countdown = formatCountdown(bucket.resetsAt, nowMs);
  const resetPassed = Boolean(bucket.resetPassed || countdown.resetPassed);
  const rawRemaining =
    typeof bucket.remainingPercent === 'number'
      ? Math.max(0, Math.min(100, bucket.remainingPercent))
      : 0;

  // Codex contract: when resetPassed is true, render 100% green bar + reset notice
  const isCodexResetState = providerId === 'codex' && resetPassed;
  const barPercent = isCodexResetState ? 100 : rawRemaining;
  const barColor = isCodexResetState ? '#07C160' : getPercentBarColor(rawRemaining);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-1 text-[11px]">
        <span className="truncate text-[var(--wx-text-secondary)]">{bucket.label}</span>
        {isCodexResetState ? (
          <span className="shrink-0 font-mono text-[10.5px] font-semibold text-[#059669] dark:text-[#4ADE80]">
            100%
          </span>
        ) : (
          <span className={`shrink-0 font-mono text-[11px] font-semibold ${getPercentTextClass(rawRemaining)}`}>
            {Math.round(rawRemaining)}%
          </span>
        )}
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/[0.1]">
        <div
          className="h-full rounded-full transition-[width,background-color] duration-500 ease-out"
          style={{
            width: `${barPercent}%`,
            backgroundColor: barColor
          }}
        />
      </div>

      {isCodexResetState ? (
        <div className="text-[10px] font-medium text-[#059669] dark:text-[#4ADE80]">
          周期已重置（待下次调用同步）
        </div>
      ) : bucket.resetsAt ? (
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--wx-text-muted)]">
          <span>{formatResetClock(bucket.resetsAt)}</span>
          <span>{countdown.text}</span>
        </div>
      ) : null}
    </div>
  );
};

const BalanceBucketView: React.FC<{ bucket: QuotaBucket }> = ({ bucket }) => {
  const symbol = formatCurrencySymbol(bucket.currency);
  const balance =
    typeof bucket.balanceAmount === 'number' && Number.isFinite(bucket.balanceAmount)
      ? bucket.balanceAmount.toFixed(2)
      : '--';
  const todayUsage =
    typeof bucket.todayUsage === 'number' && Number.isFinite(bucket.todayUsage)
      ? bucket.todayUsage.toFixed(2)
      : null;

  return (
    <div
      className="rounded-md p-2"
      style={{ backgroundColor: 'var(--wx-card-subtle)' }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--wx-text-muted)]">
          <Wallet className="h-3 w-3 text-[#07C160]" />
          {bucket.label}
        </span>
        <span className="font-mono text-base font-bold text-[var(--wx-text-primary)]">
          {symbol}
          {balance}
        </span>
      </div>

      {todayUsage !== null && (
        <div className="mt-1 flex items-center justify-between text-[10.5px] text-[var(--wx-text-secondary)]">
          <span>今日已用</span>
          <span className="font-mono">
            {symbol}
            {todayUsage}
          </span>
        </div>
      )}

      {bucket.resetPolicyNote && (
        <div className="mt-1 text-[10px] text-[var(--wx-text-muted)]">
          {bucket.resetPolicyNote}
        </div>
      )}
    </div>
  );
};
