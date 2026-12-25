/**
 * Mention parser for group chat messages.
 *
 * Supports:
 *  - `@所有人` / `@all` / `@everyone` / `@全体成员` (case-insensitive)
 *  - `@<agentName>` (Chinese / English names, names containing spaces or punctuation,
 *    longest-name-first matching, case-insensitive)
 *  - `@<agentId>` and `@<providerId>` (e.g. `@codex` → first member backed by codex)
 *  - Full-width `＠`
 *  - Ignores mentions inside fenced code blocks (``` / ~~~) and inline `code` spans
 *  - Ignores e-mail-like `foo@bar.com`
 */

export interface MentionCandidate {
  /** Agent id (stable). */
  id: string;
  /** Display name, e.g. "Codex" or "Codex · 安全审查员". */
  name: string;
  /** Backing CLI provider id, e.g. "codex" / "agy" / "dsh". */
  providerId?: string;
  /** Extra aliases. */
  aliases?: string[];
}

export interface ParsedMentions {
  /** True if `@所有人` / `@all` was used. */
  all: boolean;
  /** Matched agent ids, in first-appearance order, de-duplicated. */
  agentIds: string[];
  /** Tokens following `@` that did not match any candidate (e.g. offline / unknown members). */
  unknown: string[];
}

export const ALL_MENTION_TOKENS = ['所有人', '全体成员', 'all', 'everyone'];

const AT_CHARS = new Set(['@', '＠']);

/** Characters that, when following a matched ASCII name, mean the name continues (no boundary). */
const WORD_CONTINUATION = /[A-Za-z0-9_\-]/;
/** Characters that, when preceding '@', indicate an e-mail or identifier (not a mention). */
const EMAIL_PREFIX = /[A-Za-z0-9_.+\-]/;
/** Terminators for capturing an unknown mention token. */
const UNKNOWN_TOKEN = /^[^\s@＠,，.。:：;；!！?？、()（）\[\]【】"'“”‘’<>《》]+/;

/**
 * Replace fenced code blocks and inline code spans with spaces (preserving length/offsets is
 * not required by callers, but we keep newlines so line structure stays intact).
 */
export function stripCode(text: string): string {
  if (!text) return '';
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of lines) {
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
        fence = null;
      }
      out.push('');
      continue;
    }
    const open = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = open[1];
      out.push('');
      continue;
    }
    // inline code spans: `...` or ``...``
    out.push(line.replace(/(`+)[^`]*?\1/g, ' '));
  }
  return out.join('\n');
}

function normalize(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

interface Matcher {
  key: string; // normalized
  agentId: string;
  priority: number; // lower = preferred (name/id/alias = 0, provider = 1)
}

function buildMatchers(candidates: MentionCandidate[]): Matcher[] {
  const matchers: Matcher[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined, agentId: string, priority: number): void => {
    if (!raw) return;
    const key = normalize(raw.trim());
    if (!key) return;
    const dedupe = `${key}\u0000${priority}`;
    // first candidate wins for a given key+priority (keeps sort_order preference)
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    matchers.push({ key, agentId, priority });
  };
  for (const c of candidates) {
    push(c.name, c.id, 0);
    push(c.id, c.id, 0);
    for (const a of c.aliases ?? []) push(a, c.id, 0);
  }
  for (const c of candidates) {
    push(c.providerId, c.id, 1);
  }
  // Longest key first; for same length, prefer lower priority value.
  matchers.sort((a, b) => b.key.length - a.key.length || a.priority - b.priority);
  return matchers;
}

function isBoundaryAfter(text: string, end: number, key: string): boolean {
  if (end >= text.length) return true;
  const lastKeyChar = key[key.length - 1];
  const next = text[end];
  // Only enforce word boundary when the name ends with an ASCII word character
  // (so "@AGY2" does not match "AGY", but "@Codex你看看" matches "Codex").
  if (WORD_CONTINUATION.test(lastKeyChar)) {
    return !WORD_CONTINUATION.test(next);
  }
  return true;
}

/**
 * Parse mentions out of a message.
 */
export function parseMentions(text: string, candidates: MentionCandidate[]): ParsedMentions {
  const result: ParsedMentions = { all: false, agentIds: [], unknown: [] };
  if (!text) return result;
  const cleaned = stripCode(text);
  const norm = normalize(cleaned);
  // NFKC may change length for some characters (e.g. full-width letters → ASCII); we operate
  // purely on the normalized string to keep offsets consistent.
  const matchers = buildMatchers(candidates);
  const allTokens = ALL_MENTION_TOKENS.map(normalize).sort((a, b) => b.length - a.length);

  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (!AT_CHARS.has(ch)) continue;
    if (i > 0 && EMAIL_PREFIX.test(norm[i - 1])) continue; // e-mail / handle
    const start = i + 1;
    const rest = norm.slice(start);
    if (!rest) break;

    let matched = false;
    for (const m of matchers) {
      if (rest.startsWith(m.key) && isBoundaryAfter(norm, start + m.key.length, m.key)) {
        if (!result.agentIds.includes(m.agentId)) result.agentIds.push(m.agentId);
        i = start + m.key.length - 1;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    for (const tok of allTokens) {
      if (rest.startsWith(tok) && isBoundaryAfter(norm, start + tok.length, tok)) {
        result.all = true;
        i = start + tok.length - 1;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    const u = UNKNOWN_TOKEN.exec(rest);
    if (u) {
      // Recover original-case token from cleaned text when lengths align.
      const original = cleaned.normalize('NFKC').slice(start, start + u[0].length) || u[0];
      if (!result.unknown.includes(original)) result.unknown.push(original);
      i = start + u[0].length - 1;
    }
  }
  return result;
}

/**
 * Resolve the set of target agent ids from parsed mentions, given the member list.
 * `@所有人` expands to all candidates.
 */
export function resolveMentionTargets(parsed: ParsedMentions, candidates: MentionCandidate[]): string[] {
  if (parsed.all) return candidates.map((c) => c.id);
  return [...parsed.agentIds];
}

/** Convenience: true when text contains any recognised mention. */
export function hasMentions(parsed: ParsedMentions): boolean {
  return parsed.all || parsed.agentIds.length > 0;
}
