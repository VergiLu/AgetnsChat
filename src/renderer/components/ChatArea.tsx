import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import {
  FolderOpen,
  MoreHorizontal,
  OctagonX,
  ArrowDown,
  ChevronDown,
  Sparkles,
  AtSign,
  RefreshCw,
  GitBranch,
  BarChart3,
  ShieldCheck,
  ShieldAlert,
  History,
  Zap,
  Search,
  FolderKanban,
  Upload,
  Folder,
  Paperclip,
  X
} from 'lucide-react';
import appIconUrl from '../assets/app-icon.svg';
import type {
  AgentRecord,
  ChatMode,
  CliProviderRecord,
  MessageAttachment,
  MessageRecord
} from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { MessageBubble } from './MessageBubble';
import { ChatComposer } from './ChatComposer';
import { AgentAvatar } from './AgentAvatar';
import { AgentQuotaSidebar } from './AgentQuotaSidebar';
import {
  formatMessageDividerTime,
  getFolderBasename,
  shouldShowTimeDivider
} from '../utils/format';

const CHAT_MODE_META: Record<
  ChatMode,
  { label: string; shortDesc: string; icon: React.FC<{ className?: string }> }
> = {
  mention: { label: '@点名', shortDesc: '仅回复用户点名', icon: AtSign },
  auto_discuss: { label: '自由互聊', shortDesc: 'Agent 间可互相 @ 接力', icon: Sparkles },
  round_robin: { label: '圆桌轮流', shortDesc: '按序依次发言', icon: RefreshCw },
  pipeline: { label: '流水线', shortDesc: '分阶段接棒产出', icon: GitBranch }
};

