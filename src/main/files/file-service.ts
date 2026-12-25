import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  opendirSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  FilePreviewResult,
  MessageAttachment,
  ResolvedFileTarget,
  WorkspaceTreeNode
} from '../../shared/types';

export const DEFAULT_PREVIEW_MAX_BYTES = 256 * 1024;
export const MAX_DROPPED_IMAGE_PREVIEW_BYTES = 4 * 1024 * 1024;
export const MAX_PREVIEW_IMAGE_BYTES = 10 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.ico',
  '.avif'
]);

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.csv': 'text/csv',
  '.zip': 'application/zip'
};

const EXT_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/avif': 'avif'
};

const HIDDEN_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  '.vite',
  '__pycache__'
]);

const ALLOWED_DOTFILES = new Set(['.gitignore', '.env.example']);

export interface ParsedRawFilePath {
  pathPart: string;
  line: number | null;
  endLine: number | null;
  isFileUri: boolean;
}

export function isImageExtension(ext: string | null | undefined): boolean {
  if (!ext) return false;
  const lower = ext.toLowerCase();
  return IMAGE_EXTENSIONS.has(lower.startsWith('.') ? lower : `.${lower}`);
}

export function getMimeTypeForExt(ext: string | null | undefined): string | undefined {
  if (!ext) return undefined;
  const lower = ext.toLowerCase();
  const withDot = lower.startsWith('.') ? lower : `.${lower}`;
  return MIME_BY_EXT[withDot];
}

function decodeFileUriToPath(uriWithoutHash: string): string {
  try {
    return fileURLToPath(uriWithoutHash);
  } catch {
    // Graceful manual fallback for malformed Windows file:/// URIs
    let stripped = uriWithoutHash.replace(/^file:\/\//i, '');
    if (/^localhost\//i.test(stripped)) {
      stripped = stripped.slice('localhost'.length);
    }
    try {
      stripped = decodeURIComponent(stripped);
    } catch {
      // Keep undecoded if invalid escape sequences exist
    }
    if (/^\/[A-Za-z]:[\\/]/.test(stripped)) {
      stripped = stripped.slice(1);
    }
    return stripped;
  }
}

function stripWrappingPunctuation(raw: string): string {
  let s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('`') && s.endsWith('`')) ||
    (s.startsWith('<') && s.endsWith('>'))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Parses a raw path string (Windows absolute path, `file:///` URI, or workspace-relative path)
 * and extracts trailing line/range anchors (`:42`, `:42:10`, `:10-25`, `#L42`, `#L10-L25`).
 */
export function parseRawFileTarget(rawText: string): ParsedRawFilePath {
  let text = stripWrappingPunctuation(rawText);
  let line: number | null = null;
  let endLine: number | null = null;
  let isFileUri = false;

  if (!text) {
    return { pathPart: '', line: null, endLine: null, isFileUri: false };
  }

  // 1) Extract `#L10-L25` / `#L42` / `#42-50` hash anchor before URI decoding
  const hashMatch = /#L?(\d+)(?:-L?(\d+))?$/i.exec(text);
  if (hashMatch) {
    line = Number(hashMatch[1]);
    endLine = hashMatch[2] ? Number(hashMatch[2]) : null;
    text = text.slice(0, hashMatch.index);
  }

  // 2) Decode `file:///` URI
  if (/^file:\/\//i.test(text)) {
    isFileUri = true;
    text = decodeFileUriToPath(text);
  }

  // 3) Extract colon line/col/range anchors ONLY after any Windows drive prefix (`C:`)
  if (line === null) {
    const drivePrefixLen = /^[A-Za-z]:/.test(text) ? 2 : 0;
    const prefix = text.slice(0, drivePrefixLen);
    const rest = text.slice(drivePrefixLen);

    // Match `:42:10` (line:column), `:10-25` (line range), or `:42` (line)
    const rangeMatch = /:(\d+)-(\d+)$/.exec(rest);
    if (rangeMatch) {
      line = Number(rangeMatch[1]);
      endLine = Number(rangeMatch[2]);
      text = prefix + rest.slice(0, rangeMatch.index);
    } else {
      const lineColMatch = /:(\d+):(\d+)$/.exec(rest);
      if (lineColMatch) {
        line = Number(lineColMatch[1]);
        endLine = null;
        text = prefix + rest.slice(0, lineColMatch.index);
      } else {
        const singleLineMatch = /:(\d+)$/.exec(rest);
        if (singleLineMatch) {
          line = Number(singleLineMatch[1]);
          endLine = null;
          text = prefix + rest.slice(0, singleLineMatch.index);
        }
      }
    }
  }

  if (line !== null && (!Number.isFinite(line) || line <= 0)) {
    line = null;
  }
  if (endLine !== null && (!Number.isFinite(endLine) || endLine <= 0)) {
    endLine = null;
  }

  return {
    pathPart: text.trim(),
    line,
    endLine,
    isFileUri
  };
}

function isWindowsDriveAbsolute(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p);
}

