import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  FolderOpen,
  ExternalLink,
  Copy,
  Check,
  Paperclip,
  Share2,
  Download,
  AlertTriangle,
  Folder,
  FileWarning,
  Loader2
} from 'lucide-react';
import type { FilePreviewResult } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard } from '../utils/format';
import {
  formatFileSize,
  formatLineAnchor,
  getFileBadgeInfo,
  getFileExtension,
  getPathBasename
} from '../utils/file-paths';

export interface FilePreviewModalProps {
  target: { path: string; line?: number | null; endLine?: number | null } | null;
  onClose: () => void;
  onAttachPath?: (path: string) => void;
  onForward?: (path: string, name: string) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  target,
  onClose,
  onAttachPath,
  onForward
}) => {
  const [preview, setPreview] = useState<FilePreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const highlightRowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!target) {
      setPreview(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setPreview(null);

    window.agentChat?.files
      ?.readPreview(target.path)
      .then((res) => {
        if (!cancelled) {
          setPreview(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview({
            ok: false,
            path: target.path,
            name: getPathBasename(target.path),
            kind: 'missing',
            size: 0,
            ext: getFileExtension(target.path),
            error: err instanceof Error ? err.message : String(err)
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target?.path]);

  // Escape to close
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  const lines = useMemo(() => {
    if (!preview || preview.kind !== 'text' || typeof preview.content !== 'string') {
      return [];
    }
    return preview.content.replace(/\r\n/g, '\n').split('\n');
  }, [preview]);

  const startLine = target?.line && target.line > 0 ? target.line : null;
  const endLine =
    startLine && target?.endLine && target.endLine >= startLine ? target.endLine : startLine;

  // Auto-scroll highlighted line into center view after content renders
  useEffect(() => {
    if (!startLine || lines.length === 0) return;
    const timer = window.setTimeout(() => {
      highlightRowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [startLine, lines.length, target?.path]);

  if (!target) return null;

  const fileName = preview?.name || getPathBasename(target.path) || target.path;
  const ext = preview?.ext || getFileExtension(target.path);
  const isDir = preview?.kind === 'directory';
  const badge = getFileBadgeInfo(ext, isDir);
  const lineAnchor = formatLineAnchor(target.line, target.endLine);

  const handleReveal = async () => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.revealInExplorer(target.path);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '原文件已移动或删除，已定位到所在上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法在文件管理器中定位该文件');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleOpenDefault = async () => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.openFile(target.path);
      if (!res?.ok) {
        pushToast('error', res?.error || '默认程序打开失败');
      }
    } catch (err) {
      pushToast('error', `打开失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveAs = async () => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.saveAs(target.path, fileName);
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
  };

  const handleCopyPath = async () => {
    const ok = await copyToClipboard(target.path);
    if (ok) {
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1600);
    }
  };

  const handleCopyContent = async () => {
    if (!preview?.content) return;
    const ok = await copyToClipboard(preview.content);
    if (ok) {
      setCopiedContent(true);
      setTimeout(() => setCopiedContent(false), 1600);
    }
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-[65] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="wx-modal-panel flex h-[82vh] max-h-[760px] w-full max-w-[920px] flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border-strong)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{
            backgroundColor: 'var(--wx-sidebar-header)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] text-[10px] font-bold shadow-sm"
              style={{ backgroundColor: badge.bg, color: badge.fg }}
            >
              {badge.label}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-[14px] font-semibold text-[var(--wx-text-primary)]">
                  {fileName}
                </h2>
                {lineAnchor && (
                  <span className="shrink-0 rounded bg-[#07C160]/15 px-1.5 py-[1px] font-mono text-[11px] font-semibold text-[#059669] dark:text-[#4ADE80]">
                    L{lineAnchor.slice(1)}
                  </span>
                )}
                {preview && preview.size > 0 && (
                  <span className="shrink-0 font-mono text-[11px] text-[var(--wx-text-muted)]">
                    {formatFileSize(preview.size)}
                  </span>
                )}
                {preview?.totalLines != null && preview.kind === 'text' && (
                  <span className="hidden sm:inline shrink-0 font-mono text-[11px] text-[var(--wx-text-muted)]">
                    {preview.totalLines} 行
                  </span>
                )}
              </div>
              <div
                className="truncate font-mono text-[11px] text-[var(--wx-text-muted)]"
                title={target.path}
              >
                {target.path}
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleReveal()}
              title="在 Windows 文件资源管理器中高亮定位"
              className="wx-pressable inline-flex items-center gap-1 rounded-md bg-[#07C160] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#06AD56] shadow-sm cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>在文件管理器中溯源</span>
            </button>

            <button
              type="button"
              onClick={() => void handleOpenDefault()}
              title="使用系统默认程序打开"
              className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11.5px] text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden md:inline">默认打开</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyPath()}
              title="复制绝对路径"
              className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11.5px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              {copiedPath ? (
                <Check className="h-3.5 w-3.5 text-[#07C160]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span className="hidden lg:inline">{copiedPath ? '已复制' : '路径'}</span>
            </button>

            {onAttachPath && (
              <button
                type="button"
                onClick={() => {
                  onAttachPath(target.path);
                  onClose();
                }}
                title="附带到当前输入框"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11.5px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <Paperclip className="h-3.5 w-3.5 text-[#07C160]" />
                <span className="hidden lg:inline">附带</span>
              </button>
            )}

            {onForward && !isDir && (
              <button
                type="button"
                onClick={() => onForward(target.path, fileName)}
                title="转发给其他 Agent / 群"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11.5px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <Share2 className="h-3.5 w-3.5" />
                <span className="hidden lg:inline">转发</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              className="ml-0.5 rounded p-1.5 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {loading ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--wx-text-muted)]">
              <Loader2 className="h-6 w-6 animate-spin text-[#07C160]" />
              <span>正在读取文件预览...</span>
            </div>
          ) : !preview || !preview.ok || preview.kind === 'missing' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <AlertTriangle className="h-10 w-10 text-amber-500" />
              <div className="text-sm font-semibold text-[var(--wx-text-primary)]">
                无法读取该文件
              </div>
              <p className="max-w-md text-xs text-[var(--wx-text-muted)]">
                {preview?.error || '文件可能已被移动、重命名或删除。'}
              </p>
              <button
                type="button"
                onClick={() => void handleReveal()}
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>尝试定位所在目录</span>
              </button>
            </div>
          ) : preview.kind === 'text' ? (
            <>
              {/* Subtle Code Toolbar */}
              <div
                className="flex shrink-0 items-center justify-between border-b px-4 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--wx-code-header)',
                  borderColor: 'var(--wx-code-border)',
                  color: '#9ca3af'
                }}
              >
                <div className="flex items-center gap-2 font-mono">
                  <span>{ext ? ext.toUpperCase() : 'TEXT'}</span>
                  {preview.truncated && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-[1px] text-[10px] text-amber-300">
                      已截断（仅展示前 256 KB）
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopyContent()}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] hover:bg-white/10 transition-colors cursor-pointer"
                >
                  {copiedContent ? (
                    <>
                      <Check className="h-3 w-3 text-[#4ADE80]" />
                      <span className="text-[#4ADE80]">已复制源码</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      <span>复制全部内容</span>
                    </>
                  )}
                </button>
              </div>

              {/* Line-numbered Code Surface */}
              <div
                className="flex-1 overflow-auto py-2 font-mono text-[12.5px] leading-[1.62]"
                style={{
                  backgroundColor: 'var(--wx-code-bg)',
                  color: 'var(--wx-code-text)'
                }}
              >
                <div className="min-w-max">
                  {lines.map((lineText, idx) => {
                    const lineNo = idx + 1;
                    const isHighlighted =
                      startLine !== null &&
                      endLine !== null &&
                      lineNo >= startLine &&
                      lineNo <= endLine;
                    const isAnchorTarget = startLine !== null && lineNo === startLine;

                    return (
                      <div
                        key={lineNo}
                        ref={isAnchorTarget ? highlightRowRef : undefined}
                        className={`flex px-2 ${
                          isHighlighted
                            ? 'bg-[#07C160]/22 border-l-[3px] border-[#07C160] pl-[5px]'
                            : 'hover:bg-white/[0.035]'
                        }`}
                      >
                        <span
                          className={`mr-4 inline-block w-11 shrink-0 select-none text-right text-[11.5px] ${
                            isHighlighted ? 'font-semibold text-[#4ADE80]' : 'text-neutral-500'
                          }`}
                        >
                          {lineNo}
                        </span>
                        <span className="select-text whitespace-pre pr-4">
                          {lineText || ' '}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : preview.kind === 'image' && preview.dataUrl ? (
            <div className="flex flex-1 items-center justify-center overflow-auto bg-neutral-950/90 p-6">
              <img
                src={preview.dataUrl}
                alt={fileName}
                className="max-h-full max-w-full rounded shadow-xl object-contain"
              />
            </div>
          ) : preview.kind === 'directory' ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500">
                <Folder className="h-9 w-9" />
              </div>
              <div className="text-sm font-semibold text-[var(--wx-text-primary)]">{fileName}</div>
              <div className="max-w-lg truncate font-mono text-xs text-[var(--wx-text-muted)]">
                {target.path}
              </div>
              <button
                type="button"
                onClick={() => void handleReveal()}
                className="wx-pressable mt-1 inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>在文件资源管理器中打开目录</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div
                className="flex h-16 w-14 flex-col items-center justify-center rounded-xl shadow-md"
                style={{ backgroundColor: badge.bg, color: badge.fg }}
              >
                <FileWarning className="mb-1 h-5 w-5 opacity-90" />
                <span className="text-xs font-bold">{badge.label}</span>
              </div>
              <div className="text-sm font-semibold text-[var(--wx-text-primary)]">{fileName}</div>
              <div className="text-xs text-[var(--wx-text-muted)]">
                {formatFileSize(preview.size)} · 此文件为二进制或富文档格式，建议使用系统默认应用查看
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleOpenDefault()}
                  className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>使用默认程序打开</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAs()}
                  className="wx-pressable inline-flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-xs text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>另存为</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
