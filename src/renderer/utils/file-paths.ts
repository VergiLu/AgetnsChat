import type { ToolEvent } from '@shared/types';

export interface DetectedFileRef {
  raw: string;
  cleanPath: string;
  line?: number | null;
  endLine?: number | null;
}

export type FileBadgeCategory = 'image' | 'code' | 'doc' | 'folder' | 'other';

export interface FileBadgeInfo {
  label: string;
  bg: string;
  fg: string;
  category: FileBadgeCategory;
}

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'ico',
  'avif',
  'heic',
  'tif',
  'tiff'
]);

const KNOWN_FILE_EXTENSIONS = new Set([
  // Images
  ...IMAGE_EXTENSIONS,
  // Code & Web
  'ts',
  'tsx',
  'mts',
  'cts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'json5',
  'html',
  'htm',
  'css',
  'scss',
  'sass',
  'less',
  'vue',
  'svelte',
  'astro',
  'py',
  'pyw',
  'pyi',
  'rs',
  'go',
  'java',
  'kt',
  'kts',
  'scala',
  'c',
  'cc',
  'cpp',
  'cxx',
  'h',
  'hh',
  'hpp',
  'cs',
  'fs',
  'rb',
  'php',
  'swift',
  'm',
  'mm',
  'dart',
  'lua',
  'r',
  'sh',
  'bash',
  'zsh',
  'fish',
  'ps1',
  'psm1',
  'bat',
  'cmd',
  'sql',
  'graphql',
  'gql',
  'proto',
  'prisma',
  'wasm',
  // Config & Data
  'yml',
  'yaml',
  'toml',
  'xml',
  'ini',
  'cfg',
  'conf',
  'env',
  'properties',
  'lock',
  'map',
  // Docs & Office
  'md',
  'mdx',
  'markdown',
  'txt',
  'log',
  'rst',
  'tex',
  'pdf',
  'doc',
  'docx',
  'rtf',
  'odt',
  'xls',
  'xlsx',
  'csv',
  'tsv',
  'ods',
  'ppt',
  'pptx',
  'odp',
  // Archives & Binaries
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'exe',
  'msi',
  'dll',
  'so',
  'dylib',
  'dmg',
  'apk',
  'db',
  'sqlite',
  'sqlite3'
]);

const KNOWN_EXTENSIONLESS_FILES = new Set([
  'dockerfile',
  'makefile',
  'rakefile',
  'gemfile',
  'procfile',
  'license',
  'licence',
  'readme',
  'changelog',
  'contributing',
  'authors',
  'notice',
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.npmrc',
  '.nvmrc',
  '.yarnrc',
  '.editorconfig',
  '.prettierrc',
  '.eslintrc',
  '.env',
  '.dockerignore'
]);

const COMMON_PROJECT_ROOTS = new Set([
  'src',
  'test',
  'tests',
  'docs',
  'doc',
  'scripts',
  'resources',
  'public',
  'assets',
  'packages',
  'apps',
  'config',
  'lib',
  'bin',
  'dist',
  'out',
  'build',
  'electron',
  'main',
  'renderer',
  'preload',
  'shared',
  'components',
  'utils',
  'store',
  'styles'
]);

const MIME_PREFIXES = new Set([
  'text',
  'image',
  'application',
  'audio',
  'video',
  'multipart',
  'font',
  'model',
  'message'
]);

const FALSE_POSITIVE_SINGLE_TOKENS = new Set([
  'console.log',
  'process.env',
  'object.keys',
  'window.location',
  'node.js',
  'react.js',
  'vue.js',
  'next.js',
  'electron.js',
  'express.js',
  'three.js',
  'd3.js'
]);

export function getPathBasename(filePath: string): string {
  if (!filePath) return '';
  const cleaned = filePath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

export function getPathParentLabel(filePath: string): string {
  if (!filePath) return '';
  const cleaned = filePath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 1) return '';
  if (parts.length === 2) return parts[0];
  return `${parts[parts.length - 3]}/${parts[parts.length - 2]}`;
}