function isUncPath(p: string): boolean {
  return /^\\\\[^\\]+\\[^\\]+/.test(p);
}

function normalizeResolvedPath(p: string): string {
  const norm = normalize(p);
  if (/^[A-Za-z]:\\?$/.test(norm)) {
    return `${norm.slice(0, 2)}\\`;
  }
  return norm.replace(/[\\/]+$/, '');
}

function safeStat(targetPath: string) {
  try {
    return statSync(targetPath);
  } catch {
    return null;
  }
}

/**
 * Resolves raw file references (Windows absolute paths, `file:///` URIs, workspace-relative paths,
 * with optional `:line` / `#L10-L25` anchors) and verifies existence and metadata on disk.
 */
export function resolveFilePaths(
  rawPaths: string[],
  workspacePath?: string | null
): ResolvedFileTarget[] {
  const cleanWorkspace = workspacePath?.trim() ? normalizeResolvedPath(workspacePath.trim()) : null;

  return rawPaths.map((rawText): ResolvedFileTarget => {
    const parsed = parseRawFileTarget(rawText);
    if (!parsed.pathPart) {
      return {
        rawText,
        resolvedPath: null,
        exists: false,
        isDirectory: false,
        size: null,
        ext: null,
        line: parsed.line,
        endLine: parsed.endLine
      };
    }

    const candidates: string[] = [];
    const pathPart = parsed.pathPart;

    if (isWindowsDriveAbsolute(pathPart) || isUncPath(pathPart)) {
      candidates.push(normalizeResolvedPath(pathPart));
    } else if (pathPart.startsWith('/') && !pathPart.startsWith('//')) {
      // On Windows, `/src/main/index.ts` is often a repo-relative reference; try direct then workspace-relative
      candidates.push(normalizeResolvedPath(pathPart));
      if (cleanWorkspace) {
        candidates.push(normalizeResolvedPath(resolve(cleanWorkspace, pathPart.slice(1))));
      }
    } else if (isAbsolute(pathPart)) {
      candidates.push(normalizeResolvedPath(pathPart));
    } else if (cleanWorkspace) {
      candidates.push(normalizeResolvedPath(resolve(cleanWorkspace, pathPart)));
    }

    let chosenPath: string | null = candidates[0] ?? null;
    let stat = null as ReturnType<typeof safeStat>;

    for (const cand of candidates) {
      const st = safeStat(cand);
      if (st) {
        chosenPath = cand;
        stat = st;
        break;
      }
    }

    const exists = Boolean(stat);
    const isDirectory = Boolean(stat?.isDirectory());
    const ext = chosenPath && !isDirectory ? extname(chosenPath).toLowerCase() : isDirectory ? '' : null;

    return {
      rawText,
      resolvedPath: chosenPath,
      exists,
      isDirectory,
      size: stat && !isDirectory ? stat.size : null,
      ext,
      line: parsed.line,
      endLine: parsed.endLine
    };
  });
}

