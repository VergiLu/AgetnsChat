import React, { useEffect, useState } from 'react';
import {
  Sun,
  Moon,
  Settings as SettingsIcon,
  Shield,
  Keyboard,
  BellRing,
  Copy,
  Check,
  Send,
  FolderSearch,
  Link2
} from 'lucide-react';
import type { FileClickAction } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard } from '../utils/format';

const FILE_CLICK_ACTION_OPTIONS: Array<{ value: FileClickAction; label: string }> = [
  { value: 'reveal_in_explorer', label: '定位到 Windows 文件管理器（推荐）' },
  { value: 'quick_preview', label: '站内快速预览代码（高亮行号）' },
  { value: 'open_default', label: '使用系统默认程序打开' }
];

const QUOTA_INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 30, label: '每 30 秒' },
  { value: 60, label: '每 60 秒（推荐）' },
  { value: 300, label: '每 5 分钟' },
  { value: 0, label: '仅手动刷新' }
];

export const SettingsPanel: React.FC = () => {
  const settings = useAppStore((s) => s.settings);
  const dmBridgeInfo = useAppStore((s) => s.dmBridgeInfo);
  const setTheme = useAppStore((s) => s.setTheme);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setAppMode = useAppStore((s) => s.setAppMode);
  const bridgeSetGlobalDshRegistered = useAppStore((s) => s.bridgeSetGlobalDshRegistered);
  const loadDmBridgeInfo = useAppStore((s) => s.loadDmBridgeInfo);
  const sendTestDm = useAppStore((s) => s.sendTestDm);
  const pushToast = useAppStore((s) => s.pushToast);

  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    void loadDmBridgeInfo();
  }, [loadDmBridgeInfo]);

  const cliSnippet = `node "${dmBridgeInfo?.cliScriptPath || 'resources/bin/agentschat-dm.mjs'}" --agent codex --title "外部任务推送" "任务已完成，请验收"`;

  const handleCopySnippet = async () => {
    const ok = await copyToClipboard(cliSnippet);
    if (ok) {
      setCopiedCmd(true);
      pushToast('success', '已复制外部私信 CLI 示例命令');
      setTimeout(() => setCopiedCmd(false), 1800);
    }
  };

  return (
    <main
      className="flex flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--wx-chat-bg)' }}
    >
      <header
        className="flex h-[56px] shrink-0 items-center gap-2.5 border-b px-6"
        style={{
          backgroundColor: 'var(--wx-header-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <SettingsIcon className="h-5 w-5 text-[#07C160]" />
        <h1 className="text-[15px] font-semibold text-[var(--wx-text-primary)]">偏好与安全设置</h1>
      </header>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-[680px] space-y-5">
          {/* Appearance */}
          <section
            className="wx-card rounded-lg border p-5"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <h2 className="mb-3 text-sm font-semibold text-[var(--wx-text-primary)]">外观主题</h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`flex items-center gap-3 rounded-lg border p-3.5 text-left transition-all cursor-pointer ${
                  settings.theme === 'light'
                    ? 'border-[#07C160] bg-[#07C160]/8 ring-1 ring-[#07C160]'
                    : 'border-[var(--wx-border-strong)] hover:bg-black/[0.03]'
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#95EC69] text-[#111]">
                  <Sun className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-[var(--wx-text-primary)]">
                    经典微信浅色
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--wx-text-muted)]">
                    #EDEDED 侧栏 · #95EC69 绿气泡
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`flex items-center gap-3 rounded-lg border p-3.5 text-left transition-all cursor-pointer ${
                  settings.theme === 'dark'
                    ? 'border-[#07C160] bg-[#07C160]/10 ring-1 ring-[#07C160]'
                    : 'border-[var(--wx-border-strong)] hover:bg-white/[0.04]'
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#2B6B4F] text-[#E6F4EA]">
                  <Moon className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-[var(--wx-text-primary)]">
                    深色护眼模式
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--wx-text-muted)]">
                    低对比暗灰画布 · 夜间编码友好
                  </div>
                </div>
              </button>
            </div>
          </section>

          {/* Guardrails & Behavior */}
          <section
            className="wx-card space-y-4 rounded-lg border p-5 text-xs"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-[#07C160]" />
              <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">
                默认护栏与桌面行为
              </h2>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--wx-text-primary)]">
                  新建群默认自动互聊轮次上限
                </div>
                <div className="text-[11px] text-[var(--wx-text-muted)]">
                  防止自由互聊模式消耗过多额度（1–12 轮）
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <input
                  type="range"
                  min={1}
                  max={12}
                  value={settings.defaultMaxAutoTurns}
                  onChange={(e) =>
                    updateSettings({ defaultMaxAutoTurns: Number(e.target.value) })
                  }
                  className="w-28 accent-[#07C160] cursor-pointer"
                />
                <span className="w-10 text-right font-mono font-semibold text-[#07C160]">
                  {settings.defaultMaxAutoTurns} 轮
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--wx-text-primary)]">
                  单次 CLI 调用超时时间
                </div>
                <div className="text-[11px] text-[var(--wx-text-muted)]">
                  超时后自动中止子进程树（秒）
                </div>
              </div>
              <input
                type="number"
                min={30}
                max={600}
                step={30}
                value={settings.defaultTimeoutSec}
                onChange={(e) =>
                  updateSettings({
                    defaultTimeoutSec: Math.max(30, Math.min(600, Number(e.target.value) || 180))
                  })
                }
                className="w-24 rounded-md border bg-transparent px-2.5 py-1 text-right font-mono text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              />
            </div>

            <SettingToggleRow
              title="按 Enter 直接发送消息"
              description="开启后 Enter 发送、Shift+Enter 换行；关闭后需按 Ctrl+Enter 发送"
              checked={settings.sendOnEnter}
              onChange={(v) => updateSettings({ sendOnEnter: v })}
            />

            <SettingToggleRow
              title="后台讨论完成桌面通知"
              description="窗口未聚焦且多 Agent 回复完成时弹出系统提醒"
              checked={settings.enableNotifications}
              onChange={(v) => updateSettings({ enableNotifications: v })}
            />

            <SettingToggleRow
              title="关闭窗口时最小化到系统托盘"
              description="常驻托盘便于随时唤起群聊"
              checked={settings.minimizeToTray}
              onChange={(v) => updateSettings({ minimizeToTray: v })}
            />
          </section>

          {/* File Traceability & Dual-Mode (Bridge Mode) Settings */}
          <section
            className="wx-card space-y-4 rounded-lg border p-5 text-xs"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <div className="flex items-center gap-2">
              <FolderSearch className="h-4 w-4 text-[#07C160]" />
              <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">
                文件溯源与双模式设置
              </h2>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--wx-text-primary)]">
                  左键点击正文文件路径时的默认行为
                </div>
                <div className="text-[11px] text-[var(--wx-text-muted)]">
                  右键菜单始终提供定位、站内预览、默认打开与复制路径
                </div>
              </div>
              <select
                value={settings.fileClickAction}
                onChange={(e) =>
                  updateSettings({ fileClickAction: e.target.value as FileClickAction })
                }
                className="rounded-md border bg-[var(--wx-card-bg)] px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                {FILE_CLICK_ACTION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div
              className="flex items-center justify-between gap-4 border-t pt-3.5"
              style={{ borderColor: 'var(--wx-border)' }}
            >
              <div>
                <div className="flex items-center gap-1.5 font-medium text-[var(--wx-text-primary)]">
                  <Link2 className="h-3.5 w-3.5 text-[#07C160]" />
                  <span>当前工作模式</span>
                </div>
                <div className="text-[11px] text-[var(--wx-text-muted)]">
                  在微信多 Agent 群聊模式与主控 DeepSeek Harness 桥接模式间自由切换
                </div>
              </div>
              <div
                className="flex items-center rounded-md p-0.5"
                style={{ backgroundColor: 'var(--wx-search-bg)' }}
              >
                <button
                  type="button"
                  onClick={() => void setAppMode('group')}
                  className={`rounded-[4px] px-3 py-1 text-xs font-medium cursor-pointer ${
                    settings.appMode === 'group'
                      ? 'bg-[var(--wx-card-bg)] text-[#07C160] shadow-sm'
                      : 'text-[var(--wx-text-secondary)]'
                  }`}
                >
                  群聊模式
                </button>
                <button
                  type="button"
                  onClick={() => void setAppMode('bridge')}
                  className={`rounded-[4px] px-3 py-1 text-xs font-medium cursor-pointer ${
                    settings.appMode === 'bridge'
                      ? 'bg-[var(--wx-card-bg)] text-[#07C160] shadow-sm'
                      : 'text-[var(--wx-text-secondary)]'
                  }`}
                >
                  桥接模式
                </button>
              </div>
            </div>

            <SettingToggleRow
              title="桥接模式开启严格人工审批闸门"
              description="开启后，主控 Harness 每次通过桥接调用 Codex / AGY 前都需要你手动点击放行（关闭时仅写入请求需审批）"
              checked={settings.bridgeRequireApproval}
              onChange={(v) => updateSettings({ bridgeRequireApproval: v })}
            />

            <SettingToggleRow
              title="同步注册桥接 MCP 到全局 ~/.dsh/cordis.patch.yml"
              description="供外部独立打开的 DeepSeek Harness 桌面客户端直连桥接（开启前自动创建 .bak 备份，关闭一键移除）"
              checked={settings.bridgeGlobalDshRegistered}
              onChange={(v) => void bridgeSetGlobalDshRegistered(v)}
            />
          </section>

          {/* Proactive DM & Quota Monitoring */}
          <section
            className="wx-card space-y-4 rounded-lg border p-5 text-xs"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <div className="flex items-center gap-2">
              <BellRing className="h-4 w-4 text-[#07C160]" />
              <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">
                主动私信与额度监控
              </h2>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--wx-text-primary)]">
                  额度与重置倒计时自动采样周期
                </div>
                <div className="text-[11px] text-[var(--wx-text-muted)]">
                  仅读取本地零 Token 统计源与 agy usage，窗口最小化时自动暂停轮询
                </div>
              </div>
              <select
                value={settings.quotaRefreshIntervalSec}
                onChange={(e) =>
                  updateSettings({ quotaRefreshIntervalSec: Number(e.target.value) })
                }
                className="rounded-md border bg-[var(--wx-card-bg)] px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                {QUOTA_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <SettingToggleRow
              title="允许群聊中 Agent 主动给你发私信"
              description="启用后 Agent 可使用 <dm-user> 标签将私密汇报自动路由到你的 1 对 1 私聊窗口"
              checked={settings.allowAgentGroupDm}
              onChange={(v) => updateSettings({ allowAgentGroupDm: v })}
            />

            <SettingToggleRow
              title="启用本地 DM Bridge（外部脚本 / CLI 主动推送）"
              description="仅监听 127.0.0.1 并校验 256-bit 本地随机 Token，便于后台任务完成后主动私信提醒"
              checked={settings.enableLocalDmBridge}
              onChange={(v) => updateSettings({ enableLocalDmBridge: v })}
            />

            <div
              className="space-y-2.5 rounded-md border p-3"
              style={{
                backgroundColor: 'var(--wx-card-subtle)',
                borderColor: 'var(--wx-border)'
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      dmBridgeInfo?.running ? 'bg-[#07C160]' : 'bg-neutral-400'
                    }`}
                  />
                  <span className="font-medium text-[var(--wx-text-primary)]">
                    Bridge 状态：
                    {dmBridgeInfo?.running && dmBridgeInfo.port
                      ? `运行中 (127.0.0.1:${dmBridgeInfo.port})`
                      : settings.enableLocalDmBridge
                        ? '等待主进程启动'
                        : '已关闭'}
                  </span>
                  {dmBridgeInfo?.tokenPreview && (
                    <span className="rounded bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-[var(--wx-text-muted)]">
                      Token: {dmBridgeInfo.tokenPreview}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void sendTestDm('agent-codex')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3 py-1 text-[11.5px] font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
                >
                  <Send className="h-3 w-3" />
                  <span>模拟 Agent 给我发私信</span>
                </button>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--wx-text-muted)]">
                  <span>外部脚本调用示例（支持从任意终端或子进程触发私信）</span>
                  <button
                    type="button"
                    onClick={() => void handleCopySnippet()}
                    className="inline-flex items-center gap-1 text-[#07C160] hover:underline cursor-pointer"
                  >
                    {copiedCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                    <span>{copiedCmd ? '已复制' : '复制命令'}</span>
                  </button>
                </div>
                <pre
                  className="overflow-x-auto rounded border px-2.5 py-1.5 font-mono text-[10.5px] leading-relaxed text-[var(--wx-text-secondary)]"
                  style={{
                    backgroundColor: 'var(--wx-card-bg)',
                    borderColor: 'var(--wx-border)'
                  }}
                >
                  {cliSnippet}
                </pre>
              </div>
            </div>
          </section>

          {/* Shortcuts */}
          <section
            className="wx-card rounded-lg border p-5 text-xs"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border)'
            }}
          >
            <div className="mb-3 flex items-center gap-2">
              <Keyboard className="h-4 w-4 text-[#07C160]" />
              <h2 className="text-sm font-semibold text-[var(--wx-text-primary)]">常用操作指南</h2>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11.5px] text-[var(--wx-text-secondary)]">
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>唤起 @ 成员选择浮层</span>
                <kbd className="font-mono font-semibold">@</kbd>
              </div>
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>消息右键操作（引用/日志）</span>
                <kbd className="font-mono font-semibold">Right Click</kbd>
              </div>
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>紧急终止当前群所有子进程</span>
                <kbd className="font-mono font-semibold text-rose-500">停止全部</kbd>
              </div>
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>查找聊天记录与文件</span>
                <kbd className="font-mono font-semibold">Ctrl+F</kbd>
              </div>
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>传入文件 / 文件夹 / 截图</span>
                <kbd className="font-mono font-semibold">拖拽 / Ctrl+V</kbd>
              </div>
              <div className="flex justify-between rounded px-2.5 py-1.5" style={{ backgroundColor: 'var(--wx-card-subtle)' }}>
                <span>切换新话题重置 Session</span>
                <kbd className="font-mono font-semibold">工具栏 · 新话题</kbd>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
};

const SettingToggleRow: React.FC<{
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ title, description, checked, onChange }) => (
  <div className="flex items-center justify-between gap-4 border-t pt-3.5" style={{ borderColor: 'var(--wx-border)' }}>
    <div>
      <div className="font-medium text-[var(--wx-text-primary)]">{title}</div>
      <div className="text-[11px] text-[var(--wx-text-muted)]">{description}</div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer ${
        checked ? 'bg-[#07C160]' : 'bg-black/20 dark:bg-white/20'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  </div>
);