export function getFileExtension(filePath: string): string {
  const base = getPathBasename(filePath);
  if (!base) return '';
  const lastDot = base.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === base.length - 1) return '';
  return base.slice(lastDot + 1).toLowerCase();
}

export function isImageExtension(ext?: string | null): boolean {
  if (!ext) return false;
  return IMAGE_EXTENSIONS.has(ext.replace(/^\./, '').toLowerCase());
}

export function formatLineAnchor(line?: number | null, endLine?: number | null): string {
  if (!line || line <= 0) return '';
  if (endLine && endLine > line) {
    return `:${line}-${endLine}`;
  }
  return `:${line}`;
}

export function formatFileSize(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getFileBadgeInfo(
  ext?: string | null,
  isDirectory = false
): FileBadgeInfo {
  if (isDirectory) {
    return { label: 'DIR', bg: '#F59E0B', fg: '#FFFFFF', category: 'folder' };
  }

  const normalized = (ext || '').replace(/^\./, '').toLowerCase();
  if (!normalized) {
    return { label: 'FILE', bg: '#64748B', fg: '#FFFFFF', category: 'other' };
  }

  if (IMAGE_EXTENSIONS.has(normalized)) {
    return {
      label: normalized === 'svg' ? 'SVG' : 'IMG',
      bg: '#10B981',
      fg: '#FFFFFF',
      category: 'image'
    };
  }

  switch (normalized) {
    case 'ts':
    case 'mts':
    case 'cts':
      return { label: 'TS', bg: '#3178C6', fg: '#FFFFFF', category: 'code' };
    case 'tsx':
      return { label: 'TSX', bg: '#2563EB', fg: '#FFFFFF', category: 'code' };
    case 'js':
    case 'mjs':
    case 'cjs':
      return { label: 'JS', bg: '#EAB308', fg: '#1F2937', category: 'code' };
    case 'jsx':
      return { label: 'JSX', bg: '#CA8A04', fg: '#FFFFFF', category: 'code' };
    case 'py':
    case 'pyw':
    case 'pyi':
      return { label: 'PY', bg: '#3776AB', fg: '#FFFFFF', category: 'code' };
    case 'rs':
      return { label: 'RS', bg: '#CE422B', fg: '#FFFFFF', category: 'code' };
    case 'go':
      return { label: 'GO', bg: '#00ADD8', fg: '#FFFFFF', category: 'code' };
    case 'json':
    case 'jsonc':
    case 'json5':
      return { label: 'JSON', bg: '#475569', fg: '#FFFFFF', category: 'code' };
    case 'html':
    case 'htm':
      return { label: 'HTML', bg: '#E34F26', fg: '#FFFFFF', category: 'code' };
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return { label: 'CSS', bg: '#264DE4', fg: '#FFFFFF', category: 'code' };
    case 'yml':
    case 'yaml':
      return { label: 'YAML', bg: '#6366F1', fg: '#FFFFFF', category: 'code' };
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'env':
    case 'xml':
      return {
        label: normalized.toUpperCase().slice(0, 4),
        bg: '#6366F1',
        fg: '#FFFFFF',
        category: 'code'
      };
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'bat':
    case 'cmd':
      return { label: 'SH', bg: '#0F766E', fg: '#FFFFFF', category: 'code' };
    case 'ps1':
    case 'psm1':
      return { label: 'PS1', bg: '#0284C7', fg: '#FFFFFF', category: 'code' };
    case 'sql':
    case 'db':
    case 'sqlite':
    case 'sqlite3':
      return { label: 'SQL', bg: '#7C3AED', fg: '#FFFFFF', category: 'code' };
    case 'java':
    case 'kt':
    case 'kts':
    case 'c':
    case 'cc':
    case 'cpp':
    case 'h':
    case 'hpp':
    case 'cs':
    case 'rb':
    case 'php':
    case 'swift':
    case 'dart':
    case 'vue':
    case 'svelte':
    case 'astro':
    case 'proto':
    case 'graphql':
    case 'prisma':
      return {
        label: normalized.toUpperCase().slice(0, 4),
        bg: '#4F46E5',
        fg: '#FFFFFF',
        category: 'code'
      };
    case 'md':
    case 'mdx':
    case 'markdown':
      return { label: 'MD', bg: '#0EA5E9', fg: '#FFFFFF', category: 'doc' };
    case 'doc':
    case 'docx':
    case 'rtf':
    case 'odt':
      return { label: 'DOC', bg: '#2B579A', fg: '#FFFFFF', category: 'doc' };
    case 'xls':
    case 'xlsx':
    case 'ods':
      return { label: 'XLS', bg: '#217346', fg: '#FFFFFF', category: 'doc' };
    case 'csv':
    case 'tsv':
      return { label: 'CSV', bg: '#15803D', fg: '#FFFFFF', category: 'doc' };
    case 'ppt':
    case 'pptx':
    case 'odp':
      return { label: 'PPT', bg: '#D24726', fg: '#FFFFFF', category: 'doc' };
    case 'pdf':
      return { label: 'PDF', bg: '#DC2626', fg: '#FFFFFF', category: 'doc' };
    case 'txt':
    case 'log':
    case 'rst':
    case 'tex':
      return {
        label: normalized.toUpperCase().slice(0, 4),
        bg: '#64748B',
        fg: '#FFFFFF',
        category: 'doc'
      };
    case 'zip':
    case 'rar':
    case '7z':
    case 'tar':
    case 'gz':
    case 'tgz':
    case 'bz2':
    case 'xz':
      return { label: 'ZIP', bg: '#8B5CF6', fg: '#FFFFFF', category: 'other' };
    case 'exe':
    case 'msi':
    case 'dmg':
    case 'apk':
      return { label: 'EXE', bg: '#475569', fg: '#FFFFFF', category: 'other' };
    default:
      return {
        label: normalized.toUpperCase().slice(0, 4),
        bg: '#6B7280',
        fg: '#FFFFFF',
        category: 'other'
      };
  }
}

function stripEnclosingWrappers(raw: string): string {
  let s = raw.trim();
  const pairs: Array<[string, string]> = [
    ['`', '`'],
    ['"', '"'],
    ["'", "'"],
    ['<', '>'],
    ['(', ')'],
    ['[', ']']
  ];
  let changed = true;
  while (changed && s.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(1, -1).trim();
        changed = true;
      }
    }
  }
  // Strip trailing sentence punctuation without damaging `:line` anchors or `..`
  s = s.replace(/[,;，。；、!！?？]+$/, '');
  if (s.endsWith('.') && !s.endsWith('..') && s.length > 2) {
    s = s.slice(0, -1);
  }
  return s.trim();
}