export const ChatArea: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const agents = useAppStore((s) => s.agents);
  const providers = useAppStore((s) => s.providers);
  const messagesByGroup = useAppStore((s) => s.messagesByGroup);
  const turnInfoByGroup = useAppStore((s) => s.turnInfoByGroup);
  const groupDrawerOpen = useAppStore((s) => s.groupDrawerOpen);
  const rightPanelTab = useAppStore((s) => s.rightPanelTab);
  const quotaPanelOpen = useAppStore((s) => s.quotaPanelOpen);
  const toggleGroupDrawer = useAppStore((s) => s.toggleGroupDrawer);
  const toggleRightPanelTab = useAppStore((s) => s.toggleRightPanelTab);
  const setQuotaPanelOpen = useAppStore((s) => s.setQuotaPanelOpen);
  const openDirect = useAppStore((s) => s.openDirect);
  const selectGroup = useAppStore((s) => s.selectGroup);
  const pushToast = useAppStore((s) => s.pushToast);
  const setCreateGroupOpen = useAppStore((s) => s.setCreateGroupOpen);
  const updateGroup = useAppStore((s) => s.updateGroup);
  const updateGroupMember = useAppStore((s) => s.updateGroupMember);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const dshNativePassthrough = useAppStore((s) => s.settings.dshNativePassthrough);
  const openHarnessTab = useAppStore((s) => s.openHarnessTab);
  const harnessSessions = useAppStore((s) => s.harnessSessions);
  const harnessSessionsLoading = useAppStore((s) => s.harnessSessionsLoading);
  const loadHarnessSessions = useAppStore((s) => s.loadHarnessSessions);
  const pickDirectory = useAppStore((s) => s.pickDirectory);
  const stopGroup = useAppStore((s) => s.stopGroup);
  const stopAll = useAppStore((s) => s.stopAll);
  const continueDiscussion = useAppStore((s) => s.continueDiscussion);
  const replyToByGroup = useAppStore((s) => s.replyToByGroup);
  const setReplyTo = useAppStore((s) => s.setReplyTo);
  const appendToDraft = useAppStore((s) => s.appendToDraft);
  const addAttachments = useAppStore((s) => s.addAttachments);
  const attachPathsToGroup = useAppStore((s) => s.attachPathsToGroup);
  const setRawLogMessage = useAppStore((s) => s.setRawLogMessage);
  const openFilePreview = useAppStore((s) => s.openFilePreview);
  const openLightbox = useAppStore((s) => s.openLightbox);
  const setChatSearchOpen = useAppStore((s) => s.setChatSearchOpen);
  const setForwardAttachments = useAppStore((s) => s.setForwardAttachments);
  const highlightedMessageId = useAppStore((s) => s.highlightedMessageId);

  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [dshSessionMenuOpen, setDshSessionMenuOpen] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [hasUnseenBelow, setHasUnseenBelow] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [pendingDroppedFolders, setPendingDroppedFolders] = useState<MessageAttachment[]>([]);
  const dragDepthRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const seenMsgIdsRef = useRef<Set<string>>(new Set());
  const seenGroupRef = useRef<string | null>(null);

  const group = useMemo(
    () => groups.find((g) => g.id === activeGroupId) ?? null,
    [groups, activeGroupId]
  );

  const agentMap = useMemo(() => {
    const map = new Map<string, AgentRecord>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const providerMap = useMemo(() => {
    const map = new Map<string, CliProviderRecord>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const messages = useMemo(
    () => (group ? messagesByGroup[group.id] ?? [] : []),
    [group, messagesByGroup]
  );

  const messageById = useMemo(() => {
    const map = new Map<string, MessageRecord>();
    for (const m of messages) map.set(m.messageId, m);
    return map;
  }, [messages]);

  const memberAgents = useMemo(() => {
    if (!group) return [];
    return [...group.members]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((m) => agentMap.get(m.agentId))
      .filter((a): a is AgentRecord => Boolean(a));
  }, [group, agentMap]);

  const mentionNames = useMemo(
    () => memberAgents.flatMap((a) => [a.name, a.providerId]),
    [memberAgents]
  );

  const totalGlobalActive = useMemo(
    () => groups.reduce((acc, g) => acc + (g.activeAgentIds?.length || 0), 0),
    [groups]
  );

  // Close dropdown menus on outside click
  useEffect(() => {
    if (!modeMenuOpen && !dshSessionMenuOpen) return;
    const close = () => {
      setModeMenuOpen(false);
      setDshSessionMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [modeMenuOpen, dshSessionMenuOpen]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    setIsAtBottom(true);
    setHasUnseenBelow(false);
  }, []);

  // Snap to bottom when switching groups and snapshot history IDs so history doesn't re-animate
  useEffect(() => {
    seenGroupRef.current = group?.id ?? null;
    seenMsgIdsRef.current = new Set(messages.map((m) => m.messageId));
    setIsAtBottom(true);
    setHasUnseenBelow(false);
    setPendingDroppedFolders([]);
    requestAnimationFrame(() => scrollToBottom('auto'));
  }, [group?.id, scrollToBottom]);

  // Smoothly scroll to search-jumped message when highlightedMessageId updates
  useEffect(() => {
    if (!highlightedMessageId) return;
    requestAnimationFrame(() => {
      const container = scrollRef.current;
      if (!container) return;
      const targetEl = container.querySelector(
        `[data-message-id="${CSS.escape(highlightedMessageId)}"]`
      );
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, [highlightedMessageId, messages.length]);

  // Track newly appended messages after initial group load
  const newMsgIds = useMemo(() => {
    if (!group || seenGroupRef.current !== group.id) return new Set<string>();
    const fresh = new Set<string>();
    for (const m of messages) {
      if (!seenMsgIdsRef.current.has(m.messageId)) {
        fresh.add(m.messageId);
      }
    }
    return fresh;
  }, [group, messages]);

  useEffect(() => {
    if (!group) return;
    if (seenGroupRef.current !== group.id) {
      seenGroupRef.current = group.id;
      seenMsgIdsRef.current = new Set(messages.map((m) => m.messageId));
      return;
    }
    for (const m of messages) {
      seenMsgIdsRef.current.add(m.messageId);
    }
  }, [group, messages]);

  // Smooth auto-scroll on new messages / streaming chunks if near bottom
  const lastMsg = messages[messages.length - 1];
  const lastSig = lastMsg
    ? `${lastMsg.messageId}:${lastMsg.content.length}:${lastMsg.thinkingText.length}:${lastMsg.toolEvents.length}:${lastMsg.status}`
    : '';

  useEffect(() => {
    if (!group) return;
    if (isAtBottom) {
      requestAnimationFrame(() => scrollToBottom('auto'));
    } else if (messages.length > 0) {
      setHasUnseenBelow(true);
    }
  }, [messages.length, lastSig, isAtBottom, group?.id, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distFromBottom < 72;
    setIsAtBottom(nearBottom);
    if (nearBottom) setHasUnseenBelow(false);
  };

  const getSenderName = (msg?: MessageRecord) => {
    if (!msg) return '';
    if (msg.senderType === 'user') return '我';
    if (msg.senderType === 'system') return '系统';
    return agentMap.get(msg.senderId)?.name || msg.senderId;
  };

  if (!group) {
    return (
      <main
        className="wx-view-enter flex flex-1 flex-col items-center justify-center p-8 text-center select-none"
        style={{ backgroundColor: 'var(--wx-chat-bg)' }}
      >
        <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl shadow-md">
          <img
            src={appIconUrl}
            alt="AgentsChat"
            draggable={false}
            className="h-16 w-16 rounded-2xl object-contain"
          />
        </div>
        <h2 className="text-base font-semibold text-[var(--wx-text-primary)]">
          欢迎使用 AgentsChat
        </h2>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[var(--wx-text-muted)]">
          选择左侧一个群聊，或点击下方按钮把本地 Codex、AGY、DSH 拉进同一个微信群实时协作。
        </p>
        <button
          type="button"
          onClick={() => setCreateGroupOpen(true)}
          className="wx-pressable mt-5 rounded-md bg-[#07C160] px-5 py-2 text-xs font-medium text-white hover:bg-[#06AD56] shadow-sm cursor-pointer"
        >
          + 发起新群聊
        </button>
      </main>
    );
  }

  const isDirect = group.kind === 'direct';
  const directMember = isDirect ? group.members[0] ?? null : null;
  const directAgent = isDirect
    ? agentMap.get(group.directAgentId ?? directMember?.agentId ?? '') ?? memberAgents[0] ?? null
    : null;
  const directProvider = directAgent ? providerMap.get(directAgent.providerId) : undefined;
  const rightPanelVisible = quotaPanelOpen || groupDrawerOpen;
  const isInfoDrawerActive = groupDrawerOpen && rightPanelTab === 'info';
  const isFilesDrawerActive = rightPanelVisible && rightPanelTab === 'files';

  const groupActiveIds = group.activeAgentIds ?? [];
  const isGroupRunning = groupActiveIds.length > 0;
  const anyRunning = isGroupRunning || totalGlobalActive > 0;
  const turnInfo = turnInfoByGroup[group.id];
  const currentMode = CHAT_MODE_META[group.chatMode] || CHAT_MODE_META.mention;
  const CurrentModeIcon = currentMode.icon;
  const replyTo = replyToByGroup[group.id] ?? null;

  const handlePickWorkspace = async () => {
    const picked = await pickDirectory(group.workspacePath || undefined);
    if (picked) {
      await updateGroup(group.id, { workspacePath: picked });
    }
  };

  const handleToggleDirectWrite = async () => {
    if (!directAgent || !directMember) return;
    const nextWrite = !directMember.allowWrite;
    await updateGroupMember(group.id, directAgent.id, { allowWrite: nextWrite });
    pushToast(
      nextWrite ? 'warning' : 'info',
      nextWrite
        ? `已允许 ${directAgent.name} 在私聊中写入工作区`
        : `已将 ${directAgent.name} 私聊切换为只读沙箱`
    );
  };

  const handleToggleDshNative = async () => {
    const next = !dshNativePassthrough;
    await updateSettings({ dshNativePassthrough: next });
    pushToast(
      'info',
      next
        ? '已开启 Harness 原生直通：输入内容原样直达 DeepSeek Harness（含斜杠指令与桌面插件）'
        : '已切换为 AgentsChat 包装模式'
    );
  };

  const handleOpenDshSessionMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !dshSessionMenuOpen;
    setDshSessionMenuOpen(next);
    if (next) {
      void loadHarnessSessions(null);
    }
  };

  const handleSelectHarnessSession = async (sessionId: string | null, workspacePath?: string | null) => {
    if (!directAgent) return;
    setDshSessionMenuOpen(false);
    await updateGroupMember(group.id, directAgent.id, { externalSessionId: sessionId });
    if (workspacePath && !group.workspacePath) {
      await updateGroup(group.id, { workspacePath });
    }
    pushToast(
      'success',
      sessionId
        ? `已续接本机 Harness 会话 (${sessionId.slice(0, 16)}...)`
        : '已切换为全新 Harness 会话'
    );
  };

  const handleAskOtherComment = (msg: MessageRecord, target?: AgentRecord) => {
    setReplyTo(group.id, msg);
    if (target) {
      appendToDraft(group.id, `@${target.name} 请点评一下这条内容 `);
    }
  };

  // Drag-and-Drop handlers for files, images, and folders
  const handleDragEnter = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragActive(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragActive(false);

    const droppedFiles = Array.from(e.dataTransfer.files || []);
    if (droppedFiles.length === 0) return;

    const rawPaths = droppedFiles
      .map((f) => window.agentChat?.files?.getPathForFile?.(f) || '')
      .filter(Boolean);

    if (rawPaths.length === 0) {
      pushToast('warning', '未能获取拖入项目的本地磁盘路径');
      return;
    }

    const inspected = window.agentChat?.files?.inspectPaths
      ? await window.agentChat.files.inspectPaths(rawPaths).catch(() => [])
      : rawPaths.map<MessageAttachment>((p) => ({
          name: getFolderBasename(p),
          path: p,
          kind: 'file',
          source: 'drop'
        }));

    const folders = inspected.filter((item) => item.kind === 'folder');
    const regularFiles = inspected
      .filter((item) => item.kind !== 'folder')
      .map<MessageAttachment>((item) => ({ ...item, source: 'drop' }));

    if (regularFiles.length > 0) {
      addAttachments(group.id, regularFiles);
      pushToast('success', `已添加 ${regularFiles.length} 个文件到发送栏`);
    }

    if (folders.length > 0) {
      setPendingDroppedFolders(folders.map((f) => ({ ...f, source: 'drop' })));
    }
  };

  const handleAttachDroppedFolders = () => {
    if (pendingDroppedFolders.length === 0) return;
    addAttachments(group.id, pendingDroppedFolders);
    pushToast('success', `已将 ${pendingDroppedFolders.length} 个文件夹作为附件添加`);
    setPendingDroppedFolders([]);
  };

  const handleSetDroppedFolderAsWorkspace = async () => {
    const first = pendingDroppedFolders[0];
    if (!first) return;
    await updateGroup(group.id, { workspacePath: first.path });
    pushToast('success', `已将「${first.name}」设为当前工作区`);
    setPendingDroppedFolders([]);
  };

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden">
      {/* Main Chat Column (Full-area Drag & Drop target) */}
      <main
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
        className="relative flex min-w-0 flex-1 flex-col"
        style={{ backgroundColor: 'var(--wx-chat-bg)' }}
      >
        {/* Frosted WeChat Drag-and-Drop Overlay */}
        {isDragActive && (
          <div className="wx-drop-overlay pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#07C160] bg-[var(--wx-card-bg)]/85 backdrop-blur-sm shadow-2xl">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#07C160]/15 text-[#07C160]">
              <Upload className="h-7 w-7" />
            </div>
            <p className="mt-3 text-sm font-semibold text-[var(--wx-text-primary)]">
              松开以传入文件、图片或文件夹
            </p>
            <p className="mt-1 text-xs text-[var(--wx-text-muted)]">
              文件将附带给 Agent，拖入文件夹可选作附件或设为工作区
            </p>
          </div>
        )}
        {/* Top Chat Header */}
        <header
          className="flex h-[56px] shrink-0 items-center justify-between gap-3 border-b px-5 backdrop-blur-md select-none"
          style={{
            backgroundColor: 'var(--wx-header-bg)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {isDirect ? (
              <>
                <AgentAvatar
                  name={directAgent?.name || group.name}
                  color={directAgent?.color}
                  size="sm"
                  status={directProvider?.status}
                  showStatusDot
                />
                <h1 className="truncate text-[15.5px] font-semibold text-[var(--wx-text-primary)]">
                  {directAgent?.name || group.name}
                </h1>
                <span className="hidden sm:inline-flex shrink-0 rounded bg-black/[0.06] dark:bg-white/[0.09] px-1.5 py-[1px] font-mono text-[10.5px] text-[var(--wx-text-muted)]">
                  {directProvider?.displayName || directAgent?.providerId?.toUpperCase() || 'CLI'}
                  {directAgent?.model ? ` · ${directAgent.model}` : ''}
                </span>
                <span className="shrink-0 rounded-full bg-[#07C160]/12 px-2 py-0.5 text-[10.5px] font-medium text-[#07C160]">
                  1对1任务
                </span>
              </>
            ) : (
              <>
                <h1 className="truncate text-[15.5px] font-semibold text-[var(--wx-text-primary)]">
                  {group.name}
                </h1>
                <span className="shrink-0 text-xs text-[var(--wx-text-muted)]">
                  ({group.members.length + 1})
                </span>
              </>
            )}

            {/* Clickable Workspace Chip */}
            <button
              type="button"
              onClick={handlePickWorkspace}
              title={
                group.workspacePath
                  ? `工作区: ${group.workspacePath}（点击切换文件夹）`
                  : '未绑定工作区，点击选择本地文件夹'
              }
              className={`hidden md:inline-flex max-w-[180px] items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] transition-colors cursor-pointer ${
                group.workspacePath
                  ? 'border-[#07C160]/35 bg-[#07C160]/10 text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/15'
                  : 'border-[var(--wx-border-strong)] text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <FolderOpen className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {group.workspacePath ? getFolderBasename(group.workspacePath) : '绑定工作区'}
              </span>
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* DM Quick Read-Only / Allow-Write Toggle (+ DSH Harness Parity Controls) OR Group Mode Switcher */}
            {isDirect ? (
              <div className="flex items-center gap-1.5">
                {directAgent?.providerId === 'dsh' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleToggleDshNative()}
                      title={
                        dshNativePassthrough
                          ? 'Harness 原生直通已开启：输入原样发送给 DeepSeek Harness（支持全部桌面插件与原生指令），点击关闭'
                          : '点击开启 Harness 原生直通模式'
                      }
                      className={`wx-pressable inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                        dshNativePassthrough
                          ? 'border-[#2563EB]/40 bg-[#2563EB]/12 text-[#2563EB] dark:text-blue-300 hover:bg-[#2563EB]/20'
                          : 'border-[var(--wx-border-strong)] text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10'
                      }`}
                    >
                      <Zap className="h-3 w-3" />
                      <span className="hidden lg:inline">Harness 原生</span>
                    </button>

                    <div className="relative">
                      <button
                        type="button"
                        onClick={handleOpenDshSessionMenu}
                        title={
                          directMember?.externalSessionId
                            ? `当前续接 Harness 会话: ${directMember.externalSessionId}（点击切换本机历史会话）`
                            : '点击续接本机 DeepSeek Harness 历史会话'
                        }
                        className="wx-pressable inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                        style={{ borderColor: 'var(--wx-border-strong)' }}
                      >
                        <History className="h-3 w-3" />
                        <span className="hidden xl:inline">
                          {directMember?.externalSessionId ? '已接会话' : '历史会话'}
                        </span>
                      </button>

                      {dshSessionMenuOpen && (
                        <div
                          className="wx-popover-in absolute right-0 top-full z-40 mt-1.5 w-[290px] overflow-hidden rounded-lg border shadow-xl"
                          style={{
                            backgroundColor: 'var(--wx-popover-bg)',
                            borderColor: 'var(--wx-border-strong)'
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div
                            className="flex items-center justify-between border-b px-3 py-2 text-[11px] font-medium text-[var(--wx-text-secondary)]"
                            style={{ borderColor: 'var(--wx-border)' }}
                          >
                            <span>本机 DeepSeek Harness 会话</span>
                            {directMember?.externalSessionId && (
                              <button
                                type="button"
                                onClick={() => void handleSelectHarnessSession(null)}
                                className="text-[10.5px] text-[#07C160] hover:underline cursor-pointer"
                              >
                                新建空白会话
                              </button>
                            )}
                          </div>
                          <div className="max-h-[260px] overflow-y-auto py-1">
                            {harnessSessionsLoading ? (
                              <div className="px-3 py-4 text-center text-[11px] text-[var(--wx-text-muted)]">
                                正在读取 ~/.dsh/sessions ...
                              </div>
                            ) : harnessSessions.length === 0 ? (
                              <div className="px-3 py-4 text-center text-[11px] text-[var(--wx-text-muted)]">
                                暂未找到本机 Harness 历史会话
                              </div>
                            ) : (
                              harnessSessions.map((sess) => {
                                const active = directMember?.externalSessionId === sess.sessionId;
                                return (
                                  <button
                                    key={sess.sessionId}
                                    type="button"
                                    onClick={() =>
                                      void handleSelectHarnessSession(
                                        sess.sessionId,
                                        sess.workspacePath
                                      )
                                    }
                                    className={`flex w-full flex-col gap-0.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                                      active
                                        ? 'bg-[#07C160]/12 text-[#07C160]'
                                        : 'text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10'
                                    }`}
                                  >
                                    <div className="truncate text-[11.5px] font-medium">
                                      {sess.title || sess.sessionId}
                                    </div>
                                    <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--wx-text-muted)]">
                                      <span className="truncate font-mono">
                                        {sess.workspaceLabel}
                                      </span>
                                      <span className="shrink-0">
                                        {sess.updatedAt.slice(5, 16).replace('T', ' ')}
                                      </span>
                                    </div>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => openHarnessTab()}
                      title="打开完整内置 DeepSeek Harness 原生工作台"
                      className="wx-pressable inline-flex items-center gap-1 rounded-full border border-[#07C160]/40 bg-[#07C160]/10 px-2.5 py-1 text-[11px] font-medium text-[#059669] dark:text-[#4ADE80] hover:bg-[#07C160]/20 cursor-pointer"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>工作台</span>
                    </button>
                  </>
                )}

                {directMember && (
                  <button
                    type="button"
                    onClick={() => void handleToggleDirectWrite()}
                    title={
                      directMember.allowWrite
                        ? '当前允许写入工作区，点击切换为只读沙箱'
                        : '当前为只读沙箱，点击切换为允许写入'
                    }
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      directMember.allowWrite
                        ? 'border-amber-500/40 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                        : 'border-[var(--wx-border-strong)] text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
                    }`}
                  >
                    {directMember.allowWrite ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-[#07C160]" />
                    )}
                    <span>{directMember.allowWrite ? '允许写入' : '只读'}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setModeMenuOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                  title="切换群聊协作模式"
                >
                  <CurrentModeIcon className="h-3.5 w-3.5 text-[#07C160]" />
                  <span>{currentMode.label}</span>
                  <ChevronDown className="h-3 w-3 text-[var(--wx-text-muted)]" />
                </button>

                {modeMenuOpen && (
                  <div
                    className="wx-popover-in absolute right-0 top-full z-40 mt-1.5 w-[210px] rounded-lg border py-1"
                    style={{
                      backgroundColor: 'var(--wx-popover-bg)',
                      borderColor: 'var(--wx-border-strong)'
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(Object.keys(CHAT_MODE_META) as ChatMode[]).map((modeKey) => {
                      const meta = CHAT_MODE_META[modeKey];
                      const Icon = meta.icon;
                      const active = group.chatMode === modeKey;
                      return (
                        <button
                          key={modeKey}
                          type="button"
                          onClick={() => {
                            updateGroup(group.id, { chatMode: modeKey });
                            setModeMenuOpen(false);
                          }}
                          className={`flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#07C160]/12 text-[#07C160]'
                              : 'text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10'
                          }`}
                        >
                          <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <div className="min-w-0">
                            <div className="text-xs font-medium">{meta.label}</div>
                            <div className="text-[10.5px] text-[var(--wx-text-muted)]">
                              {meta.shortDesc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Prominent Red Stop All Button */}
            {anyRunning && (
              <button
                type="button"
                onClick={() => (isGroupRunning ? stopGroup(group.id) : stopAll())}
                title={
                  isGroupRunning
                    ? '立即终止本会话所有正在运行的 CLI 子进程'
                    : '立即终止全部会话中正在运行的 CLI 子进程'
                }
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#FA5151] px-3 py-1 text-xs font-semibold text-white shadow-sm hover:bg-[#E04343] cursor-pointer"
              >
                <OctagonX className="h-3.5 w-3.5 animate-pulse" />
                <span>停止全部</span>
              </button>
            )}

            {/* Search Chat History & Files (Ctrl+F) */}
            <button
              type="button"
              onClick={() => setChatSearchOpen(true)}
              title="查找聊天记录与文件 (Ctrl+F)"
              className="wx-pressable flex h-8 w-8 items-center justify-center rounded-md text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <Search className="h-4 w-4" />
            </button>

            {/* Chat Files & Workspace Tree Button */}
            <button
              type="button"
              onClick={() =>
                isFilesDrawerActive
                  ? toggleRightPanelTab('quota')
                  : toggleRightPanelTab('files')
              }
              title="聊天文件中心与工作区文件树"
              className={`wx-pressable flex h-8 w-8 items-center justify-center rounded-md cursor-pointer ${
                isFilesDrawerActive
                  ? 'bg-[#07C160]/15 text-[#07C160]'
                  : 'text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <FolderKanban className="h-4 w-4" />
            </button>

            {/* Restore Quota Sidebar Button when collapsed */}
            {!rightPanelVisible && (
              <button
                type="button"
                onClick={() => void setQuotaPanelOpen(true)}
                title="展开额度监控面板"
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-medium text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <BarChart3 className="h-3.5 w-3.5 text-[#07C160]" />
                <span>额度</span>
              </button>
            )}

            {/* Group Info Drawer Toggle */}
            <button
              type="button"
              onClick={() => toggleGroupDrawer()}
              title="群聊信息与设置"
              className={`wx-pressable flex h-8 w-8 items-center justify-center rounded-md cursor-pointer ${
                isInfoDrawerActive
                  ? 'bg-[#07C160]/15 text-[#07C160]'
                  : 'text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
              }`}
            >
              <MoreHorizontal className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Subtle Group Announcement Strip (group only, if set) */}
        {!isDirect && group.announcement?.trim() && (
          <div
            onClick={() => toggleGroupDrawer(true)}
            className="flex shrink-0 cursor-pointer items-center gap-2 border-b px-5 py-1.5 text-[11.5px] text-[var(--wx-text-secondary)] hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
            style={{
              backgroundColor: 'var(--wx-card-subtle)',
              borderColor: 'var(--wx-border)'
            }}
            title="点击查看或编辑群公告"
          >
            <span className="shrink-0 rounded bg-[#07C160]/15 px-1.5 py-[1px] text-[10px] font-semibold text-[#07C160]">
              群公告
            </span>
            <span className="truncate">{group.announcement}</span>
          </div>
        )}

        {/* Message Stream Area */}
        <div key={group.id} className="wx-chat-enter relative min-h-0 flex-1">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="h-full overflow-y-auto py-3"
          >
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-6 text-center select-none">
                {isDirect ? (
                  <>
                    <p className="text-xs font-medium text-[var(--wx-text-secondary)]">
                      与「{directAgent?.name || group.name}」的 1 对 1 私聊任务窗口已就绪
                    </p>
                    <p className="mt-1.5 max-w-md text-[11.5px] leading-relaxed text-[var(--wx-text-muted)]">
                      直接输入需求或问题即可下发任务，无需使用 <code className="rounded bg-black/5 dark:bg-white/10 px-1 py-0.5">@</code> 提及。
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-xs font-medium text-[var(--wx-text-secondary)]">
                      群聊「{group.name}」已准备就绪
                    </p>
                    <p className="mt-1.5 max-w-md text-[11.5px] leading-relaxed text-[var(--wx-text-muted)]">
                      当前成员：{memberAgents.map((a) => a.name).join('、') || '暂无'}。
                      试试输入 <code className="rounded bg-black/5 dark:bg-white/10 px-1 py-0.5">@所有人</code> 或{' '}
                      <code className="rounded bg-black/5 dark:bg-white/10 px-1 py-0.5">
                        @{memberAgents[0]?.name || 'Codex'}
                      </code>{' '}
                      发起第一场多 Agent 协作讨论！
                    </p>
                  </>
                )}
              </div>
            ) : (
              messages.map((msg, idx) => {
                const prev = idx > 0 ? messages[idx - 1] : null;
                const showDivider = shouldShowTimeDivider(prev?.createdAt, msg.createdAt);
                const agent = msg.senderType === 'agent' ? agentMap.get(msg.senderId) : undefined;
                const provider = agent ? providerMap.get(agent.providerId) : undefined;
                const replied = msg.replyToMessageId
                  ? messageById.get(msg.replyToMessageId)
                  : undefined;
                const otherMembers = memberAgents.filter((m) => m.id !== msg.senderId);

                return (
                  <React.Fragment key={msg.messageId}>
                    {showDivider && (
                      <div className="my-3 flex justify-center select-none">
                        <span className="rounded px-2 py-0.5 text-[11px] text-[var(--wx-text-muted)]">
                          {formatMessageDividerTime(msg.createdAt)}
                        </span>
                      </div>
                    )}
                    <MessageBubble
                      message={msg}
                      agent={agent}
                      provider={provider}
                      repliedMessage={replied}
                      repliedSenderName={getSenderName(replied)}
                      mentionNames={mentionNames}
                      otherMembers={otherMembers}
                      workspacePath={group.workspacePath}
                      isDirect={isDirect}
                      animateEnter={newMsgIds.has(msg.messageId)}
                      highlighted={highlightedMessageId === msg.messageId}
                      onQuoteReply={(target) => setReplyTo(group.id, target)}
                      onAskOtherComment={handleAskOtherComment}
                      onViewRawLog={(target) => setRawLogMessage(target)}
                      onContinueDiscussion={(extra) => continueDiscussion(group.id, extra)}
                      onOpenDirect={(agentId) => void openDirect(agentId)}
                      onJumpToGroup={(groupId) => void selectGroup(groupId)}
                      onPreviewFile={(path, line, endLine) =>
                        openFilePreview({ path, line, endLine })
                      }
                      onOpenLightbox={(att) =>
                        openLightbox({
                          path: att.path,
                          name: att.name,
                          dataUrl: att.previewDataUrl
                        })
                      }
                      onForwardAttachment={(att) => setForwardAttachments([att])}
                      onAttachPath={(path) => {
                        void attachPathsToGroup(group.id, [path]).then((added) => {
                          if (added.length > 0) {
                            pushToast('success', `已将 ${added[0].name} 附带到输入框`);
                          }
                        });
                      }}
                    />
                  </React.Fragment>
                );
              })
            )}

            {/* Bottom Active Typing Status Pill */}
            {isGroupRunning && (
              <div className="my-2 flex justify-center px-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#07C160]/30 bg-[#07C160]/10 px-3 py-1 text-[11.5px] font-medium text-[#059669] dark:text-[#4ADE80]">
                  <span className="h-2 w-2 rounded-full bg-[#07C160] animate-ping" />
                  <span>
                    {groupActiveIds
                      .map((id) => agentMap.get(id)?.name || id)
                      .join('、')}{' '}
                    正在回复
                    {turnInfo
                      ? ` · 自动讨论第 ${turnInfo.currentTurn}/${turnInfo.maxAutoTurns} 轮`
                      : '...'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Floating Jump-to-Bottom Button */}
          {!isAtBottom && (
            <button
              type="button"
              onClick={() => scrollToBottom('smooth')}
              className="absolute bottom-4 right-5 z-20 inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium shadow-lg transition-all hover:scale-105 cursor-pointer"
              style={{
                backgroundColor: 'var(--wx-card-bg)',
                borderColor: hasUnseenBelow ? '#07C160' : 'var(--wx-border-strong)',
                color: hasUnseenBelow ? '#07C160' : 'var(--wx-text-primary)'
              }}
            >
              <ArrowDown className="h-3.5 w-3.5" />
              <span>{hasUnseenBelow ? '有新消息' : '回到底部'}</span>
            </button>
          )}
        </div>

        {/* Dropped Folder 2-Choice Banner */}
        {pendingDroppedFolders.length > 0 && (
          <div
            className="wx-popover-in mx-4 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#07C160]/40 px-3 py-2 text-xs shadow-md"
            style={{ backgroundColor: 'var(--wx-card-bg)' }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Folder className="h-4 w-4 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <div className="truncate font-medium text-[var(--wx-text-primary)]">
                  检测到拖入文件夹：{pendingDroppedFolders.map((f) => f.name).join('、')}
                </div>
                <div className="truncate font-mono text-[10.5px] text-[var(--wx-text-muted)]">
                  {pendingDroppedFolders[0].path}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleAttachDroppedFolders}
                className="wx-pressable inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <Paperclip className="h-3 w-3 text-[#07C160]" />
                <span>作为附件发给 Agent</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSetDroppedFolderAsWorkspace()}
                className="wx-pressable inline-flex items-center gap-1 rounded-md bg-[#07C160] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#06AD56] cursor-pointer"
              >
                <FolderOpen className="h-3 w-3" />
                <span>设为当前工作区</span>
              </button>
              <button
                type="button"
                onClick={() => setPendingDroppedFolders([])}
                className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                title="取消"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Bottom Composer */}
        <ChatComposer
          group={group}
          memberAgents={memberAgents}
          providerMap={providerMap}
          replyTo={replyTo}
          replySenderName={getSenderName(replyTo ?? undefined)}
        />
      </main>

      {/* Shared Right 272px Sidebar (Quota Monitor / Group & DM Info Drawer with smooth width+opacity slide) */}
      <AgentQuotaSidebar group={group} open={rightPanelVisible} />
    </div>
  );
};
