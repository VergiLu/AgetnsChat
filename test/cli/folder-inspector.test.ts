import { describe, expect, it } from 'vitest';
import {
  inspectAgentFolder,
  type DirEntryLike,
  type FolderInspectorDeps
} from '../../src/main/cli/folder-inspector';
import type { RunProcessResult } from '../../src/main/cli/process-runner';

interface VirtualFs {
  dirs: Record<string, DirEntryLike[]>;
  files?: Record<string, string>;
}

function makeVirtualFolderDeps(
  fsTree: VirtualFs,
  execVersionMap: Record<string, Partial<RunProcessResult>> = {}
): { deps: FolderInspectorDeps; spawnedPaths: string[] } {
  const dirMap = new Map<string, DirEntryLike[]>();
  const fileSet = new Set<string>();
  const fileContentMap = new Map<string, string>();

  for (const [dir, entries] of Object.entries(fsTree.dirs)) {
    const cleanDir = dir.replace(/[\\/]+$/, '');
    dirMap.set(cleanDir.toLowerCase(), entries);
    for (const entry of entries) {
      if (entry.isFile) {
        fileSet.add(`${cleanDir}\\${entry.name}`.toLowerCase());
      }
    }
  }
  for (const [filePath, content] of Object.entries(fsTree.files ?? {})) {
    fileSet.add(filePath.toLowerCase());
    fileContentMap.set(filePath.toLowerCase(), content);
  }

  const spawnedPaths: string[] = [];

  const deps: FolderInspectorDeps = {
    platform: 'win32',
    existsSync: (p) => {
      const k = p.replace(/[\\/]+$/, '').toLowerCase();
      return dirMap.has(k) || fileSet.has(k);
    },
    isDir: (p) => dirMap.has(p.replace(/[\\/]+$/, '').toLowerCase()),
    isFile: (p) => fileSet.has(p.toLowerCase()),
    readDir: (p) => dirMap.get(p.replace(/[\\/]+$/, '').toLowerCase()) ?? [],
    readTextFile: (p) => fileContentMap.get(p.toLowerCase()) ?? null,
    resolveRuntime: async (_providerId, executablePath) => ({
      executablePath,
      source: 'configured'
    }),
    execRuntime: async (runtime) => {
      spawnedPaths.push(runtime.executablePath);
      const override = execVersionMap[runtime.executablePath.toLowerCase()] ?? {};
      return {
        exitCode: 0,
        signal: null,
        stdout: '1.0.0\n',
        stderr: '',
        latencyMs: 15,
        aborted: false,
        timedOut: false,
        ...override
      };
    }
  };

  return { deps, spawnedPaths };
}