function splitLineAnchor(input: string): {
  pathPart: string;
  line: number | null;
  endLine: number | null;
} {
  // GitHub / VSCode style: #L42 or #L10-L25 or #L10-25
  const hashMatch = /^(.*?)#L(\d+)(?:-L?(\d+))?$/i.exec(input);
  if (hashMatch && hashMatch[1].length >= 2) {
    const start = Number.parseInt(hashMatch[2], 10);
    const end = hashMatch[3] ? Number.parseInt(hashMatch[3], 10) : null;
    if (start > 0) {
      return {
        pathPart: hashMatch[1],
        line: start,
        endLine: end && end >= start ? end : null
      };
    }
  }

  // Colon style: :42, :42:10 (line:col), :42-58 (line range)
  // Avoid stripping a Windows drive letter like "C:" by requiring at least 2 chars before ":"
  const colonRangeMatch = /^(.{2,}?):(\d+)-(\d+)$/.exec(input);
  if (colonRangeMatch) {
    const start = Number.parseInt(colonRangeMatch[2], 10);
    const end = Number.parseInt(colonRangeMatch[3], 10);
    if (start > 0 && end >= start) {
      return { pathPart: colonRangeMatch[1], line: start, endLine: end };
    }
  }

  const colonLineColMatch = /^(.{2,}?):(\d+)(?::(\d+))?$/.exec(input);
  if (colonLineColMatch) {
    const start = Number.parseInt(colonLineColMatch[2], 10);
    if (start > 0) {
      return { pathPart: colonLineColMatch[1], line: start, endLine: null };
    }
  }

  return { pathPart: input, line: null, endLine: null };
}

