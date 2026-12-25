/**
 * `<dm-user>` protocol parser and streaming sanitizer.
 *
 * Allows agents in group chats to emit private messages to the user via:
 *   <dm-user title="简短标题" priority="normal|urgent">私信正文</dm-user>
 *
 * Code blocks (``` / ~~~) and inline code spans (`...`) are ignored so
 * documentation or code examples containing `<dm-user>` are never parsed as DMs.
 */

export interface ParsedAgentDm {
  title: string | null;
  priority: 'normal' | 'urgent';
  content: string;
}

export interface ParsedAgentDmsResult {
  publicContent: string;
  dms: ParsedAgentDm[];
}

const COMPLETED_DM_REGEX =
  /<dm-user(?=\s|>)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)>([\s\S]*?)<\/dm-user>/gi;

const UNCLOSED_DM_REGEX = /<dm-user(?=\s|>|$)/i;

const STREAMING_DM_NOTICE = '_（正在整理私信内容…）_';

/**
 * Replace fenced code blocks (``` / ~~~) and same-line inline code spans (`...`)
 * with spaces of the exact same character length, preserving `\r` and `\n`,
 * so regex match indices map 1:1 back to `rawText`.
 */
function maskCodeRegions(rawText: string): string {
  if (!rawText) return '';

  const chars = Array.from(rawText);
  // Note: Array.from splits by code point, whereas string indices are UTF-16 code units.
  // Use string slicing / code-unit array instead so indices always match UTF-16 offsets!
  const out: string[] = [];
  let pos = 0;
  let fence: { char: string; len: number } | null = null;

  while (pos < rawText.length) {
    let lineEnd = rawText.indexOf('\n', pos);
    const hasNewline = lineEnd !== -1;
    if (!hasNewline) lineEnd = rawText.length;

    const hasCr = lineEnd > pos && rawText[lineEnd - 1] === '\r';
    const contentEnd = hasCr ? lineEnd - 1 : lineEnd;
    const line = rawText.slice(pos, contentEnd);
    const newlineSeq = (hasCr ? '\r' : '') + (hasNewline ? '\n' : '');

    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null;
      }
      out.push(' '.repeat(line.length), newlineSeq);
      pos = lineEnd + (hasNewline ? 1 : 0);
      continue;
    }

    const open = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      fence = { char: open[1][0], len: open[1].length };
      out.push(' '.repeat(line.length), newlineSeq);
      pos = lineEnd + (hasNewline ? 1 : 0);
      continue;
    }

    // Mask inline code spans (`...`, ``...``, etc.) while preserving exact UTF-16 length.
    out.push(maskInlineCodeOnLine(line), newlineSeq);
    pos = lineEnd + (hasNewline ? 1 : 0);
  }

  void chars;
  return out.join('');
}

function maskInlineCodeOnLine(line: string): string {
  if (!line.includes('`')) return line;

  let result = '';
  let i = 0;

  while (i < line.length) {
    if (line[i] !== '`') {
      const nextTick = line.indexOf('`', i);
      if (nextTick === -1) {
        result += line.slice(i);
        break;
      }
      result += line.slice(i, nextTick);
      i = nextTick;
    }

    // Count opening backtick run
    let openLen = 0;
    while (i + openLen < line.length && line[i + openLen] === '`') {
      openLen++;
    }

    // Find matching closing backtick run of exact same length
    let search = i + openLen;
    let closeStart = -1;
    while (search < line.length) {
      if (line[search] !== '`') {
        search++;
        continue;
      }
      let runLen = 0;
      while (search + runLen < line.length && line[search + runLen] === '`') {
        runLen++;
      }
      if (runLen === openLen) {
        closeStart = search;
        break;
      }
      search += runLen;
    }

    if (closeStart !== -1) {
      const spanEnd = closeStart + openLen;
      result += ' '.repeat(spanEnd - i);
      i = spanEnd;
    } else {
      result += line.slice(i, i + openLen);
      i += openLen;
    }
  }

  return result;
}

