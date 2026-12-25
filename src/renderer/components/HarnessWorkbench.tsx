import React, { useEffect, useRef } from 'react';
import {
  Play,
  Square,
  RotateCw,
  RefreshCw,
  ExternalLink,
  Loader2,
  Sparkles,
  AlertTriangle,
  Cpu,
  Puzzle
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { ElectronWebviewElement } from '../vite-env';

export const HarnessWorkbench: React.FC = () => {
  const harnessStatus = useAppStore((s) => s.harnessStatus);
  const startHarness = useAppStore((s) => s.startHarness);
  const stopHarness = useAppStore((s) => s.stopHarness);
  const restartHarness = useAppStore((s) => s.restartHarness);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const webviewRef = useRef<ElectronWebviewElement | null>(null);
  const autoStartAttempted = useRef(false);

  useEffect(() => {
    if (!autoStartAttempted.current && harnessStatus.state === 'stopped') {
      autoStartAttempted.current = true;
      void startHarness({ syncPlugins: true });
    }
  }, [harnessStatus.state, startHarness]);

  const handleReloadPage = () => {
    try {
      webviewRef.current?.reload();
    } catch {
      // ignore if webview not ready
    }
  };

  const handleOpenExternal = () => {
    if (harnessStatus.url && window.agentChat?.app?.openExternalPath) {
      void window.agentChat.app.openExternalPath(harnessStatus.url);
    }
  };

  const isRunning = harnessStatus.state === 'running' && Boolean(harnessStatus.url);
  const isStarting = harnessStatus.state === 'starting';

  return (
    <main
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      {/* Top Toolbar */}
      <header
        className="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b px-5 select-none"
        style={{
          backgroundColor: 'var(--wx-header-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2563EB]/15 text-[#2563EB] dark:text-blue-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold text-[var(--wx-text-primary)]">
                DeepSeek Harness 工作台
              </h1>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                  isRunning
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : isStarting
                      ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : harnessStatus.state === 'error'
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'bg-black/10 dark:bg-white/10 text-[var(--wx-text-muted)]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isRunning
                      ? 'bg-emerald-500'
                      : isStarting
                        ? 'bg-sky-500 animate-pulse'
                        : harnessStatus.state === 'error'
                          ? 'bg-rose-500'
                          : 'bg-neutral-400'
                  }`}
                />
                <span>
                  {isRunning
                    ? `运行中${harnessStatus.version ? ` · v${harnessStatus.version}` : ''}`
                    : isStarting
                      ? '正在启动...'
                      : harnessStatus.state === 'error'
                        ? '启动异常'
                        : '未启动'}
                </span>
              </span>
            </div>

            <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-[11px] text-[var(--wx-text-muted)]">
              <span>已接入本机完整 Harness 引擎与会话</span>
              {harnessStatus.syncedPlugins.length > 0 && (
                <span
                  className="hidden lg:inline-flex items-center gap-1 truncate rounded bg-black/[0.05] dark:bg-white/[0.08] px-1.5 py-[1px] font-mono text-[10px]"
                  title={`已同步 Desktop 插件: ${harnessStatus.syncedPlugins.join(', ')}`}
                >
                  <Puzzle className="h-2.5 w-2.5 shrink-0 text-[#07C160]" />
                  <span>{harnessStatus.syncedPlugins.length} 个桌面插件已同步</span>
                </span>
              )}
              {harnessStatus.desktopReasoningEffort && (
                <span className="hidden xl:inline rounded bg-black/[0.05] dark:bg-white/[0.08] px-1.5 py-[1px] font-mono text-[10px]">
                  思考: {harnessStatus.desktopReasoningEffort}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-1.5">
          {isRunning && (
            <>
              <button
                type="button"
                onClick={handleReloadPage}
                title="刷新 Harness 页面"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">刷新</span>
              </button>

              <button
                type="button"
                onClick={() => void restartHarness({ syncPlugins: true })}
                title="重新从 DeepSeek Harness 桌面版同步插件与设置并重启"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span className="hidden md:inline">同步插件重启</span>
              </button>

              <button
                type="button"
                onClick={handleOpenExternal}
                title="在系统浏览器中打开当前 Harness 地址"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                onClick={() => void stopHarness()}
                title="停止本地 Harness 服务"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>停止</span>
              </button>
            </>
          )}

          {!isRunning && !isStarting && (
            <button
              type="button"
              onClick={() => void startHarness({ syncPlugins: true })}
              className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>启动 Harness 工作台</span>
            </button>
          )}
        </div>
      </header>

      {/* Content Area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {isRunning && harnessStatus.url ? (
          <webview
            ref={webviewRef}
            src={harnessStatus.url}
            partition="persist:dsh-harness"
            className="h-full w-full flex-1 border-0"
          />
        ) : isStarting ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#2563EB]/12 text-[#2563EB]">
              <Loader2 className="h-7 w-7 animate-spin" />
            </div>
            <h2 className="mt-4 text-sm font-semibold text-[var(--wx-text-primary)]">
              正在启动 DeepSeek Harness 本地引擎...
            </h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--wx-text-muted)]">
              已同步你本机 DeepSeek Harness 的登录凭证、历史会话、MCP 配置
              {harnessStatus.syncedPlugins.length > 0
                ? `以及 ${harnessStatus.syncedPlugins.join('、')} 等插件`
                : ''}
              ，即将呈现完整原生工作台。
            </p>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
            <div
              className={`flex h-14 w-14 items-center justify-center rounded-2xl ${
                harnessStatus.state === 'error'
                  ? 'bg-rose-500/12 text-rose-500'
                  : 'bg-[#2563EB]/12 text-[#2563EB]'
              }`}
            >
              {harnessStatus.state === 'error' ? (
                <AlertTriangle className="h-7 w-7" />
              ) : (
                <Sparkles className="h-7 w-7" />
              )}
            </div>
            <h2 className="mt-4 text-sm font-semibold text-[var(--wx-text-primary)]">
              {harnessStatus.state === 'error'
                ? 'DeepSeek Harness 启动失败'
                : 'DeepSeek Harness 工作台未运行'}
            </h2>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--wx-text-muted)]">
              {harnessStatus.error ||
                '启动后可在 AgentsChat 内直接使用完整的 DeepSeek Harness 界面、斜杠指令、工具审批、Office 插件与历史会话，效果与原生 Harness 完全一致。'}
            </p>
            <div className="mt-5 flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => void startHarness({ syncPlugins: true })}
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-2 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>立即启动</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('diagnostics')}
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>检查 DSH 诊断</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
};
