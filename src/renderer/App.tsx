import React, { useEffect, useState } from 'react';
import { X, CheckCircle2, AlertTriangle, Info, XCircle } from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { SidebarRail } from './components/SidebarRail';
import { CliStartupBanner } from './components/CliStartupBanner';
import { GroupList } from './components/GroupList';
import { ChatArea } from './components/ChatArea';
import { HarnessWorkbench } from './components/HarnessWorkbench';
import { CliDiagnostics } from './components/CliDiagnostics';
import { AgentDirectory } from './components/AgentDirectory';
import { SettingsPanel } from './components/SettingsPanel';
import { CreateGroupModal } from './components/CreateGroupModal';
import { RawLogModal } from './components/RawLogModal';
import { FolderVerifyModal } from './components/FolderVerifyModal';

export const App: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab);
  const harnessState = useAppStore((s) => s.harnessStatus.state);
  const initialize = useAppStore((s) => s.initialize);
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const [harnessMounted, setHarnessMounted] = useState(false);

  useEffect(() => {
    if (activeTab === 'harness' || harnessState === 'running' || harnessState === 'starting') {
      setHarnessMounted(true);
    }
  }, [activeTab, harnessState]);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let mounted = true;
    initialize().then((unsub) => {
      if (mounted) {
        cleanup = unsub;
      } else {
        unsub();
      }
    });
    return () => {
      mounted = false;
      cleanup?.();
    };
  }, [initialize]);

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Column 1: Left Navigation Rail (64px) */}
      <SidebarRail />

      {/* Right Main Area: Startup CLI Banner + Active View */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <CliStartupBanner />

        {harnessMounted && (
          <div
            className={
              activeTab === 'harness'
                ? 'wx-view-enter flex min-h-0 flex-1 overflow-hidden'
                : 'hidden'
            }
          >
            <HarnessWorkbench />
          </div>
        )}

        {activeTab !== 'harness' && (
          <div key={activeTab} className="wx-view-enter flex min-h-0 flex-1 overflow-hidden">
            {activeTab === 'chats' && (
              <>
                <GroupList />
                <ChatArea />
              </>
            )}

            {activeTab === 'agents' && <AgentDirectory />}

            {activeTab === 'diagnostics' && <CliDiagnostics />}

            {activeTab === 'settings' && <SettingsPanel />}
          </div>
        )}
      </div>

      {/* Modals */}
      <CreateGroupModal />
      <RawLogModal />
      <FolderVerifyModal />

      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div className="pointer-events-none fixed bottom-5 right-5 z-50 flex flex-col gap-2">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="wx-toast-in pointer-events-auto flex max-w-[360px] items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: 'var(--wx-popover-bg)',
                borderColor: 'var(--wx-border-strong)',
                color: 'var(--wx-text-primary)'
              }}
            >
              {toast.level === 'success' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[#07C160]" />
              ) : toast.level === 'warning' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              ) : toast.level === 'error' ? (
                <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-sky-500" />
              )}
              <span className="flex-1 leading-snug">{toast.text}</span>
              {toast.action && (
                <button
                  type="button"
                  onClick={() => {
                    toast.action?.onClick();
                    dismissToast(toast.id);
                  }}
                  className="shrink-0 rounded bg-[#07C160] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
                >
                  {toast.action.label}
                </button>
              )}
              <button
                type="button"
                onClick={() => dismissToast(toast.id)}
                className="shrink-0 rounded p-0.5 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
