import React, { useState, useMemo, useEffect } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import type { ResolvedFileTarget } from '@shared/types';
import { copyToClipboard, splitMentions } from '../utils/format';
import { extractFileRefsFromText, parseFileRefCandidate } from '../utils/file-paths';
import { FileTraceChip } from './FileTraceChip';

interface MarkdownContentProps {
  content: string;
  mentionNames?: string[];
  variant?: 'agent' | 'user';
  workspacePath?: string | null;
  onPreviewFile?: (path: string, line?: number | null, endLine?: number | null) => void;
  onAttachPath?: (path: string) => void;
}

// Module-level bounded cache: (workspaceKey + '|' + rawCandidate) -> ResolvedFileTarget
const resolvedFileCache = new Map<string, ResolvedFileTarget>();
const MAX_CACHE_ENTRIES = 600;

function makeCacheKey(raw: string, workspacePath?: string | null): string {
  return `${(workspacePath || '').toLowerCase()}|${raw}`;
}

function storeInCache(key: string, target: ResolvedFileTarget) {
  if (resolvedFileCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = resolvedFileCache.keys().next().value;
    if (firstKey !== undefined) resolvedFileCache.delete(firstKey);
  }
  resolvedFileCache.set(key, target);
}

const CodeBlock: React.FC<{ language?: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-md border border-[var(--wx-code-border)] bg-[var(--wx-code-bg)] text-[var(--wx-code-text)]">
      <div className="flex items-center justify-between border-b border-[var(--wx-code-border)] bg-[var(--wx-code-header)] px-3 py-1 text-[11px] text-[var(--wx-text-muted)]">
        <span className="font-mono uppercase tracking-wide">{language || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] hover:bg-black/10 dark:hover:bg-white/10 transition-colors cursor-pointer"
          title="复制代码"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#07C160]" />
              <span className="text-[#07C160]">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[12.5px] leading-relaxed font-mono">
        <code>{code}</code>
      </pre>
    </div>
  );
};

