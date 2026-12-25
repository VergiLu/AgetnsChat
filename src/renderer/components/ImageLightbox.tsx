import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RotateCw,
  Maximize2,
  Download,
  FolderOpen,
  Share2,
  ImageOff,
  Loader2
} from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export interface ImageLightboxProps {
  image: { path: string; name: string; dataUrl?: string } | null;
  onClose: () => void;
  onForward?: (path: string, name: string) => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  image,
  onClose,
  onForward
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(image?.dataUrl ?? null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState<number>(1);
  const [rotation, setRotation] = useState<number>(0);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null
  );
  const stageRef = useRef<HTMLDivElement | null>(null);

  // Reset transform and load image preview whenever image changes
  useEffect(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
    setError(null);

    if (!image) {
      setResolvedUrl(null);
      setLoading(false);
      return;
    }

    if (image.dataUrl) {
      setResolvedUrl(image.dataUrl);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setResolvedUrl(null);
    setLoading(true);

    window.agentChat?.files
      ?.readPreview(image.path)
      .then((res) => {
        if (cancelled) return;
        if (res?.ok && res.dataUrl) {
          setResolvedUrl(res.dataUrl);
        } else {
          setError(res?.error || '无法加载图片文件（可能已移动或超过 10MB 限制）');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [image]);

  const clampScale = (next: number) =>
    Math.round(Math.max(MIN_SCALE, Math.min(MAX_SCALE, next)) * 100) / 100;

  const zoomIn = useCallback(() => setScale((s) => clampScale(s + 0.25)), []);
  const zoomOut = useCallback(() => setScale((s) => clampScale(s - 0.25)), []);
  const rotateLeft = useCallback(() => setRotation((r) => r - 90), []);
  const rotateRight = useCallback(() => setRotation((r) => r + 90), []);
  const resetView = useCallback(() => {
    setScale(1);
    setRotation(0);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        zoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        resetView();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        rotateRight();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image, onClose, zoomIn, zoomOut, resetView, rotateRight]);

  // Non-passive wheel listener to zoom cleanly without browser passive-listener warnings
  useEffect(() => {
    const el = stageRef.current;
    if (!image || !el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setScale((s) => Math.round(Math.max(MIN_SCALE, Math.min(MAX_SCALE, s + delta)) * 100) / 100);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, [image]);

  if (!image) return null;

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || scale <= 1) return;
    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current) return;
    setOffset({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY)
    });
  };

  const handleMouseUp = () => {
    dragRef.current = null;
  };

  const handleReveal = async () => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.revealInExplorer(image.path);
      if (res?.ok && res.fallbackParent) {
        pushToast('warning', '原图片已移动或删除，已定位到所在上级目录');
      } else if (!res?.ok) {
        pushToast('error', res?.error || '无法定位图片所在目录');
      }
    } catch (err) {
      pushToast('error', `定位失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSaveAs = async () => {
    const pushToast = useAppStore.getState().pushToast;
    try {
      const res = await window.agentChat?.files?.saveAs(image.path, image.name);
      if (!res?.canceled) {
        if (res?.error) {
          pushToast('error', res.error);
        } else if (res?.filePath) {
          pushToast('success', `图片已保存至 ${res.filePath}`);
        }
      }
    } catch (err) {
      pushToast('error', `另存为失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-[70] flex flex-col bg-black/88 backdrop-blur-sm select-none"
      onClick={onClose}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* Top Bar */}
      <div
        className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-white/10 bg-black/40 px-5 text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate text-[13px] font-medium text-white/95" title={image.path}>
            {image.name}
          </span>
          <span className="shrink-0 rounded bg-white/12 px-1.5 py-0.5 font-mono text-[11px] text-white/80">
            {Math.round(scale * 100)}%
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          title="关闭 (Esc)"
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/75 hover:bg-white/15 hover:text-white transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Center Stage */}
      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-6"
      >
        {loading ? (
          <div
            className="flex flex-col items-center gap-2 text-white/75"
            onClick={(e) => e.stopPropagation()}
          >
            <Loader2 className="h-7 w-7 animate-spin text-[#07C160]" />
            <span className="text-xs">正在加载原图...</span>
          </div>
        ) : error || !resolvedUrl ? (
          <div
            className="flex max-w-md flex-col items-center gap-2.5 rounded-xl border border-white/15 bg-black/60 px-6 py-5 text-center text-white/85"
            onClick={(e) => e.stopPropagation()}
          >
            <ImageOff className="h-8 w-8 text-amber-400" />
            <div className="text-sm font-medium">无法预览此图片</div>
            <p className="text-xs text-white/65">{error || '图片不存在或格式不受支持'}</p>
            <button
              type="button"
              onClick={() => void handleReveal()}
              className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>在文件管理器中定位</span>
            </button>
          </div>
        ) : (
          <img
            src={resolvedUrl}
            alt={image.name}
            draggable={false}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (scale === 1 && rotation === 0) {
                setScale(1.75);
              } else {
                resetView();
              }
            }}
            onMouseDown={handleMouseDown}
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
              transition: dragRef.current ? 'none' : 'transform 160ms var(--wx-ease-out)'
            }}
            className={`max-h-[80vh] max-w-[88vw] rounded shadow-2xl object-contain ${
              scale > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
            }`}
          />
        )}
      </div>

      {/* Bottom Floating WeChat Control Pill */}
      <div className="flex shrink-0 justify-center pb-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-1 rounded-full border border-white/15 bg-neutral-900/90 px-3 py-1.5 text-white/90 shadow-2xl backdrop-blur-md">
          <button
            type="button"
            onClick={zoomOut}
            disabled={scale <= MIN_SCALE}
            title="缩小 (-)"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ZoomOut className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={resetView}
            title="1:1 复原 (0)"
            className="rounded-full px-2 py-1 font-mono text-xs hover:bg-white/15 transition-colors cursor-pointer"
          >
            1:1
          </button>

          <button
            type="button"
            onClick={zoomIn}
            disabled={scale >= MAX_SCALE}
            title="放大 (+)"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-35 transition-colors cursor-pointer"
          >
            <ZoomIn className="h-4 w-4" />
          </button>

          <div className="mx-1 h-4 w-px bg-white/15" />

          <button
            type="button"
            onClick={rotateLeft}
            title="向左旋转 90°"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 transition-colors cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={rotateRight}
            title="向右旋转 90° (R)"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 transition-colors cursor-pointer"
          >
            <RotateCw className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={resetView}
            title="重置缩放与角度"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-white/15 transition-colors cursor-pointer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>

          <div className="mx-1 h-4 w-px bg-white/15" />

          <button
            type="button"
            onClick={() => void handleSaveAs()}
            title="另存为"
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs hover:bg-white/15 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>另存为</span>
          </button>

          <button
            type="button"
            onClick={() => void handleReveal()}
            title="在文件管理器中定位"
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs text-[#4ADE80] hover:bg-white/15 transition-colors cursor-pointer"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>定位</span>
          </button>

          {onForward && (
            <button
              type="button"
              onClick={() => onForward(image.path, image.name)}
              title="转发给其他 Agent / 群"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs hover:bg-white/15 transition-colors cursor-pointer"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>转发</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
