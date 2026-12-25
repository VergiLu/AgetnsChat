import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FolderSearch,
  Loader2,
  RefreshCw,
  Wrench,
  X,
  XCircle
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export const CliStartupBanner: React.FC = () => {
  const providers = useAppStore((s) => s.providers);
  const cliCheckingAll = useAppStore((s) => s.cliCheckingAll);
  const registryScanReport = useAppStore((s) => s.registryScanReport);
  const registryScanning = useAppStore((s) => s.registryScanning);
  const startupBannerDismissed = useAppStore((s) => s.startupBannerDismissed);
  const dismissStartupBanner = useAppStore((s) => s.dismissStartupBanner);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const checkAllClis = useAppStore((s) => s.checkAllClis);
  const pickAndInspectFolder = useAppStore((s) => s.pickAndInspectFolder);

  if (providers.length === 0 && !cliCheckingAll && !registryScanning) return null;

  const enabled = providers.filter((p) => p.enabled);
  const checking =
    cliCheckingAll || registryScanning || enabled.some((p) => p.status === 'checking');
  const ready = enabled.filter((p) => p.status === 'ready');
  const needsAuth = enabled.filter((p) => p.status === 'needs_auth');
  const notFound = enabled.filter((p) => p.status === 'not_found');
  const attentionList = [...notFound, ...needsAuth];

  // Hide only if dismissed AND not checking AND no issues
  if (startupBannerDismissed && !checking && attentionList.length === 0) {
    return null;
  }

  const allReady = !checking && enabled.length > 0 && ready.length === enabled.length;
  const registrySoftwareCount = registryScanReport?.software?.length ?? 0;

  return (
    <div
      className={`flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-xs transition-colors ${
        checking
          ? 'border-sky-200 bg-sky-50/90 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200'
          : allReady
            ? 'border-emerald-200/80 bg-emerald-50/85 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/35 dark:text-emerald-200'
            : notFound.length > 0
              ? 'border-rose-200 bg-rose-50/90 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
              : 'border-amber-200 bg-amber-50/90 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {checking ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-500" />
        ) : allReady ? (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#07C160]" />
        ) : notFound.length > 0 ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
        ) : (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        )}

        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 truncate">
          {checking ? (
            <span className="font-medium">
              {registryScanning ? '正在扫描 Windows 注册表并检测 CLI...' : 'CLI 自动检测中...'}
            </span>
          ) : allReady ? (
            <span className="font-medium">
              {registrySoftwareCount > 0
                ? `注册表发现 ${registrySoftwareCount} 款软件 · ${ready.length}/${enabled.length} CLI 已就绪`
                : `${ready.length}/${enabled.length} CLI 已就绪`}
            </span>
          ) : (
            <span className="font-medium">
              {registrySoftwareCount > 0 ? `注册表发现 ${registrySoftwareCount} 款软件 · ` : ''}
              {ready.length}/{enabled.length} CLI 就绪 ·{' '}
              {attentionList.map((p) => p.displayName).join(' / ')} 需要处理
            </span>
          )}

          <div className="hidden md:flex items-center gap-1.5">
            {enabled.map((p) => (
              <span
                key={p.id}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-[1px] text-[11px] font-medium ${
                  p.status === 'ready'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : p.status === 'checking'
                      ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : p.status === 'needs_auth'
                        ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    p.status === 'ready'
                      ? 'bg-[#07C160]'
                      : p.status === 'checking'
                        ? 'bg-sky-400 animate-pulse'
                        : p.status === 'needs_auth'
                          ? 'bg-amber-400'
                          : 'bg-rose-500'
                  }`}
                />
                {p.displayName}
                {p.version ? ` ${p.version}` : ''}
              </span>
            ))}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {!checking && (
          <button
            type="button"
            onClick={() => checkAllClis()}
            className="wx-pressable inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            title="重新扫描全部 CLI"
          >
            <RefreshCw className="h-3 w-3" />
            <span>重检</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => pickAndInspectFolder(null)}
          className="wx-pressable inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          title="手动选择本地文件夹并查验是否包含 Agent"
        >
          <FolderSearch className="h-3 w-3" />
          <span>选文件夹查验</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('diagnostics')}
          className={`wx-pressable inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
            attentionList.length > 0
              ? 'bg-black/10 dark:bg-white/15 hover:bg-black/15 dark:hover:bg-white/20'
              : 'hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          <Wrench className="h-3 w-3" />
          <span>{attentionList.length > 0 ? '立即诊断' : '诊断详情'}</span>
        </button>

        {allReady && (
          <button
            type="button"
            onClick={dismissStartupBanner}
            className="rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
            title="收起提示条"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
