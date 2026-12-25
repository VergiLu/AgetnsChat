import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  inspectDroppedPaths,
  listDirectoryEntries,
  parseRawFileTarget,
  readFilePreview,
  resolveFilePaths,
  revealPathInExplorer,
  saveClipboardImage
} from '../../src/main/files';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe('File Service (WeChat file access, tracing, preview & workspace tree)', () => {
  it('parses Windows absolute paths, file:/// URIs (with %20), and line/range anchors cleanly', () => {
    expect(parseRawFileTarget('src/main/index.ts:42')).toEqual({
      pathPart: 'src/main/index.ts',
      line: 42,
      endLine: null,
      isFileUri: false
    });

    expect(parseRawFileTarget('D:\\Agents\\AgentsChat\\src\\main\\index.ts:12:5')).toEqual({
      pathPart: 'D:\\Agents\\AgentsChat\\src\\main\\index.ts',
      line: 12,
      endLine: null,
      isFileUri: false
    });

    expect(parseRawFileTarget('README.md#L10-L25')).toEqual({
      pathPart: 'README.md',
      line: 10,
      endLine: 25,
      isFileUri: false
    });

    const uriParsed = parseRawFileTarget('file:///D:/Agents/My%20Docs/notes.md#L7-L15');
    expect(uriParsed.isFileUri).toBe(true);
    expect(uriParsed.line).toBe(7);
    expect(uriParsed.endLine).toBe(15);
    expect(uriParsed.pathPart).toContain('My Docs');
    expect(uriParsed.pathPart.endsWith('notes.md')).toBe(true);
  });

  it('resolves absolute, file:///, and workspace-relative paths and verifies disk existence', () => {
    const ws = makeTempDir('agentschat-files-ws-');
    mkdirSync(join(ws, 'src', 'main'), { recursive: true });
    const tsFile = join(ws, 'src', 'main', 'index.ts');
    const spacedFile = join(ws, 'My Spec.md');
    writeFileSync(tsFile, 'export const ok = true;\n', 'utf8');
    writeFileSync(spacedFile, '# Spec\n', 'utf8');

    const spacedUri = `file:///${spacedFile.replace(/\\/g, '/').replace(/ /g, '%20')}#L1-L3`;

    const resolved = resolveFilePaths(
      [
        'src/main/index.ts:42',
        './src/main/index.ts#L10-L20',
        tsFile,
        spacedUri,
        'src/main',
        'does-not-exist.ts:5'
      ],
      ws
    );

    expect(resolved[0]).toMatchObject({
      resolvedPath: tsFile,
      exists: true,
      isDirectory: false,
      ext: '.ts',
      line: 42,
      endLine: null
    });
    expect(resolved[1]).toMatchObject({
      resolvedPath: tsFile,
      exists: true,
      line: 10,
      endLine: 20
    });
    expect(resolved[2]).toMatchObject({
      resolvedPath: tsFile,
      exists: true,
      size: 24
    });
    expect(resolved[3]).toMatchObject({
      resolvedPath: spacedFile,
      exists: true,
      ext: '.md',
      line: 1,
      endLine: 3
    });
    expect(resolved[4]).toMatchObject({
      resolvedPath: join(ws, 'src', 'main'),
      exists: true,
      isDirectory: true,
      ext: ''
    });
    expect(resolved[5]).toMatchObject({
      exists: false,
      line: 5
    });
  });

  it('inspects dropped folders, small images (with previewDataUrl), regular files, and missing paths', () => {
    const ws = makeTempDir('agentschat-files-drop-');
    const subDir = join(ws, 'docs');
    mkdirSync(subDir, { recursive: true });
    const imgPath = join(ws, 'shot.png');
    const txtPath = join(ws, 'readme.md');
    const missingPath = join(ws, 'gone.txt');
    writeFileSync(imgPath, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));
    writeFileSync(txtPath, '# hello', 'utf8');

    const atts = inspectDroppedPaths([subDir, imgPath, txtPath, missingPath, imgPath]);
    expect(atts).toHaveLength(4); // deduplicated

    expect(atts[0]).toMatchObject({
      name: 'docs',
      path: subDir,
      kind: 'folder',
      exists: true,
      source: 'drop'
    });
    expect(atts[1]).toMatchObject({
      name: 'shot.png',
      path: imgPath,
      kind: 'image',
      ext: '.png',
      mimeType: 'image/png',
      exists: true
    });
    expect(atts[1].previewDataUrl?.startsWith('data:image/png;base64,')).toBe(true);
    expect(atts[2]).toMatchObject({
      name: 'readme.md',
      kind: 'file',
      ext: '.md',
      size: 7,
      exists: true
    });
    expect(atts[3]).toMatchObject({
      name: 'gone.txt',
      kind: 'file',
      exists: false
    });
  });

  it('saves clipboard image Data URL into dataDir/attachments and returns full MessageAttachment', () => {
    const dataDir = makeTempDir('agentschat-clip-');
    const dataUrl = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

    const att = saveClipboardImage(dataDir, dataUrl);
    expect(att.kind).toBe('image');
    expect(att.source).toBe('clipboard');
    expect(att.ext).toBe('.png');
    expect(att.mimeType).toBe('image/png');
    expect(att.exists).toBe(true);
    expect(att.name).toMatch(/^paste-\d{8}-\d{6}-[0-9a-f]{4}\.png$/);
    expect(existsSync(att.path)).toBe(true);
    expect(readFileSync(att.path).length).toBe(att.size);
    expect(att.previewDataUrl).toBe(dataUrl);
  });

  it('reads bounded text previews (with truncation), image dataUrls, binary detection, directory, and missing files', () => {
    const ws = makeTempDir('agentschat-preview-');
    const codeFile = join(ws, 'big.ts');
    const imgFile = join(ws, 'pic.png');
    const binFile = join(ws, 'raw.bin');
    const subDir = join(ws, 'folder');
    mkdirSync(subDir);

    writeFileSync(codeFile, Array.from({ length: 200 }, (_, i) => `const line${i} = ${i};`).join('\n'), 'utf8');
    writeFileSync(imgFile, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));
    writeFileSync(binFile, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x00]));

    const fullText = readFilePreview(codeFile);
    expect(fullText.ok).toBe(true);
    expect(fullText.kind).toBe('text');
    expect(fullText.totalLines).toBe(200);
    expect(fullText.truncated).toBe(false);

    const truncText = readFilePreview(`${codeFile}:15`, { maxBytes: 1024 });
    expect(truncText.ok).toBe(true);
    expect(truncText.kind).toBe('text');
    expect(truncText.truncated).toBe(true);

    const imgPrev = readFilePreview(imgFile);
    expect(imgPrev.ok).toBe(true);
    expect(imgPrev.kind).toBe('image');
    expect(imgPrev.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const binPrev = readFilePreview(binFile);
    expect(binPrev.ok).toBe(true);
    expect(binPrev.kind).toBe('binary');
    expect(binPrev.content).toBeUndefined();

    const dirPrev = readFilePreview(subDir);
    expect(dirPrev.ok).toBe(true);
    expect(dirPrev.kind).toBe('directory');

    const missPrev = readFilePreview(join(ws, 'missing.ts'));
    expect(missPrev.ok).toBe(false);
    expect(missPrev.kind).toBe('missing');
  });

  it('lists single-level directory entries folders-first and filters noisy/hidden folders unless showHidden=true', () => {
    const ws = makeTempDir('agentschat-tree-');
    mkdirSync(join(ws, '.git'));
    mkdirSync(join(ws, 'node_modules'));
    mkdirSync(join(ws, 'dist'));
    mkdirSync(join(ws, 'out'));
    mkdirSync(join(ws, '.vite'));
    mkdirSync(join(ws, '__pycache__'));
    mkdirSync(join(ws, 'src'));
    writeFileSync(join(ws, 'src', 'a.ts'), 'export {};', 'utf8');
    mkdirSync(join(ws, 'assets'));
    writeFileSync(join(ws, '.gitignore'), 'dist/\n', 'utf8');
    writeFileSync(join(ws, '.env.example'), 'KEY=\n', 'utf8');
    writeFileSync(join(ws, '.secret-dotfile'), 'hidden', 'utf8');
    writeFileSync(join(ws, 'README.md'), '# hi', 'utf8');

    const defaultNodes = listDirectoryEntries(ws);
    expect(defaultNodes.map((n) => n.name)).toEqual([
      'assets',
      'src',
      '.env.example',
      '.gitignore',
      'README.md'
    ]);
    expect(defaultNodes[0]).toMatchObject({ name: 'assets', isDirectory: true, hasChildren: false });
    expect(defaultNodes[1]).toMatchObject({ name: 'src', isDirectory: true, hasChildren: true });

    const allNodes = listDirectoryEntries(ws, { showHidden: true });
    const allNames = allNodes.map((n) => n.name);
    expect(allNames).toContain('.git');
    expect(allNames).toContain('node_modules');
    expect(allNames).toContain('.secret-dotfile');
  });

  it('reveals existing file in explorer, falls back to parent if missing, and strips line anchors', () => {
    const ws = makeTempDir('agentschat-reveal-');
    const file = join(ws, 'app.ts');
    writeFileSync(file, 'console.log(1);', 'utf8');

    const revealed: string[] = [];
    const mockShell = {
      showItemInFolder: (p: string) => {
        revealed.push(p);
      }
    };

    const hit = revealPathInExplorer(`${file}:99`, mockShell);
    expect(hit).toEqual({ ok: true, revealedPath: file, fallbackParent: false });

    const fallback = revealPathInExplorer(join(ws, 'deleted-file.ts'), mockShell);
    expect(fallback.ok).toBe(true);
    expect(fallback.fallbackParent).toBe(true);
    expect(fallback.revealedPath).toBe(ws);

    const totallyMissing = revealPathInExplorer('Z:\\NonExistentParent\\Sub\\file.ts', mockShell);
    expect(totallyMissing.ok).toBe(false);
    expect(revealed).toEqual([file, ws]);
  });
});