// Matches explicit Windows drive paths or file:/// URIs inside plain text runs
const INLINE_ABS_PATH_RE =
  /(file:\/\/\/[^\s<>)"'`]+|[A-Za-z]:\\[^\s<>)"'`]+(?::\d+(?::\d+)?)?(?:#L\d+(?:-L?\d+)?)?)/g;

function renderRichText(
  children: React.ReactNode,
  mentionNames: string[],
  variant: 'agent' | 'user',
  resolvedMap: Map<string, ResolvedFileTarget>,
  onPreviewFile?: (path: string, line?: number | null, endLine?: number | null) => void,
  onAttachPath?: (path: string) => void
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child !== 'string') return child;

    // Step 1: split out any resolved absolute file paths in plain text
    const pathParts: React.ReactNode[] = [];
    let lastIdx = 0;
    INLINE_ABS_PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    let foundPath = false;

    while ((m = INLINE_ABS_PATH_RE.exec(child)) !== null) {
      const rawToken = m[0].replace(/[.,;!?，。；！？）\]]+$/, '');
      const target = resolvedMap.get(rawToken);
      if (target && target.exists && target.resolvedPath) {
        foundPath = true;
        if (m.index > lastIdx) {
          pathParts.push(child.slice(lastIdx, m.index));
        }
        pathParts.push(
          <FileTraceChip
            key={`abs-${m.index}`}
            target={target}
            compact
            onPreview={onPreviewFile}
            onAttachPath={onAttachPath}
          />
        );
        lastIdx = m.index + rawToken.length;
      }
    }

    const pieces = foundPath
      ? [...pathParts, ...(lastIdx < child.length ? [child.slice(lastIdx)] : [])]
      : [child];

    // Step 2: highlight @mentions inside remaining plain string pieces
    return pieces.map((piece, pIdx) => {
      if (typeof piece !== 'string') return <React.Fragment key={pIdx}>{piece}</React.Fragment>;
      const segments = splitMentions(piece, mentionNames);
      if (segments.length === 1 && segments[0].type === 'text') {
        return <React.Fragment key={pIdx}>{piece}</React.Fragment>;
      }
      return (
        <React.Fragment key={pIdx}>
          {segments.map((seg, idx) =>
            seg.type === 'mention' ? (
              <span
                key={idx}
                className={
                  variant === 'user'
                    ? 'font-medium text-[#115E35] dark:text-[#A7F3D0] bg-black/5 dark:bg-white/10 rounded px-0.5'
                    : 'font-medium text-[#2B6CB0] dark:text-[#63B3ED] bg-blue-500/10 rounded px-0.5'
                }
              >
                {seg.value}
              </span>
            ) : (
              <React.Fragment key={idx}>{seg.value}</React.Fragment>
            )
          )}
        </React.Fragment>
      );
    });
  });
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({
  content,
  mentionNames = [],
  variant = 'agent',
  workspacePath = null,
  onPreviewFile,
  onAttachPath
}) => {
  const [resolveVersion, setResolveVersion] = useState(0);

  // Extract all candidate file references (links, inline code, Windows paths) from markdown
  const candidateRaws = useMemo(() => {
    if (!content) return [] as string[];
    const set = new Set<string>();

    for (const ref of extractFileRefsFromText(content)) {
      if (ref.raw) set.add(ref.raw);
    }

    // Also inspect markdown link hrefs (e.g. [index.ts](file:///...) or [index.ts](src/main/index.ts#L10))
    const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g;
    let lm: RegExpExecArray | null;
    while ((lm = linkRe.exec(content)) !== null) {
      const href = lm[1];
      if (href && (href.startsWith('file://') || parseFileRefCandidate(href))) {
        set.add(href);
      }
    }

    // Also inspect inline backticks explicitly
    const codeRe = /`([^`\n]{2,240})`/g;
    let cm: RegExpExecArray | null;
    while ((cm = codeRe.exec(content)) !== null) {
      const candidate = cm[1].trim();
      if (parseFileRefCandidate(candidate)) {
        set.add(candidate);
      }
    }

    return Array.from(set).slice(0, 48);
  }, [content]);

  // Batch-resolve uncached candidates via main process with tiny debounce (smooth during streaming)
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.agentChat?.files : undefined;
    if (!api?.resolvePaths || candidateRaws.length === 0) return;

    const missing = candidateRaws.filter(
      (raw) => !resolvedFileCache.has(makeCacheKey(raw, workspacePath))
    );
    if (missing.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .resolvePaths(missing, workspacePath)
        .then((targets) => {
          if (cancelled || !Array.isArray(targets)) return;
          let changed = false;
          for (const t of targets) {
            const key = makeCacheKey(t.rawText, workspacePath);
            storeInCache(key, t);
            if (t.exists) changed = true;
          }
          if (changed) {
            setResolveVersion((v) => v + 1);
          }
        })
        .catch(() => {
          // ignore transient resolution errors
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [candidateRaws, workspacePath]);

  const resolvedMap = useMemo(() => {
    // Depend on resolveVersion so newly resolved targets re-bind cleanly
    void resolveVersion;
    const map = new Map<string, ResolvedFileTarget>();
    for (const raw of candidateRaws) {
      const hit = resolvedFileCache.get(makeCacheKey(raw, workspacePath));
      if (hit && hit.exists && hit.resolvedPath) {
        map.set(raw, hit);
      }
    }
    return map;
  }, [candidateRaws, workspacePath, resolveVersion]);

  const components = useMemo<Components>(
    () => ({
      p: ({ children }) => (
        <p className="my-1 first:mt-0 last:mb-0 leading-[1.6] break-words whitespace-pre-wrap">
          {renderRichText(children, mentionNames, variant, resolvedMap, onPreviewFile, onAttachPath)}
        </p>
      ),
      li: ({ children }) => (
        <li className="my-0.5 leading-[1.55]">
          {renderRichText(children, mentionNames, variant, resolvedMap, onPreviewFile, onAttachPath)}
        </li>
      ),
      ul: ({ children }) => <ul className="my-1.5 list-disc pl-5 space-y-0.5">{children}</ul>,
      ol: ({ children }) => <ol className="my-1.5 list-decimal pl-5 space-y-0.5">{children}</ol>,
      h1: ({ children }) => <h1 className="mt-2.5 mb-1 text-base font-bold">{children}</h1>,
      h2: ({ children }) => <h2 className="mt-2 mb-1 text-[14.5px] font-bold">{children}</h2>,
      h3: ({ children }) => <h3 className="mt-1.5 mb-0.5 text-[13.5px] font-semibold">{children}</h3>,
      blockquote: ({ children }) => (
        <blockquote className="my-1.5 border-l-[3px] border-[#07C160]/70 pl-2.5 text-[var(--wx-text-secondary)] italic">
          {children}
        </blockquote>
      ),
      hr: () => <hr className="my-2 border-[var(--wx-border)]" />,
      a: ({ href, children }) => {
        if (href) {
          const hit = resolvedMap.get(href);
          if (hit && hit.exists && hit.resolvedPath) {
            const labelText =
              typeof children === 'string'
                ? children
                : Array.isArray(children) && children.every((c) => typeof c === 'string')
                  ? children.join('')
                  : undefined;
            return (
              <FileTraceChip
                target={hit}
                label={labelText}
                compact
                onPreview={onPreviewFile}
                onAttachPath={onAttachPath}
              />
            );
          }
          // Prevent dead file:// navigation inside Electron renderer
          if (href.startsWith('file://')) {
            return (
              <button
                type="button"
                onClick={() => void window.agentChat?.files?.revealInExplorer?.(href)}
                className="inline font-mono text-[12px] text-[#059669] dark:text-[#4ADE80] underline decoration-current/40 hover:decoration-current cursor-pointer"
                title={`定位文件: ${href}`}
              >
                {children}
              </button>
            );
          }
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-[#2B6CB0] dark:text-[#63B3ED] underline decoration-current/40 hover:decoration-current"
          >
            {children}
          </a>
        );
      },
      table: ({ children }) => (
        <div className="my-2 overflow-x-auto rounded border border-[var(--wx-border)]">
          <table className="min-w-full border-collapse text-left text-[12.5px]">{children}</table>
        </div>
      ),
      thead: ({ children }) => (
        <thead className="bg-black/[0.04] dark:bg-white/[0.06] font-semibold">{children}</thead>
      ),
      th: ({ children }) => (
        <th className="border-b border-r last:border-r-0 border-[var(--wx-border)] px-2.5 py-1.5">
          {children}
        </th>
      ),
      td: ({ children }) => (
        <td className="border-b border-r last:border-r-0 border-[var(--wx-border)] px-2.5 py-1.5 align-top">
          {renderRichText(children, mentionNames, variant, resolvedMap, onPreviewFile, onAttachPath)}
        </td>
      ),
      pre: ({ children }) => <>{children}</>,
      code: ({ className, children, ...rest }) => {
        const match = /language-([\w+-]+)/.exec(className || '');
        const raw = String(children ?? '');
        const isBlock = Boolean(match) || raw.includes('\n');
        if (isBlock) {
          return <CodeBlock language={match?.[1]} code={raw.replace(/\n$/, '')} />;
        }
        const trimmed = raw.trim();
        const hit = resolvedMap.get(trimmed);
        if (hit && hit.exists && hit.resolvedPath) {
          return (
            <FileTraceChip
              target={hit}
              compact
              onPreview={onPreviewFile}
              onAttachPath={onAttachPath}
            />
          );
        }
        return (
          <code
            className="rounded bg-black/[0.07] dark:bg-white/[0.12] px-1 py-0.5 font-mono text-[12px]"
            {...rest}
          >
            {children}
          </code>
        );
      }
    }),
    [mentionNames, variant, resolvedMap, onPreviewFile, onAttachPath]
  );

  return (
    <div className="wx-markdown text-[13.5px] select-text">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
};
