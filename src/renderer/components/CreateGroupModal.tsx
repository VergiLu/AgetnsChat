import React, { useMemo, useState, useEffect } from 'react';
import { X, Search, FolderOpen, Check } from 'lucide-react';
import type { ChatMode, CliStatus } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar, STATUS_LABEL } from './AgentAvatar';
import { GroupAvatar } from './GroupAvatar';

const MODE_OPTIONS: Array<{ value: ChatMode; label: string; desc: string }> = [
  { value: 'auto_discuss', label: '自由互聊', desc: 'Agent 可互相 @ 接力讨论（受轮次保护）' },
  { value: 'mention', label: '@点名', desc: '仅回复用户点名，不自动接话' },
  { value: 'round_robin', label: '圆桌轮流', desc: '按序逐个发表意见，后发言者见前文' },
  { value: 'pipeline', label: '流水线', desc: '按角色接力协作产出' }
];

export const CreateGroupModal: React.FC = () => {
  const open = useAppStore((s) => s.createGroupOpen);
  const setOpen = useAppStore((s) => s.setCreateGroupOpen);
  const agents = useAppStore((s) => s.agents);
  const providers = useAppStore((s) => s.providers);
  const settings = useAppStore((s) => s.settings);
  const createGroup = useAppStore((s) => s.createGroup);
  const pickDirectory = useAppStore((s) => s.pickDirectory);

  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [groupName, setGroupName] = useState('');
  const [chatMode, setChatMode] = useState<ChatMode>('auto_discuss');
  const [workspacePath, setWorkspacePath] = useState<string>('');
  const [announcement, setAnnouncement] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const providerMap = useMemo(() => {
    const map = new Map<string, (typeof providers)[number]>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  useEffect(() => {
    if (open) {
      // Pre-select ready built-in agents (or all built-in agents if none ready yet)
      const readyBuiltins = agents
        .filter((a) => a.isBuiltin && providerMap.get(a.providerId)?.status === 'ready')
        .map((a) => a.id);
      const fallbackBuiltins = agents.filter((a) => a.isBuiltin).map((a) => a.id);
      setSelectedIds(readyBuiltins.length > 0 ? readyBuiltins : fallbackBuiltins);
      setGroupName('');
      setChatMode('auto_discuss');
      setWorkspacePath('');
      setAnnouncement('');
      setSearch('');
      setSubmitting(false);
    }
  }, [open, agents, providerMap]);

  if (!open) return null;

  const filteredAgents = agents.filter((a) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      a.name.toLowerCase().includes(q) ||
      a.providerId.toLowerCase().includes(q) ||
      (a.systemPersona || '').toLowerCase().includes(q)
    );
  });

  const selectedAgents = selectedIds
    .map((id) => agents.find((a) => a.id === id))
    .filter((a): a is (typeof agents)[number] => Boolean(a));

  const toggleAgent = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBrowseWorkspace = async () => {
    const picked = await pickDirectory(workspacePath || undefined);
    if (picked) setWorkspacePath(picked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0 || submitting) return;
    setSubmitting(true);
    const defaultName =
      groupName.trim() ||
      (selectedAgents.length <= 3
        ? selectedAgents.map((a) => a.name).join('、')
        : `${selectedAgents.slice(0, 2).map((a) => a.name).join('、')} 等的协作群`);

    await createGroup({
      name: defaultName,
      memberAgentIds: selectedIds,
      chatMode,
      maxAutoTurns: settings.defaultMaxAutoTurns || 4,
      workspacePath: workspacePath.trim() || null,
      announcement: announcement.trim()
    });
    setSubmitting(false);
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={() => setOpen(false)}
    >
      <div
        className="wx-modal-panel flex h-[540px] w-full max-w-[680px] flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border-strong)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--wx-border)' }}
        >
          <h2 className="text-[15px] font-semibold text-[var(--wx-text-primary)]">发起新群聊</h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-column body */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--wx-border)]">
            {/* Left: Select Agents */}
            <div className="flex min-h-0 flex-col p-4">
              <div
                className="mb-3 flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
                style={{ backgroundColor: 'var(--wx-card-subtle)' }}
              >
                <Search className="h-3.5 w-3.5 text-[var(--wx-text-muted)]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索 Agent 成员"
                  className="w-full bg-transparent text-xs text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
                />
              </div>

              <div className="flex-1 space-y-1 overflow-y-auto pr-1">
                {filteredAgents.map((agent) => {
                  const checked = selectedIds.includes(agent.id);
                  const provider = providerMap.get(agent.providerId);
                  const status: CliStatus = provider?.status ?? 'checking';

                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => toggleAgent(agent.id)}
                      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        checked
                          ? 'bg-[#07C160]/10'
                          : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          checked
                            ? 'border-[#07C160] bg-[#07C160] text-white'
                            : 'border-[var(--wx-border-strong)]'
                        }`}
                      >
                        {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                      </span>

                      <AgentAvatar
                        name={agent.name}
                        color={agent.color}
                        size="sm"
                        status={status}
                        showStatusDot
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-[var(--wx-text-primary)]">
                            {agent.name}
                          </span>
                          <span className="rounded bg-black/5 dark:bg-white/10 px-1 py-[1px] text-[10px] uppercase text-[var(--wx-text-muted)]">
                            {agent.providerId}
                          </span>
                        </div>
                        <p className="truncate text-[11px] text-[var(--wx-text-muted)]">
                          {STATUS_LABEL[status]}
                          {agent.model ? ` · ${agent.model}` : ''}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: Group Config */}
            <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-4">
              {/* Preview + Name */}
              <div className="flex items-center gap-3">
                <GroupAvatar
                  members={selectedAgents.map((a) => ({ id: a.id, name: a.name, color: a.color }))}
                  size={48}
                />
                <div className="flex-1">
                  <label className="block text-[11px] font-medium text-[var(--wx-text-muted)] mb-1">
                    群聊名称
                  </label>
                  <input
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="例如：架构评审群（留空自动命名）"
                    className="w-full rounded-md border px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] bg-transparent focus:border-[#07C160] focus:outline-none"
                    style={{ borderColor: 'var(--wx-border-strong)' }}
                  />
                </div>
              </div>

              {/* Selected chips */}
              <div>
                <div className="mb-1 text-[11px] font-medium text-[var(--wx-text-muted)]">
                  已选成员 ({selectedAgents.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedAgents.length === 0 ? (
                    <span className="text-xs text-rose-500">请至少选择 1 位 Agent</span>
                  ) : (
                    selectedAgents.map((a) => (
                      <span
                        key={a.id}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                        style={{ backgroundColor: 'var(--wx-card-subtle)' }}
                      >
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: a.color }}
                        />
                        {a.name}
                        <button
                          type="button"
                          onClick={() => toggleAgent(a.id)}
                          className="text-[var(--wx-text-muted)] hover:text-[var(--wx-text-primary)] cursor-pointer"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
              </div>

              {/* Chat Mode */}
              <div>
                <label className="mb-1.5 block text-[11px] font-medium text-[var(--wx-text-muted)]">
                  默认协作模式
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setChatMode(opt.value)}
                      className={`rounded-md border p-2 text-left transition-colors cursor-pointer ${
                        chatMode === opt.value
                          ? 'border-[#07C160] bg-[#07C160]/10'
                          : 'border-[var(--wx-border)] hover:border-[var(--wx-border-strong)]'
                      }`}
                    >
                      <div className="text-xs font-medium text-[var(--wx-text-primary)]">
                        {opt.label}
                      </div>
                      <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--wx-text-muted)]">
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Workspace */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--wx-text-muted)]">
                  绑定本地工作区（可选，默认全部只读）
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={workspacePath}
                    onChange={(e) => setWorkspacePath(e.target.value)}
                    placeholder="点击右侧选择项目目录..."
                    className="flex-1 rounded-md border bg-transparent px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                    style={{ borderColor: 'var(--wx-border-strong)' }}
                  />
                  <button
                    type="button"
                    onClick={handleBrowseWorkspace}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    style={{ borderColor: 'var(--wx-border-strong)' }}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>选择</span>
                  </button>
                </div>
              </div>

              {/* Announcement */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--wx-text-muted)]">
                  群公告（共享 System Prompt，所有成员可见）
                </label>
                <textarea
                  rows={2}
                  value={announcement}
                  onChange={(e) => setAnnouncement(e.target.value)}
                  placeholder="例如：正在评审模块架构，请保持精炼、直接指出关键风险。"
                  className="w-full resize-none rounded-md border bg-transparent px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                />
              </div>
            </div>
          </div>

          {/* Footer */}
          <div
            className="flex items-center justify-end gap-2.5 border-t px-5 py-3"
            style={{ borderColor: 'var(--wx-border)' }}
          >
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md border px-4 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={selectedIds.length === 0 || submitting}
              className="wx-pressable rounded-md bg-[#07C160] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-45 cursor-pointer"
            >
              {submitting ? '创建中...' : `确定建群 (${selectedIds.length})`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