/**
 * Inspects local paths dropped/selected by the user, classifying folders, images (with inline
 * preview Data URL up to 4 MB), and regular files.
 */
export function inspectDroppedPaths(
  paths: string[],
  options: {
    generateImagePreview?: boolean;
    source?: MessageAttachment['source'];
  } = {}
): MessageAttachment[] {
  const generateImagePreview = options.generateImagePreview !== false;
  const source = options.source ?? 'drop';
  const seen = new Set<string>();
  const results: MessageAttachment[] = [];

  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const parsed = parseRawFileTarget(raw);
    if (!parsed.pathPart) continue;

    const normalized = normalizeResolvedPath(parsed.pathPart);
    const dedupeKey = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const stat = safeStat(normalized);
    const name = basename(normalized) || normalized;

    if (!stat) {
      const ext = extname(name).toLowerCase();
      results.push({
        name,
        path: normalized,
        kind: isImageExtension(ext) ? 'image' : 'file',
        ext,
        mimeType: getMimeTypeForExt(ext),
        exists: false,
        source
      });
      continue;
    }

    if (stat.isDirectory()) {
      results.push({
        name,
        path: normalized,
        kind: 'folder',
        ext: '',
        exists: true,
        source
      });
      continue;
    }

    const ext = extname(name).toLowerCase();
    const isImg = isImageExtension(ext);
    const mimeType = getMimeTypeForExt(ext);
    let previewDataUrl: string | undefined;

    if (isImg && generateImagePreview && stat.size <= MAX_DROPPED_IMAGE_PREVIEW_BYTES) {
      try {
        const buf = readFileSync(normalized);
        previewDataUrl = `data:${mimeType ?? 'image/png'};base64,${buf.toString('base64')}`;
      } catch {
        // Ignore preview read errors; attachment remains valid
      }
    }

    results.push({
      name,
      path: normalized,
      kind: isImg ? 'image' : 'file',
      size: stat.size,
      ext,
      mimeType,
      exists: true,
      ...(previewDataUrl ? { previewDataUrl } : {}),
      source
    });
  }

  return results;
}

function formatPasteTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * Decodes a base64 image Data URL from clipboard paste, persists it to
 * `<dataDir>/attachments/paste-YYYYMMDD-HHmmss-xxxx.<ext>`, and returns a MessageAttachment.
 */
export function saveClipboardImage(
  dataDir: string,
  dataUrl: string,
  ext?: string
): MessageAttachment {
  const trimmed = dataUrl.trim();
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(trimmed);

  let mimeType = 'image/png';
  let base64Body: string;

  if (match) {
    mimeType = match[1].trim().toLowerCase();
    base64Body = match[2].replace(/\s+/g, '');
  } else {
    base64Body = trimmed.replace(/\s+/g, '');
    if (ext) {
      mimeType = getMimeTypeForExt(ext) ?? 'image/png';
    }
  }

  if (!base64Body) {
    throw new Error('剪贴板图片内容为空');
  }

  const normalizedExt = (
    ext?.replace(/^\./, '').trim().toLowerCase() ||
    EXT_BY_IMAGE_MIME[mimeType] ||
    'png'
  ).replace(/[^a-z0-9]/g, '') || 'png';

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    throw new Error('剪贴板图片解码失败');
  }

  const attachmentsDir = join(dataDir, 'attachments');
  mkdirSync(attachmentsDir, { recursive: true });

  const suffix = randomBytes(2).toString('hex');
  const fileName = `paste-${formatPasteTimestamp(new Date())}-${suffix}.${normalizedExt}`;
  const filePath = join(attachmentsDir, fileName);
  writeFileSync(filePath, buffer);

  const canonicalMime = getMimeTypeForExt(`.${normalizedExt}`) ?? mimeType;
  const canonicalDataUrl = `data:${canonicalMime};base64,${buffer.toString('base64')}`;

  return {
    name: fileName,
    path: filePath,
    kind: 'image',
    size: buffer.length,
    ext: `.${normalizedExt}`,
    mimeType: canonicalMime,
    exists: true,
    previewDataUrl: canonicalDataUrl,
    source: 'clipboard'
  };
}

function isLikelyBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8192);
  if (checkLen === 0) return false;
  let suspicious = 0;
  for (let i = 0; i < checkLen; i++) {
    const byte = buf[i];
    if (byte === 0) return true;
    // Control bytes other than \t (9), \n (10), \r (13), \f (12), ESC (27)
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13 && byte !== 27) {
      suspicious += 1;
    }
  }
  return suspicious / checkLen > 0.3;
}

/**
 * Reads a safe bounded preview for a local file (text/code up to maxBytes, image Data URL up to 10 MB,
 * binary/directory/missing metadata).
 */
export function readFilePreview(
  targetPath: string,
  options: { maxBytes?: number } = {}
): FilePreviewResult {
  const maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_PREVIEW_MAX_BYTES);
  const parsed = parseRawFileTarget(targetPath);
  const normalized = parsed.pathPart ? normalizeResolvedPath(parsed.pathPart) : '';
  const name = normalized ? basename(normalized) || normalized : '';
  const ext = name ? extname(name).toLowerCase() : '';

  if (!normalized || !existsSync(normalized)) {
    return {
      ok: false,
      path: normalized,
      name,
      kind: 'missing',
      size: 0,
      ext,
      error: '文件不存在或已被移动'
    };
  }

  const stat = safeStat(normalized);
  if (!stat) {
    return {
      ok: false,
      path: normalized,
      name,
      kind: 'missing',
      size: 0,
      ext,
      error: '无法读取文件状态'
    };
  }

  if (stat.isDirectory()) {
    return {
      ok: true,
      path: normalized,
      name,
      kind: 'directory',
      size: 0,
      ext: ''
    };
  }

  if (isImageExtension(ext)) {
    if (stat.size > MAX_PREVIEW_IMAGE_BYTES) {
      return {
        ok: false,
        path: normalized,
        name,
        kind: 'image',
        size: stat.size,
        ext,
        error: '图片超过 10 MB 预览上限，请使用默认程序打开'
      };
    }

    try {
      const buf = readFileSync(normalized);
      const mime = getMimeTypeForExt(ext) ?? 'image/png';
      return {
        ok: true,
        path: normalized,
        name,
        kind: 'image',
        size: stat.size,
        ext,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`
      };
    } catch (err) {
      return {
        ok: false,
        path: normalized,
        name,
        kind: 'image',
        size: stat.size,
        ext,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  // Read only up to `maxBytes` so large binary/log files never exhaust memory
  const bytesToRead = Math.min(stat.size, maxBytes);
  let sliceBuf: Buffer;
  let fd: number | null = null;
  try {
    sliceBuf = Buffer.alloc(bytesToRead);
    if (bytesToRead > 0) {
      fd = openSync(normalized, 'r');
      const actualRead = readSync(fd, sliceBuf, 0, bytesToRead, 0);
      if (actualRead < bytesToRead) {
        sliceBuf = sliceBuf.subarray(0, actualRead);
      }
    }
  } catch (err) {
    return {
      ok: false,
      path: normalized,
      name,
      kind: 'binary',
      size: stat.size,
      ext,
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }

  if (isLikelyBinaryBuffer(sliceBuf)) {
    return {
      ok: true,
      path: normalized,
      name,
      kind: 'binary',
      size: stat.size,
      ext
    };
  }

  const content = sliceBuf.toString('utf8');
  const totalLines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const truncated = stat.size > sliceBuf.length;

  return {
    ok: true,
    path: normalized,
    name,
    kind: 'text',
    size: stat.size,
    ext,
    content,
    totalLines,
    truncated
  };
}

function dirHasVisibleChildren(dirPath: string, showHidden: boolean): boolean {
  let dir = null as ReturnType<typeof opendirSync> | null;
  try {
    dir = opendirSync(dirPath);
    let entry = dir.readSync();
    while (entry !== null) {
      const name = entry.name;
      const lower = name.toLowerCase();
      const hiddenSkip =
        !showHidden &&
        (HIDDEN_SKIP_DIRS.has(lower) ||
          (name.startsWith('.') && !ALLOWED_DOTFILES.has(lower)));
      if (!hiddenSkip) {
        return true;
      }
      entry = dir.readSync();
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      dir?.closeSync();
    } catch {
      // ignore
    }
  }
}

/**
 * Lazy single-level workspace directory listing sorted folders-first then alphabetically.
 */
export function listDirectoryEntries(
  dirPath: string,
  options: { showHidden?: boolean; limit?: number } = {}
): WorkspaceTreeNode[] {
  const showHidden = Boolean(options.showHidden);
  const limit = Math.max(1, options.limit ?? 500);
  const parsed = parseRawFileTarget(dirPath);
  const normalized = parsed.pathPart ? normalizeResolvedPath(parsed.pathPart) : '';
  if (!normalized) return [];

  const rootStat = safeStat(normalized);
  if (!rootStat?.isDirectory()) return [];

  let entries;
  try {
    entries = readdirSync(normalized, { withFileTypes: true });
  } catch {
    return [];
  }

  const nodes: WorkspaceTreeNode[] = [];
  for (const entry of entries) {
    const name = entry.name;
    const lower = name.toLowerCase();

    if (!showHidden) {
      if (HIDDEN_SKIP_DIRS.has(lower)) continue;
      if (name.startsWith('.') && !ALLOWED_DOTFILES.has(lower)) continue;
    }

    const fullPath = join(normalized, name);
    const isDir = entry.isDirectory();

    if (isDir) {
      nodes.push({
        name,
        path: fullPath,
        isDirectory: true,
        ext: '',
        hasChildren: dirHasVisibleChildren(fullPath, showHidden)
      });
    } else {
      const st = safeStat(fullPath);
      nodes.push({
        name,
        path: fullPath,
        isDirectory: false,
        size: st ? st.size : undefined,
        ext: extname(name).toLowerCase(),
        hasChildren: false
      });
    }
  }

  nodes.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });

  return nodes.slice(0, limit);
}

function getDefaultElectronShell(): { showItemInFolder: (p: string) => void } | null {
  try {
    const req = typeof require === 'function' ? require : createRequire(import.meta.url);
    const electron = req('electron') as { shell?: { showItemInFolder?: (p: string) => void } };
    if (electron?.shell && typeof electron.shell.showItemInFolder === 'function') {
      return { showItemInFolder: (p: string) => electron.shell!.showItemInFolder!(p) };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reveals a file or folder in the OS file manager (Windows Explorer `shell.showItemInFolder`),
 * stripping `file:///` and line anchors, and falling back to the parent directory if the target was removed.
 */
export function revealPathInExplorer(
  targetPath: string,
  shellApi?: { showItemInFolder: (p: string) => void }
): { ok: boolean; revealedPath?: string; fallbackParent?: boolean; error?: string } {
  const parsed = parseRawFileTarget(targetPath);
  if (!parsed.pathPart) {
    return { ok: false, error: '路径为空' };
  }

  const normalized = normalizeResolvedPath(parsed.pathPart);
  const api = shellApi ?? getDefaultElectronShell();
  if (!api) {
    return { ok: false, error: '当前运行环境不支持文件管理器定位' };
  }

  if (existsSync(normalized)) {
    try {
      api.showItemInFolder(normalized);
      return { ok: true, revealedPath: normalized, fallbackParent: false };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  const parent = dirname(normalized);
  if (parent && parent !== normalized && existsSync(parent)) {
    try {
      api.showItemInFolder(parent);
      return {
        ok: true,
        revealedPath: parent,
        fallbackParent: true,
        error: '原文件已移动或删除，已为您定位到所在上级目录'
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }

  return {
    ok: false,
    error: `路径不存在且上级目录不可访问: ${normalized}`
  };
}
