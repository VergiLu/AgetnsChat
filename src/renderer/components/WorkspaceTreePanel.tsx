import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  RefreshCw,
  Eye,
  EyeOff,
  Paperclip,
  ExternalLink,
  Copy,
  FileCode2,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  Loader2,
  Search,
  FolderSync
} from 'lucide-react';
import type { WorkspaceTreeNode } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard } from '../utils/format';
import {
  formatFileSize,
  getFileBadgeInfo,
  getFileExtension,
  getPathBasename
} from '../utils/file-paths';

export interface WorkspaceTreePanelProps {
  workspacePath: string | null;
  onPickWorkspace: () => void;
  onPreview: (path: string) => void;
  onAttachPath: (path: string) => void;
}

interface MenuState {
  x: number;
  y: number;
  node: WorkspaceTreeNode;
}

export const WorkspaceTreePanel: React.FC<WorkspaceTreePanelProps> = ({
  workspacePath,
  onPickWorkspace,
  onPreview,
  onAttachPath
}) => {
  const [childrenByDir, setChildrenByDir] = useState<Record<string, WorkspaceTreeNode[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState('');
  const [rootError, setRootError] = useState<string | null>(null);
  const [menuState, setMenuState] = useState<MenuState | null>(null);

  const loadDir = useCallback(
    async (dirPath: string, hiddenFlag: boolean) => {
      const api = window.agentChat?.files;
      if (!api) return;
      setLoadingDirs((prev) => ({ ...prev, [dirPath]: true }));
      try {
        const entries = await api.listDir(dirPath, { showHidden: hiddenFlag });
        setChildrenByDir((prev) => ({ ...prev, [dirPath]: entries ?? [] }));
        if (dirPath === workspacePath) setRootError(null);
      } catch (err) {
        if (dirPath === workspacePath) {
          setRootError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setLoadingDirs((prev) => ({ ...prev, [dirPath]: false }));
      }
    },
    [workspacePath]
  );

  // Reload root whenever workspacePath or showHidden changes
  useEffect(() => {
    setChildrenByDir({});
    setExpandedDirs({});
    setRootError(null);
    if (!workspacePath) return;
    void loadDir(workspacePath, showHidden);
  }, [workspacePath, showHidden, loadDir]);

  // Close context menu on outside click/scroll/Escape
  useEffect(() => {
    if (!menuState) return;
    const close = () => setMenuState(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuState(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuState]);

  const handleReveal = useCallback(async (targetPath: string) => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.revealInExplorer(targetPath);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '目标已移动或删除，已定位到所在上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法在文件管理器中打开');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const handleOpenDefault = useCallback(async (targetPath: string) => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.openFile(targetPath);
      if (!res?.ok) {
        pushToast('error', res?.error || '默认程序打开失败');
      }
    } catch (err) {
      pushToast('error', `打开失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const handleToggleDir = (node: WorkspaceTreeNode) => {
    const isExpanded = Boolean(expandedDirs[node.path]);
    const nextExpanded = !isExpanded;
    setExpandedDirs((prev) => ({ ...prev, [node.path]: nextExpanded }));
    if (nextExpanded && !childrenByDir[node.path]) {
      void loadDir(node.path, showHidden);
    }
  };

  const handleRefresh = () => {
    if (!workspacePath) return;
    setChildrenByDir({});
    setExpandedDirs({});
    void loadDir(workspacePath, showHidden);
  };

  if (!workspacePath) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#07C160]/12 text-[#07C160]">
          <FolderOpen className="h-6 w-6" />
        </div>
        <div>
          <div className="text-xs font-semibold text-[var(--wx-text-primary)]">尚未绑定工作区目录</div>
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--wx-text-muted)]">
            绑定本地项目目录后，可直接在此浏览文件树、快速预览代码，并一键附带发给 Agent 分析。
          </p>
        </div>
        <button
          type="button"
          onClick={onPickWorkspace}
          className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] shadow-sm cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          <span>绑定工作区目录</span>
        </button>
      </div>
    );
  }

  const rootNodes = childrenByDir[workspacePath] ?? [];
  const rootLoading = Boolean(loadingDirs[workspacePath]);
  const query = filter.trim().toLowerCase();

  const renderNodeIcon = (node: WorkspaceTreeNode, expanded: boolean) => {
    if (node.isDirectory) {
      return expanded ? (
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
      ) : (
        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
      );
    }
    const ext = node.ext || getFileExtension(node.name);
    const badge = getFileBadgeInfo(ext, false);
    if (badge.category === 'image') {
      return <ImageIcon className="h-3.5 w-3.5 shrink-0" style={{ color: badge.bg }} />;
    }
    if (badge.category === 'code') {
      return <FileCode2 className="h-3.5 w-3.5 shrink-0" style={{ color: badge.bg }} />;
    }
    if (badge.category === 'doc') {
      return <FileText className="h-3.5 w-3.5 shrink-0" style={{ color: badge.bg }} />;
    }
    return <FileIcon className="h-3.5 w-3.5 shrink-0" style={{ color: badge.bg }} />;
  };

  const renderNodes = (nodes: WorkspaceTreeNode[], depth: number): React.ReactNode => {
    const visible = query
      ? nodes.filter(
          (n) =>
            n.name.toLowerCase().includes(query) ||
            (n.isDirectory && Boolean(expandedDirs[n.path]))
        )
      : nodes;

    return visible.map((node) => {
      const expanded = Boolean(expandedDirs[node.path]);
      const isLoading = Boolean(loadingDirs[node.path]);
      const children = childrenByDir[node.path] ?? [];

      return (
        <React.Fragment key={node.path}>
          <div
            onClick={() => {
              if (node.isDirectory) {
                handleToggleDir(node);
              } else {
                onPreview(node.path);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenuState({ x: e.clientX, y: e.clientY, node });
            }}
            title={`${node.path}${node.size != null && !node.isDirectory ? ` (${formatFileSize(node.size)})` : ''}`}
            style={{ paddingLeft: `${8 + depth * 13}px` }}
            className="group/row flex items-center gap-1.5 rounded-[5px] py-1 pr-1.5 text-[12px] text-[var(--wx-text-primary)] hover:bg-black/[0.05] dark:hover:bg-white/[0.07] transition-colors cursor-pointer select-none"
          >
            {/* Expand Chevron */}
            <span className="flex h-4 w-3.5 shrink-0 items-center justify-center text-[var(--wx-text-muted)]">
              {node.isDirectory ? (
                isLoading ? (
                  <Loader2 className="h-3 w-3 animate-spin text-[#07C160]" />
                ) : expanded ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )
              ) : null}
            </span>

            {renderNodeIcon(node, expanded)}

            <span className="min-w-0 flex-1 truncate">{node.name}</span>

            {/* Hover Quick Actions */}
            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100">
              {!node.isDirectory && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPreview(node.path);
                  }}
                  title="站内快速预览"
                  className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/10 dark:hover:bg-white/15 hover:text-[var(--wx-text-primary)] cursor-pointer"
                >
                  <Eye className="h-3 w-3" />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onAttachPath(node.path);
                }}
                title="插入到当前输入框"
                className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-[#07C160]/15 hover:text-[#07C160] cursor-pointer"
              >
                <Paperclip className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleReveal(node.path);
                }}
                title="在文件管理器中定位"
                className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-[#07C160]/15 hover:text-[#07C160] cursor-pointer"
              >
                <FolderOpen className="h-3 w-3" />
              </button>
            </div>
          </div>

          {node.isDirectory && expanded && (
            <div>
              {children.length === 0 && !isLoading ? (
                <div
                  style={{ paddingLeft: `${28 + depth * 13}px` }}
                  className="py-1 text-[10.5px] italic text-[var(--wx-text-muted)]"
                >
                  (空目录)
                </div>
              ) : (
                renderNodes(children, depth + 1)
              )}
            </div>
          )}
        </React.Fragment>
      );
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Workspace Header Strip */}
      <div
        className="flex shrink-0 items-center justify-between gap-1 border-b px-2.5 py-2"
        style={{
          backgroundColor: 'var(--wx-card-subtle)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5" title={workspacePath}>
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#07C160]" />
          <span className="truncate text-[11.5px] font-semibold text-[var(--wx-text-primary)]">
            {getPathBasename(workspacePath)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setShowHidden((v) => !v)}
            title={showHidden ? '隐藏忽略目录与隐藏文件' : '显示隐藏文件与构建目录'}
            className={`rounded p-1 transition-colors cursor-pointer ${
              showHidden
                ? 'bg-[#07C160]/15 text-[#07C160]'
                : 'text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10'
            }`}
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={handleRefresh}
            title="刷新目录树"
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rootLoading ? 'animate-spin text-[#07C160]' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => void handleReveal(workspacePath)}
            title="在资源管理器中打开根目录"
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 hover:text-[#07C160] transition-colors cursor-pointer"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onPickWorkspace}
            title="切换工作区目录"
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <FolderSync className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter Input */}
      <div className="shrink-0 px-2.5 pt-2 pb-1.5">
        <div
          className="flex items-center gap-1.5 rounded-md px-2 py-1"
          style={{ backgroundColor: 'var(--wx-search-bg)' }}
        >
          <Search className="h-3 w-3 shrink-0 text-[var(--wx-text-muted)]" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="筛选当前已展开文件..."
            className="w-full bg-transparent text-[11.5px] text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
          />
        </div>
      </div>

      {/* Tree Content */}
      <div className="flex-1 overflow-y-auto px-1.5 pb-3">
        {rootLoading && rootNodes.length === 0 ? (
          <div className="flex items-center justify-center gap-1.5 py-8 text-[11.5px] text-[var(--wx-text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#07C160]" />
            <span>正在读取目录...</span>
          </div>
        ) : rootError ? (
          <div className="px-3 py-6 text-center text-[11px] text-rose-500">{rootError}</div>
        ) : rootNodes.length === 0 ? (
          <div className="px-3 py-6 text-center text-[11px] text-[var(--wx-text-muted)]">
            目录为空
          </div>
        ) : (
          renderNodes(rootNodes, 0)
        )}
      </div>

      {/* Context Menu */}
      {menuState &&
        createPortal(
          <div
            className="wx-popover-in fixed z-[80] min-w-[186px] rounded-md border py-1 text-xs"
            style={{
              left: Math.min(menuState.x, window.innerWidth - 200),
              top: Math.min(menuState.y, window.innerHeight - 210),
              backgroundColor: 'var(--wx-popover-bg)',
              borderColor: 'var(--wx-border-strong)',
              transformOrigin: 'top left'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="truncate border-b px-3 py-1.5 text-[10.5px] text-[var(--wx-text-muted)]"
              style={{ borderColor: 'var(--wx-border)' }}
            >
              {menuState.node.name}
            </div>

            {!menuState.node.isDirectory && (
              <button
                type="button"
                onClick={() => {
                  const p = menuState.node.path;
                  setMenuState(null);
                  onPreview(p);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5 text-sky-500" />
                <span>站内快速预览</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const p = menuState.node.path;
                setMenuState(null);
                onAttachPath(p);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <Paperclip className="h-3.5 w-3.5 text-[#07C160]" />
              <span>插入到当前输入框</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const p = menuState.node.path;
                setMenuState(null);
                void handleReveal(p);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#07C160]" />
              <span>在文件管理器中定位</span>
            </button>

            {!menuState.node.isDirectory && (
              <button
                type="button"
                onClick={() => {
                  const p = menuState.node.path;
                  setMenuState(null);
                  void handleOpenDefault(p);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5 text-[var(--wx-text-secondary)]" />
                <span>默认程序打开</span>
              </button>
            )}

            <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />

            <button
              type="button"
              onClick={() => {
                const p = menuState.node.path;
                setMenuState(null);
                void copyToClipboard(p).then((ok) => {
                  if (ok) useAppStore.getState().pushToast('success', '已复制绝对路径');
                });
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5 text-[var(--wx-text-secondary)]" />
              <span>复制路径</span>
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};
