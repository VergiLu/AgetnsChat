import React, { useState, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';
import { copyToClipboard, splitMentions } from '../utils/format';

interface MarkdownContentProps {
  content: string;
  mentionNames?: string[];
  variant?: 'agent' | 'user';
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

function renderWithMentions(
  children: React.ReactNode,
  mentionNames: string[],
  variant: 'agent' | 'user'
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child !== 'string') return child;
    const segments = splitMentions(child, mentionNames);
    if (segments.length === 1 && segments[0].type === 'text') return child;
    return segments.map((seg, idx) =>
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
    );
  });
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({
  content,
  mentionNames = [],
  variant = 'agent'
}) => {
  const components = useMemo<Components>(
    () => ({
      p: ({ children }) => (
        <p className="my-1 first:mt-0 last:mb-0 leading-[1.6] break-words whitespace-pre-wrap">
          {renderWithMentions(children, mentionNames, variant)}
        </p>
      ),
      li: ({ children }) => (
        <li className="my-0.5 leading-[1.55]">
          {renderWithMentions(children, mentionNames, variant)}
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
      a: ({ href, children }) => (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="text-[#2B6CB0] dark:text-[#63B3ED] underline decoration-current/40 hover:decoration-current"
        >
          {children}
        </a>
      ),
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
          {renderWithMentions(children, mentionNames, variant)}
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
    [mentionNames, variant]
  );

  return (
    <div className="wx-markdown text-[13.5px] select-text">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
};
