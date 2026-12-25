import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  Eye,
  ExternalLink,
  Copy,
  Paperclip
} from 'lucide-react';
import type { ResolvedFileTarget } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard } from '../utils/format';
import {
  formatLineAnchor,
  getFileBadgeInfo,
  getFileExtension,
  getPathBasename
} from '../utils/file-paths';

export interface FileTraceChipProps {
  target: ResolvedFileTarget;
  label?: string;
  compact?: boolean;
  onPreview?: (path: string, line?: number | null, endLine?: number | null) => void;
  onAttachPath?: (path: string) => void;
}

interface MenuPos {
  x: number;
  y: number;
}

export const FileTraceChip: React.FC<FileTraceChipProps> = ({
  target,
  label,
  compact = false,
  onPreview,
  onAttachPath
}) => {
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null);

  const fullPath = target.resolvedPath || target.rawText;
  const basename = label || getPathBasename(fullPath) || target.rawText;
  const ext = target.ext || getFileExtension(fullPath);
  const badge = getFileBadgeInfo(ext, target.isDirectory);
  const lineAnchor = formatLineAnchor(target.line, target.endLine);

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

  const handleReveal = useCallback(async () => {
    const api = window.agentChat?.files;
    const pushToast = useAppStore.getState().pushToast;
    if (!api) return;
    try {
      const res = await api.revealInExplorer(fullPath);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '原文件已移动或删除，已定位到所在上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法在文件管理器中定位该路径');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [fullPath]);

  const handleOpenDefault = useCallback(async () => {
    const api = window.agentChat?.files;
    const pushToast = useAppStore.getState().pushToast;
    if (!api) return;
    try {
      const res = await api.openFile(fullPath);
      if (!res?.ok) {
        pushToast('error', res?.error || '默认程序打开失败');
      }
    } catch (err) {
      pushToast('error', `打开失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [fullPath]);

  const handleCopyPath = useCallback(async () => {
    const ok = await copyToClipboard(fullPath);
    if (ok) {
      useAppStore.getState().pushToast('success', '已复制绝对路径');
    }
  }, [fullPath]);

  const handlePrimaryClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const action = useAppStore.getState().settings.fileClickAction ?? 'reveal_in_explorer';
    if (action === 'quick_preview' && !target.isDirectory && onPreview) {
      onPreview(fullPath, target.line, target.endLine);
      return;
    }
    if (action === 'open_default') {
      void handleOpenDefault();
      return;
    }
    void handleReveal();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  const renderLeadingIcon = () => {
    const cls = compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0';
    if (target.isDirectory) {
      return <Folder className={cls} style={{ color: badge.bg }} />;
    }
    if (badge.category === 'image') {
      return <ImageIcon className={cls} style={{ color: badge.bg }} />;
    }
    if (badge.category === 'code') {
      return <FileCode2 className={cls} style={{ color: badge.bg }} />;
    }
    if (badge.category === 'doc') {
      return <FileText className={cls} style={{ color: badge.bg }} />;
    }
    return <FileIcon className={cls} style={{ color: badge.bg }} />;
  };

  const tooltip = `${fullPath}${lineAnchor}\n左键溯源定位 / 预览 · 右键更多操作`;

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryClick}
        onContextMenu={handleContextMenu}
        title={tooltip}
        className={`group/chip wx-pressable inline-flex max-w-full items-center gap-1 rounded-[5px] border align-baseline font-mono transition-colors cursor-pointer ${
          compact ? 'px-1.5 py-[1px] text-[11px] leading-[1.35]' : 'px-1.5 py-[2px] text-[11.5px] leading-[1.4]'
        } ${
          target.exists === false
            ? 'border-amber-500/35 bg-amber-500/[0.08] text-[var(--wx-text-secondary)] hover:border-amber-500/65 hover:bg-amber-500/[0.15]'
            : 'border-[#07C160]/30 bg-[#07C160]/[0.08] text-[var(--wx-text-primary)] hover:border-[#07C160]/65 hover:bg-[#07C160]/[0.15] dark:bg-[#07C160]/[0.12] dark:hover:bg-[#07C160]/[0.22]'
        }`}
      >
        {renderLeadingIcon()}
        <span className="max-w-[240px] truncate font-medium">{basename}</span>
        {lineAnchor && (
          <span className="shrink-0 rounded bg-[#07C160]/18 px-1 py-[0.5px] text-[10px] font-semibold text-[#059669] dark:text-[#4ADE80]">
            {lineAnchor}
          </span>
        )}
        <FolderOpen
          className={`${
            compact ? 'h-2.5 w-2.5' : 'h-3 w-3'
          } shrink-0 text-[#07C160] opacity-55 transition-opacity group-hover/chip:opacity-100`}
        />
      </button>

      {menuPos &&
        createPortal(
          <div
            className="wx-popover-in fixed z-[80] min-w-[196px] rounded-md border py-1 text-xs"
            style={{
              left: Math.min(menuPos.x, window.innerWidth - 210),
              top: Math.min(menuPos.y, window.innerHeight - 210),
              backgroundColor: 'var(--wx-popover-bg)',
              borderColor: 'var(--wx-border-strong)',
              transformOrigin: 'top left'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="truncate border-b px-3 py-1.5 font-mono text-[10.5px] text-[var(--wx-text-muted)]"
              style={{ borderColor: 'var(--wx-border)' }}
              title={fullPath}
            >
              {basename}
              {lineAnchor}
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

            {onPreview && !target.isDirectory && (
              <button
                type="button"
                onClick={() => {
                  setMenuPos(null);
                  onPreview(fullPath, target.line, target.endLine);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5 text-sky-500" />
                <span>站内快速预览{lineAnchor ? ` (${lineAnchor.slice(1)} 行)` : ''}</span>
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
              <span>复制绝对路径</span>
            </button>

            {onAttachPath && (
              <button
                type="button"
                onClick={() => {
                  setMenuPos(null);
                  onAttachPath(fullPath);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <Paperclip className="h-3.5 w-3.5 text-[#07C160]" />
                <span>附带到输入框</span>
              </button>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
