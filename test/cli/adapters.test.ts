import { describe, expect, it } from 'vitest';
import type { AdapterStreamEvent, ResolvedRuntimeInfo } from '../../src/shared/types';
import {
  AgyStreamParser,
  buildAgyInvocation,
  extractAgyStderrError
} from '../../src/main/cli/adapters/agy';
import {
  CodexStreamParser,
  buildCodexArgs
} from '../../src/main/cli/adapters/codex';
import {
  DshStreamParser,
  buildDshArgs,
  formatDshPatchYaml,
  resolveDshPatchConfig
} from '../../src/main/cli/adapters/dsh';
import { LineSplitter, resolveSpawnSpec } from '../../src/main/cli/process-runner';

const DUMMY_RUNTIME: ResolvedRuntimeInfo = {
  executablePath: 'C:\\bin\\tool.exe',
  source: 'path'
};

describe('Process runner helpers', () => {
  it('splits chunked UTF-8 streams across CRLF and LF boundaries without losing trailing line', () => {
    const lines: string[] = [];
    const splitter = new LineSplitter((line) => lines.push(line));
    splitter.push('{"a":1}\r\n{"b":');
    splitter.push('2}\n{"c":3}');
    splitter.flush();

    expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}']);
  });

  it('redacts inline prompt arguments in command summary and wraps .cmd via cmd.exe when no runnerPath', () => {
    const spec = resolveSpawnSpec(
      { executablePath: 'C:\\tools\\wrapper.cmd', source: 'path' },
      ['-p', 'very secret prompt text'],
      {},
      { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      'win32'
    );
    expect(spec.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(spec.args.slice(0, 3)).toEqual(['/d', '/c', 'C:\\tools\\wrapper.cmd']);
    expect(spec.commandSummary).toContain('<prompt:23 chars>');
    expect(spec.commandSummary).not.toContain('very secret prompt text');
  });
});

describe('Codex adapter & NDJSON parser (real codex 0.174.0 fixtures)', () => {
  it('parses real codex exec --json events including thread_id, reasoning, tool call, and agent_message', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new CodexStreamParser((e) => events.push(e));

    const fixture = [
      '{"type":"thread.started","thread_id":"01a2a84b-4c2a-7493-b783-0119ff96bd15"}',
      '{"type":"turn.started"}',
      '{"type":"item.updated","item":{"id":"r_0","type":"reasoning","text":"Checking"}}',
      '{"type":"item.completed","item":{"id":"r_0","type":"reasoning","text":"Checking workspace files"}}',
      '{"type":"item.started","item":{"id":"cmd_0","type":"command_execution","command":"git status","status":"in_progress"}}',
      '{"type":"item.completed","item":{"id":"cmd_0","type":"command_execution","command":"git status","aggregated_output":"clean","exit_code":0,"status":"completed"}}',
      '{"type":"item.updated","item":{"id":"item_0","type":"agent_message","text":"O"}}',
      '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"OK"}}',
      '{"type":"turn.completed","usage":{"input_tokens":22654,"output_tokens":5}}'
    ];

    for (const line of fixture) parser.feedLine(line);

    expect(parser.sessionId).toBe('01a2a84b-4c2a-7493-b783-0119ff96bd15');
    expect(parser.text).toBe('OK');
    expect(parser.thinkingText).toBe('Checking workspace files');
    expect(parser.toolEvents).toHaveLength(1);
    expect(parser.toolEvents[0]).toMatchObject({
      id: 'cmd_0',
      name: 'shell',
      status: 'done',
      output: 'clean'
    });

    const textDeltas = events
      .filter((e): e is Extract<AdapterStreamEvent, { type: 'text_delta' }> => e.type === 'text_delta')
      .map((e) => e.text);
    expect(textDeltas).toEqual(['O', 'K']);
  });

  it('builds safe read-only and resume args for codex', () => {
    const freshArgs = buildCodexArgs(
      {
        prompt: 'hello',
        runtime: DUMMY_RUNTIME,
        workspacePath: 'D:\\Agents\\AgentsChat',
        sandboxMode: 'read-only',
        model: 'gpt-6.3-astra',
        reasoningEffort: 'high'
      },
      () => true
    );
    expect(freshArgs).toEqual([
      'exec',
      '--json',
      '-s',
      'read-only',
      '--skip-git-repo-check',
      '-C',
      'D:\\Agents\\AgentsChat',
      '-m',
      'gpt-6.3-astra',
      '-c',
      'model_reasoning_effort="high"'
    ]);

    const resumeArgs = buildCodexArgs(
      {
        prompt: 'follow up',
        runtime: DUMMY_RUNTIME,
        sandboxMode: 'workspace-write',
        sessionId: '01a2a84b-4c2a-7493-b783-0119ff96bd15'
      },
      () => false
    );
    expect(resumeArgs).toEqual([
      'exec',
      '-s',
      'workspace-write',
      'resume',
      '--json',
      '--skip-git-repo-check',
      '-c',
      'approval_policy="never"',
      '01a2a84b-4c2a-7493-b783-0119ff96bd15',
      '-'
    ]);
  });

  it('falls back to plain text when stdout is non-JSON', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new CodexStreamParser((e) => events.push(e));
    parser.feedLine('Plain line 1');
    parser.feedLine('Plain line 2');
    expect(parser.text).toBe('Plain line 1\nPlain line 2');
    expect(events.filter((e) => e.type === 'text_delta')).toHaveLength(2);
  });
});

