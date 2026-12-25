import React from 'react';
import {
  MessageSquare,
  Sparkles,
  Users,
  Cpu,
  Settings,
  Sun,
  Moon
} from 'lucide-react';
import appIconUrl from '../assets/app-icon.svg';
import { useAppStore, type NavTab } from '../store/useAppStore';

const PRIMARY_TABS: NavTab[] = ['chats', 'harness', 'agents', 'diagnostics'];

export const SidebarRail: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const theme = useAppStore((s) => s.settings.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const providers = useAppStore((s) => s.providers);
  const groups = useAppStore((s) => s.groups);
  const cliCheckingAll = useAppStore((s) => s.cliCheckingAll);
  const harnessState = useAppStore((s) => s.harnessStatus.state);

  const enabledProviders = providers.filter((p) => p.enabled);
  const readyCount = enabledProviders.filter((p) => p.status === 'ready').length;
  const totalEnabled = enabledProviders.length || providers.length;

  const hasError = enabledProviders.some((p) => p.status === 'not_found');
  const hasWarning = enabledProviders.some((p) => p.status === 'needs_auth');
  const isChecking = cliCheckingAll || enabledProviders.some((p) => p.status === 'checking');

  const totalUnread = groups.reduce((acc, g) => acc + (g.muted ? 0 : g.unreadCount || 0), 0);
  const activeRunCount = groups.reduce((acc, g) => acc + (g.activeAgentIds?.length || 0), 0);
  const primaryActiveIndex = PRIMARY_TABS.indexOf(activeTab);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: React.ReactNode;
  }> = [
    {
      id: 'chats',
      label: '群聊消息',
      icon: MessageSquare,
      badge:
        totalUnread > 0 ? (
          <span className="absolute -top-1 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#FA5151] text-white text-[10px] font-semibold flex items-center justify-center leading-none shadow-sm">
            {totalUnread > 99 ? '99+' : totalUnread}
          </span>
        ) : activeRunCount > 0 ? (
          <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#07C160] ring-2 ring-[var(--wx-rail-bg)] animate-pulse" />
        ) : null
    },
    {
      id: 'harness',
      label: 'DeepSeek Harness 工作台',
      icon: Sparkles,
      badge:
        harnessState === 'running' ? (
          <span
            className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#07C160] ring-2 ring-[var(--wx-rail-bg)]"
            title="Harness 工作台运行中"
          />
        ) : harnessState === 'starting' ? (
          <span
            className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-sky-400 ring-2 ring-[var(--wx-rail-bg)] animate-pulse"
            title="Harness 启动中"
          />
        ) : harnessState === 'error' ? (
          <span
            className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#FA5151] ring-2 ring-[var(--wx-rail-bg)]"
            title="Harness 启动异常"
          />
        ) : null
    },
    {
      id: 'agents',
      label: 'Agent 通讯录',
      icon: Users
    },
    {
      id: 'diagnostics',
      label: 'CLI 诊断中心',
      icon: Cpu,
      badge: hasError ? (
        <span
          className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#FA5151] ring-2 ring-[var(--wx-rail-bg)]"
          title="存在未找到的 CLI"
        />
      ) : hasWarning ? (
        <span
          className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-[var(--wx-rail-bg)]"
          title="存在需要登录/配置的 CLI"
        />
      ) : isChecking ? (
        <span
          className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-sky-400 ring-2 ring-[var(--wx-rail-bg)] animate-pulse"
          title="CLI 检测中"
        />
      ) : null
    }
  ];

  return (
    <aside
      className="flex h-full w-[64px] shrink-0 flex-col items-center justify-between py-4 select-none"
      style={{ backgroundColor: 'var(--wx-rail-bg)' }}
    >
      <div className="flex w-full flex-col items-center gap-6">
        {/* Bespoke Brand Icon + Ready CLI Pill */}
        <button
          type="button"
          onClick={() => setActiveTab('diagnostics')}
          className="wx-pressable group relative flex flex-col items-center cursor-pointer"
          title={`AgentsChat · 当前就绪 CLI: ${readyCount}/${totalEnabled}（点击查看诊断）`}
        >
          <div className="relative flex h-10 w-10 items-center justify-center rounded-[10px] transition-all duration-200 group-hover:scale-105 group-hover:shadow-[0_0_16px_rgba(7,193,96,0.45)]">
            <img
              src={appIconUrl}
              alt="AgentsChat"
              draggable={false}
              className="h-10 w-10 rounded-[10px] object-contain drop-shadow-sm"
            />
          </div>
          <span
            className={`mt-1.5 rounded-full px-1.5 py-[1px] text-[10px] font-semibold leading-tight tracking-tight transition-colors ${
              isChecking
                ? 'bg-sky-500/20 text-sky-300'
                : readyCount === totalEnabled && totalEnabled > 0
                  ? 'bg-[#07C160]/20 text-[#4ADE80]'
                  : hasError
                    ? 'bg-rose-500/25 text-rose-300'
                    : 'bg-amber-500/25 text-amber-300'
            }`}
          >
            {isChecking ? '...' : `${readyCount}/${totalEnabled}`}
          </span>
        </button>

        {/* Primary Tabs with Sliding Vertical Active Indicator */}
        <nav className="relative flex w-full flex-col items-center gap-3">
          <span
            aria-hidden
            className="pointer-events-none absolute left-0 top-[9px] h-[22px] w-[3px] rounded-r-full bg-[#07C160] shadow-[0_0_8px_rgba(7,193,96,0.65)] transition-all duration-200"
            style={{
              transitionTimingFunction: 'var(--wx-ease-out)',
              opacity: primaryActiveIndex >= 0 ? 1 : 0,
              transform: `translateY(${Math.max(0, primaryActiveIndex) * 52}px)`
            }}
          />

          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={item.label}
                className={`wx-pressable group relative flex h-10 w-10 items-center justify-center rounded-lg cursor-pointer ${
                  active
                    ? 'bg-white/12 text-[#07C160]'
                    : 'text-[var(--wx-rail-icon)] hover:bg-white/[0.06] hover:text-[var(--wx-rail-icon-hover)]'
                }`}
              >
                <Icon className="h-[21px] w-[21px] transition-transform duration-150 group-hover:scale-105" />
                {item.badge}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Controls: Theme Toggle + Settings */}
      <div className="relative flex w-full flex-col items-center gap-3">
        <button
          type="button"
          onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
          title={theme === 'light' ? '切换深色模式' : '切换浅色微信模式'}
          className="wx-pressable group flex h-10 w-10 items-center justify-center rounded-lg text-[var(--wx-rail-icon)] hover:bg-white/[0.06] hover:text-[var(--wx-rail-icon-hover)] cursor-pointer"
        >
          {theme === 'light' ? (
            <Moon className="h-[19px] w-[19px] transition-transform duration-200 group-hover:-rotate-12" />
          ) : (
            <Sun className="h-[19px] w-[19px] transition-transform duration-200 group-hover:rotate-45" />
          )}
        </button>

        <div className="relative flex w-full items-center justify-center">
          <span
            aria-hidden
            className="pointer-events-none absolute left-0 h-[22px] w-[3px] rounded-r-full bg-[#07C160] shadow-[0_0_8px_rgba(7,193,96,0.65)] transition-all duration-200"
            style={{
              transitionTimingFunction: 'var(--wx-ease-out)',
              opacity: activeTab === 'settings' ? 1 : 0,
              transform: activeTab === 'settings' ? 'scaleY(1)' : 'scaleY(0.4)'
            }}
          />
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            title="系统设置"
            className={`wx-pressable group flex h-10 w-10 items-center justify-center rounded-lg cursor-pointer ${
              activeTab === 'settings'
                ? 'bg-white/12 text-[#07C160]'
                : 'text-[var(--wx-rail-icon)] hover:bg-white/[0.06] hover:text-[var(--wx-rail-icon-hover)]'
            }`}
          >
            <Settings className="h-[19px] w-[19px] transition-transform duration-200 group-hover:rotate-45" />
          </button>
        </div>
      </div>
    </aside>
  );
};
