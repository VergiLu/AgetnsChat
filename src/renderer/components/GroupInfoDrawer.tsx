import React, { useState, useMemo, useEffect } from 'react';
import {
  X,
  Plus,
  Minus,
  FolderOpen,
  Download,
  Trash2,
  ShieldAlert,
  ShieldCheck,
  Check,
  Scissors,
  Pin
} from 'lucide-react';
import type { AgentRecord, ChatMode, CliProviderRecord, GroupWithDetails } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar } from './AgentAvatar';

interface GroupInfoDrawerProps {
  group: GroupWithDetails;
  embedded?: boolean;
}

const MODE_LABELS: Array<{ value: ChatMode; label: string }> = [
  { value: 'mention', label: '@点名' },
  { value: 'auto_discuss', label: '自由互聊' },
  { value: 'round_robin', label: '圆桌轮流' },
  { value: 'pipeline', label: '流水线' }
];

export const GroupInfoDrawer: React.FC<GroupInfoDrawerProps> = ({ group, embedded = false }) => {
  const agents = useAppStore((s) => s.agents);
  const providers = useAppStore((s) => s.providers);
  const toggleGroupDrawer = useAppStore((s) => s.toggleGroupDrawer);
  const updateGroup = useAppStore((s) => s.updateGroup);
  const deleteGroup = useAppStore((s) => s.deleteGroup);
  const addGroupMember = useAppStore((s) => s.addGroupMember);
  const removeGroupMember = useAppStore((s) => s.removeGroupMember);
  const updateGroupMember = useAppStore((s) => s.updateGroupMember);
  const pickDirectory = useAppStore((s) => s.pickDirectory);
  const exportGroupMarkdown = useAppStore((s) => s.exportGroupMarkdown);
  const clearMessages = useAppStore((s) => s.clearMessages);
  const resetSessions = useAppStore((s) => s.resetSessions);

  const isDirect = group.kind === 'direct';

  const [nameInput, setNameInput] = useState(group.name);
  const [announcementInput, setAnnouncementInput] = useState(group.announcement || '');
  const [removingMode, setRemovingMode] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pendingWriteConfirm, setPendingWriteConfirm] = useState<AgentRecord | null>(null);

  useEffect(() => {
    setNameInput(group.name);
    setAnnouncementInput(group.announcement || '');
    setRemovingMode(false);
    setInviteOpen(false);
    setPendingWriteConfirm(null);
  }, [group.id, group.name, group.announcement]);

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

  const memberIds = useMemo(() => new Set(group.members.map((m) => m.agentId)), [group.members]);
  const invitableAgents = useMemo(
    () => agents.filter((a) => !memberIds.has(a.id)),
    [agents, memberIds]
  );

  const nameDirty = nameInput.trim() !== group.name && nameInput.trim().length > 0;
  const announcementDirty = announcementInput !== (group.announcement || '');

  const handleSaveName = () => {
    if (!nameDirty) return;
    updateGroup(group.id, { name: nameInput.trim() });
  };

  const handleSaveAnnouncement = () => {
    if (!announcementDirty) return;
    updateGroup(group.id, { announcement: announcementInput.trim() });
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDirectory(group.workspacePath || undefined);
    if (picked) {
      await updateGroup(group.id, { workspacePath: picked });
    }
  };

  const handleToggleWrite = (agent: AgentRecord, currentlyAllowed: boolean) => {
    if (currentlyAllowed) {
      updateGroupMember(group.id, agent.id, { allowWrite: false });
      return;
    }
    setPendingWriteConfirm(agent);
  };

  const directAgent = useMemo(() => {
    if (!isDirect) return null;
    const id = group.directAgentId ?? group.members[0]?.agentId;
    return id ? agentMap.get(id) ?? null : null;
  }, [isDirect, group.directAgentId, group.members, agentMap]);

  const directProvider = directAgent ? providerMap.get(directAgent.providerId) : undefined;

  const confirmEnableWrite = () => {
    if (!pendingWriteConfirm) return;
    updateGroupMember(group.id, pendingWriteConfirm.id, { allowWrite: true });
    setPendingWriteConfirm(null);
  };

  const innerContent = (
    <>
      {/* Scrollable Sections */}
      <div className="flex-1 divide-y divide-[var(--wx-border)] overflow-y-auto">
        {isDirect ? (
          /* 1. Direct DM Agent Persona Card */
          <div className="p-4">
            <div className="flex items-start gap-3">
              <AgentAvatar
                name={directAgent?.name || group.name}
                color={directAgent?.color}
                size="lg"
                status={directProvider?.status}
                showStatusDot
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-semibold text-[var(--wx-text-primary)]">
                    {directAgent?.name || group.name}
                  </span>
                  <span className="shrink-0 rounded bg-[#07C160]/12 px-1.5 py-[1px] text-[10px] font-medium text-[#07C160]">
                    私聊
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--wx-text-muted)]">
                  {directProvider?.displayName || directAgent?.providerId?.toUpperCase() || 'CLI'}
                  {directAgent?.model ? ` · ${directAgent.model}` : ''}
                </div>
                {directAgent?.reasoningEffort && (
                  <div className="mt-0.5 text-[10.5px] text-[var(--wx-text-muted)]">
                    推理强度: {directAgent.reasoningEffort}
                  </div>
                )}
              </div>
            </div>

            {directAgent?.systemPersona && (
              <div
                className="mt-3 rounded-md p-2.5 text-[11.5px] leading-relaxed text-[var(--wx-text-secondary)]"
                style={{ backgroundColor: 'var(--wx-card-subtle)' }}
              >
                {directAgent.systemPersona}
              </div>
            )}

            <div className="mt-3 flex items-center justify-between pt-1">
              <span className="flex items-center gap-1.5 text-xs text-[var(--wx-text-secondary)]">
                <Pin className="h-3.5 w-3.5" />
                置顶该私聊
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={group.pinned}
                onClick={() => updateGroup(group.id, { pinned: !group.pinned })}
                className={`relative h-5 w-9 rounded-full transition-colors cursor-pointer ${
                  group.pinned ? 'bg-[#07C160]' : 'bg-black/20 dark:bg-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                    group.pinned ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* 1. Member Avatar Grid */}
        <div className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--wx-text-secondary)]">
              群成员 ({group.members.length})
            </span>
            {removingMode && (
              <button
                type="button"
                onClick={() => setRemovingMode(false)}
                className="text-[11px] font-medium text-[#07C160] cursor-pointer"
              >
                完成
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-y-3 gap-x-2">
            {group.members.map((member) => {
              const agent = agentMap.get(member.agentId);
              if (!agent) return null;
              const provider = providerMap.get(agent.providerId);
              return (
                <div key={member.agentId} className="relative flex flex-col items-center">
                  <div className="relative">
                    <AgentAvatar
                      name={agent.name}
                      color={agent.color}
                      size="md"
                      status={provider?.status}
                      showStatusDot
                    />
                    {removingMode && group.members.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeGroupMember(group.id, agent.id)}
                        className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#FA5151] text-white shadow cursor-pointer"
                        title={`移出 ${agent.name}`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                  <span className="mt-1 w-full truncate text-center text-[11px] text-[var(--wx-text-secondary)]">
                    {agent.name}
                  </span>
                </div>
              );
            })}

            {/* + Invite button */}
            <div className="flex flex-col items-center">
              <button
                type="button"
                onClick={() => {
                  setRemovingMode(false);
                  setInviteOpen((v) => !v);
                }}
                title="添加群成员"
                className="flex h-9 w-9 items-center justify-center rounded-[6px] border border-dashed text-[var(--wx-text-muted)] hover:border-[#07C160] hover:text-[#07C160] transition-colors cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <Plus className="h-4 w-4" />
              </button>
              <span className="mt-1 text-[11px] text-[var(--wx-text-muted)]">添加</span>
            </div>

            {/* - Remove toggle button */}
            {group.members.length > 1 && (
              <div className="flex flex-col items-center">
                <button
                  type="button"
                  onClick={() => {
                    setInviteOpen(false);
                    setRemovingMode((v) => !v);
                  }}
                  title="移出群成员"
                  className={`flex h-9 w-9 items-center justify-center rounded-[6px] border border-dashed transition-colors cursor-pointer ${
                    removingMode
                      ? 'border-rose-500 text-rose-500 bg-rose-500/10'
                      : 'text-[var(--wx-text-muted)] hover:border-rose-400 hover:text-rose-500'
                  }`}
                  style={{ borderColor: removingMode ? undefined : 'var(--wx-border-strong)' }}
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="mt-1 text-[11px] text-[var(--wx-text-muted)]">移出</span>
              </div>
            )}
          </div>

          {/* Inline Add Member Selector (smooth collapse) */}
          <div className="wx-collapse" data-open={inviteOpen ? 'true' : 'false'}>
            <div className="wx-collapse-inner">
            <div
              className="mt-3 rounded-md border p-2.5"
              style={{
                backgroundColor: 'var(--wx-card-subtle)',
                borderColor: 'var(--wx-border)'
              }}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--wx-text-muted)]">
                <span>选择要邀请的 Agent</span>
                <button
                  type="button"
                  onClick={() => setInviteOpen(false)}
                  className="hover:text-[var(--wx-text-primary)] cursor-pointer"
                >
                  关闭
                </button>
              </div>
              {invitableAgents.length === 0 ? (
                <p className="py-1 text-[11px] text-[var(--wx-text-muted)]">
                  通讯录中的所有 Agent 均已在群内（可在通讯录新建自定义人设分身）
                </p>
              ) : (
                <div className="max-h-[140px] space-y-1 overflow-y-auto">
                  {invitableAgents.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => addGroupMember(group.id, a.id)}
                      className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      <AgentAvatar
                        name={a.name}
                        color={a.color}
                        size="xs"
                        status={providerMap.get(a.providerId)?.status}
                        showStatusDot
                      />
                      <span className="flex-1 truncate text-[var(--wx-text-primary)]">{a.name}</span>
                      <Plus className="h-3.5 w-3.5 text-[#07C160]" />
                    </button>
                  ))}
                </div>
              )}
            </div>
            </div>
          </div>
        </div>

        {/* 2. Group Name & Announcement */}
        <div className="space-y-3 p-4">
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--wx-text-muted)]">
              群聊名称
            </label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onBlur={handleSaveName}
                onKeyDown={(e) => e.key === 'Enter' && handleSaveName()}
                className="flex-1 rounded-md border bg-transparent px-2.5 py-1 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              />
              {nameDirty && (
                <button
                  type="button"
                  onClick={handleSaveName}
                  className="rounded-md bg-[#07C160] px-2.5 py-1 text-xs text-white hover:bg-[#06AD56] cursor-pointer"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-[11.5px] font-medium text-[var(--wx-text-muted)]">
                群公告（共享 System Prompt）
              </label>
              {announcementDirty && (
                <button
                  type="button"
                  onClick={handleSaveAnnouncement}
                  className="rounded bg-[#07C160] px-2 py-0.5 text-[10.5px] font-medium text-white hover:bg-[#06AD56] cursor-pointer"
                >
                  保存
                </button>
              )}
            </div>
            <textarea
              rows={3}
              value={announcementInput}
              onChange={(e) => setAnnouncementInput(e.target.value)}
              placeholder="设置所有群成员可见的协作背景、目标或约束..."
              className="w-full resize-none rounded-md border bg-transparent px-2.5 py-1.5 text-xs leading-relaxed text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            />
          </div>

            <div className="flex items-center justify-between pt-1">
              <span className="flex items-center gap-1.5 text-xs text-[var(--wx-text-secondary)]">
                <Pin className="h-3.5 w-3.5" />
                置顶该群聊
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={group.pinned}
                onClick={() => updateGroup(group.id, { pinned: !group.pinned })}
                className={`relative h-5 w-9 rounded-full transition-colors cursor-pointer ${
                  group.pinned ? 'bg-[#07C160]' : 'bg-black/20 dark:bg-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                    group.pinned ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
          </div>
          </>
        )}

        {/* 3. Workspace & Per-Member Write Permissions */}
        <div className="space-y-3 p-4">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-[var(--wx-text-muted)]">
                绑定工作区目录
              </span>
              {group.workspacePath && (
                <button
                  type="button"
                  onClick={() => updateGroup(group.id, { workspacePath: null })}
                  className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                >
                  解绑
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={handlePickWorkspace}
              className="flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              <FolderOpen className="h-4 w-4 shrink-0 text-[#07C160]" />
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--wx-text-primary)]">
                {group.workspacePath || '未绑定（点击选择本地目录）'}
              </span>
            </button>
          </div>

          {/* Per-member write toggles */}
          <div>
            <div className="mb-1.5 flex items-center gap-1 text-[11.5px] font-medium text-[var(--wx-text-muted)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#07C160]" />
              <span>成员写权限（默认全部只读）</span>
            </div>

            {pendingWriteConfirm && (
              <div className="mb-2.5 rounded-md border border-amber-400/60 bg-amber-500/10 p-2.5 text-[11.5px] text-amber-800 dark:text-amber-200">
                <div className="flex items-start gap-1.5 font-medium">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <span>
                    确定允许 <strong>{pendingWriteConfirm.name}</strong> 修改工作区文件吗？
                  </span>
                </div>
                <p className="mt-1 text-[11px] opacity-85">
                  {group.workspacePath
                    ? `开启后该 CLI 将具备对 ${group.workspacePath} 的写入权限。`
                    : '注意：尚未绑定工作区目录，写权限仅在绑定有效目录后生效。'}
                </p>
                <div className="mt-2 flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingWriteConfirm(null)}
                    className="rounded px-2 py-0.5 text-[11px] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={confirmEnableWrite}
                    className="rounded bg-amber-500 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-amber-600 cursor-pointer"
                  >
                    确认开启写入
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              {group.members.map((member) => {
                const agent = agentMap.get(member.agentId);
                if (!agent) return null;
                return (
                  <div
                    key={member.agentId}
                    className="flex items-center justify-between rounded-md px-2 py-1.5"
                    style={{ backgroundColor: 'var(--wx-card-subtle)' }}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <AgentAvatar name={agent.name} color={agent.color} size="xs" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-[var(--wx-text-primary)]">
                          {agent.name}
                        </div>
                        <div className="text-[10px] text-[var(--wx-text-muted)]">
                          {member.allowWrite ? '允许写入工作区' : '只读安全沙箱'}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={member.allowWrite}
                      onClick={() => handleToggleWrite(agent, member.allowWrite)}
                      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors cursor-pointer ${
                        member.allowWrite ? 'bg-amber-500' : 'bg-black/20 dark:bg-white/20'
                      }`}
                      title="允许写入工作区"
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                          member.allowWrite ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. Collaboration Mode & Guardrails (group only) */}
        {!isDirect && (
          <div className="space-y-3 p-4">
            <div>
              <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--wx-text-muted)]">
                群聊协作模式
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {MODE_LABELS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => updateGroup(group.id, { chatMode: opt.value })}
                    className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      group.chatMode === opt.value
                        ? 'border-[#07C160] bg-[#07C160]/12 text-[#07C160]'
                        : 'border-[var(--wx-border)] text-[var(--wx-text-secondary)] hover:border-[var(--wx-border-strong)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-[var(--wx-text-muted)]">
                  自动互聊上限 (maxAutoTurns)
                </span>
                <span className="rounded bg-[#07C160]/15 px-1.5 py-0.5 font-mono text-xs font-semibold text-[#07C160]">
                  {group.maxAutoTurns} 轮
                </span>
              </div>
              <input
                type="range"
                min={1}
                max={12}
                step={1}
                value={group.maxAutoTurns}
                onChange={(e) => updateGroup(group.id, { maxAutoTurns: Number(e.target.value) })}
                className="w-full accent-[#07C160] cursor-pointer"
              />
              <div className="flex justify-between text-[10px] text-[var(--wx-text-muted)]">
                <span>1 轮 (严格)</span>
                <span>4 轮 (推荐)</span>
                <span>12 轮</span>
              </div>
            </div>
          </div>
        )}

        {/* 5. Maintenance Actions */}
        <div className="space-y-1.5 p-4">
          <button
            type="button"
            onClick={() => resetSessions(group.id)}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Scissors className="h-3.5 w-3.5 text-[var(--wx-text-muted)]" />
            <span>{isDirect ? '重置私聊会话（插入新话题）' : '重置各成员会话（插入新话题）'}</span>
          </button>

          <button
            type="button"
            onClick={() => exportGroupMarkdown(group.id)}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-[var(--wx-text-muted)]" />
            <span>导出聊天记录为 Markdown</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (window.confirm(`确定清空「${group.name}」的所有消息记录吗？`)) {
                clearMessages(group.id);
              }
            }}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-amber-600 dark:text-amber-400 hover:bg-amber-500/10 transition-colors cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>清空聊天记录</span>
          </button>

          {!isDirect && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`确定删除群聊「${group.name}」吗？此操作不可撤销。`)) {
                  deleteGroup(group.id);
                }
              }}
              className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>删除该群聊</span>
            </button>
          )}
        </div>
      </div>
    </>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{innerContent}</div>;
  }

  return (
    <aside
      className="flex h-full w-[272px] shrink-0 flex-col border-l select-none"
      style={{
        backgroundColor: 'var(--wx-drawer-bg)',
        borderColor: 'var(--wx-border)'
      }}
    >
      {/* Header */}
      <div
        className="flex h-[56px] shrink-0 items-center justify-between border-b px-4"
        style={{ borderColor: 'var(--wx-border)' }}
      >
        <span className="text-sm font-semibold text-[var(--wx-text-primary)]">
          {isDirect ? '私聊详情' : '群聊信息'}
        </span>
        <button
          type="button"
          onClick={() => toggleGroupDrawer(false)}
          className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {innerContent}
    </aside>
  );
};