function parseAttributes(attrText: string): {
  title: string | null;
  priority: 'normal' | 'urgent';
} {
  if (!attrText) return { title: null, priority: 'normal' };

  const titleMatch = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrText);
  const rawTitle = titleMatch ? (titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? '') : '';
  const title = rawTitle.trim() || null;

  const priorityMatch = /\bpriority\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrText);
  const rawPriority = priorityMatch
    ? (priorityMatch[1] ?? priorityMatch[2] ?? priorityMatch[3] ?? '').trim().toLowerCase()
    : '';
  const priority: 'normal' | 'urgent' = rawPriority === 'urgent' ? 'urgent' : 'normal';

  return { title, priority };
}

interface TagRange {
  start: number;
  end: number;
  attrStart: number;
  attrEnd: number;
  bodyStart: number;
  bodyEnd: number;
}

function findCompletedDmRanges(rawText: string): TagRange[] {
  if (!rawText || !/<dm-user/i.test(rawText)) return [];
  const masked = maskCodeRegions(rawText);
  const ranges: TagRange[] = [];

  COMPLETED_DM_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMPLETED_DM_REGEX.exec(masked)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const attrsLen = match[1]?.length ?? 0;
    const attrStart = start + '<dm-user'.length;
    const attrEnd = attrStart + attrsLen;
    const bodyStart = attrEnd + 1; // after '>'
    const bodyEnd = end - '</dm-user>'.length;
    ranges.push({ start, end, attrStart, attrEnd, bodyStart, bodyEnd });
  }

  return ranges;
}

function stripRanges(rawText: string, ranges: TagRange[]): string {
  if (ranges.length === 0) return rawText;
  let out = '';
  let cursor = 0;
  for (const r of ranges) {
    out += rawText.slice(cursor, r.start);
    cursor = r.end;
  }
  out += rawText.slice(cursor);
  return out;
}

/**
 * Parse completed `<dm-user>` blocks outside code fences/spans and return
 * the cleaned public group message content plus extracted DM payloads.
 */
export function parseAgentDms(rawText: string): ParsedAgentDmsResult {
  if (!rawText) return { publicContent: '', dms: [] };

  const ranges = findCompletedDmRanges(rawText);
  if (ranges.length === 0) {
    return {
      publicContent: rawText.replace(/(?:\r?\n){3,}/g, '\n\n').trim(),
      dms: []
    };
  }

  const dms: ParsedAgentDm[] = [];
  for (const r of ranges) {
    const content = rawText.slice(r.bodyStart, r.bodyEnd).trim();
    if (!content) continue;
    const { title, priority } = parseAttributes(rawText.slice(r.attrStart, r.attrEnd));
    dms.push({ title, priority, content });
  }

  const stripped = stripRanges(rawText, ranges);
  const publicContent = stripped.replace(/(?:\r?\n){3,}/g, '\n\n').trim();

  return { publicContent, dms };
}

/**
 * Sanitize in-flight streaming group chat output so `<dm-user>` content
 * never flashes inside the public group bubble.
 *
 * Returns `rawText` unchanged when no `<dm-user>` tags exist outside code blocks/spans.
 */
export function sanitizeStreamingDmText(rawText: string): string {
  if (!rawText || !/<dm-user/i.test(rawText)) return rawText;

  const ranges = findCompletedDmRanges(rawText);
  let remaining = ranges.length > 0 ? stripRanges(rawText, ranges) : rawText;

  const maskedRemaining = maskCodeRegions(remaining);
  const unclosed = UNCLOSED_DM_REGEX.exec(maskedRemaining);

  if (unclosed) {
    const prefix = remaining
      .slice(0, unclosed.index)
      .replace(/(?:\r?\n){3,}/g, '\n\n')
      .trimEnd();
    return prefix ? `${prefix}\n\n${STREAMING_DM_NOTICE}` : `\n\n${STREAMING_DM_NOTICE}`;
  }

  if (ranges.length === 0) {
    return rawText;
  }

  return remaining.replace(/(?:\r?\n){3,}/g, '\n\n').trim();
}