describe('AGY adapter & NDJSON parser (real agy 1.6.4 fixtures)', () => {
  it('parses real agy stream-json init, step_update deltas, tool steps, and result without duplicating text', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new AgyStreamParser((e) => events.push(e));

    const fixture = [
      '{"event":"init","conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","init":{"model":"claude-sonnet-5-5-low","cwd":"D:\\\\Agents"}}',
      '{"event":"step_update","step_update":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","step_index":0,"state":"DONE","step_type":"user_input"}}',
      '{"event":"step_update","step_update":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","step_index":1,"state":"ACTIVE","step_type":"view_file","tool_name":"view_file","summary":"Reading store.ts"}}',
      '{"event":"step_update","step_update":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","step_index":1,"state":"DONE","step_type":"view_file","tool_name":"view_file"}}',
      '{"event":"step_update","step_update":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","step_index":2,"state":"ACTIVE","step_type":"agent_response","text_delta":"OK"}}',
      '{"event":"step_update","step_update":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","step_index":2,"state":"DONE","step_type":"agent_response","text_delta":"\\n"}}',
      '{"event":"result","result":{"conversation_id":"c892977e-ad97-4398-b5cd-aae06c2a5a17","status":"SUCCESS","response":"OK\\n","duration_seconds":2.0,"num_turns":1}}'
    ];

    for (const line of fixture) parser.feedLine(line);

    expect(parser.sessionId).toBe('c892977e-ad97-4398-b5cd-aae06c2a5a17');
    expect(parser.text).toBe('OK\n');
    expect(parser.toolEvents).toHaveLength(1);
    expect(parser.toolEvents[0]).toMatchObject({
      id: 'agy-step-1',
      name: 'view_file',
      status: 'done',
      summary: 'Reading store.ts'
    });
  });

  it('handles AGY ERROR results and AGY_ERROR stderr lines cleanly', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new AgyStreamParser((e) => events.push(e));
    parser.feedLine(
      '{"event":"result","result":{"conversation_id":"6b98a32f","status":"ERROR","response":"","error":"5-hour third-party usage limit reached."}}'
    );
    expect(parser.protocolError).toBe('5-hour third-party usage limit reached.');
    expect(events.some((e) => e.type === 'error')).toBe(true);

    const parsedErr = extractAgyStderrError(
      'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): limit reached","status":"RESOURCE_EXHAUSTED"}'
    );
    expect(parsedErr).toBe('RESOURCE_EXHAUSTED (code 429): limit reached');
  });

  it('builds stream-json stdin invocation for agy bypassing Windows CLI arg limits', () => {
    const inv = buildAgyInvocation(
      {
        prompt: '审查 "引号" 与\n多行内容',
        runtime: DUMMY_RUNTIME,
        workspacePath: 'D:\\Agents\\AgentsChat',
        sandboxMode: 'read-only',
        sessionId: 'conv-1',
        model: 'gemini-4-neon-high',
        reasoningEffort: 'high'
      },
      () => true
    );

    expect(inv.args).toEqual([
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--mode',
      'plan',
      '--sandbox',
      '--add-dir',
      'D:\\Agents\\AgentsChat',
      '--conversation',
      'conv-1',
      '--model',
      'gemini-4-neon-high',
      '--effort',
      'high'
    ]);
    expect(JSON.parse(inv.stdinText!)).toEqual({
      event: 'user',
      message: { role: 'user', content: '审查 "引号" 与\n多行内容' }
    });
  });
});

