import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildAgentContext } from '../../src/main/chat/context-builder';
import { buildDshArgs, supportsDshV03Flags } from '../../src/main/cli/adapters/dsh';
import {
  AGENTSCHAT_HEADLESS_PROFILE,
  AGENTSCHAT_WEB_PROFILE,
  decodeDshWorkspaceSlug,
  listHarnessSessions,
  syncHarnessProfiles
} from '../../src/main/cli/harness-service';
import type { AgentRecord, GroupMemberRecord, GroupRecord, MessageRecord } from '../../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('DeepSeek Harness profile sync, 0.3.x flags, sessions & native passthrough', () => {
  it('syncs desktop plugins to agentschat-web (all web bundles) and agentschat-headless (backend-only tools) without modifying desktop', () => {
    const fakeHome = makeTempDir('agentschat-dsh-sync-');
    const dshHome = join(fakeHome, '.dsh');
    const desktopDir = join(dshHome, 'profiles', 'desktop');
    const nm = join(desktopDir, 'node_modules');
    mkdirSync(join(nm, 'dsh-office-tools'), { recursive: true });
    mkdirSync(join(nm, 'dsh-context'), { recursive: true });
    mkdirSync(join(nm, 'dsh-whale-widget'), { recursive: true });
    mkdirSync(join(nm, 'dshmarket'), { recursive: true });

    const originalPkg = JSON.stringify(
      {
        name: 'dsh-profile-desktop',
        private: true,
        dependencies: {
          'dsh-office-tools': '1.0.10',
          'dsh-context': '0.97.0',
          'dsh-whale-widget': '0.4.3',
          dshmarket: '1.88.4'
        },
        dsh: {
          profile: {
            bundles: [
              '@deepseek-ai/dsh-base',
              '@deepseek-ai/dsh-web-app',
              '@deepseek-ai/dsh-desktop-host',
              'dshmarket',
              'dsh-office-tools',
              'dsh-whale-widget',
              'dsh-context'
            ]
          }
        }
      },
      null,
      2
    );
    const originalPatch = [
      '- id: agent-default-model',
      '  name: "@deepseek-ai/dsh-agent-default-model"',
      '  config:',
      '    provider: deepseek-account',
      '    model: deepseek-flash',
      '    reasoningEffort: high',
      '- id: ui-theme',
      '  name: "@deepseek-ai/dsh-client-ui-theme"',
      '  config:',
      '    preference: dark'
    ].join('\n');

    writeFileSync(join(desktopDir, 'package.json'), originalPkg, 'utf8');
    writeFileSync(join(desktopDir, 'cordis.patch.yml'), originalPatch, 'utf8');

    // Pure backend tool bundle
    writeFileSync(
      join(nm, 'dsh-office-tools', 'package.json'),
      JSON.stringify({
        name: 'dsh-office-tools',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
        peerDependencies: { '@deepseek-ai/dsh-tools': '^0.3.0-rc.3' }
      }),
      'utf8'
    );
    // Web client bundle
    writeFileSync(
      join(nm, 'dsh-context', 'package.json'),
      JSON.stringify({
        name: 'dsh-context',
        dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }
      }),
      'utf8'
    );
    // UI widget bundle
    writeFileSync(
      join(nm, 'dsh-whale-widget', 'package.json'),
      JSON.stringify({ name: 'dsh-whale-widget', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
      'utf8'
    );
    // Market bundle
    writeFileSync(
      join(nm, 'dshmarket', 'package.json'),
      JSON.stringify({
        name: 'dshmarket',
        dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } }
      }),
      'utf8'
    );

    const synced = syncHarnessProfiles({ DSH_HOME: dshHome }, fakeHome);

    expect(synced.webProfile).toBe(AGENTSCHAT_WEB_PROFILE);
    expect(synced.headlessProfile).toBe(AGENTSCHAT_HEADLESS_PROFILE);
    expect(synced.webPlugins).toEqual([
      'dshmarket',
      'dsh-office-tools',
      'dsh-whale-widget',
      'dsh-context'
    ]);
    expect(synced.headlessPlugins).toEqual(['dsh-office-tools']);
    expect(synced.desktopModel).toBe('deepseek-flash');
    expect(synced.desktopReasoningEffort).toBe('high');

    // Verify desktop profile itself was never mutated
    expect(readFileSync(join(desktopDir, 'package.json'), 'utf8')).toBe(originalPkg);
    expect(readFileSync(join(desktopDir, 'cordis.patch.yml'), 'utf8')).toBe(originalPatch);

    // Verify web profile strips @deepseek-ai/dsh-desktop-host
    const webPkg = JSON.parse(
      readFileSync(join(dshHome, 'profiles', AGENTSCHAT_WEB_PROFILE, 'package.json'), 'utf8')
    );
    expect(webPkg.dsh.profile.bundles).not.toContain('@deepseek-ai/dsh-desktop-host');
    expect(webPkg.dsh.profile.bundles).toContain('dsh-office-tools');
    expect(webPkg.dsh.profile.bundles).toContain('dsh-context');
    expect(existsSync(join(dshHome, 'profiles', AGENTSCHAT_WEB_PROFILE, 'node_modules'))).toBe(true);
  });

  it('builds 0.3.x permission/approval/add-dir flags while keeping 0.2.x backward compatible', () => {
    expect(supportsDshV03Flags('0.3.0-rc.4')).toBe(true);
    expect(supportsDshV03Flags('0.2.0-rc.2')).toBe(false);
    expect(supportsDshV03Flags(null)).toBe(false);

    expect(
      buildDshArgs({ sessionId: 'session-abc' }, 'C:\\tmp\\p.yml', {
        profile: AGENTSCHAT_HEADLESS_PROFILE,
        sandboxMode: 'workspace-write',
        cliVersion: '0.3.0-rc.4',
        addDirs: ['D:\\Docs', 'D:\\Docs']
      })
    ).toEqual([
      '--profile',
      AGENTSCHAT_HEADLESS_PROFILE,
      '--patch',
      'C:\\tmp\\p.yml',
      '--json',
      '--session-id',
      'session-abc',
      '--permission-mode',
      'workspace-write',
      '--approval-policy',
      'never',
      '--add-dir',
      'D:\\Docs',
      '-'
    ]);

    expect(
      buildDshArgs({ sessionId: 'session-abc' }, null, {
        profile: 'headless',
        sandboxMode: 'workspace-write',
        cliVersion: '0.2.0-rc.2'
      })
    ).toEqual(['--profile', 'headless', '--json', '--session-id', 'session-abc', '-']);
  });

  it('decodes DSH workspace slugs and lists persisted sessions', () => {
    expect(decodeDshWorkspaceSlug('--D-Agents-AgentsChat--')).toBe('D:\\Agents\\AgentsChat');
    expect(decodeDshWorkspaceSlug('--G-~684C~9762--')).toBe('G:\\桌面');

    const fakeHome = makeTempDir('agentschat-dsh-sess-');
    const dshHome = join(fakeHome, '.dsh');
    const sessDir = join(dshHome, 'sessions', '--D-Agents-AgentsChat--', 'session-test-001');
    mkdirSync(sessDir, { recursive: true });
    writeFileSync(
      join(sessDir, 'events.jsonl'),
      `${JSON.stringify({ type: 'session', cwd: 'D:\\Agents\\AgentsChat', title: '审查路由模块' })}\n`,
      'utf8'
    );

    const list = listHarnessSessions(null, { DSH_HOME: dshHome }, fakeHome);
    expect(list).toHaveLength(1);
    expect(list[0].sessionId).toBe('session-test-001');
    expect(list[0].title).toBe('审查路由模块');
    expect(list[0].workspacePath).toBe('D:\\Agents\\AgentsChat');
  });

  it('passes raw exact user input without wrapper headers when nativePassthrough is true in 1-on-1 DM', () => {
    const group: GroupRecord = {
      id: 'dm-agent-dsh',
      name: 'DSH',
      kind: 'direct',
      directAgentId: 'agent-dsh',
      announcement: '',
      workspacePath: 'D:\\Agents\\AgentsChat',
      chatMode: 'mention',
      maxAutoTurns: 4,
      pinned: false,
      muted: false,
      unreadCount: 0,
      createdAt: '2026-12-25T00:00:00.000Z',
      updatedAt: '2026-12-25T00:00:00.000Z'
    };
    const agent: AgentRecord = {
      id: 'agent-dsh',
      providerId: 'dsh',
      name: 'DSH',
      avatarKey: 'dsh',
      color: '#2563EB',
      model: null,
      reasoningEffort: null,
      systemPersona: '你是 DSH',
      isBuiltin: true,
      createdAt: '2026-12-25T00:00:00.000Z'
    };
    const member: GroupMemberRecord = {
      groupId: group.id,
      agentId: agent.id,
      sortOrder: 0,
      allowWrite: false,
      externalSessionId: null,
      lastReadSeq: 0,
      joinedAt: '2026-12-25T00:00:00.000Z'
    };
    const msg: MessageRecord = {
      seq: 1,
      messageId: 'm1',
      groupId: group.id,
      senderType: 'user',
      senderId: 'user',
      replyToMessageId: null,
      mentions: [],
      content: '帮我分析当前目录的 package.json',
      thinkingText: '',
      toolEvents: [],
      status: 'done',
      latencyMs: null,
      exitCode: null,
      rawStderr: null,
      metadata: null,
      createdAt: '2026-12-25T00:01:00.000Z'
    };

    const built = buildAgentContext({
      group,
      agent,
      member,
      roster: [{ agent, online: true }],
      messages: [msg],
      mode: 'mention',
      sandbox: 'read-only',
      nativePassthrough: true
    });

    expect(built.prompt).toBe('帮我分析当前目录的 package.json');
    expect(built.prompt).not.toContain('[1对1私聊任务');
  });
});
