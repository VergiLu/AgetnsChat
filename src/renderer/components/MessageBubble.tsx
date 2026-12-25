import React, { useState, useEffect, useMemo } from 'react';
import {
  ChevronRight,
  Cog,
  Copy,
  Reply,
  Terminal,
  AtSign,
  Check,
  AlertCircle,
  Ban,
  Play,
  Wrench,
  Sparkles,
  Mail,
  Bell,
  MessageSquare
} from 'lucide-react';
import type {
  AgentRecord,
  CliProviderRecord,
  MessageAttachment,
  MessageRecord,
  ResolvedFileTarget
} from '@shared/types';
import { AgentAvatar, STATUS_LABEL } from './AgentAvatar';
import { MarkdownContent } from './MarkdownContent';
import { FileCard } from './FileCard';
import { FileTraceChip } from './FileTraceChip';
import { extractFileRefsFromToolEvents } from '../utils/file-paths';
import { copyToClipboard, formatLatency, truncatePreview } from '../utils/format';

interface MessageBubbleProps {
  message: MessageRecord;
  agent?: AgentRecord;
  provider?: CliProviderRecord;
  repliedMessage?: MessageRecord;
  repliedSenderName?: string;
  mentionNames: string[];
  otherMembers: AgentRecord[];
  workspacePath?: string | null;
  isDirect?: boolean;
  animateEnter?: boolean;
  highlighted?: boolean;
  onQuoteReply: (msg: MessageRecord) => void;
  onAskOtherComment: (msg: MessageRecord, targetAgent?: AgentRecord) => void;
  onViewRawLog: (msg: MessageRecord) => void;
  onContinueDiscussion: (extraTurns: number) => void;
  onOpenDirect?: (agentId: string) => void;
  onJumpToGroup?: (groupId: string) => void;
  onPreviewFile?: (path: string, line?: number | null, endLine?: number | null) => void;
  onOpenLightbox?: (attachment: MessageAttachment) => void;
  onForwardAttachment?: (attachment: MessageAttachment) => void;
  onAttachPath?: (path: string) => void;
}

interface ContextMenuPos {
  x: number;
  y: number;
}

