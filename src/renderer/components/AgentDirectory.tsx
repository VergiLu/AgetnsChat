import React, { useMemo, useState, useEffect } from 'react';
import { Plus, Trash2, Save, MessageSquarePlus, Sparkles, MessageSquare } from 'lucide-react';
import type { AgentRecord, CliProviderId, CliProviderRecord } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { AgentAvatar, STATUS_LABEL } from './AgentAvatar';

const COLOR_SWATCHES = [
  '#2563EB',
  '#10A37F',
  '#7C3AED',
  '#EA580C',
  '#DB2777',
  '#0891B2',
  '#4F46E5',
  '#CA8A04',
  '#059669',
  '#DC2626'
];

const EFFORT_OPTIONS = [
  { value: '', label: '默认' },
  { value: 'low', label: 'low（快速）' },
  { value: 'medium', label: 'medium（均衡）' },
  { value: 'high', label: 'high（深度思考）' },
  { value: 'xhigh', label: 'xhigh（极致推理）' }
];

export const AgentDirectory: React.FC = () => {
  const agents = useAppStore((s) => s.agents);
  const providers = useAppStore((s) => s.providers);
  const createAgent = useAppStore((s) => s.createAgent);
  const updateAgent = useAppStore((s) => s.updateAgent);
  const deleteAgent = useAppStore((s) => s.deleteAgent);
  const setCreateGroupOpen = useAppStore((s) => s.setCreateGroupOpen);
  const openDirect = useAppStore((s) => s.openDirect);

  const [selectedId, setSelectedId] = useState<string | '__new__'>(() => agents[0]?.id ?? '__new__');

  // Form fields
  const [name, setName] = useState('');
  const [providerId, setProviderId] = useState<CliProviderId>('codex');
  const [color, setColor] = useState('#2563EB');
  const [model, setModel] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [systemPersona, setSystemPersona] = useState('');
  const [saving, setSaving] = useState(false);

  const providerMap = useMemo(() => {
    const map = new Map<string, CliProviderRecord>();
    for (const p of providers) map.set(p.id, p);
    return map;
  }, [providers]);

  const selectedAgent: AgentRecord | null =
    selectedId === '__new__' ? null : agents.find((a) => a.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId !== '__new__' && !selectedAgent && agents.length > 0) {
      setSelectedId(agents[0].id);
    }
  }, [selectedId, selectedAgent, agents]);

  useEffect(() => {
    if (selectedAgent) {
      setName(selectedAgent.name);
      setProviderId(selectedAgent.providerId);
      setColor(selectedAgent.color || '#2563EB');
      setModel(selectedAgent.model || '');
      setReasoningEffort(selectedAgent.reasoningEffort || '');
      setSystemPersona(selectedAgent.systemPersona || '');
    } else if (selectedId === '__new__') {
      const firstReady = providers.find((p) => p.enabled && p.status === 'ready');
      setName('');
      setProviderId(firstReady?.id ?? 'codex');
      setColor('#EA580C');
      setModel('');
      setReasoningEffort('');
      setSystemPersona('');
    }
  }, [selectedAgent, selectedId, providers]);

  const builtinAgents = agents.filter((a) => a.isBuiltin);
  const customAgents = agents.filter((a) => !a.isBuiltin);
  const activeProvider = providerMap.get(providerId);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    if (selectedAgent) {
      await updateAgent(selectedAgent.id, {
        name: name.trim(),
        color,
        model: model.trim() || null,
        reasoningEffort: reasoningEffort.trim() || null,
        systemPersona: systemPersona.trim()
      });
    } else {
      const created = await createAgent({
        providerId,
        name: name.trim(),
        color,
        model: model.trim() || null,
        reasoningEffort: reasoningEffort.trim() || null,
        systemPersona: systemPersona.trim()
      });
      if (created) setSelectedId(created.id);
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    if (!selectedAgent || selectedAgent.isBuiltin) return;
    if (!window.confirm(`确定删除自定义 Agent「${selectedAgent.name}」吗？`)) return;
    await deleteAgent(selectedAgent.id);
    setSelectedId(agents.find((a) => a.id !== selectedAgent.id)?.id ?? '__new__');
  };

  return (
    <div className="flex flex-1 overflow-hidden">
      {/* Left Contacts List */}
      <section
        className="flex h-full w-[260px] shrink-0 flex-col border-r select-none"
        style={{
          backgroundColor: 'var(--wx-sidebar-bg)',
          borderColor: 'var(--wx-border)'
        }}
      >
        <div
          className="flex h-[56px] shrink-0 items-center justify-between border-b px-3.5"
          style={{
            backgroundColor: 'var(--wx-sidebar-header)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <span className="text-sm font-semibold text-[var(--wx-text-primary)]">
            Agent 通讯录
          </span>
          <button
            type="button"
            onClick={() => setSelectedId('__new__')}
            className="inline-flex items-center gap-1 rounded-[5px] bg-[#07C160] px-2 py-1 text-[11.5px] font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建分身</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto py-2">
          <div className="px-3.5 py-1 text-[11px] font-medium text-[var(--wx-text-muted)]">
            内置主力 CLI ({builtinAgents.length})
          </div>
          {builtinAgents.map((agent) => {
            const p = providerMap.get(agent.providerId);
            const active = selectedId === agent.id;
            return (
              <button
                key={agent.id}
                type="button"
                onClick={() => setSelectedId(agent.id)}
                className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors cursor-pointer"
                style={{
                  backgroundColor: active ? 'var(--wx-sidebar-selected)' : undefined
                }}
              >
                <AgentAvatar
                  name={agent.name}
                  color={agent.color}
                  size="sm"
                  status={p?.status}
                  showStatusDot
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-medium text-[var(--wx-text-primary)]">
                      {agent.name}
                    </span>
                    <span className="rounded bg-black/[0.06] dark:bg-white/10 px-1 text-[9.5px] uppercase text-[var(--wx-text-muted)]">
                      {agent.providerId}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-[var(--wx-text-muted)]">
                    {p ? STATUS_LABEL[p.status] : '检测中'}
                    {agent.model ? ` · ${agent.model}` : ''}
                  </div>
                </div>
              </button>
            );
          })}

          <div className="mt-3 px-3.5 py-1 text-[11px] font-medium text-[var(--wx-text-muted)]">
            自定义人设分身 ({customAgents.length})
          </div>
          {customAgents.length === 0 ? (
            <div className="px-3.5 py-2 text-[11.5px] text-[var(--wx-text-muted)]">
              点击右上角「新建分身」，基于 Codex / AGY / DSH 创建安全审查员、架构师等角色。
            </div>
          ) : (
            customAgents.map((agent) => {
              const p = providerMap.get(agent.providerId);
              const active = selectedId === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => setSelectedId(agent.id)}
                  className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--wx-sidebar-selected)' : undefined
                  }}
                >
                  <AgentAvatar
                    name={agent.name}
                    color={agent.color}
                    size="sm"
                    status={p?.status}
                    showStatusDot
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-medium text-[var(--wx-text-primary)]">
                        {agent.name}
                      </span>
                      <span className="rounded bg-black/[0.06] dark:bg-white/10 px-1 text-[9.5px] uppercase text-[var(--wx-text-muted)]">
                        {agent.providerId}
                      </span>
                    </div>
                    <div className="truncate text-[11px] text-[var(--wx-text-muted)]">
                      {agent.systemPersona || '自定义角色'}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Right Detail / Editor Pane */}
      <main
        className="flex flex-1 flex-col overflow-y-auto p-6"
        style={{ backgroundColor: 'var(--wx-chat-bg)' }}
      >
        <div
          key={selectedId}
          className="wx-view-enter wx-card mx-auto w-full max-w-[640px] rounded-lg border p-6"
          style={{
            backgroundColor: 'var(--wx-card-bg)',
            borderColor: 'var(--wx-border)'
          }}
        >
          <div className="mb-5 flex items-center justify-between gap-4 border-b pb-4" style={{ borderColor: 'var(--wx-border)' }}>
            <div className="flex items-center gap-3.5">
              <AgentAvatar
                name={name || '新'}
                color={color}
                size="xl"
                status={activeProvider?.status}
                showStatusDot
              />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-[var(--wx-text-primary)]">
                    {selectedAgent ? selectedAgent.name : '新建自定义 Agent 分身'}
                  </h2>
                  {selectedAgent?.isBuiltin && (
                    <span className="rounded bg-[#07C160]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[#07C160]">
                      内置主力
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[var(--wx-text-muted)]">
                  底层引擎: {activeProvider?.displayName || providerId.toUpperCase()} ·{' '}
                  {activeProvider ? STATUS_LABEL[activeProvider.status] : '未知'}
                </p>
              </div>
            </div>

            {selectedAgent && (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void openDirect(selectedAgent.id)}
                  className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] cursor-pointer shadow-sm"
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>发私信 / 直接派任务</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCreateGroupOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5 text-[#07C160]" />
                  <span>拉群协作</span>
                </button>
              </div>
            )}
          </div>

          <form onSubmit={handleSave} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="mb-1 block font-medium text-[var(--wx-text-secondary)]">
                  显示名称（群内 @ 名称）
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：Codex · 安全审查员"
                  className="w-full rounded-md border bg-transparent px-3 py-2 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--wx-text-secondary)]">
                  底层 CLI Provider
                </label>
                <select
                  value={providerId}
                  disabled={Boolean(selectedAgent)}
                  onChange={(e) => {
                    setProviderId(e.target.value as CliProviderId);
                    setModel('');
                  }}
                  className="w-full rounded-md border bg-[var(--wx-card-bg)] px-3 py-2 text-xs text-[var(--wx-text-primary)] disabled:opacity-60 focus:border-[#07C160] focus:outline-none"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName} ({STATUS_LABEL[p.status]})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Avatar Color Swatches */}
            <div>
              <label className="mb-1.5 block font-medium text-[var(--wx-text-secondary)]">
                头像主题色
              </label>
              <div className="flex flex-wrap gap-2">
                {COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setColor(swatch)}
                    className={`h-6 w-6 rounded-md transition-transform cursor-pointer ${
                      color === swatch ? 'scale-110 ring-2 ring-[#07C160] ring-offset-2 ring-offset-[var(--wx-card-bg)]' : ''
                    }`}
                    style={{ backgroundColor: swatch }}
                    title={swatch}
                  />
                ))}
              </div>
            </div>

            {/* Model & Reasoning Effort */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="mb-1 block font-medium text-[var(--wx-text-secondary)]">
                  指定模型（留空使用 CLI 默认）
                </label>
                {activeProvider && activeProvider.models.length > 0 ? (
                  <div className="space-y-1.5">
                    <select
                      value={
                        activeProvider.models.some((m) => m.id === model) ? model : '__custom__'
                      }
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') setModel(e.target.value);
                      }}
                      className="w-full rounded-md border bg-[var(--wx-card-bg)] px-3 py-2 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                      style={{ borderColor: 'var(--wx-border-strong)' }}
                    >
                      <option value="">CLI 默认模型</option>
                      {activeProvider.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} ({m.id})
                        </option>
                      ))}
                      <option value="__custom__">自定义模型 ID...</option>
                    </select>
                    <input
                      type="text"
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="也可直接输入模型 ID"
                      className="w-full rounded-md border bg-transparent px-3 py-1.5 font-mono text-[11.5px] text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                      style={{ borderColor: 'var(--wx-border-strong)' }}
                    />
                  </div>
                ) : (
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="留空则使用 CLI 默认模型"
                    className="w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                    style={{ borderColor: 'var(--wx-border-strong)' }}
                  />
                )}
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--wx-text-secondary)]">
                  推理强度 (Reasoning Effort)
                </label>
                <select
                  value={reasoningEffort}
                  onChange={(e) => setReasoningEffort(e.target.value)}
                  className="w-full rounded-md border bg-[var(--wx-card-bg)] px-3 py-2 text-xs text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                  style={{ borderColor: 'var(--wx-border-strong)' }}
                >
                  {EFFORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* System Persona */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="font-medium text-[var(--wx-text-secondary)]">
                  人设与职责 Prompt (System Persona)
                </label>
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--wx-text-muted)]">
                  <Sparkles className="h-3 w-3 text-[#07C160]" />
                  每次发言自动注入
                </span>
              </div>
              <textarea
                rows={4}
                value={systemPersona}
                onChange={(e) => setSystemPersona(e.target.value)}
                placeholder="例如：你是资深安全与并发审查专家，专注发现竞态漏洞、权限越界和边界错误，发言简洁直击要害。"
                className="w-full resize-none rounded-md border bg-transparent px-3 py-2 text-xs leading-relaxed text-[var(--wx-text-primary)] focus:border-[#07C160] focus:outline-none"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              />
            </div>

            {/* Footer buttons */}
            <div className="flex items-center justify-between pt-2">
              {selectedAgent && !selectedAgent.isBuiltin ? (
                <button
                  type="button"
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 px-3 py-1.5 text-xs text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>删除分身</span>
                </button>
              ) : (
                <div />
              )}

              <button
                type="submit"
                disabled={!name.trim() || saving}
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-5 py-2 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-45 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saving ? '保存中...' : selectedAgent ? '保存修改' : '创建自定义 Agent'}</span>
              </button>
            </div>
          </form>
        </div>
      </main>
    </div>
  );
};