function decodeFileUri(uri: string): string {
  let rest = uri.replace(/^file:\/\//i, '');
  if (/^localhost\//i.test(rest)) {
    rest = rest.slice('localhost'.length);
  }
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // Keep undecoded if malformed escape sequences exist
  }
  // Convert /C:/foo/bar -> C:/foo/bar
  if (/^\/[A-Za-z]:[\\/]/.test(rest)) {
    rest = rest.slice(1);
  }
  return rest;
}

/**
 * Recognizes Windows absolute paths, file:/// URIs, and plausible relative code/doc paths
 * (optionally with :line, :line:col, :start-end, or #L10-L25 anchors).
 * Rejects web URLs, emails, version numbers, MIME types, and plain identifiers.
 */
export function parseFileRefCandidate(raw: string): DetectedFileRef | null {
  if (!raw || typeof raw !== 'string') return null;
  const candidate = stripEnclosingWrappers(raw);
  if (!candidate || candidate.length < 2 || candidate.length > 512) return null;
  if (/[\r\n\t]/.test(candidate)) return null;

  // Reject web/non-file protocols
  if (/^(?:https?|mailto|wss?|ftp|data|javascript|blob|tel|chrome|edge):/i.test(candidate)) {
    return null;
  }

  // Case 1: file:/// URI
  if (/^file:\/\//i.test(candidate)) {
    const { pathPart, line, endLine } = splitLineAnchor(candidate);
    const decoded = decodeFileUri(pathPart);
    if (!decoded || decoded.length < 2) return null;
    return { raw: candidate, cleanPath: decoded, line, endLine };
  }

  // Extract trailing line anchor before validating path
  const { pathPart, line, endLine } = splitLineAnchor(candidate);
  if (!pathPart || pathPart.length < 2) return null;

  // Reject emails (e.g. dev@example.com)
  if (/^[^\\/\s]+@[^\\/\s]+\.[^\\/\s]+$/.test(pathPart)) {
    return null;
  }

  // Reject version numbers (e.g. v1.6.4, 0.1.0, 2.0.0-beta.1)
  if (/^v?\d+(?:\.\d+)+(?:-[A-Za-z0-9.-]+)?$/i.test(pathPart)) {
    return null;
  }

  // Reject IPv4 / localhost hostnames
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(pathPart) || /^localhost$/i.test(pathPart)) {
    return null;
  }

  // Case 2: Windows drive absolute path (D:\... or C:/...) or UNC path (\\server\share\...)
  if (/^[A-Za-z]:[\\/][^<>|"?*]+$/.test(pathPart)) {
    // Reject bare drive root like "C:\"
    if (pathPart.length <= 3) return null;
    return { raw: candidate, cleanPath: pathPart, line, endLine };
  }
  if (/^\\\\[^\\/\s]+\\[^\\/\s]+/.test(pathPart)) {
    return { raw: candidate, cleanPath: pathPart, line, endLine };
  }

  // Reject anything with invalid Windows filename chars (colons outside drive letter, etc.)
  if (/[<>|"?*:]/.test(pathPart)) {
    return null;
  }

  // Reject leading single slash commands like /help, /swarm, /model
  if (pathPart.startsWith('/') && !pathPart.slice(1).includes('/')) {
    return null;
  }

  const hasSeparator = pathPart.includes('/') || pathPart.includes('\\');

  // Case 3: Relative path with separator (src/main/index.ts, ./package.json, ..\README.md)
  if (hasSeparator) {
    // Reject whitespace inside relative path unless it starts with ./ or ../ and has a known extension
    const ext = getFileExtension(pathPart);
    if (/\s/.test(pathPart)) {
      if (!ext || !KNOWN_FILE_EXTENSIONS.has(ext)) return null;
    }

    // Reject pure numeric ratios (1/2, 2026/12/25)
    if (/^\d+(?:\/\d+)+$/.test(pathPart)) {
      return null;
    }

    const segments = pathPart.split(/[\\/]/).filter(Boolean);
    if (segments.length < 2) {
      // e.g. trailing slash like "dist/" -> only accept if starts with ./ or known root
      const single = segments[0]?.toLowerCase() ?? '';
      if (!single || !COMMON_PROJECT_ROOTS.has(single)) return null;
      return { raw: candidate, cleanPath: pathPart, line, endLine };
    }

    // Reject MIME types like application/json, image/png, text/plain
    if (segments.length === 2 && MIME_PREFIXES.has(segments[0].toLowerCase()) && !ext) {
      return null;
    }

    // Reject common English slash pairs without extension when only 2 short segments (e.g. read/write, true/false)
    const startsRelativeDot = /^\.{1,2}[\\/]/.test(pathPart);
    const baseLower = getPathBasename(pathPart).toLowerCase();
    const firstLower = segments[0].toLowerCase();

    if (
      startsRelativeDot ||
      (ext && KNOWN_FILE_EXTENSIONS.has(ext)) ||
      KNOWN_EXTENSIONLESS_FILES.has(baseLower) ||
      COMMON_PROJECT_ROOTS.has(firstLower) ||
      segments.length >= 3
    ) {
      // Ensure characters look like a real path
      if (/^[A-Za-z0-9._@\-+~\\/\u4e00-\u9fff ]+$/.test(pathPart)) {
        return { raw: candidate, cleanPath: pathPart, line, endLine };
      }
    }
    return null;
  }

  // Case 4: Single filename without separator (README.md, package.json, Dockerfile)
  if (/\s/.test(pathPart)) return null;
  const lower = pathPart.toLowerCase();
  if (FALSE_POSITIVE_SINGLE_TOKENS.has(lower)) return null;

  if (KNOWN_EXTENSIONLESS_FILES.has(lower) || /^\.env(?:\.[a-z0-9_-]+)?$/.test(lower)) {
    return { raw: candidate, cleanPath: pathPart, line, endLine };
  }

  const ext = getFileExtension(pathPart);
  if (!ext || !KNOWN_FILE_EXTENSIONS.has(ext)) {
    return null;
  }

  // Avoid matching plain JS/TS property chains with 3+ dots unless valid config name like tsconfig.web.json or foo.test.ts
  if (!/^[A-Za-z0-9._\-@\u4e00-\u9fff]+$/.test(pathPart)) {
    return null;
  }

  return { raw: candidate, cleanPath: pathPart, line, endLine };
}

function refDedupKey(ref: DetectedFileRef): string {
  return `${ref.cleanPath.replace(/\\/g, '/').toLowerCase()}|${ref.line ?? ''}|${ref.endLine ?? ''}`;
}

export function extractFileRefsFromText(text: string): DetectedFileRef[] {
  if (!text || typeof text !== 'string') return [];

  const results: DetectedFileRef[] = [];
  const seen = new Set<string>();

  const tryAdd = (rawCandidate: string) => {
    const parsed = parseFileRefCandidate(rawCandidate);
    if (!parsed) return;
    const key = refDedupKey(parsed);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(parsed);
  };

  // 1. file:/// URIs
  const fileUriRe = /file:\/\/\/[^\s)\]`"'<>]+/gi;
  let m: RegExpExecArray | null;
  while ((m = fileUriRe.exec(text)) !== null) {
    tryAdd(m[0]);
  }

  // 2. Markdown links [label](target)
  const mdLinkRe = /\[[^\]]+\]\(([^)\s]+)\)/g;
  while ((m = mdLinkRe.exec(text)) !== null) {
    tryAdd(m[1]);
  }

  // 3. Inline code spans `...`
  const inlineCodeRe = /`([^`\r\n]{2,260})`/g;
  while ((m = inlineCodeRe.exec(text)) !== null) {
    tryAdd(m[1]);
  }

  // 4. Quoted Windows paths (supports spaces inside quotes)
  const quotedWinRe = /["']([A-Za-z]:[\\/][^"'\r\n<>|?*]{2,260})["']/g;
  while ((m = quotedWinRe.exec(text)) !== null) {
    tryAdd(m[1]);
  }

  // 5. Bare Windows absolute paths
  const bareWinRe = /(?:^|[\s(\['"（【`])([A-Za-z]:[\\/][^\s"'<>|?*`)\]}，。；、]+)/g;
  while ((m = bareWinRe.exec(text)) !== null) {
    tryAdd(m[1]);
  }

  // 6. Relative paths with separator and extension (e.g. src/main/index.ts:42)
  const relPathRe =
    /(?:^|[\s(\['"（【`])((?:\.{1,2}[\\/])?[A-Za-z0-9_.\-@]+[\\/][A-Za-z0-9_.\-\\/@+]+\.[A-Za-z0-9]{1,10}(?:(?:#L\d+(?:-L?\d+)?)|(?::\d+(?::\d+)?(?:-\d+)?))?)/g;
  while ((m = relPathRe.exec(text)) !== null) {
    tryAdd(m[1]);
  }

  return results;
}

const PATH_JSON_KEYS = new Set([
  'path',
  'paths',
  'file',
  'files',
  'file_path',
  'filepath',
  'file_paths',
  'target_file',
  'target_path',
  'targetfile',
  'targetpath',
  'source_path',
  'dest_path',
  'filename',
  'directory',
  'dir',
  'cwd',
  'workdir',
  'workspace'
]);

function collectStringsFromJson(value: unknown, bucket: string[], depth = 0): void {
  if (depth > 5 || bucket.length > 60 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    bucket.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringsFromJson(item, bucket, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PATH_JSON_KEYS.has(k.toLowerCase())) {
        collectStringsFromJson(v, bucket, depth + 1);
      } else if (typeof v === 'object' && v !== null) {
        collectStringsFromJson(v, bucket, depth + 1);
      }
    }
  }
}

export function extractFileRefsFromToolEvents(tools: ToolEvent[]): DetectedFileRef[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];

  const results: DetectedFileRef[] = [];
  const seen = new Set<string>();

  const addRef = (ref: DetectedFileRef) => {
    if (results.length >= 24) return;
    const key = refDedupKey(ref);
    if (seen.has(key)) return;
    seen.add(key);
    results.push(ref);
  };

  for (const tool of tools) {
    if (results.length >= 24) break;
    const rawPieces: string[] = [];

    if (tool.input) {
      const trimmed = tool.input.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          collectStringsFromJson(parsed, rawPieces);
        } catch {
          rawPieces.push(trimmed);
        }
      } else {
        rawPieces.push(trimmed);
      }
    }

    if (tool.summary) {
      rawPieces.push(tool.summary);
    }

    if (tool.output && tool.output.length <= 4000) {
      rawPieces.push(tool.output);
    }

    for (const piece of rawPieces) {
      const direct = parseFileRefCandidate(piece);
      if (direct) {
        addRef(direct);
        continue;
      }
      for (const extracted of extractFileRefsFromText(piece)) {
        addRef(extracted);
      }
    }
  }

  return results;
}