export const MessageBubble: React.FC<MessageBubbleProps> = ({
  message,
  agent,
  provider,
  repliedMessage,
  repliedSenderName,
  mentionNames,
  otherMembers,
  workspacePath = null,
  isDirect = false,
  animateEnter = false,
  highlighted = false,
  onQuoteReply,
  onAskOtherComment,
  onViewRawLog,
  onContinueDiscussion,
  onOpenDirect,
  onJumpToGroup,
  onPreviewFile,
  onOpenLightbox,
  onForwardAttachment,
  onAttachPath
}) => {
  const isStreaming = message.status === 'streaming';
  const hasActivity = Boolean(message.thinkingText?.trim()) || (message.toolEvents?.length ?? 0) > 0;
  const [activityExpanded, setActivityExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [menuPos, setMenuPos] = useState<ContextMenuPos | null>(null);
  const [avatarPopoverOpen, setAvatarPopoverOpen] = useState(false);
  const [toolFileTargets, setToolFileTargets] = useState<ResolvedFileTarget[]>([]);

  // Extract & resolve file paths touched by toolEvents for 1-click Explorer trace
  const toolFileRaws = useMemo(() => {
    if (!message.toolEvents || message.toolEvents.length === 0) return [] as string[];
    const refs = extractFileRefsFromToolEvents(message.toolEvents);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of refs) {
      if (r.raw && !seen.has(r.raw)) {
        seen.add(r.raw);
        out.push(r.raw);
      }
    }
    return out.slice(0, 16);
  }, [message.toolEvents]);

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.agentChat?.files : undefined;
    if (!api?.resolvePaths || toolFileRaws.length === 0) {
      setToolFileTargets([]);
      return;
    }
    let cancelled = false;
    api
      .resolvePaths(toolFileRaws, workspacePath)
      .then((res) => {
        if (cancelled || !Array.isArray(res)) return;
        const unique = new Map<string, ResolvedFileTarget>();
        for (const t of res) {
          if (t.exists && t.resolvedPath) {
            unique.set(t.resolvedPath.toLowerCase(), t);
          }
        }
        setToolFileTargets(Array.from(unique.values()));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [toolFileRaws, workspacePath]);

  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuPos]);

  useEffect(() => {
    if (!avatarPopoverOpen) return;
    const close = () => setAvatarPopoverOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAvatarPopoverOpen(false);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [avatarPopoverOpen]);

  const activeTool = useMemo(
    () => message.toolEvents?.find((t) => t.status === 'running') ?? message.toolEvents?.[message.toolEvents.length - 1],
    [message.toolEvents]
  );

  // 1. System messages (pills, context divider, maxAutoTurns continue pill)
  if (message.senderType === 'system') {
    const isDivider =
      Boolean(message.metadata?.isContextDivider) || message.metadata?.noticeKind === 'divider';
    const canContinue = Boolean(message.metadata?.canContinueTurns);
    const extraTurns = Number(message.metadata?.suggestedExtraTurns || 2);

    if (isDivider) {
      return (
        <div className={`${animateEnter ? 'wx-msg-enter-system ' : ''}my-4 flex items-center gap-3 px-6 select-none`}>
          <div className="h-px flex-1 bg-[var(--wx-border-strong)]" />
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--wx-system-pill-bg)] px-3 py-0.5 text-[11px] text-[var(--wx-system-pill-text)]">
            <Sparkles className="h-3 w-3 text-[#07C160]" />
            {message.content || '以下是新话题（各 Agent 上下文会话已重置）'}
          </span>
          <div className="h-px flex-1 bg-[var(--wx-border-strong)]" />
        </div>
      );
    }

    return (
      <div className={`${animateEnter ? 'wx-msg-enter-system ' : ''}my-2.5 flex justify-center px-6`}>
        <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-md bg-[var(--wx-system-pill-bg)] px-3 py-1 text-[11.5px] text-[var(--wx-system-pill-text)]">
          <span>{message.content}</span>
          {canContinue && (
            <button
              type="button"
              onClick={() => onContinueDiscussion(extraTurns)}
              className="wx-pressable inline-flex items-center gap-1 rounded bg-[#07C160] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#06AD56] cursor-pointer"
            >
              <Play className="h-2.5 w-2.5 fill-current" />
              <span>继续讨论 {extraTurns} 轮</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const isUser = message.senderType === 'user';
  const attachments = message.metadata?.attachments ?? [];
  const handleCopy = async () => {
    const ok = await copyToClipboard(message.content || '');
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const openContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenuPos({ x: e.clientX, y: e.clientY });
  };

  const modelBadge = useMemo(() => {
    if (isUser) return null;
    const providerLabel = provider?.displayName || agent?.providerId?.toUpperCase() || '';
    const modelOrVer =
      message.metadata?.modelUsed ||
      agent?.model ||
      (provider?.version ? `v${provider.version.replace(/^v/i, '')}` : '');
    if (!providerLabel && !modelOrVer) return null;
    if (providerLabel && modelOrVer && modelOrVer.toLowerCase() !== providerLabel.toLowerCase()) {
      return `${providerLabel} · ${modelOrVer}`;
    }
    return providerLabel || modelOrVer;
  }, [isUser, provider, agent, message.metadata?.modelUsed]);

  const renderQuoteBlock = () => {
    if (!repliedMessage) return null;
    return (
      <div
        className="mb-2 rounded-[4px] border-l-[2.5px] border-[#07C160]/75 px-2.5 py-1.5 text-[11.5px] leading-snug"
        style={{ backgroundColor: 'var(--wx-quote-bg)' }}
      >
        <div className="font-medium opacity-80">{repliedSenderName || '引用消息'}</div>
        <div className="mt-0.5 line-clamp-2 opacity-75">
          {truncatePreview(repliedMessage.content, 110) || '[空消息]'}
        </div>
      </div>
    );
  };

  const renderAttachments = (cardVariant: 'user' | 'agent') => {
    if (attachments.length === 0) return null;
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        {attachments.map((att) => (
          <FileCard
            key={att.path}
            attachment={att}
            variant={cardVariant}
            onOpenLightbox={onOpenLightbox}
            onPreview={(path) => onPreviewFile?.(path)}
            onForward={onForwardAttachment}
          />
        ))}
      </div>
    );
  };

  // 2. Right-aligned User Bubble (WeChat Green)
  if (isUser) {
    return (
      <div
        data-message-id={message.messageId}
        className={`${animateEnter ? 'wx-msg-enter-right ' : ''}${highlighted ? 'wx-msg-highlight ' : ''}group my-3 flex justify-end gap-2.5 px-5 py-0.5`}
        onContextMenu={openContextMenu}
      >
        <div className="flex max-w-[74%] flex-col items-end">
          <div className="wx-bubble-right rounded-[6px] px-3.5 py-2.5 shadow-sm">
            {renderQuoteBlock()}
            <MarkdownContent
              content={message.content}
              mentionNames={mentionNames}
              variant="user"
              workspacePath={workspacePath}
              onPreviewFile={onPreviewFile}
              onAttachPath={onAttachPath}
            />
            {renderAttachments('user')}
          </div>

          {/* Hover actions */}
          <div className="mt-1 flex items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="复制"
            >
              {copied ? <Check className="h-3 w-3 text-[#07C160]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              type="button"
              onClick={() => onQuoteReply(message)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="引用回复"
            >
              <Reply className="h-3 w-3" />
              <span>引用</span>
            </button>
          </div>
        </div>

        <AgentAvatar name="我" isUser size="md" className="mt-0.5" />

        {menuPos && (
          <MessageContextMenu
            pos={menuPos}
            isAgent={false}
            otherMembers={otherMembers}
            onCopy={handleCopy}
            onQuote={() => onQuoteReply(message)}
            onAskOther={(target) => onAskOtherComment(message, target)}
            onRawLog={() => onViewRawLog(message)}
            onClose={() => setMenuPos(null)}
          />
        )}
      </div>
    );
  }

  // 3. Left-aligned Agent Bubble
  const displayName = agent?.name || message.senderId;
  const toolCount = message.toolEvents?.length ?? 0;
  const dmOrigin = message.metadata?.dmOrigin ?? null;
  const sentDmCount = Number(message.metadata?.sentDmCount ?? 0);

  return (
    <div
      data-message-id={message.messageId}
      className={`${animateEnter ? 'wx-msg-enter-left ' : ''}${highlighted ? 'wx-msg-highlight ' : ''}group my-3 flex items-start gap-2.5 px-5 py-0.5`}
      onContextMenu={openContextMenu}
    >
      <div className="relative mt-0.5 shrink-0">
        {!isDirect && onOpenDirect ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setAvatarPopoverOpen((v) => !v);
            }}
            title={`点击查看 ${displayName} 或私聊发任务`}
            className="block rounded-[6px] focus:outline-none cursor-pointer"
          >
            <AgentAvatar
              name={displayName}
              color={agent?.color}
              size="md"
              status={provider?.status}
              showStatusDot
              isTyping={isStreaming}
            />
          </button>
        ) : (
          <AgentAvatar
            name={displayName}
            color={agent?.color}
            size="md"
            status={provider?.status}
            showStatusDot
            isTyping={isStreaming}
          />
        )}

        {!isDirect && avatarPopoverOpen && onOpenDirect && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="wx-popover-in absolute left-0 top-full z-40 mt-1.5 w-[188px] rounded-lg border p-2.5"
            style={{
              backgroundColor: 'var(--wx-popover-bg)',
              borderColor: 'var(--wx-border-strong)',
              transformOrigin: 'top left'
            }}
          >
            <div className="flex items-center gap-2">
              <AgentAvatar
                name={displayName}
                color={agent?.color}
                size="sm"
                status={provider?.status}
                showStatusDot
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-[var(--wx-text-primary)]">
                  {displayName}
                </div>
                <div className="truncate text-[10px] text-[var(--wx-text-muted)]">
                  {provider ? STATUS_LABEL[provider.status] : agent?.providerId?.toUpperCase()}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAvatarPopoverOpen(false);
                onOpenDirect(agent?.id || message.senderId);
              }}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md bg-[#07C160] px-2.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>私聊发任务</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex min-w-0 max-w-[78%] flex-col items-start">
        {/* Name + CLI/Model badge */}
        <div className="mb-1 flex items-center gap-1.5 pl-0.5">
          <span className="text-[12px] font-medium text-[var(--wx-text-secondary)]">
            {displayName}
          </span>
          {modelBadge && (
            <span className="rounded bg-black/[0.06] dark:bg-white/[0.09] px-1.5 py-[1px] font-mono text-[10px] text-[var(--wx-text-muted)]">
              {modelBadge}
            </span>
          )}
          {isStreaming && (
            <span className="text-[10.5px] font-medium text-[#07C160] wx-discussing-pulse">
              生成中...
            </span>
          )}
        </div>

        {/* Speech Bubble */}
        <div className="wx-bubble-left w-full rounded-[6px] px-3.5 py-2.5 shadow-sm">
          {/* DM Origin Badge (inside Agent bubble when received via proactive DM) */}
          {dmOrigin && (
            <div
              className="mb-2 flex flex-wrap items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11px]"
              style={{
                borderColor: 'var(--wx-border)',
                backgroundColor: 'var(--wx-card-subtle)'
              }}
            >
              {dmOrigin.kind === 'group_private' ? (
                <>
                  <Mail className="h-3 w-3 shrink-0 text-[#07C160]" />
                  {dmOrigin.sourceGroupId && onJumpToGroup ? (
                    <button
                      type="button"
                      onClick={() => onJumpToGroup(dmOrigin.sourceGroupId!)}
                      className="truncate text-left font-medium text-[#07C160] hover:underline cursor-pointer"
                    >
                      ✉ 来自「{dmOrigin.sourceGroupName || '群聊'}」的主动私信
                    </button>
                  ) : (
                    <span className="truncate font-medium text-[var(--wx-text-secondary)]">
                      ✉ 来自「{dmOrigin.sourceGroupName || '群聊'}」的主动私信
                    </span>
                  )}
                </>
              ) : (
                <>
                  <Bell className="h-3 w-3 shrink-0 text-amber-500" />
                  <span className="font-medium text-[var(--wx-text-secondary)]">
                    🔔 外部任务主动推送
                  </span>
                </>
              )}

              {dmOrigin.title && (
                <span className="truncate rounded bg-black/[0.06] dark:bg-white/[0.08] px-1.5 py-[1px] text-[10px] text-[var(--wx-text-primary)]">
                  {dmOrigin.title}
                </span>
              )}

              {dmOrigin.priority === 'urgent' && (
                <span className="rounded bg-[#FA5151]/15 px-1.5 py-[1px] text-[10px] font-semibold text-[#FA5151]">
                  紧急
                </span>
              )}
            </div>
          )}

          {renderQuoteBlock()}

          {/* Collapsible Thinking & Tool Activity Card */}
          {(hasActivity || (isStreaming && !message.content)) && (
            <div
              className="mb-2 overflow-hidden rounded-[5px] border text-[11.5px]"
              style={{
                borderColor: 'var(--wx-border)',
                backgroundColor: 'var(--wx-card-subtle)'
              }}
            >
              <button
                type="button"
                onClick={() => setActivityExpanded((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[var(--wx-text-secondary)] hover:bg-black/[0.03] dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Cog
                    className={`h-3.5 w-3.5 shrink-0 text-[#07C160] ${
                      isStreaming ? 'animate-spin' : ''
                    }`}
                  />
                  <span className="truncate font-medium">
                    {isStreaming
                      ? activeTool?.status === 'running'
                        ? `正在调用 ${activeTool.name}${activeTool.summary ? `: ${activeTool.summary}` : '...'}`
                        : '思考与工具调用中...'
                      : `思考与工具调用${toolCount > 0 ? ` (${toolCount} 次工具)` : ''}`}
                  </span>
                </div>
                <span className="shrink-0 text-[var(--wx-text-muted)]">
                  <ChevronRight
                    className={`h-3.5 w-3.5 transition-transform duration-200 ${
                      activityExpanded ? 'rotate-90' : ''
                    }`}
                  />
                </span>
              </button>

              <div className="wx-collapse" data-open={activityExpanded ? 'true' : 'false'}>
                <div className="wx-collapse-inner">
                  <div
                    className="max-h-[220px] space-y-2 overflow-y-auto border-t px-2.5 py-2 text-[11.5px]"
                    style={{ borderColor: 'var(--wx-border)' }}
                  >
                    {message.toolEvents.length > 0 && (
                      <div className="space-y-1">
                        {message.toolEvents.map((tool) => (
                          <div
                            key={tool.id}
                            className="flex items-start gap-1.5 rounded bg-black/[0.04] dark:bg-white/[0.05] px-2 py-1 font-mono text-[11px]"
                          >
                            <Wrench className="mt-0.5 h-3 w-3 shrink-0 text-[var(--wx-text-muted)]" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-[var(--wx-text-primary)]">
                                  {tool.name}
                                </span>
                                <span
                                  className={`rounded px-1 text-[9.5px] ${
                                    tool.status === 'done'
                                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                                      : tool.status === 'error'
                                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                        : 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                                  }`}
                                >
                                  {tool.status === 'done'
                                    ? '完成'
                                    : tool.status === 'error'
                                      ? '失败'
                                      : '执行中'}
                                </span>
                              </div>
                              {(tool.summary || tool.input) && (
                                <div className="mt-0.5 truncate text-[var(--wx-text-secondary)]">
                                  {tool.summary || tool.input}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {toolFileTargets.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        <span className="text-[10px] text-[var(--wx-text-muted)]">读写文件:</span>
                        {toolFileTargets.map((ft) => (
                          <FileTraceChip
                            key={ft.resolvedPath || ft.rawText}
                            target={ft}
                            compact
                            onPreview={onPreviewFile}
                            onAttachPath={onAttachPath}
                          />
                        ))}
                      </div>
                    )}

                    {message.thinkingText?.trim() && (
                      <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--wx-text-secondary)]">
                        {message.thinkingText}
                      </pre>
                    )}

                    {!message.thinkingText?.trim() && message.toolEvents.length === 0 && (
                      <div className="text-[var(--wx-text-muted)]">等待 CLI 输出推理流...</div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Main Markdown Content */}
          {message.content ? (
            <div className="min-w-0">
              <MarkdownContent
                content={message.content}
                mentionNames={mentionNames}
                variant="agent"
                workspacePath={workspacePath}
                onPreviewFile={onPreviewFile}
                onAttachPath={onAttachPath}
              />
              {isStreaming && <span className="wx-stream-cursor" />}
            </div>
          ) : isStreaming ? (
            <div className="flex items-center gap-1.5 py-0.5 text-xs text-[var(--wx-text-muted)]">
              <span>等待首字响应</span>
              <span className="wx-stream-cursor" />
            </div>
          ) : null}

          {renderAttachments('agent')}

          {/* Error / Aborted Notice */}
          {message.status === 'error' && (
            <div className="mt-2 flex items-start gap-1.5 rounded bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-600 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <span>执行异常{message.exitCode != null ? ` (退出码 ${message.exitCode})` : ''}</span>
                {message.rawStderr && (
                  <p className="mt-0.5 line-clamp-2 font-mono text-[11px] opacity-85">
                    {message.rawStderr}
                  </p>
                )}
              </div>
            </div>
          )}

          {message.status === 'aborted' && (
            <div className="mt-2 inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
              <Ban className="h-3 w-3" />
              <span>已手动中止生成</span>
            </div>
          )}

          {/* Self-only bottom bar when group reply also dispatched private DM(s) */}
          {sentDmCount > 0 && (
            <div className="mt-2 border-t pt-1.5" style={{ borderColor: 'var(--wx-border)' }}>
              <button
                type="button"
                onClick={() => onOpenDirect?.(agent?.id || message.senderId)}
                className="inline-flex items-center gap-1.5 rounded bg-[#07C160]/10 px-2 py-1 text-[11px] font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/20 transition-colors cursor-pointer"
              >
                <Mail className="h-3 w-3 shrink-0" />
                <span>
                  ✉ 已向你发送 {sentDmCount} 条私信 · 查看
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Bottom Latency + Quick Actions */}
        <div className="mt-1 flex items-center gap-2 pl-0.5 text-[11px] text-[var(--wx-text-muted)]">
          {message.latencyMs != null && message.status !== 'streaming' && (
            <span className="rounded bg-black/[0.04] dark:bg-white/[0.06] px-1.5 py-[1px] font-mono text-[10.5px]">
              {formatLatency(message.latencyMs)}
            </span>
          )}

          <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="复制正文"
            >
              {copied ? <Check className="h-3 w-3 text-[#07C160]" /> : <Copy className="h-3 w-3" />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              type="button"
              onClick={() => onQuoteReply(message)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="引用回复"
            >
              <Reply className="h-3 w-3" />
              <span>引用</span>
            </button>
            {otherMembers.length > 0 && (
              <button
                type="button"
                onClick={() => onAskOtherComment(message, otherMembers[0])}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                title={`@${otherMembers[0].name} 点评此条`}
              >
                <AtSign className="h-3 w-3" />
                <span>让他人点评</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onViewRawLog(message)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="查看原始 CLI 运行日志"
            >
              <Terminal className="h-3 w-3" />
              <span>日志</span>
            </button>
          </div>
        </div>
      </div>

      {menuPos && (
        <MessageContextMenu
          pos={menuPos}
          isAgent
          otherMembers={otherMembers}
          onCopy={handleCopy}
          onQuote={() => onQuoteReply(message)}
          onAskOther={(target) => onAskOtherComment(message, target)}
          onRawLog={() => onViewRawLog(message)}
          onClose={() => setMenuPos(null)}
        />
      )}
    </div>
  );
};

interface MessageContextMenuProps {
  pos: ContextMenuPos;
  isAgent: boolean;
  otherMembers: AgentRecord[];
  onCopy: () => void;
  onQuote: () => void;
  onAskOther: (target?: AgentRecord) => void;
  onRawLog: () => void;
  onClose: () => void;
}

const MessageContextMenu: React.FC<MessageContextMenuProps> = ({
  pos,
  isAgent,
  otherMembers,
  onCopy,
  onQuote,
  onAskOther,
  onRawLog,
  onClose
}) => {
  return (
    <div
      className="wx-popover-in fixed z-50 min-w-[168px] rounded-md border py-1 text-xs"
      style={{
        left: Math.min(pos.x, window.innerWidth - 190),
        top: Math.min(pos.y, window.innerHeight - 210),
        backgroundColor: 'var(--wx-popover-bg)',
        borderColor: 'var(--wx-border-strong)',
        transformOrigin: 'top left'
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={() => {
          onCopy();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5" />
        <span>复制内容</span>
      </button>

      <button
        type="button"
        onClick={() => {
          onQuote();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
      >
        <Reply className="h-3.5 w-3.5" />
        <span>引用回复</span>
      </button>

      {otherMembers.length > 0 && (
        <>
          <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />
          <div className="px-3 py-1 text-[10.5px] font-medium text-[var(--wx-text-muted)]">
            @其他成员点评
          </div>
          {otherMembers.slice(0, 5).map((member) => (
            <button
              key={member.id}
              type="button"
              onClick={() => {
                onAskOther(member);
                onClose();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <AtSign className="h-3.5 w-3.5 text-[#07C160]" />
              <span className="truncate">@{member.name} 点评</span>
            </button>
          ))}
        </>
      )}

      {isAgent && (
        <>
          <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />
          <button
            type="button"
            onClick={() => {
              onRawLog();
              onClose();
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>查看原始运行日志</span>
          </button>
        </>
      )}
    </div>
  );
};