describe('DSH adapter & NDJSON parser (real dsh 0.2.0-rc.2 fixtures)', () => {
  it('parses real dsh headless NDJSON with sessionId, thinking, text, and avoids duplicating final text', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new DshStreamParser((e) => events.push(e));

    const fixture = [
      '{"type":"session","sessionId":"session-ba5b6417-8334-426f-8f8f-826e6b9e5c3f","cwd":"D:\\\\Agents"}',
      '{"type":"status","phase":"turn_start","turn":2}',
      '{"type":"status","phase":"step_start","turn":2,"step":1}',
      '{"type":"thinking","text":"The user says \\"Reply with just OK2\\". Simple."}',
      '{"type":"text","text":"OK2"}',
      '{"type":"status","phase":"step_end","turn":2,"step":1,"usage":{"inputTokens":178,"outputTokens":15}}',
      '{"type":"status","phase":"turn_end","turn":2,"reason":{"kind":"completed"}}',
      '{"type":"final","text":"OK2"}'
    ];

    for (const line of fixture) parser.feedLine(line);

    expect(parser.sessionId).toBe('session-ba5b6417-8334-426f-8f8f-826e6b9e5c3f');
    expect(parser.thinkingText).toBe('The user says "Reply with just OK2". Simple.');
    expect(parser.text).toBe('OK2');
    expect(events.filter((e) => e.type === 'text_delta')).toHaveLength(1);
  });

  it('captures turn_end error reasons such as MISSING_CREDENTIAL', () => {
    const events: AdapterStreamEvent[] = [];
    const parser = new DshStreamParser((e) => events.push(e));

    parser.feedLine(
      '{"type":"status","phase":"turn_end","turn":1,"reason":{"kind":"error","error":{"message":"no API key","code":"MISSING_CREDENTIAL"}}}'
    );
    parser.feedLine('{"type":"final","text":""}');

    expect(parser.protocolError).toBe('MISSING_CREDENTIAL: no API key');
    expect(events.some((e) => e.type === 'error')).toBe(true);
  });

  it('auto-selects deepseek-account patch overlay when account token exists without DEEPSEEK_API_KEY', () => {
    const patch = resolveDshPatchConfig(
      { model: null, reasoningEffort: 'high' },
      {
        hasApiKeyEnv: false,
        hasCredentialsFile: true,
        hasAccountPlatformToken: true,
        hasOfficialApiKeyRecord: false,
        desktopDefaultProvider: 'deepseek-account',
        desktopDefaultModel: 'deepseek-flash'
      }
    );

    expect(patch).toEqual({
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high'
    });
    expect(formatDshPatchYaml(patch!)).toContain('provider: "deepseek-account"');
    expect(buildDshArgs({ sessionId: 'session-123' }, 'C:\\tmp\\patch.yml')).toEqual([
      '--profile',
      'headless',
      '--patch',
      'C:\\tmp\\patch.yml',
      '--json',
      '--session-id',
      'session-123',
      '-'
    ]);
  });
});
