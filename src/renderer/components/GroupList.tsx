import React, { useMemo, useState, useEffect } from 'react';
import { Search, Plus, Pin, X, Trash2, CheckCheck, Users, MessageSquare } from 'lucide-react';
import type { CliProviderRecord, GroupWithDetails } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { GroupAvatar } from './GroupAvatar';
import { AgentAvatar } from './AgentAvatar';
import { formatListTime, truncatePreview } from '../utils/format';

type GroupFilterKind = 'all' | 'group' | 'direct';

interface ContextMenuState {
  x: number;
  y: number;
  group: GroupWithDetails;
}

export const GroupList: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const agents = useAppStore((s) => s.agents);
  const providers = useAppStore((s) => s.providers);
  const activeGroupId = useAppStore((s) => s.activeGroupId);
  const selectGroup = useAppStore((s) => s.selectGroup);
  const openDirect = useAppStore((s) => s.openDirect);
  const setCreateGroupOpen = useAppStore((s) => s.setCreateGroupOpen);
  const updateGroup = useAppStore((s) => s.updateGroup);
  const deleteGroup = useAppStore((s) => s.deleteGroup);

  const [query, setQuery] = useState('');
  const [filterKind, setFilterKind] = useState<GroupFilterKind>('all');
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const close = () => setPlusMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlusMenuOpen(false);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [plusMenuOpen]);

  const agentMap = useMemo(() => {
    const map = new Map<string, (typeof agents)[number]>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const providerMap = useMemo(() => {
    const map = new Map<string, CliProviderRecord>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const unreadCounts = useMemo(() => {
    let all = 0;
    let group = 0;
    let direct = 0;
    for (const g of groups) {
      if (g.muted || !g.unreadCount) continue;
      all += g.unreadCount;
      if (g.kind === 'direct') direct += g.unreadCount;
      else group += g.unreadCount;
    }
    return { all, group, direct };
  }, [groups]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups.filter((g) => {
      const kind = g.kind === 'direct' ? 'direct' : 'group';
      if (filterKind !== 'all' && kind !== filterKind) return false;
      if (!q) return true;
      if (g.name.toLowerCase().includes(q)) return true;
      if (g.lastMessage?.content.toLowerCase().includes(q)) return true;
      return g.members.some((m) => agentMap.get(m.agentId)?.name.toLowerCase().includes(q));
    });
  }, [groups, filterKind, query, agentMap]);

  const getPreview = (group: GroupWithDetails): { text: string; isDiscussing: boolean } => {
    const activeIds = group.activeAgentIds ?? [];
    if (activeIds.length > 0) {
      const names = activeIds
        .map((id) => agentMap.get(id)?.name)
        .filter(Boolean)
        .slice(0, 2)
        .join('、');
      return {
        text: names ? `[正在讨论...] ${names} 输入中` : '[正在讨论...]',
        isDiscussing: true
      };
    }

    const last = group.lastMessage;
    if (!last) {
      return { text: '暂无消息，发一句开始协作', isDiscussing: false };
    }
    if (last.senderType === 'system') {
      return { text: truncatePreview(last.content, 36), isDiscussing: false };
    }
    const senderName =
      last.senderType === 'user' ? '我' : agentMap.get(last.senderId)?.name || last.senderId;
    const body = last.content
      ? truncatePreview(last.content, 34)
      : last.status === 'streaming'
        ? '正在思考...'
        : '[消息]';
    return { text: `${senderName}: ${body}`, isDiscussing: false };
  };

  return (
    <section
      className="flex h-full w-[260px] shrink-0 flex-col border-r select-none"
      style={{
        backgroundColor: 'var(--wx-sidebar-bg)',
        borderColor: 'var(--wx-border)'
      }}
    >
      {/* Top Search & Create Group Bar */}
      <div
        className="flex h-[56px] shrink-0 items-center gap-2 border-b px-3"
        style={{
          backgroundColor: 'var(--wx-sidebar-header)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div
          className="flex flex-1 items-center gap-1.5 rounded-[5px] px-2 py-1.5"
          style={{ backgroundColor: 'var(--wx-search-bg)' }}
        >
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--wx-text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索群聊或成员"
            className="w-full bg-transparent text-xs text-[var(--wx-text-primary)] placeholder:text-[var(--wx-text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-[var(--wx-text-muted)] hover:text-[var(--wx-text-primary)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPlusMenuOpen((v) => !v);
            }}
            title="新建群聊或开启私聊"
            className="wx-pressable flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[5px] text-[var(--wx-text-secondary)] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
            style={{ backgroundColor: 'var(--wx-search-bg)' }}
          >
            <Plus className={`h-4 w-4 transition-transform duration-200 ${plusMenuOpen ? 'rotate-45 text-[#07C160]' : ''}`} />
          </button>

          {plusMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="wx-popover-in absolute right-0 top-full z-40 mt-1.5 w-[200px] overflow-hidden rounded-lg border py-1 text-xs"
              style={{
                backgroundColor: 'var(--wx-popover-bg)',
                borderColor: 'var(--wx-border-strong)'
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setCreateGroupOpen(true);
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <Users className="h-3.5 w-3.5 text-[#07C160]" />
                <span>发起新群聊</span>
              </button>

              <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />
              <div className="px-3 py-1 text-[10.5px] font-medium text-[var(--wx-text-muted)]">
                单开 Agent 私聊
              </div>
              <div className="max-h-[220px] overflow-y-auto">
                {agents.map((agent) => {
                  const provider = providerMap.get(agent.providerId);
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        void openDirect(agent.id);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <AgentAvatar
                        name={agent.name}
                        color={agent.color}
                        size="xs"
                        status={provider?.status}
                        showStatusDot
                      />
                      <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                      <MessageSquare className="h-3 w-3 shrink-0 text-[var(--wx-text-muted)]" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Filter Pills: 全部 / 群聊 / 私聊 (smooth sliding active pill) */}
      <div
        className="shrink-0 border-b px-3 py-1.5"
        style={{
          backgroundColor: 'var(--wx-sidebar-header)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div
          className="relative grid grid-cols-3 rounded-[6px] p-0.5"
          style={{ backgroundColor: 'var(--wx-search-bg)' }}
        >
          <span
            aria-hidden
            className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-[5px] bg-[#07C160] shadow-sm transition-transform duration-200"
            style={{
              transitionTimingFunction: 'var(--wx-ease-out)',
              transform: `translateX(${filterKind === 'all' ? 0 : filterKind === 'group' ? 100 : 200}%)`
            }}
          />
          {(
            [
              { key: 'all', label: '全部', unread: unreadCounts.all },
              { key: 'group', label: '群聊', unread: unreadCounts.group },
              { key: 'direct', label: '私聊', unread: unreadCounts.direct }
            ] as const
          ).map((tab) => {
            const active = filterKind === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilterKind(tab.key)}
                className={`relative z-10 inline-flex items-center justify-center gap-1 rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors duration-200 cursor-pointer ${
                  active
                    ? 'text-white'
                    : 'text-[var(--wx-text-secondary)] hover:text-[var(--wx-text-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.unread > 0 && (
                  <span
                    className={`rounded-full px-1 text-[9.5px] font-semibold leading-tight transition-colors ${
                      active ? 'bg-white text-[#07C160]' : 'bg-[#FA5151] text-white'
                    }`}
                  >
                    {tab.unread > 99 ? '99+' : tab.unread}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Group List */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-4 py-12 text-center text-xs text-[var(--wx-text-muted)]">
            <p>
              {query
                ? '未找到匹配的会话'
                : filterKind === 'direct'
                  ? '还没有私聊会话'
                  : '还没有群聊'}
            </p>
            {!query && filterKind !== 'direct' && (
              <button
                type="button"
                onClick={() => setCreateGroupOpen(true)}
                className="mt-3 rounded-md bg-[#07C160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
              >
                + 发起群聊
              </button>
            )}
          </div>
        ) : (
          filtered.map((group) => {
            const selected = group.id === activeGroupId;
            const isDirect = group.kind === 'direct';
            const directAgent = isDirect
              ? agentMap.get(group.directAgentId ?? group.members[0]?.agentId ?? '')
              : undefined;
            const directProvider = directAgent ? providerMap.get(directAgent.providerId) : undefined;
            const avatarMembers = group.members.map((m) => {
              const a = agentMap.get(m.agentId);
              return {
                id: m.agentId,
                name: a?.name || m.agentId,
                color: a?.color
              };
            });
            const preview = getPreview(group);
            const timeText = formatListTime(group.lastMessage?.createdAt || group.updatedAt);

            return (
              <div
                key={group.id}
                onClick={() => selectGroup(group.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, group });
                }}
                className="group relative flex cursor-pointer items-center gap-2.5 px-3 py-2.5 transition-colors duration-150"
                style={{
                  backgroundColor: selected
                    ? 'var(--wx-sidebar-selected)'
                    : group.pinned
                      ? 'var(--wx-sidebar-pinned)'
                      : undefined
                }}
                onMouseEnter={(e) => {
                  if (!selected) {
                    e.currentTarget.style.backgroundColor = 'var(--wx-sidebar-hover)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (!selected) {
                    e.currentTarget.style.backgroundColor = group.pinned
                      ? 'var(--wx-sidebar-pinned)'
                      : 'transparent';
                  }
                }}
              >
                <div className="relative shrink-0">
                  {isDirect ? (
                    <AgentAvatar
                      name={directAgent?.name || group.name}
                      color={directAgent?.color}
                      size="md"
                      status={directProvider?.status}
                      showStatusDot
                      className="h-[42px] w-[42px] [&>div]:!h-[42px] [&>div]:!w-[42px]"
                    />
                  ) : (
                    <GroupAvatar members={avatarMembers} size={42} />
                  )}
                  {group.unreadCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-[#FA5151] px-1 text-[10px] font-semibold leading-none text-white shadow-sm">
                      {group.unreadCount > 99 ? '99+' : group.unreadCount}
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex min-w-0 items-center gap-1">
                      {group.pinned && (
                        <Pin className="h-3 w-3 shrink-0 rotate-45 text-[#07C160]" />
                      )}
                      <span className="truncate text-[13.5px] font-medium text-[var(--wx-text-primary)]">
                        {group.name}
                      </span>
                      {isDirect && (
                        <span className="shrink-0 rounded bg-[#07C160]/12 px-1 py-[0.5px] text-[9.5px] font-medium text-[#07C160]">
                          私聊
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 text-[11px] text-[var(--wx-text-muted)]">
                      {timeText}
                    </span>
                  </div>

                  <div className="mt-0.5 flex items-center justify-between gap-1">
                    <p
                      className={`truncate text-[12px] ${
                        preview.isDiscussing
                          ? 'wx-discussing-pulse font-medium text-[#07C160]'
                          : 'text-[var(--wx-text-muted)]'
                      }`}
                    >
                      {preview.text}
                    </p>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Right-click context menu */}
      {menu && (
        <div
          className="wx-popover-in fixed z-50 min-w-[144px] rounded-md border py-1 text-xs"
          style={{
            left: Math.min(menu.x, window.innerWidth - 160),
            top: Math.min(menu.y, window.innerHeight - 130),
            backgroundColor: 'var(--wx-popover-bg)',
            borderColor: 'var(--wx-border-strong)',
            transformOrigin: 'top left'
          }}
        >
          <button
            type="button"
            onClick={() => {
              updateGroup(menu.group.id, { pinned: !menu.group.pinned });
              setMenu(null);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Pin className="h-3.5 w-3.5" />
            <span>
              {menu.group.pinned
                ? '取消置顶'
                : menu.group.kind === 'direct'
                  ? '置顶私聊'
                  : '置顶群聊'}
            </span>
          </button>

          {menu.group.unreadCount > 0 && (
            <button
              type="button"
              onClick={() => {
                selectGroup(menu.group.id);
                setMenu(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span>标为已读</span>
            </button>
          )}

          {menu.group.kind !== 'direct' && (
            <>
              <div className="my-1 border-t" style={{ borderColor: 'var(--wx-border)' }} />

              <button
                type="button"
                onClick={() => {
                  const target = menu.group;
                  setMenu(null);
                  if (window.confirm(`确定删除群聊「${target.name}」及其所有消息吗？`)) {
                    deleteGroup(target.id);
                  }
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-rose-500 hover:bg-rose-500/10 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除群聊</span>
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
};
