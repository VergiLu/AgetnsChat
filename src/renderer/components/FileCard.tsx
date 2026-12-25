import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  FolderOpen,
  Eye,
  Share2,
  Download,
  ExternalLink,
  Copy,
  ImageOff,
  Folder,
  AlertTriangle
} from 'lucide-react';
import type { MessageAttachment } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard } from '../utils/format';
import {
  formatFileSize,
  getFileBadgeInfo,
  getFileExtension,
  getPathParentLabel
} from '../utils/file-paths';

export interface FileCardProps {
  attachment: MessageAttachment;
  variant?: 'user' | 'agent' | 'list';
  onOpenLightbox?: (attachment: MessageAttachment) => void;
  onPreview?: (path: string) => void;
  onForward?: (attachment: MessageAttachment) => void;
}

interface MenuPos {
  x: number;
  y: number;
}

// Simple bounded cache for lazily-fetched image preview Data URLs
const imagePreviewCache = new Map<string, string>();

function setCachedPreview(path: string, dataUrl: string) {
  if (imagePreviewCache.size >= 80) {
    const oldestKey = imagePreviewCache.keys().next().value;
    if (oldestKey) imagePreviewCache.delete(oldestKey);
  }
  imagePreviewCache.set(path, dataUrl);
}

const SOURCE_LABELS: Record<NonNullable<MessageAttachment['source']>, string> = {
  picker: '本地文件',
  drop: '拖入传入',
  clipboard: '剪贴板截图',
  forward: '转发文件',
  agent: 'Agent 文件'
};

