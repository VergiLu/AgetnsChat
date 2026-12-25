import React, { useEffect, useState } from 'react';
import { X, CheckCircle2, AlertTriangle, Info, XCircle } from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { SidebarRail } from './components/SidebarRail';
import { CliStartupBanner } from './components/CliStartupBanner';
import { GroupList } from './components/GroupList';
import { ChatArea } from './components/ChatArea';
import { HarnessWorkbench } from './components/HarnessWorkbench';
import { BridgeModeHeader, BridgeModeView } from './components/BridgeModeView';
import { CliDiagnostics } from './components/CliDiagnostics';
import { AgentDirectory } from './components/AgentDirectory';
import { SettingsPanel } from './components/SettingsPanel';
import { CreateGroupModal } from './components/CreateGroupModal';
import { RawLogModal } from './components/RawLogModal';
import { FolderVerifyModal } from './components/FolderVerifyModal';
import { ImageLightbox } from './components/ImageLightbox';
import { FilePreviewModal } from './components/FilePreviewModal';
import { ChatSearchModal } from './components/ChatSearchModal';
import { ForwardFileModal } from './components/ForwardFileModal';

export const App: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const appMode = useAppStore((s) => s.settings.appMode);
  const bridgeLayout = useAppStore((s) => s.settings.bridgeLayout);
  const harnessState = useAppStore((s) => s.harnessStatus.state);
  const initialize = useAppStore((s) => s.initialize);
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const pushToast = useAppStore((s) => s.pushToast);

  const filePreviewTarget = useAppStore((s) => s.filePreviewTarget);
  const closeFilePreview = useAppStore((s) => s.closeFilePreview);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const lightboxImage = useAppStore((s) => s.lightboxImage);
  const closeLightbox = useAppStore((s) => s.closeLightbox);
  const chatSearchOpen = useAppStore((s) => s.chatSearchOpen);
  const setChatSearchOpen = useAppStore((s) => s.setChatSearchOpen);
  const forwardAttachments = useAppStore((s) => s.forwardAttachments);
  const setForwardAttachments = useAppStore((s) => s.setForwardAttachments);
  const jumpToMessage = useAppStore((s) => s.jumpToMessage);
  const attachPathsToGroup = useAppStore((s) => s.attachPathsToGroup);

  const [harnessMounted, setHarnessMounted] = useState(false);

  const isBridgeMode = appMode === 'bridge';
  const showHarnessInGroup = !isBridgeMode && activeTab === 'harness';
  const showHarnessInBridge = isBridgeMode && bridgeLayout !== 'monitor_only';
  const showHarness = showHarnessInGroup || showHarnessInBridge;

  useEffect(() => {
    if (showHarness || harnessState === 'running' || harnessState === 'starting') {
      setHarnessMounted(true);
    }
  }, [showHarness, harnessState]);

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

  // Global Ctrl+F / Cmd+F opens WeChat Chat & File Search in Group Mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (useAppStore.getState().settings.appMode === 'group') {
          e.preventDefault();
          setChatSearchOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setChatSearchOpen]);

  const handleAttachPathToCurrentGroup = (targetPath: string) => {
    if (!activeGroupId) {
      pushToast('warning', '请先选择一个群聊或私聊会话');
      return;
    }
    void attachPathsToGroup(activeGroupId, [targetPath]).then((added) => {
      if (added.length > 0) {
        pushToast('success', `已将 ${added[0].name} 附带到当前输入框`);
      }
    });
  };

  const handleForwardSingleFile = (targetPath: string, name: string) => {
    const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() : undefined;
    const isImg = Boolean(ext && ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext));
    setForwardAttachments([
      {
        name,
        path: targetPath,
        kind: isImg ? 'image' : 'file',
        ext,
        source: 'forward'
      }
    ]);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Column 1: Left Navigation Rail (64px) */}
      <SidebarRail />

      {/* Right Main Area: Startup CLI Banner + Optional Bridge Header + Persistent Stage */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <CliStartupBanner />

        <div className="shrink-0">{isBridgeMode && <BridgeModeHeader />}</div>

        {/* Stable stage container keeps HarnessWorkbench webview alive across Group ⇄ Bridge switches */}
        <div key="workspace-stage" className="flex min-h-0 flex-1 overflow-hidden">
          {harnessMounted && (
            <div
              className={
                showHarness
                  ? showHarnessInBridge && bridgeLayout === 'split'
                    ? 'flex min-h-0 min-w-0 flex-1 overflow-hidden border-r'
                    : 'wx-view-enter flex min-h-0 min-w-0 flex-1 overflow-hidden'
                  : 'hidden'
              }
              style={{ borderColor: 'var(--wx-border)' }}
            >
              <HarnessWorkbench />
            </div>
          )}

          {isBridgeMode && bridgeLayout !== 'harness_full' && (
            <BridgeModeView layout={bridgeLayout} />
          )}

          {!isBridgeMode && activeTab !== 'harness' && (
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
      </div>

      {/* Modals & Lightbox */}
      <CreateGroupModal />
      <RawLogModal />
      <FolderVerifyModal />
      <ImageLightbox
        image={lightboxImage}
        onClose={closeLightbox}
        onForward={handleForwardSingleFile}
      />
      <FilePreviewModal
        target={filePreviewTarget}
        onClose={closeFilePreview}
        onAttachPath={handleAttachPathToCurrentGroup}
        onForward={handleForwardSingleFile}
      />
      <ChatSearchModal
        open={chatSearchOpen}
        currentGroupId={activeGroupId}
        onClose={() => setChatSearchOpen(false)}
        onJumpToMessage={(gid, mid) => void jumpToMessage(gid, mid)}
        onPreviewFile={(path) => openFilePreview({ path })}
      />
      <ForwardFileModal
        attachments={forwardAttachments}
        onClose={() => setForwardAttachments(null)}
        onForwarded={(count) => {
          pushToast('success', `已转发至 ${count} 个会话`);
        }}
      />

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
