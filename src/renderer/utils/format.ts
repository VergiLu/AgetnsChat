export function formatListTime(input?: string | number | null): string {
  if (!input) return '';
  const date = typeof input === 'number' ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);

  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');

  if (diffDays === 0) {
    return `${hh}:${mm}`;
  }
  if (diffDays === 1) {
    return '昨天';
  }
  if (diffDays > 1 && diffDays < 7) {
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return weekdays[date.getDay()];
  }
  const yy = String(date.getFullYear()).slice(-2);
  const mo = date.getMonth() + 1;
  const da = date.getDate();
  return `${yy}/${mo}/${da}`;
}

export function formatMessageDividerTime(input?: string | number | null): string {
  if (!input) return '';
  const date = typeof input === 'number' ? new Date(input) : new Date(input);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((startOfToday.getTime() - startOfDate.getTime()) / 86_400_000);

  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');

  if (diffDays === 0) {
    return `${hh}:${mm}`;
  }
  if (diffDays === 1) {
    return `昨天 ${hh}:${mm}`;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
}

export function formatLatency(ms?: number | null): string {
  if (ms === undefined || ms === null || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  const secs = Math.round((ms % 60_000) / 1000);
  return `${mins}m ${secs}s`;
}

export function getAvatarInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  // If starts with CJK, take first 1 character (or 2 for short 2-char names)
  if (/[\u4e00-\u9fff]/.test(trimmed[0])) {
    return trimmed.slice(0, 1);
  }
  const upper = trimmed.toUpperCase();
  if (upper === 'CODEX') return 'CX';
  if (upper === 'AGY') return 'AG';
  if (upper === 'DSH') return 'DS';
  const words = trimmed.split(/[\s·\-_]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function truncatePreview(text: string, maxLen = 46): string {
  if (!text) return '';
  const cleaned = text
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '[图片]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen)}…`;
}

export function getFolderBasename(folderPath?: string | null): string {
  if (!folderPath) return '';
  const normalized = folderPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

export function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface TextSegment {
  type: 'text' | 'mention';
  value: string;
}

export function splitMentions(text: string, knownNames: string[]): TextSegment[] {
  if (!text) return [];
  const targets = ['所有人', 'all', ...knownNames.filter(Boolean)];
  const sorted = [...new Set(targets)].sort((a, b) => b.length - a.length);
  const pattern =
    sorted.length > 0
      ? new RegExp(`(@(?:${sorted.map(escapeRegExp).join('|')})(?![A-Za-z0-9_]))`, 'gi')
      : /(@(?:所有人|all|[\w\u4e00-\u9fff-]+))/gi;

  const segments: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    segments.push({ type: 'mention', value: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return segments;
}

export function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function shouldShowTimeDivider(
  prevTime?: string | number | null,
  currTime?: string | number | null,
  thresholdMs = 5 * 60_000
): boolean {
  if (!currTime) return false;
  if (!prevTime) return true;
  const p = typeof prevTime === 'number' ? prevTime : new Date(prevTime).getTime();
  const c = typeof currTime === 'number' ? currTime : new Date(currTime).getTime();
  if (Number.isNaN(p) || Number.isNaN(c)) return false;
  return c - p >= thresholdMs;
}

export function formatCountdown(
  isoResetAt?: string | null,
  nowMs: number = Date.now()
): { text: string; resetPassed: boolean } {
  if (!isoResetAt) {
    return { text: '--', resetPassed: false };
  }
  const targetMs = Date.parse(isoResetAt);
  if (Number.isNaN(targetMs)) {
    return { text: '--', resetPassed: false };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { text: '已到重置时间', resetPassed: true };
  }
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86_400);
  const hours = Math.floor((totalSec % 86_400) / 3_600);
  const mins = Math.floor((totalSec % 3_600) / 60);
  const secs = totalSec % 60;

  if (days > 0) {
    return { text: `${days}d ${hours}h 后恢复`, resetPassed: false };
  }
  if (hours > 0) {
    return { text: `${hours}h ${mins}m 后恢复`, resetPassed: false };
  }
  if (mins > 0) {
    return { text: `${mins}m ${secs}s 后恢复`, resetPassed: false };
  }
  return { text: `${Math.max(1, secs)}s 后恢复`, resetPassed: false };
}

export function formatResetClock(isoResetAt?: string | null): string {
  if (!isoResetAt) return '--';
  const date = new Date(isoResetAt);
  if (Number.isNaN(date.getTime())) return '--';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfDate - startOfToday) / 86_400_000);

  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');

  if (diffDays === 0) {
    return `今日 ${hh}:${mm} 恢复`;
  }
  if (diffDays === 1) {
    return `明日 ${hh}:${mm} 恢复`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm} 恢复`;
}