export const FileCard: React.FC<FileCardProps> = ({
  attachment,
  variant = 'agent',
  onOpenLightbox,
  onPreview,
  onForward
}) => {
  const isImage = attachment.kind === 'image';
  const isFolder = attachment.kind === 'folder';
  const ext = attachment.ext || getFileExtension(attachment.name || attachment.path);
  const badge = getFileBadgeInfo(ext, isFolder);
  const parentLabel = getPathParentLabel(attachment.path);
  const sizeLabel = isFolder ? '文件夹' : formatFileSize(attachment.size);

  const initialUrl =
    attachment.previewDataUrl || (isImage ? imagePreviewCache.get(attachment.path) : undefined);

  const [thumbUrl, setThumbUrl] = useState<string | null>(initialUrl ?? null);
  const [thumbLoading, setThumbLoading] = useState<boolean>(Boolean(isImage && !initialUrl));
  const [thumbError, setThumbError] = useState<boolean>(false);
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null);

  useEffect(() => {
    if (!isImage) return;
    if (attachment.previewDataUrl) {
      setCachedPreview(attachment.path, attachment.previewDataUrl);
      setThumbUrl(attachment.previewDataUrl);
      setThumbLoading(false);
      setThumbError(false);
      return;
    }
    const cached = imagePreviewCache.get(attachment.path);
    if (cached) {
      setThumbUrl(cached);
      setThumbLoading(false);
      setThumbError(false);
      return;
    }

    let cancelled = false;
    setThumbLoading(true);
    setThumbError(false);

    window.agentChat?.files
      ?.readPreview(attachment.path)
      .then((res) => {
        if (cancelled) return;
        if (res?.ok && res.dataUrl) {
          setCachedPreview(attachment.path, res.dataUrl);
          setThumbUrl(res.dataUrl);
        } else {
          setThumbError(true);
        }
      })
      .catch(() => {
        if (!cancelled) setThumbError(true);
      })
      .finally(() => {
        if (!cancelled) setThumbLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isImage, attachment.path, attachment.previewDataUrl]);

  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuPos(null);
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
  }, [menuPos]);

  const handleReveal = useCallback(
    async (e?: React.MouseEvent) => {
      e?.stopPropagation();
      const api = window.agentChat?.files;
      const pushToast = useAppStore.getState().pushToast;
      if (!api) return;
      try {
        const res = await api.revealInExplorer(attachment.path);
        if (res?.ok && res.fallbackParent) {
          pushToast('warning', '原文件已移动或删除，已定位到所在上级目录');
        } else if (!res?.ok) {
          pushToast('error', res?.error || '无法在文件管理器中定位该文件');
        }
      } catch (err) {
        pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [attachment.path]
  );

  const handleOpenDefault = useCallback(
    async (e?: React.MouseEvent) => {
      e?.stopPropagation();
      const api = window.agentChat?.files;
      const pushToast = useAppStore.getState().pushToast;
      if (!api) return;
      try {
        const res = await api.openFile(attachment.path);
        if (!res?.ok) {
          pushToast('error', res?.error || '默认程序打开失败');
        }
      } catch (err) {
        pushToast('error', `打开失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [attachment.path]
  );

  const handleSaveAs = useCallback(
    async (e?: React.MouseEvent) => {
      e?.stopPropagation();
      const api = window.agentChat?.files;
      const pushToast = useAppStore.getState().pushToast;
      if (!api) return;
      try {
        const res = await api.saveAs(attachment.path, attachment.name);
        if (!res?.canceled) {
          if (res?.error) {
            pushToast('error', res.error);
          } else if (res?.filePath) {
            pushToast('success', `已另存为 ${res.filePath}`);
          }
        }
      } catch (err) {
        pushToast('error', `另存为失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [attachment.path, attachment.name]
  );

  const handleCopyPath = useCallback(async () => {
    const ok = await copyToClipboard(attachment.path);
    if (ok) {
      useAppStore.getState().pushToast('success', '已复制文件路径');
    }
  }, [attachment.path]);

  const handleOpenImage = () => {
    const payload: MessageAttachment = thumbUrl
      ? { ...attachment, previewDataUrl: thumbUrl }
      : attachment;
    if (onOpenLightbox) {
      onOpenLightbox(payload);
    } else if (onPreview) {
      onPreview(attachment.path);
    } else {
      void handleReveal();
    }
  };

  const handleCardPrimaryClick = () => {
    if (isFolder) {
      void handleReveal();
      return;
    }
    if (isImage) {
      handleOpenImage();
      return;
    }
    const action = useAppStore.getState().settings.fileClickAction ?? 'reveal_in_explorer';
    if (action === 'quick_preview' && onPreview) {
      onPreview(attachment.path);
      return;
    }
    if (action === 'open_default') {
      void handleOpenDefault();
      return;
    }
    void handleReveal();
  };

  const openContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  const renderContextMenu = () => {
    if (!menuPos) return null;
    return createPortal(
      <div
        className="wx-popover-in fixed z-[80] min-w-[196px] rounded-md border py-1 text-xs"
        style={{
          left: Math.min(menuPos.x, window.innerWidth - 210),
          top: Math.min(menuPos.y, window.innerHeight - 245),
          backgroundColor: 'var(--wx-popover-bg)',
          borderColor: 'var(--wx-border-strong)',
          transformOrigin: 'top left'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="truncate border-b px-3 py-1.5 text-[10.5px] text-[var(--wx-text-muted)]"
          style={{ borderColor: 'var(--wx-border)' }}
          title={attachment.path}
        >
          {attachment.name}
        </div>

        <button
          type="button"
          onClick={() => {
            setMenuPos(null);
            void handleReveal();
          }}
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5 text-[#07C160]" />
          <span>在文件管理器中定位（溯源）</span>
        </button>

        {isImage && (
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              handleOpenImage();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5 text-sky-500" />
            <span>查看大图</span>
          </button>
        )}

        {!isImage && !isFolder && onPreview && (
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              onPreview(attachment.path);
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
            setMenuPos(null);
            void handleOpenDefault();
          }}
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
        >
          <ExternalLink className="h-3.5 w-3.5 text-[var(--wx-text-secondary)]" />
          <span>默认程序打开</span>
        </button>

        {!isFolder && (
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              void handleSaveAs();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-[var(--wx-text-secondary)]" />
            <span>另存为...</span>
          </button>
        )}

        {onForward && (
          <button
            type="button"
            onClick={() => {
              setMenuPos(null);
              onForward(attachment);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Share2 className="h-3.5 w-3.5 text-[#07C160]" />
            <span>转发给其他 Agent / 群</span>
          </button>
        )}

        <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />

        <button
          type="button"
          onClick={() => {
            setMenuPos(null);
            void handleCopyPath();
          }}
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
        >
          <Copy className="h-3.5 w-3.5 text-[var(--wx-text-secondary)]" />
          <span>复制路径</span>
        </button>
      </div>,
      document.body
    );
  };

  // WeChat Image Bubble Thumbnail (when inside user/agent message)
  if (isImage && variant !== 'list') {
    return (
      <>
        <div
          onClick={handleOpenImage}
          onContextMenu={openContextMenu}
          title={`${attachment.name}\n${attachment.path}\n点击查看大图 · 右键更多操作`}
          className="group/img relative mt-1.5 inline-block max-w-[250px] overflow-hidden rounded-lg border transition-shadow hover:shadow-md cursor-pointer"
          style={{
            borderColor: 'var(--wx-border-strong)',
            backgroundColor: 'var(--wx-card-bg)'
          }}
        >
          {thumbUrl && !thumbError ? (
            <img
              src={thumbUrl}
              alt={attachment.name}
              draggable={false}
              className="block max-h-[210px] min-h-[76px] min-w-[100px] max-w-[250px] object-cover"
            />
          ) : thumbLoading ? (
            <div className="flex h-[116px] w-[168px] items-center justify-center bg-black/[0.04] dark:bg-white/[0.06] text-[11px] text-[var(--wx-text-muted)]">
              <span className="animate-pulse">加载图片...</span>
            </div>
          ) : (
            <div className="flex w-[210px] items-center gap-2.5 px-3 py-3 text-left">
              <ImageOff className="h-5 w-5 shrink-0 text-[var(--wx-text-muted)]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-[var(--wx-text-primary)]">
                  {attachment.name}
                </div>
                <div className="text-[10.5px] text-[var(--wx-text-muted)]">
                  图片预览不可用
                </div>
              </div>
            </div>
          )}

          {/* Subtle bottom-right hover bar */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/65 via-black/30 to-transparent px-2 py-1.5 opacity-0 transition-opacity group-hover/img:opacity-100">
            <span className="truncate text-[10.5px] text-white/95 drop-shadow-sm">
              {attachment.name}
            </span>
            <div className="pointer-events-auto flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={(e) => void handleReveal(e)}
                title="在文件管理器中定位"
                className="rounded bg-black/55 p-1 text-white/95 hover:bg-[#07C160] transition-colors cursor-pointer"
              >
                <FolderOpen className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => void handleSaveAs(e)}
                title="另存为"
                className="rounded bg-black/55 p-1 text-white/95 hover:bg-[#07C160] transition-colors cursor-pointer"
              >
                <Download className="h-3 w-3" />
              </button>
              {onForward && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onForward(attachment);
                  }}
                  title="转发给其他 Agent / 群"
                  className="rounded bg-black/55 p-1 text-white/95 hover:bg-[#07C160] transition-colors cursor-pointer"
                >
                  <Share2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
        {renderContextMenu()}
      </>
    );
  }

  // Authentic WeChat Desktop File / Folder Card
  const sourceText = isFolder
    ? '本地文件夹'
    : attachment.source
      ? SOURCE_LABELS[attachment.source]
      : '本地文件';

  return (
    <>
      <div
        onClick={handleCardPrimaryClick}
        onContextMenu={openContextMenu}
        title={`${attachment.path}\n点击溯源定位 · 右键更多操作`}
        className={`wx-card wx-card-interactive group/card overflow-hidden rounded-[8px] border text-left select-none cursor-pointer ${
          variant === 'list' ? 'w-full' : 'mt-1.5 w-[258px] max-w-full'
        }`}
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        {/* Main Body */}
        <div className="flex items-start justify-between gap-2.5 px-3 pt-2.5 pb-2">
          <div className="min-w-0 flex-1">
            <div className="line-clamp-2 break-all text-[12.5px] font-medium leading-[1.35] text-[var(--wx-text-primary)]">
              {attachment.name}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-[var(--wx-text-muted)]">
              {sizeLabel && <span className="shrink-0 font-mono">{sizeLabel}</span>}
              {sizeLabel && parentLabel && <span>·</span>}
              {parentLabel && <span className="truncate font-mono">{parentLabel}</span>}
              {attachment.exists === false && (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-500/15 px-1 py-[0.5px] text-[9.5px] text-amber-600 dark:text-amber-300">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  已移除
                </span>
              )}
            </div>
          </div>

          {/* Right Colored Extension / Thumbnail Tile */}
          {isImage && thumbUrl && !thumbError ? (
            <img
              src={thumbUrl}
              alt={attachment.name}
              draggable={false}
              className="h-10 w-10 shrink-0 rounded-[5px] border object-cover"
              style={{ borderColor: 'var(--wx-border)' }}
            />
          ) : (
            <div
              className="flex h-10 w-9 shrink-0 flex-col items-center justify-center rounded-[5px] shadow-sm"
              style={{ backgroundColor: badge.bg, color: badge.fg }}
            >
              {isFolder ? (
                <Folder className="h-4 w-4 mb-0.5" />
              ) : null}
              <span className="text-[10px] font-bold tracking-tight leading-none">
                {badge.label}
              </span>
            </div>
          )}
        </div>

        {/* WeChat Footer Strip */}
        <div
          className="flex items-center justify-between gap-1 border-t px-2.5 py-1 text-[10.5px]"
          style={{
            borderColor: 'var(--wx-border)',
            backgroundColor: 'var(--wx-card-subtle)'
          }}
        >
          <span className="truncate text-[var(--wx-text-muted)]">{sourceText}</span>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={(e) => void handleReveal(e)}
              title="在文件管理器中定位（溯源）"
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[var(--wx-text-secondary)] hover:bg-[#07C160]/15 hover:text-[#07C160] transition-colors cursor-pointer"
            >
              <FolderOpen className="h-3 w-3" />
              <span>定位</span>
            </button>

            {!isFolder && (onPreview || isImage) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isImage) {
                    handleOpenImage();
                  } else {
                    onPreview?.(attachment.path);
                  }
                }}
                title="站内快速预览"
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--wx-text-primary)] transition-colors cursor-pointer"
              >
                <Eye className="h-3 w-3" />
                <span>预览</span>
              </button>
            )}

            {onForward && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onForward(attachment);
                }}
                title="转发给其他 Agent / 群"
                className="rounded p-1 text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--wx-text-primary)] transition-colors cursor-pointer"
              >
                <Share2 className="h-3 w-3" />
              </button>
            )}

            {!isFolder && (
              <button
                type="button"
                onClick={(e) => void handleSaveAs(e)}
                title="另存为"
                className="rounded p-1 text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 hover:text-[var(--wx-text-primary)] transition-colors cursor-pointer"
              >
                <Download className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      </div>

      {renderContextMenu()}
    </>
  );
};
