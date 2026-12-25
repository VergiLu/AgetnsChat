import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  RefreshCw,
  FolderOpen,
  Eye,
  Share2,
  Paperclip,
  X,
  Folder,
  AlertTriangle,
  FileStack,
  FolderTree,
  Loader2
} from 'lucide-react';
import type { ChatFileItem, MessageAttachment } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { formatListTime } from '../utils/format';
import {
  formatFileSize,
  getFileBadgeInfo,
  getFileExtension,
  getPathBasename
} from '../utils/file-paths';
import { WorkspaceTreePanel } from './WorkspaceTreePanel';

export interface ChatFilesDrawerProps {
  groupId: string | null;
  groupName?: string;
  workspacePath?: string | null;
  embedded?: boolean;
  onClose?: () => void;
  onPreview: (path: string) => void;
  onOpenLightbox: (item: { path: string; name: string }) => void;
  onForward: (att: MessageAttachment) => void;
  onAttachPath?: (path: string) => void;
}

type FileCategoryFilter = 'all' | 'image' | 'code' | 'doc' | 'folder';
type DrawerSubTab = 'chat_files' | 'workspace';

const CATEGORY_TABS: Array<{ id: FileCategoryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image', label: '图片' },
  { id: 'code', label: '代码' },
  { id: 'doc', label: '文档' },
  { id: 'folder', label: '文件夹' }
];

