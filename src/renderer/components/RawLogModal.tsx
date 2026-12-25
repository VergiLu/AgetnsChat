import React, { useState } from 'react';
import { X, Copy, Check, Terminal } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard, formatLatency } from '../utils/format';

export const RawLogModal: React.FC = () => {
  const message = useAppStore((s) => s.rawLogMessage);
  const setRawLogMessage = useAppStore((s) => s.setRawLogMessage);
  const [copied, setCopied] = useState(false);

  if (!message) return null;

  const fullDump = JSON.stringify(
    {
      messageId: message.messageId,
      seq: message.seq,
      senderType: message.senderType,
      senderId: message.senderId,
      status: message.status,
      latencyMs: message.latencyMs,
      exitCode: message.exitCode,
      createdAt: message.createdAt,
      metadata: message.metadata,
      toolEvents: message.toolEvents,
      thinkingText: message.thinkingText,
      rawStderr: message.rawStderr
    },
    null,
    2
  );

  const handleCopyAll = async () => {
    const ok = await copyToClipboard(fullDump);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={() => setRawLogMessage(null)}
    >
      <div
        className="wx-modal-panel flex max-h-[82vh] w-full max-w-[700px] flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border-strong)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3"
          style={{ borderColor: 'var(--wx-border)' }}
        >
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[#07C160]" />
            <h3 className="text-sm font-semibold text-[var(--wx-text-primary)]">
              CLI 原始运行日志
            </h3>
            <span className="rounded bg-black/5 dark:bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-[var(--wx-text-muted)]">
              #{message.seq}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyAll}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#07C160]" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? '已复制 JSON' : '复制 JSON'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRawLogMessage(null)}
              className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <MetaCell label="状态" value={message.status} />
            <MetaCell label="耗时" value={formatLatency(message.latencyMs) || '-'} />
            <MetaCell
              label="退出码"
              value={message.exitCode !== null && message.exitCode !== undefined ? String(message.exitCode) : '-'}
            />
            <MetaCell label="Provider / Model" value={message.metadata?.modelUsed || message.metadata?.providerId || '-'} />
          </div>

          {message.metadata?.sessionId && (
            <LogBlock title="External Session ID" text={String(message.metadata.sessionId)} />
          )}

          {message.metadata?.commandSummary && (
            <LogBlock title="Command Summary" text={String(message.metadata.commandSummary)} />
          )}

          {message.thinkingText?.trim() && (
            <LogBlock title="Thinking Stream" text={message.thinkingText} />
          )}

          {message.toolEvents.length > 0 && (
            <LogBlock title={`Tool Events (${message.toolEvents.length})`} text={JSON.stringify(message.toolEvents, null, 2)} />
          )}

          {message.rawStderr?.trim() && (
            <LogBlock title="Raw Stderr" text={message.rawStderr} isError />
          )}

          {!message.thinkingText?.trim() &&
            message.toolEvents.length === 0 &&
            !message.rawStderr?.trim() &&
            !message.metadata?.commandSummary && (
              <LogBlock title="Metadata" text={fullDump} />
            )}
        </div>
      </div>
    </div>
  );
};

const MetaCell: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div
    className="rounded-md border px-2.5 py-2"
    style={{
      backgroundColor: 'var(--wx-card-subtle)',
      borderColor: 'var(--wx-border)'
    }}
  >
    <div className="text-[10.5px] text-[var(--wx-text-muted)]">{label}</div>
    <div className="mt-0.5 truncate font-mono text-xs font-medium text-[var(--wx-text-primary)]">
      {value}
    </div>
  </div>
);

const LogBlock: React.FC<{ title: string; text: string; isError?: boolean }> = ({
  title,
  text,
  isError
}) => (
  <div>
    <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--wx-text-muted)]">
      {title}
    </div>
    <pre
      className={`max-h-[200px] overflow-auto rounded-md border p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all ${
        isError
          ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200'
          : 'border-[var(--wx-code-border)] bg-[var(--wx-code-bg)] text-[var(--wx-code-text)]'
      }`}
    >
      {text}
    </pre>
  </div>
);
