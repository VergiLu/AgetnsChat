import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Search,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  FolderOpen,
  Loader2,
  ArrowUpRight
} from 'lucide-react';
import type { SearchMessageHit } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar } from './AgentAvatar';
import { escapeRegExp, formatListTime, truncatePreview } from '../utils/format';
import { getPathBasename } from '../utils/file-paths';

export interface ChatSearchModalProps {
  open: boolean;
  currentGroupId: string | null;
  onClose: () => void;
  onJumpToMessage: (groupId: string, messageId: string) => void;
  onPreviewFile: (path: string) => void;
}

type SearchFilter = 'all' | 'files' | 'images';
type SearchScope = 'current' | 'all';

const FILTER_TABS: Array<{ id: SearchFilter; label: string }> = [
  { id: 'all', label: '全部记录' },
  { id: 'files', label: '文件' },
  { id: 'images', label: '图片' }
];

function renderHighlightedSnippet(text: string, query: string): React.ReactNode {
  const cleaned = truncatePreview(text, 160);
  const q = query.trim();
  if (!q) return cleaned;

  const re = new RegExp(`(${escapeRegExp(q)})`, 'gi');
  const parts = cleaned.split(re);
  if (parts.length <= 1) return cleaned;

  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={idx}
        className="rounded bg-[#07C160]/25 px-0.5 font-medium text-[var(--wx-text-primary)]"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const ChatSearchModal: React.FC<ChatSearchModalProps> = ({
  open,
  currentGroupId,
  onClose,
  onJumpToMessage,
  onPreviewFile
}) => {
  const agents = useAppStore((s) => s.agents);
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [scope, setScope] = useState<SearchScope>(currentGroupId ? 'current' : 'all');
  const [hits, setHits] = useState<SearchMessageHit[]>([]);
  const [loading, setLoading] = useState(false);

  const agentMap = useMemo(() => {
    const map = new Map<string, (typeof agents)[number]>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  // Reset scope and focus input when opened
  useEffect(() => {
    if (!open) return;
    setScope(currentGroupId ? 'current' : 'all');
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, currentGroupId]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Debounced search query
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (filter === 'all' && !trimmed) {
      setHits([]);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      window.agentChat?.files
        ?.searchMessages({
          query: trimmed,
          groupId: scope === 'current' ? currentGroupId : null,
          filter,
          limit: 80
        })
        .then((res) => {
          if (!cancelled) {
            setHits(Array.isArray(res) ? res : []);
          }
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, filter, scope, currentGroupId]);

  if (!open) return null;

  const handleRevealFile = async (e: React.MouseEvent, filePath: string) => {
    e.stopPropagation();
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.revealInExplorer(filePath);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '原文件已移动或删除，已定位到上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法在文件管理器中定位');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="wx-modal-panel flex h-[560px] max-h-[84vh] w-full max-w-[660px] flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border-strong)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header & Search Box */}
        <div
          className="border-b px-4 pt-3.5 pb-3"
          style={{
            backgroundColor: 'var(--wx-sidebar-header)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Search className="h-4 w-4 text-[#07C160]" />
              <h2 className="text-[14.5px] font-semibold text-[var(--wx-text-primary)]">
                查找聊天记录与文件
              </h2>
              <span className="rounded bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-[var(--wx-text-muted)]">
                Ctrl+F
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            className="flex items-center gap-2 rounded-lg border px-3 py-2 focus-within:border-[#07C160]"
            style={{
              backgroundColor: 'var(--wx-card-bg)',
              borderColor: 'var(--wx-border-strong)'
            }}
          >
            <Search className="h-4 w-4 shrink-0 text-[var(--wx-text-muted)]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入关键词、文件名或代码路径..."
              className="w-full bg-transparent text-[13px] text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="rounded p-0.5 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Scope + Filter Row */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {FILTER_TABS.map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#07C160] text-white'
                        : 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--wx-text-secondary)] hover:bg-black/[0.09] dark:hover:bg-white/[0.12]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div
              className="inline-flex rounded-md p-0.5 text-[11px]"
              style={{ backgroundColor: 'var(--wx-search-bg)' }}
            >
              <button
                type="button"
                disabled={!currentGroupId}
                onClick={() => setScope('current')}
                className={`rounded px-2.5 py-0.5 font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  scope === 'current'
                    ? 'bg-[var(--wx-card-bg)] text-[#07C160] shadow-sm'
                    : 'text-[var(--wx-text-secondary)]'
                }`}
              >
                当前会话
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`rounded px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  scope === 'all'
                    ? 'bg-[var(--wx-card-bg)] text-[#07C160] shadow-sm'
                    : 'text-[var(--wx-text-secondary)]'
                }`}
              >
                全部会话
              </button>
            </div>
          </div>
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto p-3">
          {loading ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-[var(--wx-text-muted)]">
              <Loader2 className="h-5 w-5 animate-spin text-[#07C160]" />
              <span>正在检索聊天记录...</span>
            </div>
          ) : filter === 'all' && !query.trim() ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[var(--wx-text-muted)]">
              <MessageSquare className="h-8 w-8 opacity-35" />
              <div className="text-xs font-medium text-[var(--wx-text-secondary)]">
                快速搜索消息内容、代码片段或文件
              </div>
              <p className="text-[11px]">
                输入任意关键词开始检索，或直接点击上方「文件 / 图片」查看全部归档附件。
              </p>
            </div>
          ) : hits.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center text-xs text-[var(--wx-text-muted)]">
              <span>未找到匹配的消息或文件</span>
              {scope === 'current' && (
                <button
                  type="button"
                  onClick={() => setScope('all')}
                  className="mt-1 text-[11.5px] font-medium text-[#07C160] hover:underline cursor-pointer"
                >
                  扩大范围至「全部会话」再找一次
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="px-1 pb-1 text-[11px] text-[var(--wx-text-muted)]">
                找到 {hits.length} 条相关记录
              </div>
              {hits.map((hit) => {
                const msg = hit.message;
                const isUser = msg.senderType === 'user';
                const agent = !isUser ? agentMap.get(msg.senderId) : undefined;
                const senderName = isUser
                  ? '我'
                  : msg.senderType === 'system'
                    ? '系统'
                    : agent?.name || msg.senderId;

                const attachments = msg.metadata?.attachments ?? [];
                const refFiles = msg.metadata?.referencedFiles ?? [];

                return (
                  <div
                    key={`${hit.groupId}:${msg.messageId}`}
                    onClick={() => {
                      onJumpToMessage(hit.groupId, msg.messageId);
                      onClose();
                    }}
                    className="group/hit flex items-start gap-2.5 rounded-lg border p-2.5 transition-colors hover:border-[#07C160]/50 hover:bg-[#07C160]/[0.05] cursor-pointer"
                    style={{
                      borderColor: 'var(--wx-border)',
                      backgroundColor: 'var(--wx-card-bg)'
                    }}
                  >
                    <AgentAvatar
                      name={senderName}
                      color={agent?.color}
                      isUser={isUser}
                      size="sm"
                      className="mt-0.5"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-[var(--wx-text-primary)]">
                            {senderName}
                          </span>
                          {scope === 'all' && (
                            <span className="truncate rounded bg-black/[0.06] dark:bg-white/10 px-1.5 py-[1px] text-[10px] text-[var(--wx-text-muted)]">
                              {hit.groupKind === 'direct' ? '私聊 · ' : ''}
                              {hit.groupName}
                            </span>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] text-[var(--wx-text-muted)]">
                          <span>{formatListTime(msg.createdAt)}</span>
                          <ArrowUpRight className="h-3.5 w-3.5 text-[#07C160] opacity-0 transition-opacity group-hover/hit:opacity-100" />
                        </div>
                      </div>

                      {msg.content && (
                        <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--wx-text-secondary)]">
                          {renderHighlightedSnippet(msg.content, query)}
                        </p>
                      )}

                      {/* Attached / Referenced Files Strip */}
                      {(attachments.length > 0 || refFiles.length > 0) && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {attachments.slice(0, 4).map((att) => (
                            <span
                              key={att.path}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (att.kind === 'folder') {
                                  void handleRevealFile(e, att.path);
                                } else {
                                  onPreviewFile(att.path);
                                }
                              }}
                              title={`点击预览 ${att.path}`}
                              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] text-[var(--wx-text-primary)] hover:border-[#07C160] hover:text-[#07C160] transition-colors"
                              style={{
                                borderColor: 'var(--wx-border-strong)',
                                backgroundColor: 'var(--wx-card-subtle)'
                              }}
                            >
                              {att.kind === 'image' ? (
                                <ImageIcon className="h-3 w-3 text-[#07C160]" />
                              ) : att.kind === 'folder' ? (
                                <FolderOpen className="h-3 w-3 text-amber-500" />
                              ) : (
                                <FileText className="h-3 w-3 text-sky-500" />
                              )}
                              <span className="max-w-[170px] truncate">{att.name}</span>
                            </span>
                          ))}

                          {attachments.length === 0 &&
                            refFiles.slice(0, 3).map((refPath) => (
                              <span
                                key={refPath}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onPreviewFile(refPath);
                                }}
                                title={`点击预览 ${refPath}`}
                                className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--wx-text-secondary)] hover:border-[#07C160] hover:text-[#07C160] transition-colors"
                                style={{
                                  borderColor: 'var(--wx-border)',
                                  backgroundColor: 'var(--wx-card-subtle)'
                                }}
                              >
                                <FileText className="h-3 w-3 text-[#07C160]" />
                                <span className="max-w-[160px] truncate">
                                  {getPathBasename(refPath)}
                                </span>
                              </span>
                            ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
