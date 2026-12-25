import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  FolderOpen,
  Paperclip,
  Scissors,
  Send,
  X,
  Users,
  FileText,
  Image as ImageIcon,
  Folder
} from 'lucide-react';
import type {
  AgentRecord,
  CliProviderRecord,
  CliStatus,
  GroupWithDetails,
  MessageAttachment,
  MessageRecord
} from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar, STATUS_LABEL } from './AgentAvatar';
import { getFolderBasename, truncatePreview } from '../utils/format';
import { formatFileSize } from '../utils/file-paths';

interface ChatComposerProps {
  group: GroupWithDetails;
  memberAgents: AgentRecord[];
  providerMap: Map<string, CliProviderRecord>;
  replyTo: MessageRecord | null;
  replySenderName?: string;
}

interface MentionOption {
  key: string;
  insertText: string;
  label: string;
  sublabel: string;
  isAll?: boolean;
  agent?: AgentRecord;
  status?: CliStatus;
  offlineReason?: string;
}

const MODE_HINT: Record<GroupWithDetails['chatMode'], (maxTurns: number) => string> = {
  mention: () => '@点名模式 · 输入 @ 指定成员，不 @ 则全员并发回复',
  auto_discuss: (max) => `自由互聊 · Agent 可互相 @ 接力（上限 ${max} 轮）`,
  round_robin: () => '圆桌轮流 · 在线成员按序逐个发言',
  pipeline: () => '流水线接力 · 按成员角色顺序交棒产出'
};

const EMPTY_ATTACHMENTS: MessageAttachment[] = [];

