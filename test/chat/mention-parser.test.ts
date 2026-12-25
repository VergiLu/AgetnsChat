import { describe, expect, it } from 'vitest';
import {
  hasMentions,
  parseMentions,
  resolveMentionTargets,
  stripCode,
  type MentionCandidate
} from '../../src/main/chat/mention-parser';

const CANDIDATES: MentionCandidate[] = [
  { id: 'agent-agy', name: 'AGY', providerId: 'agy' },
  { id: 'agent-codex', name: 'Codex', providerId: 'codex' },
  { id: 'agent-dsh', name: 'DSH', providerId: 'dsh' },
  { id: 'agent-sec', name: 'Codex · 安全审查员', providerId: 'codex' },
  { id: 'agent-arch', name: '架构师 小明', providerId: 'agy' }
];

describe('mention-parser', () => {
  it('parses @所有人, @all, case-insensitively and with full-width ＠', () => {
    expect(parseMentions('@所有人 大家看看这个方案', CANDIDATES).all).toBe(true);
    expect(parseMentions('请 @ALL 评审下 PR', CANDIDATES).all).toBe(true);
    expect(parseMentions('＠全体成员 集合', CANDIDATES).all).toBe(true);

    const parsed = parseMentions('@all 一起讨论', CANDIDATES);
    expect(hasMentions(parsed)).toBe(true);
    expect(resolveMentionTargets(parsed, CANDIDATES)).toEqual(CANDIDATES.map((c) => c.id));
  });

  it('matches names with spaces, Chinese characters, and punctuation using longest-match-first', () => {
    const p1 = parseMentions('请@Codex · 安全审查员 帮忙做安全审计，顺便@架构师 小明看看结构', CANDIDATES);
    expect(p1.all).toBe(false);
    expect(p1.agentIds).toEqual(['agent-sec', 'agent-arch']);

    // Plain @Codex still matches the builtin Codex agent, not the longer clone
    const p2 = parseMentions('@codex，你先说，然后@AGY补充！', CANDIDATES);
    expect(p2.agentIds).toEqual(['agent-codex', 'agent-agy']);
  });

  it('falls back to providerId when no agent has that exact name', () => {
    const customOnly: MentionCandidate[] = [
      { id: 'a1', name: '代码侦探', providerId: 'codex' },
      { id: 'a2', name: '逻辑裁判', providerId: 'dsh' }
    ];
    const parsed = parseMentions('@CODEX 和 @dsh 来看一下', customOnly);
    expect(parsed.agentIds).toEqual(['a1', 'a2']);
  });

  it('enforces word boundaries for ASCII names while allowing Chinese immediately after', () => {
    const p1 = parseMentions('@allow @AGY2 @CodexPro 不是有效点名', CANDIDATES);
    expect(p1.all).toBe(false);
    expect(p1.agentIds).toEqual([]);
    expect(p1.unknown).toEqual(['allow', 'AGY2', 'CodexPro']);

    const p2 = parseMentions('请@Codex看看这段代码，@DSH复核', CANDIDATES);
    expect(p2.agentIds).toEqual(['agent-codex', 'agent-dsh']);
  });

  it('ignores email addresses and identifiers preceding @', () => {
    const parsed = parseMentions('联系 admin@codex.com 或 test.user@all.org 获取日志', CANDIDATES);
    expect(parsed.all).toBe(false);
    expect(parsed.agentIds).toEqual([]);
    expect(parsed.unknown).toEqual([]);
  });

  it('ignores mentions inside fenced code blocks and inline code spans', () => {
    const text = [
      '请先看下面这段示例代码：',
      '```ts',
      '// @Codex @所有人 不应该触发',
      'const msg = "@AGY hello";',
      '```',
      '~~~markdown',
      '@DSH 也在波浪线代码块里',
      '~~~',
      '另外文档里写的 `@Codex` 和 ```@AGY``` 也不该触发。',
      '真正需要回复的是 @DSH 。'
    ].join('\n');

    const parsed = parseMentions(text, CANDIDATES);
    expect(parsed.all).toBe(false);
    expect(parsed.agentIds).toEqual(['agent-dsh']);
  });

  it('handles unclosed code fences cleanly without leaking mentions inside', () => {
    const text = '开头 @AGY\n```js\n@Codex @所有人\n';
    expect(stripCode(text)).not.toContain('@Codex');
    const parsed = parseMentions(text, CANDIDATES);
    expect(parsed.all).toBe(false);
    expect(parsed.agentIds).toEqual(['agent-agy']);
  });

  it('deduplicates repeated mentions while preserving first-appearance order', () => {
    const parsed = parseMentions('@DSH 先看，@AGY 补充，最后还是 @dsh 拍板', CANDIDATES);
    expect(parsed.agentIds).toEqual(['agent-dsh', 'agent-agy']);
  });
});