describe('Folder Inspector (manual folder verification)', () => {
  it('returns exists=false with clear Chinese summary for missing directory', async () => {
    const { deps } = makeVirtualFolderDeps({ dirs: {} });
    const res = await inspectAgentFolder('Z:\\DoesNotExist', {}, deps);
    expect(res.exists).toBe(false);
    expect(res.found).toBe(false);
    expect(res.targetMatched).toBe(false);
    expect(res.summary).toContain('不存在');
  });

  it('returns found=false for an empty folder without Agent files', async () => {
    const { deps } = makeVirtualFolderDeps({
      dirs: {
        'D:\\EmptyFolder': [
          { name: 'notes.txt', isDirectory: false, isFile: true },
          { name: 'subdir', isDirectory: true, isFile: false }
        ],
        'D:\\EmptyFolder\\subdir': []
      }
    });

    const res = await inspectAgentFolder('D:\\EmptyFolder', {}, deps);
    expect(res.exists).toBe(true);
    expect(res.found).toBe(false);
    expect(res.matches).toHaveLength(0);
    expect(res.scannedDirsCount).toBe(2);
    expect(res.summary).toContain('未查验到已知 Agent');
  });

  it('verifies DSH installation root via real --version probe and deduplicates dsh.cmd vs DeepSeek Harness.exe', async () => {
    const dshCmd = 'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const { deps, spawnedPaths } = makeVirtualFolderDeps(
      {
        dirs: {
          'D:\\Agents\\DSH': [
            { name: 'DeepSeek Harness.exe', isDirectory: false, isFile: true },
            { name: 'resources', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\DSH\\resources': [
            { name: 'app.asar', isDirectory: false, isFile: true },
            { name: 'runtime', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\DSH\\resources\\runtime': [{ name: 'cli', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli': [{ name: 'bin', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin': [
            { name: 'dsh.cmd', isDirectory: false, isFile: true }
          ]
        }
      },
      {
        [dshCmd.toLowerCase()]: { stdout: '0.2.0-rc.2\n' }
      }
    );

    const res = await inspectAgentFolder('D:\\Agents\\DSH', { targetProviderId: 'dsh' }, deps);
    expect(res.found).toBe(true);
    expect(res.targetMatched).toBe(true);
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0]).toMatchObject({
      providerId: 'dsh',
      executablePath: dshCmd,
      supportLevel: 'supported_cli',
      verified: true,
      version: '0.2.0-rc.2'
    });
    expect(spawnedPaths).toEqual([dshCmd]);
    expect(res.summary).toContain('v0.2.0-rc.2');
  });

  it('inspects parent folder (D:\\Agents) finding DSH CLI + Cursor + Grok Bot without ever spawning GUI apps', async () => {
    const dshCmd = 'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const { deps, spawnedPaths } = makeVirtualFolderDeps(
      {
        dirs: {
          'D:\\Agents': [
            { name: 'DSH', isDirectory: true, isFile: false },
            { name: 'cursor', isDirectory: true, isFile: false },
            { name: 'Grok', isDirectory: true, isFile: false },
            { name: '.git', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\DSH': [
            { name: 'DeepSeek Harness.exe', isDirectory: false, isFile: true },
            { name: 'resources', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\DSH\\resources': [
            { name: 'app.asar', isDirectory: false, isFile: true },
            { name: 'runtime', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\DSH\\resources\\runtime': [{ name: 'cli', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli': [{ name: 'bin', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin': [
            { name: 'dsh.cmd', isDirectory: false, isFile: true }
          ],
          'D:\\Agents\\cursor': [
            { name: 'Cursor.exe', isDirectory: false, isFile: true },
            { name: 'resources', isDirectory: true, isFile: false }
          ],
          'D:\\Agents\\Grok': [{ name: 'Grok Bot', isDirectory: true, isFile: false }],
          'D:\\Agents\\Grok\\Grok Bot': [
            { name: 'Grok Bot.exe', isDirectory: false, isFile: true },
            { name: 'locales', isDirectory: true, isFile: false }
          ]
        },
        files: {
          'D:\\Agents\\cursor\\resources\\app\\package.json': JSON.stringify({ version: '3.29.15' })
        }
      },
      {
        [dshCmd.toLowerCase()]: { stdout: '0.2.0-rc.2\n' }
      }
    );

    const res = await inspectAgentFolder('D:\\Agents', {}, deps);
    expect(res.found).toBe(true);
    expect(res.matches.map((m) => m.name)).toEqual([
      'DSH (DeepSeek Harness)',
      'Cursor',
      'Grok Bot'
    ]);

    const cursor = res.matches.find((m) => m.name === 'Cursor')!;
    expect(cursor.supportLevel).toBe('detected_agent_app');
    expect(cursor.version).toBe('3.29.15');
    expect(cursor.verified).toBe(true);

    // CRITICAL: Only supported CLI (dsh.cmd) was spawned; GUI Cursor.exe / Grok Bot.exe were NEVER launched!
    expect(spawnedPaths).toEqual([dshCmd]);
  });

  it('flags cross-agent mismatch when user selects DSH folder while looking for Codex', async () => {
    const dshCmd = 'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin\\dsh.cmd';
    const { deps } = makeVirtualFolderDeps(
      {
        dirs: {
          'D:\\Agents\\DSH': [{ name: 'resources', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources': [{ name: 'runtime', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime': [{ name: 'cli', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli': [{ name: 'bin', isDirectory: true, isFile: false }],
          'D:\\Agents\\DSH\\resources\\runtime\\cli\\bin': [
            { name: 'dsh.cmd', isDirectory: false, isFile: true }
          ]
        }
      },
      {
        [dshCmd.toLowerCase()]: { stdout: '0.2.0-rc.2\n' }
      }
    );

    const res = await inspectAgentFolder('D:\\Agents\\DSH', { targetProviderId: 'codex' }, deps);
    expect(res.found).toBe(true);
    expect(res.targetMatched).toBe(false);
    expect(res.matches[0].providerId).toBe('dsh');
    expect(res.summary).toContain('未找到 Codex CLI');
    expect(res.summary).toContain('DSH');
  });

  it('marks verified=false when a matching binary fails --version probe', async () => {
    const fakeAgy = 'C:\\Broken\\agy.exe';
    const { deps } = makeVirtualFolderDeps(
      {
        dirs: {
          'C:\\Broken': [{ name: 'agy.exe', isDirectory: false, isFile: true }]
        }
      },
      {
        [fakeAgy.toLowerCase()]: { exitCode: 1, stdout: '', stderr: 'corrupted binary' }
      }
    );

    const res = await inspectAgentFolder('C:\\Broken', { targetProviderId: 'agy' }, deps);
    expect(res.found).toBe(true);
    expect(res.targetMatched).toBe(false);
    expect(res.matches[0].verified).toBe(false);
    expect(res.matches[0].verifyDetail).toContain('corrupted binary');
  });

  it('finds Codex inside node_modules/@openai/codex/bin while skipping generic node_modules', async () => {
    const codexJs = 'C:\\NpmPrefix\\node_modules\\@openai\\codex\\bin\\codex.js';
    const { deps } = makeVirtualFolderDeps(
      {
        dirs: {
          'C:\\NpmPrefix': [{ name: 'node_modules', isDirectory: true, isFile: false }],
          'C:\\NpmPrefix\\node_modules\\@openai\\codex\\bin': [
            { name: 'codex.js', isDirectory: false, isFile: true }
          ]
        }
      },
      {
        [codexJs.toLowerCase()]: { stdout: 'codex-cli 0.174.0\n' }
      }
    );

    const res = await inspectAgentFolder('C:\\NpmPrefix', { targetProviderId: 'codex' }, deps);
    expect(res.targetMatched).toBe(true);
    expect(res.matches[0]).toMatchObject({
      providerId: 'codex',
      executablePath: codexJs,
      verified: true,
      version: '0.174.0'
    });
  });

  it('enforces maxDirs and maxDepth bounds and sets truncated=true on huge trees', async () => {
    const dirs: Record<string, DirEntryLike[]> = {
      'D:\\Huge': Array.from({ length: 12 }, (_, i) => ({
        name: `dir-${i}`,
        isDirectory: true,
        isFile: false
      }))
    };
    for (let i = 0; i < 12; i++) {
      dirs[`D:\\Huge\\dir-${i}`] = [];
    }

    const { deps } = makeVirtualFolderDeps({ dirs });
    const res = await inspectAgentFolder('D:\\Huge', { maxDirs: 5, maxDepth: 2 }, deps);
    expect(res.scannedDirsCount).toBe(5);
    expect(res.truncated).toBe(true);
  });

  it('gracefully falls back to parent directory when a file path is provided', async () => {
    const agyExe = 'C:\\Users\\Admin\\AppData\\Local\\agy\\bin\\agy.exe';
    const { deps } = makeVirtualFolderDeps(
      {
        dirs: {
          'C:\\Users\\Admin\\AppData\\Local\\agy\\bin': [
            { name: 'agy.exe', isDirectory: false, isFile: true }
          ]
        }
      },
      {
        [agyExe.toLowerCase()]: { stdout: '1.6.4\n' }
      }
    );

    const res = await inspectAgentFolder(agyExe, { targetProviderId: 'agy' }, deps);
    expect(res.folderPath).toBe('C:\\Users\\Admin\\AppData\\Local\\agy\\bin');
    expect(res.targetMatched).toBe(true);
    expect(res.matches[0].version).toBe('1.6.4');
  });
});