export const ChatComposer: React.FC<ChatComposerProps> = ({
  group,
  memberAgents,
  providerMap,
  replyTo,
  replySenderName
}) => {
  const draft = useAppStore((s) => s.draftByGroup[group.id] ?? '');
  const setDraft = useAppStore((s) => s.setDraft);
  const setReplyTo = useAppStore((s) => s.setReplyTo);
  const attachments = useAppStore((s) => s.attachmentsByGroup[group.id] ?? EMPTY_ATTACHMENTS);
  const addAttachments = useAppStore((s) => s.addAttachments);
  const attachPathsToGroup = useAppStore((s) => s.attachPathsToGroup);
  const removeAttachment = useAppStore((s) => s.removeAttachment);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const pushToast = useAppStore((s) => s.pushToast);
  const sendMessage = useAppStore((s) => s.sendMessage);
  const resetSessions = useAppStore((s) => s.resetSessions);
  const updateGroup = useAppStore((s) => s.updateGroup);
  const pickDirectory = useAppStore((s) => s.pickDirectory);
  const pickFiles = useAppStore((s) => s.pickFiles);
  const sendOnEnter = useAppStore((s) => s.settings.sendOnEnter);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [mentionQuery, setMentionQuery] = useState<{ start: number; filter: string } | null>(null);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const isDirect = group.kind === 'direct';
  const directAgent = isDirect
    ? memberAgents.find((a) => a.id === group.directAgentId) ?? memberAgents[0]
    : undefined;

  // Focus textarea when replyTo changes or group switches
  useEffect(() => {
    setMentionQuery(null);
    textareaRef.current?.focus();
  }, [group.id, replyTo?.messageId]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    const allOpts: MentionOption[] = [
      {
        key: '__all__',
        insertText: '@所有人 ',
        label: '所有人',
        sublabel: `呼叫群内全部在线成员 (${memberAgents.length})`,
        isAll: true
      },
      ...memberAgents.map((agent) => {
        const provider = providerMap.get(agent.providerId);
        const status: CliStatus = provider ? (provider.enabled ? provider.status : 'disabled') : 'checking';
        const offline = status !== 'ready';
        const reason =
          status === 'needs_auth'
            ? provider?.authDetail || 'CLI 未登录，请前往诊断中心登录'
            : status === 'not_found'
              ? '未找到本地 CLI 可执行文件'
              : status === 'disabled'
                ? '该 CLI 已被手动停用'
                : status === 'checking'
                  ? '正在检测 CLI 状态...'
                  : undefined;
        return {
          key: agent.id,
          insertText: `@${agent.name} `,
          label: agent.name,
          sublabel: `${agent.providerId.toUpperCase()}${agent.model ? ` · ${agent.model}` : ''} · ${STATUS_LABEL[status]}`,
          agent,
          status,
          offlineReason: offline ? reason : undefined
        };
      })
    ];

    if (!mentionQuery) return allOpts;
    const f = mentionQuery.filter.toLowerCase();
    if (!f) return allOpts;
    return allOpts.filter(
      (opt) =>
        opt.label.toLowerCase().includes(f) ||
        opt.agent?.providerId.toLowerCase().includes(f) ||
        (opt.isAll && ('all'.includes(f) || '所有人'.includes(f)))
    );
  }, [memberAgents, providerMap, mentionQuery]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [mentionQuery?.filter, mentionOptions.length]);

  const detectMentionTrigger = (value: string, caret: number) => {
    if (isDirect) {
      setMentionQuery(null);
      return;
    }
    const before = value.slice(0, caret);
    const match = /(?:^|[\s，。,.!?;:：])@([^\s@]{0,24})$/.exec(before);
    if (match) {
      const atPos = before.lastIndexOf('@');
      setMentionQuery({ start: atPos, filter: match[1] });
    } else {
      setMentionQuery(null);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setDraft(group.id, val);
    detectMentionTrigger(val, e.target.selectionStart ?? val.length);
  };

  const insertMentionOption = (opt: MentionOption) => {
    if (!mentionQuery) return;
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, mentionQuery.start);
    const after = draft.slice(caret);
    const nextText = `${before}${opt.insertText}${after}`;
    setDraft(group.id, nextText);
    setMentionQuery(null);

    requestAnimationFrame(() => {
      if (el) {
        const nextPos = before.length + opt.insertText.length;
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const handleSend = () => {
    if (!draft.trim() && attachments.length === 0) return;
    setMentionQuery(null);
    sendMessage(group.id, draft);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery && mentionOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % mentionOptions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const chosen = mentionOptions[highlightIdx];
        if (chosen) {
          e.preventDefault();
          insertMentionOption(chosen);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }

    if (e.key === 'Enter') {
      const shouldSend = sendOnEnter ? !e.shiftKey && !e.ctrlKey && !e.metaKey : e.ctrlKey || e.metaKey;
      if (shouldSend) {
        e.preventDefault();
        handleSend();
      }
    }
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDirectory(group.workspacePath || undefined);
    if (picked) {
      await updateGroup(group.id, { workspacePath: picked });
    }
  };

  const handleAttachFiles = async () => {
    const paths = await pickFiles({ title: '选择要附带的文件或图片', multi: true });
    if (paths.length === 0) return;
    await attachPathsToGroup(group.id, paths);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;

    // 1. Check for pasted files copied from Windows Explorer
    const pastedFiles = Array.from(dt.files || []);
    const diskPaths = pastedFiles
      .map((f) => window.agentChat?.files?.getPathForFile?.(f) || '')
      .filter(Boolean);

    if (diskPaths.length > 0) {
      e.preventDefault();
      void attachPathsToGroup(group.id, diskPaths).then((added) => {
        if (added.length > 0) {
          pushToast('success', `已粘贴 ${added.length} 个文件到发送栏`);
        }
      });
      return;
    }

    // 2. Check for pasted screenshot / clipboard image data
    const items = Array.from(dt.items || []);
    const imageItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (imageItem) {
      const blob = imageItem.getAsFile();
      if (!blob) return;
      e.preventDefault();
      const mimeExt = imageItem.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
        if (!dataUrl || !window.agentChat?.files?.saveClipboardImage) return;
        void window.agentChat.files
          .saveClipboardImage(dataUrl, mimeExt)
          .then((att) => {
            addAttachments(group.id, [att]);
            pushToast('success', `已粘贴截图 ${att.name}`);
          })
          .catch((err) => {
            pushToast(
              'error',
              `保存粘贴图片失败: ${err instanceof Error ? err.message : String(err)}`
            );
          });
      };
      reader.readAsDataURL(blob);
    }
  };

  const canSend = Boolean(draft.trim()) || attachments.length > 0;

  return (
    <div
      className="relative flex shrink-0 flex-col border-t"
      style={{
        backgroundColor: 'var(--wx-composer-bg)',
        borderColor: 'var(--wx-border)'
      }}
    >
      {/* Live @Mention Autocomplete Popup */}
      {!isDirect && mentionQuery && mentionOptions.length > 0 && (
        <div
          className="wx-popover-in absolute bottom-full left-4 z-40 mb-1.5 w-[290px] overflow-hidden rounded-lg border"
          style={{
            backgroundColor: 'var(--wx-popover-bg)',
            borderColor: 'var(--wx-border-strong)',
            transformOrigin: 'bottom left'
          }}
        >
          <div
            className="flex items-center justify-between border-b px-3 py-1.5 text-[11px] text-[var(--wx-text-muted)]"
            style={{ borderColor: 'var(--wx-border)' }}
          >
            <span>选择要 @ 的群成员</span>
            <span className="font-mono text-[10px]">↑↓ 选择 · Enter 确认</span>
          </div>
          <div className="max-h-[240px] overflow-y-auto py-1">
            {mentionOptions.map((opt, idx) => {
              const active = idx === highlightIdx;
              const offline = Boolean(opt.offlineReason);
              return (
                <button
                  key={opt.key}
                  type="button"
                  title={opt.offlineReason || opt.sublabel}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMentionOption(opt);
                  }}
                  className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-[#07C160]/15' : 'hover:bg-black/5 dark:hover:bg-white/5'
                  } ${offline ? 'opacity-55' : ''}`}
                >
                  {opt.isAll ? (
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] bg-[#07C160] text-white">
                      <Users className="h-3.5 w-3.5" />
                    </div>
                  ) : (
                    <AgentAvatar
                      name={opt.label}
                      color={opt.agent?.color}
                      size="xs"
                      status={opt.status}
                      showStatusDot
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium text-[var(--wx-text-primary)]">
                        {opt.isAll ? '@所有人' : opt.label}
                      </span>
                      {offline && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1 py-[1px] text-[9.5px] text-amber-700 dark:text-amber-300">
                          不可用
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[10.5px] text-[var(--wx-text-muted)]">
                      {opt.offlineReason || opt.sublabel}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Toolbar Row */}
      <div className="flex items-center justify-between gap-2 px-4 pt-2 pb-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handlePickWorkspace}
            title={
              group.workspacePath
                ? `当前工作区: ${group.workspacePath}（点击切换）`
                : '绑定本地工作区目录'
            }
            className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs transition-colors cursor-pointer ${
              group.workspacePath
                ? 'text-[#07C160] hover:bg-[#07C160]/10'
                : 'text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
            }`}
          >
            <FolderOpen className="h-4 w-4" />
            <span className="hidden sm:inline text-[11.5px]">
              {group.workspacePath ? getFolderBasename(group.workspacePath) : '工作区'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleAttachFiles}
            title="附带本地文件或图片路径"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Paperclip className="h-4 w-4" />
            <span className="hidden sm:inline text-[11.5px]">附件</span>
          </button>

          <button
            type="button"
            onClick={() => resetSessions(group.id)}
            title="插入上下文分隔线并重置群内各 Agent 会话"
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Scissors className="h-4 w-4" />
            <span className="hidden sm:inline text-[11.5px]">新话题</span>
          </button>
        </div>

        <span className="truncate text-[11px] text-[var(--wx-text-muted)]">
          {isDirect
            ? `1对1私聊任务 · 直接给 ${directAgent?.name || group.name} 下发指令`
            : MODE_HINT[group.chatMode](group.maxAutoTurns)}
        </span>
      </div>

      {/* Reply Quote Bar */}
      {replyTo && (
        <div className="mx-4 mb-1.5 flex items-center justify-between gap-2 rounded-[5px] border-l-[3px] border-[#07C160] bg-black/[0.04] dark:bg-white/[0.06] px-2.5 py-1.5 text-xs">
          <div className="min-w-0 flex-1 truncate text-[var(--wx-text-secondary)]">
            <span className="font-medium text-[var(--wx-text-primary)]">
              引用 {replySenderName || '消息'}:{' '}
            </span>
            <span>{truncatePreview(replyTo.content, 90)}</span>
          </div>
          <button
            type="button"
            onClick={() => setReplyTo(group.id, null)}
            className="shrink-0 rounded p-0.5 text-[var(--wx-text-muted)] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
            title="取消引用"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Attachments Preview Row */}
      {attachments.length > 0 && (
        <div className="mx-4 mb-1.5 flex flex-wrap gap-2">
          {attachments.map((att) => (
            <div
              key={att.path}
              title={att.path}
              className="group inline-flex items-center gap-2 rounded-md border px-2 py-1 text-[11.5px] text-[var(--wx-text-primary)] shadow-sm"
              style={{
                borderColor: 'var(--wx-border-strong)',
                backgroundColor: 'var(--wx-card-bg)'
              }}
            >
              <button
                type="button"
                onClick={() => {
                  if (att.kind === 'image') {
                    openLightbox({ path: att.path, name: att.name, dataUrl: att.previewDataUrl });
                  } else {
                    openFilePreview({ path: att.path });
                  }
                }}
                className="inline-flex items-center gap-1.5 cursor-pointer"
              >
                {att.kind === 'image' && att.previewDataUrl ? (
                  <img
                    src={att.previewDataUrl}
                    alt={att.name}
                    className="h-7 w-7 rounded object-cover"
                  />
                ) : att.kind === 'image' ? (
                  <ImageIcon className="h-3.5 w-3.5 text-[#07C160]" />
                ) : att.kind === 'folder' ? (
                  <Folder className="h-3.5 w-3.5 text-amber-500" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-sky-500" />
                )}
                <div className="flex flex-col items-start text-left">
                  <span className="max-w-[160px] truncate leading-tight">{att.name}</span>
                  {att.size != null && att.kind !== 'folder' && (
                    <span className="text-[9.5px] text-[var(--wx-text-muted)]">
                      {formatFileSize(att.size)}
                    </span>
                  )}
                </div>
              </button>
              <button
                type="button"
                onClick={() => removeAttachment(group.id, att.path)}
                className="rounded p-0.5 text-[var(--wx-text-muted)] hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                title="移除附件"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Textarea */}
      <div className="px-4">
        <textarea
          ref={textareaRef}
          rows={3}
          value={draft}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onClick={(e) =>
            detectMentionTrigger(
              e.currentTarget.value,
              e.currentTarget.selectionStart ?? e.currentTarget.value.length
            )
          }
          placeholder={
            isDirect
              ? `直接给 ${directAgent?.name || group.name} 发送任务（支持拖拽文件 / Ctrl+V 贴图）...`
              : '输入消息，键入 @ 提及成员（支持拖拽文件/文件夹、Ctrl+V 贴图）...'
          }
          className="max-h-[160px] min-h-[68px] w-full resize-none bg-transparent py-1 text-[13.5px] leading-relaxed text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
        />
      </div>

      {/* Bottom Action Bar */}
      <div className="flex items-center justify-between px-4 pb-3 pt-1">
        <span className="text-[11px] text-[var(--wx-text-muted)]">
          {sendOnEnter ? 'Enter 发送 · Shift+Enter 换行' : 'Ctrl+Enter 发送 · Enter 换行'}
        </span>

        <button
          type="button"
          disabled={!canSend}
          onClick={handleSend}
          className={`wx-pressable inline-flex items-center gap-1.5 rounded-[5px] px-4 py-1.5 text-xs font-medium ${
            canSend
              ? 'bg-[#07C160] text-white hover:bg-[#06AD56] cursor-pointer shadow-sm'
              : 'bg-black/[0.08] dark:bg-white/[0.08] text-[var(--wx-text-muted)] cursor-not-allowed'
          }`}
        >
          <span>发送</span>
          <Send className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
