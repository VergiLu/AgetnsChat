import React, { useState, useMemo } from 'react';
import {
  X,
  FolderSearch,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Copy,
  Check,
  Terminal,
  Sparkles,
  Link2,
  FolderX
} from 'lucide-react';
import type { CliProviderId, FolderVerifiedAgentMatch } from '@shared/types';
import { useAppStore } from '../store/useAppStore';
import { copyToClipboard, formatLatency } from '../utils/format';

const PROVIDER_DISPLAY: Record<CliProviderId, string> = {
  agy: 'AGY CLI',
  codex: 'Codex CLI',
  dsh: 'DSH (DeepSeek Harness)'
};

export const FolderVerifyModal: React.FC = () => {
  const open = useAppStore((s) => s.folderVerifyOpen);
  const loading = useAppStore((s) => s.folderVerifyLoading);
  const result = useAppStore((s) => s.folderVerifyResult);
  const targetProvider = useAppStore((s) => s.folderVerifyTargetProvider);
  const closeModal = useAppStore((s) => s.closeFolderVerifyModal);
  const pickAndInspectFolder = useAppStore((s) => s.pickAndInspectFolder);
  const applyFolderMatch = useAppStore((s) => s.applyFolderMatch);
  const applyAllVerifiedFolderMatches = useAppStore((s) => s.applyAllVerifiedFolderMatches);

  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [applyingAll, setApplyingAll] = useState(false);

  const verifiedDirectMatches = useMemo(() => {
    if (!result) return [] as FolderVerifiedAgentMatch[];
    const seen = new Set<CliProviderId>();
    return result.matches.filter((m) => {
      if (m.supportLevel !== 'supported_cli' || !m.verified || !m.providerId) return false;
      if (seen.has(m.providerId)) return false;
      seen.add(m.providerId);
      return true;
    });
  }, [result]);

  if (!open) return null;

  const isTargetMismatch = Boolean(
    !loading && result && targetProvider && !result.targetMatched
  );
  const otherVerifiedDirectMatches = isTargetMismatch
    ? verifiedDirectMatches.filter((m) => m.providerId !== targetProvider)
    : [];

  const handleCopy = async (path: string) => {
    const ok = await copyToClipboard(path);
    if (ok) {
      setCopiedPath(path);
      setTimeout(() => setCopiedPath(null), 1500);
    }
  };

  const handleApplyOne = async (match: FolderVerifiedAgentMatch) => {
    if (!match.providerId || !result) return;
    const key = `${match.providerId}:${match.executablePath}`;
    setApplyingKey(key);
    await applyFolderMatch(match.providerId, match.executablePath, result.folderPath);
    setApplyingKey(null);
  };

  const handleApplyAll = async () => {
    if (!result || verifiedDirectMatches.length === 0) return;
    setApplyingAll(true);
    await applyAllVerifiedFolderMatches(result);
    setApplyingAll(false);
  };

  const handleRepick = () => {
    void pickAndInspectFolder(targetProvider, result?.folderPath);
  };

  return (
    <div
      className="wx-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={closeModal}
    >
      <div
        className="wx-modal-panel flex max-h-[84vh] w-full max-w-[680px] flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: 'var(--wx-card-bg)',
          borderColor: 'var(--wx-border-strong)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-3 border-b px-5 py-3.5"
          style={{ borderColor: 'var(--wx-border)' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <FolderSearch className="h-4.5 w-4.5 shrink-0 text-[#07C160]" />
            <h2 className="truncate text-[15px] font-semibold text-[var(--wx-text-primary)]">
              {targetProvider
                ? `查验 ${PROVIDER_DISPLAY[targetProvider]} 所在文件夹`
                : '手动选择文件夹查验 Agent'}
            </h2>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!loading && (
              <button
                type="button"
                onClick={handleRepick}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-[var(--wx-text-primary)] hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                style={{ borderColor: 'var(--wx-border-strong)' }}
              >
                <FolderSearch className="h-3.5 w-3.5" />
                <span>换个文件夹重查</span>
              </button>
            )}
            <button
              type="button"
              onClick={closeModal}
              className="rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              title="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {loading ? (
            <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-[#07C160]" />
              <div>
                <p className="text-sm font-medium text-[var(--wx-text-primary)]">
                  正在扫描并执行 --version 实测查验...
                </p>
                <p className="mt-1 text-xs text-[var(--wx-text-muted)]">
                  安全有界遍历目录并核验可执行入口，通常在 1–5 秒内完成
                </p>
              </div>
            </div>
          ) : !result ? (
            <div className="py-10 text-center text-xs text-[var(--wx-text-muted)]">
              尚未选择需要查验的文件夹
            </div>
          ) : (
            <>
              {/* Inspected Folder Summary Bar */}
              <div
                className="rounded-md border px-3.5 py-2.5"
                style={{
                  backgroundColor: 'var(--wx-card-subtle)',
                  borderColor: 'var(--wx-border)'
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium text-[var(--wx-text-muted)]">
                      查验目录
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[12px] text-[var(--wx-text-primary)]">
                      {result.folderPath}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCopy(result.folderPath)}
                    className="shrink-0 rounded p-1 text-[var(--wx-text-muted)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    title="复制文件夹路径"
                  >
                    {copiedPath === result.folderPath ? (
                      <Check className="h-3.5 w-3.5 text-[#07C160]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[var(--wx-text-muted)]">
                  <span>
                    已扫描 <strong className="text-[var(--wx-text-primary)]">{result.scannedDirsCount}</strong> 个目录
                  </span>
                  <span>·</span>
                  <span>耗时 {formatLatency(result.durationMs) || `${result.durationMs}ms`}</span>
                  {result.truncated && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-[1px] font-medium text-amber-700 dark:text-amber-300">
                      目录较大已截断（建议选择更具体的子目录）
                    </span>
                  )}
                </div>

                {result.summary && (
                  <p className="mt-2 border-t pt-2 text-xs leading-relaxed text-[var(--wx-text-secondary)]" style={{ borderColor: 'var(--wx-border)' }}>
                    {result.summary}
                  </p>
                )}
              </div>

              {/* Cross-Agent Mismatch Banner */}
              {isTargetMismatch && targetProvider && (
                <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-amber-800 dark:text-amber-200">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="font-semibold">
                        未在此文件夹中找到可用的 {PROVIDER_DISPLAY[targetProvider]}
                      </div>
                      <p className="text-[11.5px] leading-relaxed opacity-90">
                        原有 {PROVIDER_DISPLAY[targetProvider]} 配置已保持不变。
                        {otherVerifiedDirectMatches.length > 0
                          ? `不过该目录内查验到了其他可直连 Agent（${otherVerifiedDirectMatches
                              .map((m) => m.name)
                              .join('、')}），可直接点击下方按钮绑定对应 Agent。`
                          : '请确认所选目录是否正确，或点击右上角「换个文件夹重查」。'}
                      </p>
                      {otherVerifiedDirectMatches.length > 0 && (
                        <div className="flex flex-wrap gap-2 pt-0.5">
                          {otherVerifiedDirectMatches.map((m) => {
                            const key = `${m.providerId}:${m.executablePath}`;
                            return (
                              <button
                                key={key}
                                type="button"
                                disabled={applyingKey === key}
                                onClick={() => handleApplyOne(m)}
                                className="inline-flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-600 disabled:opacity-50 transition-colors cursor-pointer"
                              >
                                <Link2 className="h-3 w-3" />
                                <span>
                                  {applyingKey === key
                                    ? '绑定中...'
                                    : `改绑给 ${m.providerId ? PROVIDER_DISPLAY[m.providerId] : m.name}`}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Empty / Not Found State */}
              {!result.found || result.matches.length === 0 ? (
                <div
                  className="flex flex-col items-center rounded-lg border border-dashed px-5 py-8 text-center"
                  style={{
                    borderColor: 'var(--wx-border-strong)',
                    backgroundColor: 'var(--wx-card-subtle)'
                  }}
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-500/12 text-rose-500">
                    <FolderX className="h-5.5 w-5.5" />
                  </div>
                  <h3 className="mt-3 text-sm font-semibold text-[var(--wx-text-primary)]">
                    {!result.exists
                      ? '所选文件夹不存在或无法访问'
                      : '该文件夹内未查验到已知 Agent 软件或 CLI'}
                  </h3>
                  <p className="mt-1.5 max-w-md text-[11.5px] leading-relaxed text-[var(--wx-text-muted)]">
                    {result.error ||
                      '未在目录内发现 agy.exe、codex.cmd/codex.js、dsh.cmd/DeepSeek Harness.exe 或其他已支持的 Agent 入口。'}
                  </p>

                  {/* Common Location Hints */}
                  <div
                    className="mt-4 w-full rounded-md border p-3 text-left text-[11px]"
                    style={{
                      backgroundColor: 'var(--wx-card-bg)',
                      borderColor: 'var(--wx-border)'
                    }}
                  >
                    <div className="mb-1.5 font-semibold text-[var(--wx-text-secondary)]">
                      常见 Agent 安装目录参考：
                    </div>
                    <ul className="space-y-1 font-mono text-[10.5px] text-[var(--wx-text-muted)]">
                      <li>
                        <span className="text-[var(--wx-text-primary)]">AGY:</span>{' '}
                        %LOCALAPPDATA%\agy\bin
                      </li>
                      <li>
                        <span className="text-[var(--wx-text-primary)]">Codex:</span>{' '}
                        %APPDATA%\npm 或 %LOCALAPPDATA%\pnpm
                      </li>
                      <li>
                        <span className="text-[var(--wx-text-primary)]">DSH:</span>{' '}
                        %LOCALAPPDATA%\Programs\DeepSeek Harness 或 D:\Agents\DSH
                      </li>
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={handleRepick}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] transition-colors cursor-pointer"
                  >
                    <FolderSearch className="h-3.5 w-3.5" />
                    <span>重新选择文件夹</span>
                  </button>
                </div>
              ) : (
                /* Matches List */
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--wx-text-primary)]">
                      查验结果清单 ({result.matches.length})
                    </span>
                    <span className="text-[11px] text-[var(--wx-text-muted)]">
                      {verifiedDirectMatches.length} 个可直连 CLI 已验证
                    </span>
                  </div>

                  {result.matches.map((match, idx) => {
                    const isDirect = match.supportLevel === 'supported_cli';
                    const key = `${match.providerId ?? match.name}:${match.executablePath}:${idx}`;
                    const applyKey = `${match.providerId}:${match.executablePath}`;
                    const isApplying = applyingKey === applyKey;

                    return (
                      <div
                        key={key}
                        className="rounded-lg border p-3.5 transition-colors"
                        style={{
                          backgroundColor: 'var(--wx-card-subtle)',
                          borderColor:
                            isDirect && match.verified
                              ? 'rgba(7, 193, 96, 0.35)'
                              : 'var(--wx-border)'
                        }}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isDirect ? (
                                <Terminal className="h-3.5 w-3.5 shrink-0 text-[#07C160]" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                              )}
                              <span className="text-[13px] font-semibold text-[var(--wx-text-primary)]">
                                {match.name}
                              </span>

                              <span
                                className={`rounded-full px-2 py-[1px] text-[10.5px] font-medium ${
                                  isDirect
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                }`}
                              >
                                {isDirect ? '可直连 CLI' : '其他 Agent 软件'}
                              </span>

                              {match.version && (
                                <span className="rounded bg-black/[0.06] dark:bg-white/[0.09] px-1.5 py-[1px] font-mono text-[10.5px] text-[var(--wx-text-secondary)]">
                                  v{match.version.replace(/^v/i, '')}
                                </span>
                              )}
                            </div>

                            {/* Executable Path */}
                            <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--wx-text-muted)]">
                              <span className="min-w-0 truncate font-mono" title={match.executablePath}>
                                {match.executablePath}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopy(match.executablePath)}
                                className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                                title="复制路径"
                              >
                                {copiedPath === match.executablePath ? (
                                  <Check className="h-3 w-3 text-[#07C160]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>

                            {/* Verification Status */}
                            <div
                              className={`mt-1.5 inline-flex items-center gap-1 text-[11px] ${
                                match.verified
                                  ? isDirect
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-[var(--wx-text-secondary)]'
                                  : 'text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {match.verified ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#07C160]" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                              )}
                              <span>
                                {match.verifyDetail ||
                                  (match.verified ? '已通过实测验证' : '验证失败')}
                              </span>
                            </div>
                          </div>

                          {/* Per-item Bind Action */}
                          {isDirect && match.verified && match.providerId && (
                            <button
                              type="button"
                              disabled={isApplying || applyingAll}
                              onClick={() => handleApplyOne(match)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#07C160] px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#06AD56] disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {isApplying ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Link2 className="h-3 w-3" />
                              )}
                              <span>{isApplying ? '绑定中...' : '绑定此 Agent'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between gap-3 border-t px-5 py-3"
          style={{ borderColor: 'var(--wx-border)' }}
        >
          <span className="text-[11px] text-[var(--wx-text-muted)]">
            绑定后将自动记住该目录，后续扫描自动包含
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeModal}
              className="rounded-md border px-3.5 py-1.5 text-xs text-[var(--wx-text-secondary)] hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              style={{ borderColor: 'var(--wx-border-strong)' }}
            >
              关闭
            </button>

            {!loading && result && verifiedDirectMatches.length > 0 && (
              <button
                type="button"
                disabled={applyingAll}
                onClick={handleApplyAll}
                className="wx-pressable inline-flex items-center gap-1.5 rounded-md bg-[#07C160] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#06AD56] disabled:opacity-50 cursor-pointer"
              >
                {applyingAll ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {applyingAll
                    ? '应用中...'
                    : `一键应用全部已验证 Agent (${verifiedDirectMatches.length})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