export const ChatFilesDrawer: React.FC<ChatFilesDrawerProps> = ({
  groupId,
  groupName,
  workspacePath = null,
  embedded = false,
  onClose,
  onPreview,
  onOpenLightbox,
  onForward,
  onAttachPath
}) => {
  const agents = useAppStore((s) => s.agents);
  const messageSyncKey = useAppStore((s) => {
    if (!groupId) return '';
    const list = s.messagesByGroup[groupId];
    if (!list || list.length === 0) return '0';
    const last = list[list.length - 1];
    return `${list.length}:${last.messageId}:${last.status}`;
  });

  const [subTab, setSubTab] = useState<DrawerSubTab>('chat_files');
  const [category, setCategory] = useState<FileCategoryFilter>('all');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ChatFileItem[]>([]);
  const [loading, setLoading] = useState(false);

  const agentNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of agents) map.set(a.id, a.name);
    return map;
  }, [agents]);

  const loadFiles = useCallback(async () => {
    const api = window.agentChat?.files;
    if (!api) return;
    setLoading(true);
    try {
      const list = await api.listChatFiles(groupId);
      setItems(Array.isArray(list) ? list : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    if (subTab === 'chat_files') {
      void loadFiles();
    }
  }, [subTab, groupId, messageSyncKey, loadFiles]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      const isDir = item.kind === 'folder';
      const badge = getFileBadgeInfo(item.ext || getFileExtension(item.name), isDir);

      if (category === 'image' && item.kind !== 'image' && badge.category !== 'image') {
        return false;
      }
      if (category === 'folder' && !isDir) {
        return false;
      }
      if (category === 'code' && (isDir || badge.category !== 'code')) {
        return false;
      }
      if (category === 'doc' && (isDir || badge.category !== 'doc')) {
        return false;
      }

      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.path.toLowerCase().includes(q) ||
        (item.ext || '').toLowerCase().includes(q)
      );
    });
  }, [items, category, query]);

  const handleReveal = async (path: string) => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.revealInExplorer(path);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '原文件已移动或删除，已定位到所在上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法在文件管理器中定位');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handlePickWorkspace = async () => {
    const store = useAppStore.getState();
    const picked = await store.pickDirectory(workspacePath || undefined);
    if (picked && groupId) {
      await store.updateGroup(groupId, { workspacePath: picked });
    }
  };

  const handleAttachFallback = useCallback(
    async (filePath: string) => {
      if (onAttachPath) {
        onAttachPath(filePath);
        return;
      }
      if (!groupId) return;
      const store = useAppStore.getState();
      try {
        const inspected = await window.agentChat?.files?.inspectPaths([filePath]);
        if (inspected && inspected.length > 0) {
          store.addAttachments(groupId, inspected);
        } else {
          const name = getPathBasename(filePath);
          store.addAttachments(groupId, [{ name, path: filePath, kind: 'file' }]);
        }
        store.pushToast('success', `已将 ${getPathBasename(filePath)} 插入输入框`);
      } catch {
        const name = getPathBasename(filePath);
        store.addAttachments(groupId, [{ name, path: filePath, kind: 'file' }]);
      }
    },
    [groupId, onAttachPath]
  );

  const toAttachment = (item: ChatFileItem): MessageAttachment => ({
    name: item.name,
    path: item.path,
    kind: item.kind,
    size: item.size ?? undefined,
    ext: item.ext,
    exists: item.exists,
    source: item.source === 'agent_mention' ? 'agent' : 'picker'
  });

  const getSenderLabel = (item: ChatFileItem) => {
    if (item.senderType === 'user') return '我';
    if (item.senderType === 'system') return '系统';
    return agentNameMap.get(item.senderId) || item.senderId;
  };

  return (
    <div
      className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
        embedded ? '' : 'h-full w-[310px] border-l'
      }`}
      style={
        embedded
          ? undefined
          : {
              backgroundColor: 'var(--wx-drawer-bg)',
              borderColor: 'var(--wx-border)'
            }
      }
    >
      {/* Standalone Header when not embedded */}
      {!embedded && (
        <div
          className="flex h-[52px] shrink-0 items-center justify-between border-b px-3.5"
          style={{
            backgroundColor: 'var(--wx-sidebar-header)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold text-[var(--wx-text-primary)]">
              聊天文件与工作区
            </div>
            {groupName && (
              <div className="truncate text-[10.5px] text-[var(--wx-text-muted)]">{groupName}</div>
            )}
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {/* Sub-mode Toggle: 聊天文件 | 工作区目录 */}
      <div
        className="flex shrink-0 items-center gap-1 border-b px-2.5 py-2"
        style={{
          backgroundColor: 'var(--wx-card-subtle)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <button
          type="button"
          onClick={() => setSubTab('chat_files')}
          className={`flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
            subTab === 'chat_files'
              ? 'bg-[#07C160]/15 text-[#07C160]'
              : 'text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          <FileStack className="h-3.5 w-3.5" />
          <span>聊天文件</span>
          {items.length > 0 && (
            <span className="rounded-full bg-black/[0.07] dark:bg-white/10 px-1.5 text-[10px]">
              {items.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setSubTab('workspace')}
          className={`flex flex-1 items-center justify-center gap-1 rounded-md py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
            subTab === 'workspace'
              ? 'bg-[#07C160]/15 text-[#07C160]'
              : 'text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
          }`}
        >
          <FolderTree className="h-3.5 w-3.5" />
          <span>工作区树</span>
          {workspacePath && (
            <span className="h-1.5 w-1.5 rounded-full bg-[#07C160]" title="已绑定工作区" />
          )}
        </button>
      </div>

      {subTab === 'workspace' ? (
        <WorkspaceTreePanel
          workspacePath={workspacePath}
          onPickWorkspace={() => void handlePickWorkspace()}
          onPreview={onPreview}
          onAttachPath={(p) => void handleAttachFallback(p)}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {/* Search + Refresh */}
          <div className="shrink-0 space-y-2 border-b px-2.5 py-2" style={{ borderColor: 'var(--wx-border)' }}>
            <div className="flex items-center gap-1.5">
              <div
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1"
                style={{ backgroundColor: 'var(--wx-search-bg)' }}
              >
                <Search className="h-3 w-3 shrink-0 text-[var(--wx-text-muted)]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索聊天文件名称或路径..."
                  className="w-full bg-transparent text-[11.5px] text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="text-[var(--wx-text-muted)] hover:text-[var(--wx-text-primary)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => void loadFiles()}
                title="刷新文件索引"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-[#07C160]' : ''}`} />
              </button>
            </div>

            {/* Category Pills */}
            <div className="flex flex-wrap gap-1">
              {CATEGORY_TABS.map((tab) => {
                const active = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategory(tab.id)}
                    className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#07C160] text-white'
                        : 'bg-black/[0.05] dark:bg-white/[0.07] text-[var(--wx-text-secondary)] hover:bg-black/[0.09] dark:hover:bg-white/[0.12]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* File List */}
          <div className="flex-1 space-y-1.5 overflow-y-auto p-2.5">
            {loading && items.length === 0 ? (
              <div className="flex items-center justify-center gap-1.5 py-10 text-xs text-[var(--wx-text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[#07C160]" />
                <span>正在汇总聊天文件...</span>
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="py-10 text-center">
                <div className="text-xs font-medium text-[var(--wx-text-secondary)]">
                  {items.length === 0 ? '暂无聊天文件记录' : '没有匹配的文件'}
                </div>
                <p className="mt-1 px-3 text-[11px] leading-relaxed text-[var(--wx-text-muted)]">
                  {items.length === 0
                    ? '拖入文件/截图、粘贴图片或让 Agent 在回复中提及代码路径后，都会自动归档在此处。'
                    : '尝试切换分类标签或清除搜索词。'}
                </p>
              </div>
            ) : (
              filteredItems.map((item) => {
                const isDir = item.kind === 'folder';
                const isImage = item.kind === 'image';
                const badge = getFileBadgeInfo(item.ext || getFileExtension(item.name), isDir);

                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      if (isDir) {
                        void handleReveal(item.path);
                      } else if (isImage) {
                        onOpenLightbox({ path: item.path, name: item.name });
                      } else {
                        onPreview(item.path);
                      }
                    }}
                    title={item.path}
                    className="wx-card wx-card-interactive group/item rounded-lg border p-2 transition-colors cursor-pointer"
                    style={{
                      backgroundColor: 'var(--wx-card-bg)',
                      borderColor: 'var(--wx-border)'
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {/* Extension Badge */}
                      <div
                        className="flex h-8 w-8 shrink-0 flex-col items-center justify-center rounded-[5px] shadow-sm"
                        style={{ backgroundColor: badge.bg, color: badge.fg }}
                      >
                        {isDir ? <Folder className="h-3.5 w-3.5" /> : null}
                        <span className="text-[9px] font-bold leading-none">{badge.label}</span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-[12px] font-medium text-[var(--wx-text-primary)]">
                            {item.name}
                          </span>
                          {!item.exists && (
                            <span title="原路径当前不存在">
                              <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
                            </span>
                          )}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-[var(--wx-text-muted)]">
                          <span
                            className={`rounded px-1 py-[0.5px] font-medium ${
                              item.source === 'agent_mention'
                                ? 'bg-sky-500/12 text-sky-600 dark:text-sky-300'
                                : 'bg-[#07C160]/12 text-[#059669] dark:text-[#4ADE80]'
                            }`}
                          >
                            {item.source === 'agent_mention' ? 'Agent 提及' : '附件'}
                          </span>
                          <span>{getSenderLabel(item)}</span>
                          {item.size != null && !isDir && (
                            <span className="font-mono">{formatFileSize(item.size)}</span>
                          )}
                          <span className="ml-auto">{formatListTime(item.createdAt)}</span>
                        </div>
                      </div>
                    </div>

                    {/* Quick Action Strip */}
                    <div
                      className="mt-1.5 flex items-center justify-end gap-1 border-t pt-1.5 text-[10.5px]"
                      style={{ borderColor: 'var(--wx-border)' }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => void handleReveal(item.path)}
                        title="在资源管理器中溯源定位"
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[var(--wx-text-secondary)] hover:bg-[#07C160]/15 hover:text-[#07C160] transition-colors cursor-pointer"
                      >
                        <FolderOpen className="h-3 w-3" />
                        <span>定位</span>
                      </button>

                      {!isDir && (
                        <button
                          type="button"
                          onClick={() =>
                            isImage
                              ? onOpenLightbox({ path: item.path, name: item.name })
                              : onPreview(item.path)
                          }
                          title="快速预览"
                          className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          <Eye className="h-3 w-3" />
                          <span>预览</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onForward(toAttachment(item))}
                        title="转发给其他 Agent / 群"
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                      >
                        <Share2 className="h-3 w-3" />
                        <span>转发</span>
                      </button>

                      {onAttachPath && (
                        <button
                          type="button"
                          onClick={() => onAttachPath(item.path)}
                          title="插入输入框"
                          className="rounded p-1 text-[var(--wx-text-secondary)] hover:bg-[#07C160]/15 hover:text-[#07C160] transition-colors cursor-pointer"
                        >
                          <Paperclip className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
