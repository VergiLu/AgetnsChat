import React, { useEffect, useMemo, useState } from 'react';
import { X, Search, Check, Send, Folder, Users, MessageSquare } from 'lucide-react';
import type { AgentRecord, GroupWithDetails, MessageAttachment } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar } from './AgentAvatar';
import { GroupAvatar } from './GroupAvatar';
import { formatFileSize, getFileBadgeInfo, getFileExtension } from '../utils/file-paths';

export interface ForwardFileModalProps {
  attachments: MessageAttachment[] | null;
  onClose: () => void;
  onForwarded?: (count: number) => void;
}

interface ForwardTargetOption {
  key: string;
  kind: 'group' | 'direct';
  label: string;
  sublabel: string;
  existingGroupId?: string;
  agent?: AgentRecord;
  group?: GroupWithDetails;
}

export const ForwardFileModal: React.FC<ForwardFileModalProps> = ({
  attachments,
  onClose,
  onForwarded
}) => {
  const groups = useAppStore((s) => s.groups);
  const agents = useAppStore((s) => s.agents);

  const [search, setSearch] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const isOpen = Boolean(attachments && attachments.length > 0);

  useEffect(() => {
    if (isOpen) {
      setSearch('');
      setSelectedKeys([]);
      setNote('');
      setSubmitting(false);
    }
  }, [isOpen, attachments]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, submitting, onClose]);

  const agentMap = useMemo(() => {
    const map = new Map<string, AgentRecord>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const options = useMemo<ForwardTargetOption[]>(() => {
    const groupOpts: ForwardTargetOption[] = groups
      .filter((g) => g.kind === 'group')
      .map((g) => ({
        key: `group:${g.id}`,
        kind: 'group',
        label: g.name,
        sublabel: `群聊 · ${g.members.length + 1} 人`,
        existingGroupId: g.id,
        group: g
      }));

    const directGroupByAgent = new Map<string, GroupWithDetails>();
    for (const g of groups) {
      if (g.kind === 'direct' && g.directAgentId) {
        directGroupByAgent.set(g.directAgentId, g);
      }
    }

    const dmOpts: ForwardTargetOption[] = agents.map((agent) => {
      const existing = directGroupByAgent.get(agent.id);
      return {
        key: `agent:${agent.id}`,
        kind: 'direct',
        label: agent.name,
        sublabel: `1对1 私聊 · ${agent.providerId.toUpperCase()}${agent.model ? ` · ${agent.model}` : ''}`,
        existingGroupId: existing?.id,
        agent
      };
    });

    return [...groupOpts, ...dmOpts];
  }, [groups, agents]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) || opt.sublabel.toLowerCase().includes(q)
    );
  }, [options, search]);

  const filteredGroups = useMemo(
    () => filteredOptions.filter((o) => o.kind === 'group'),
    [filteredOptions]
  );
  const filteredDirects = useMemo(
    () => filteredOptions.filter((o) => o.kind === 'direct'),
    [filteredOptions]
  );

  const selectedOptions = useMemo(
    () =>
      selectedKeys
        .map((k) => options.find((o) => o.key === k))
        .filter((o): o is ForwardTargetOption => Boolean(o)),
    [selectedKeys, options]
  );

  if (!isOpen || !attachments) return null;

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedOptions.length === 0 || submitting) return;

    const api = window.agentChat;
    const store = useAppStore.getState();
    if (!api?.files) return;

    setSubmitting(true);
    try {
      const targetGroupIds: string[] = [];
      let openedNewDirect = false;

      for (const opt of selectedOptions) {
        if (opt.existingGroupId) {
          targetGroupIds.push(opt.existingGroupId);
        } else if (opt.agent) {
          const dm = await api.groups.openDirect(opt.agent.id);
          if (dm?.id) {
            targetGroupIds.push(dm.id);
            openedNewDirect = true;
          }
        }
      }

      const uniqueIds = [...new Set(targetGroupIds)];
      if (uniqueIds.length === 0) {
        store.pushToast('error', '未解析到有效的转发目标会话');
        setSubmitting(false);
        return;
      }

      const res = await api.files.forwardFiles({
        targetGroupIds: uniqueIds,
        attachments,
        note: note.trim() || undefined
      });

      if (openedNewDirect) {
        void store.refreshGroups();
      }

      if (res?.ok) {
        store.pushToast(
          'success',
          `已将 ${attachments.length} 个文件转发至 ${res.sentCount} 个会话`
        );
        onForwarded?.(res.sentCount);
        onClose();
      } else {
        store.pushToast('error', '转发文件失败，请稍后重试');
      }
    } catch (err) {
      store.pushToast('error', `转发失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSubmitting(false);
    }
  };

  const renderOptionRow = (opt: ForwardTargetOption) => {
    const checked = selectedKeys.includes(opt.key);
    const groupMembers =
      opt.group?.members
        .map((m) => agentMap.get(m.agentId))
        .filter((a): a is AgentRecord => Boolean(a))
        .map((a) => ({ id: a.id, name: a.name, color: a.color })) ?? [];

    return (
      <button
        key={opt.key}
        type="button"
        onClick={() => toggleKey(opt.key)}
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

        {opt.kind === 'group' ? (
          <GroupAvatar members={groupMembers} size={32} />
        ) : (
          <AgentAvatar
            name={opt.agent?.name || opt.label}
            color={opt.agent?.color}
            size="sm"
          />
        )}

        <div className="min-w-0 flex-1">
          <div className="truncate text-[12.5px] font-medium text-[var(--wx-text-primary)]">
            {opt.label}
          </div>
          <div className="truncate text-[10.5px] text-[var(--wx-text-muted)]">
            {opt.sublabel}
          </div>
        </div>
      </button>
    );
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-[72] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="wx-modal-panel flex h-[510px] max-h-[84vh] w-full max-w-[630px] flex-col overflow-hidden rounded-xl border"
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
          <h2 className="text-[14.5px] font-semibold text-[var(--wx-text-primary)]">
            转发文件给 Agent / 群聊
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--wx-border)]">
            {/* Left: Target Picker */}
            <div className="flex min-h-0 flex-col p-3.5">
              <div
                className="mb-2.5 flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
                style={{ backgroundColor: 'var(--wx-card-subtle)' }}
              >
                <Search className="h-3.5 w-3.5 text-[var(--wx-text-muted)]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索群聊或 Agent..."
                  className="w-full bg-transparent text-xs text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
                />
              </div>

              <div className="flex-1 space-y-3 overflow-y-auto pr-1">
                {filteredGroups.length > 0 && (
                  <div>
                    <div className="mb-1 flex items-center gap-1 px-1 text-[10.5px] font-medium text-[var(--wx-text-muted)]">
                      <Users className="h-3 w-3" />
                      <span>群聊 ({filteredGroups.length})</span>
                    </div>
                    <div className="space-y-0.5">{filteredGroups.map(renderOptionRow)}</div>
                  </div>
                )}

                {filteredDirects.length > 0 && (
                  <div>
                    <div className="mb-1 flex items-center gap-1 px-1 text-[10.5px] font-medium text-[var(--wx-text-muted)]">
                      <MessageSquare className="h-3 w-3" />
                      <span>1对1 Agent 私聊 ({filteredDirects.length})</span>
                    </div>
                    <div className="space-y-0.5">{filteredDirects.map(renderOptionRow)}</div>
                  </div>
                )}

                {filteredGroups.length === 0 && filteredDirects.length === 0 && (
                  <div className="py-8 text-center text-xs text-[var(--wx-text-muted)]">
                    没有匹配的群聊或 Agent
                  </div>
                )}
              </div>
            </div>

            {/* Right: Selected Recipients, File Preview & Optional Note */}
            <div className="flex min-h-0 flex-col justify-between gap-3 overflow-y-auto p-3.5">
              <div className="space-y-3">
                {/* Selected Targets */}
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--wx-text-muted)]">
                    分别发送给 ({selectedOptions.length})
                  </div>
                  {selectedOptions.length === 0 ? (
                    <div
                      className="rounded-md border border-dashed px-3 py-3 text-center text-[11.5px] text-[var(--wx-text-muted)]"
                      style={{ borderColor: 'var(--wx-border-strong)' }}
                    >
                      请在左侧勾选要转发的群聊或 Agent
                    </div>
                  ) : (
                    <div className="flex max-h-[110px] flex-wrap gap-1.5 overflow-y-auto">
                      {selectedOptions.map((opt) => (
                        <span
                          key={opt.key}
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] text-[var(--wx-text-primary)]"
                          style={{ backgroundColor: 'var(--wx-card-subtle)' }}
                        >
                          <span className="max-w-[130px] truncate">{opt.label}</span>
                          <button
                            type="button"
                            onClick={() => toggleKey(opt.key)}
                            className="text-[var(--wx-text-muted)] hover:text-[var(--wx-text-primary)] cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Files Preview */}
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--wx-text-muted)]">
                    待转发文件 ({attachments.length})
                  </div>
                  <div className="max-h-[140px] space-y-1.5 overflow-y-auto">
                    {attachments.map((att) => {
                      const isDir = att.kind === 'folder';
                      const badge = getFileBadgeInfo(
                        att.ext || getFileExtension(att.name || att.path),
                        isDir
                      );
                      return (
                        <div
                          key={att.path}
                          title={att.path}
                          className="flex items-center gap-2 rounded-md border px-2.5 py-1.5"
                          style={{
                            borderColor: 'var(--wx-border)',
                            backgroundColor: 'var(--wx-card-subtle)'
                          }}
                        >
                          <span
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[9px] font-bold"
                            style={{ backgroundColor: badge.bg, color: badge.fg }}
                          >
                            {isDir ? <Folder className="h-3.5 w-3.5" /> : badge.label}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11.5px] font-medium text-[var(--wx-text-primary)]">
                              {att.name}
                            </div>
                            <div className="truncate font-mono text-[10px] text-[var(--wx-text-muted)]">
                              {isDir ? '文件夹' : formatFileSize(att.size) || att.path}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Optional Note */}
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--wx-text-muted)]">
                  给对方留言（可选）
                </label>
                <textarea
                  rows={2}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="例如：请帮忙 review 这份文件..."
                  className="w-full resize-none rounded-md border bg-transparent px-2.5 py-1.5 text-xs text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:border-[#07C160] focus:outline-none"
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
              disabled={submitting}
              onClick={onClose}
              className="rounded-md border px-4 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              取消
            </button>
            <button
              type="submit"
              disabled={selectedOptions.length === 0 || submitting}
              className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-5 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-45 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span>
                {submitting ? '发送中...' : `发送 (${selectedOptions.length})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
