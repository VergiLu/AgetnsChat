#!/usr/bin/env node
/**
 * AgentsChat Bridge CLI (zero external dependencies).
 *
 * Commands:
 *   list
 *   ask <target> "<prompt>" [--workspace <dir>] [--session <key>] [--sandbox <mode>] [--agent <id>] [--file <path>]...
 *   broadcast <t1,t2> "<prompt>" [--workspace <dir>] [--session <key>] [--sandbox <mode>] [--file <path>]...
 *   history [--session <key>] [--limit <n>]
 *   notify "<message>" [--title <text>] [--priority <normal|urgent>]
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function printUsage() {
  console.log(
    [
      'Usage: agentschat-bridge <command> [options]',
      '',
      'Commands:',
      '  list                                  List available bridge CLIs',
      '  ask <target> <prompt|->               Relay a prompt to one CLI (codex | agy | dsh)',
      '  broadcast <t1,t2> <prompt|->          Relay a prompt to multiple CLIs in parallel',
      '  history                               Show recent bridge relay history',
      '  notify <message>                      Send a notification to the user in AgentsChat',
      '',
      'Options:',
      '  -w, --workspace <dir>                 Workspace directory path',
      '  -s, --session <key>                   Session key for multi-turn reuse (default: default)',
      '      --sandbox <read-only|workspace-write>  Sandbox mode (default: read-only)',
      '  -a, --agent <agentId>                 Optional specific target agent id',
      '  -f, --file <path>                     Attach referenced file path (repeatable)',
      '  -l, --limit <n>                       History limit (default: 20)',
      '  -t, --title <text>                    Optional notification title',
      '  -p, --priority <normal|urgent>        Notification priority (default: normal)',
      '      --url <url>                       Bridge URL (fallback: AGENTSCHAT_BRIDGE_URL or runtime)',
      '      --token <token>                   Bridge token (fallback: AGENTSCHAT_BRIDGE_TOKEN or runtime)',
      '  -c, --config <path>                   Explicit path to bridge-runtime.json',
      '      --json                            Output raw JSON',
      '  -h, --help                            Show this help message'
    ].join('\n')
  );
}

function parseArgs(argv) {
  const opts = {
    workspace: undefined,
    session: undefined,
    sandbox: undefined,
    agent: undefined,
    files: [],
    limit: undefined,
    title: undefined,
    priority: undefined,
    url: undefined,
    token: undefined,
    config: undefined,
    json: false,
    help: false,
    positionals: []
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      opts.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    const flag = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx !== -1 ? arg.slice(eqIdx + 1) : undefined;
    const takeValue = () => {
      if (inlineVal !== undefined) return inlineVal;
      if (i + 1 >= argv.length) {
        throw new Error(`Option ${flag} requires a value`);
      }
      return argv[++i];
    };

    switch (flag) {
      case '-w':
      case '--workspace':
        opts.workspace = takeValue();
        break;
      case '-s':
      case '--session':
        opts.session = takeValue();
        break;
      case '--sandbox':
        opts.sandbox = takeValue();
        break;
      case '-a':
      case '--agent':
        opts.agent = takeValue();
        break;
      case '-f':
      case '--file':
        opts.files.push(takeValue());
        break;
      case '-l':
      case '--limit':
        opts.limit = Number(takeValue());
        break;
      case '-t':
      case '--title':
        opts.title = takeValue();
        break;
      case '-p':
      case '--priority':
        opts.priority = takeValue();
        break;
      case '--url':
        opts.url = takeValue();
        break;
      case '--token':
        opts.token = takeValue();
        break;
      case '-c':
      case '--config':
        opts.config = takeValue();
        break;
      default:
        if (arg.startsWith('-') && arg !== '-') {
          throw new Error(`Unknown option: ${arg}`);
        }
        opts.positionals.push(arg);
        break;
    }
  }

  return opts;
}

function getCandidateRuntimePaths(explicitConfig) {
  if (explicitConfig) return [resolve(explicitConfig)];
  const candidates = [];
  const dataDir = (
    process.env.AGENTSCHAT_DATA_DIR?.trim() ||
    process.env.AGENTWECHAT_DATA_DIR?.trim() ||
    ''
  );
  if (dataDir) candidates.push(join(dataDir, 'bridge-runtime.json'));

  const home = homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
    candidates.push(
      join(appData, 'AgentsChat', 'data', 'bridge-runtime.json'),
      join(appData, 'agentschat', 'data', 'bridge-runtime.json')
    );
  } else if (process.platform === 'darwin') {
    const appSupport = join(home, 'Library', 'Application Support');
    candidates.push(
      join(appSupport, 'AgentsChat', 'data', 'bridge-runtime.json'),
      join(appSupport, 'agentschat', 'data', 'bridge-runtime.json')
    );
  } else {
    const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
    candidates.push(
      join(xdgConfig, 'AgentsChat', 'data', 'bridge-runtime.json'),
      join(xdgConfig, 'agentschat', 'data', 'bridge-runtime.json')
    );
  }
  return candidates;
}

function resolveConnection(opts) {
  let url = (opts.url ?? '').trim();
  let token = (opts.token ?? '').trim();

  if (opts.config && (!url || !token)) {
    const cfgPath = resolve(opts.config);
    if (!existsSync(cfgPath)) {
      throw new Error(`Bridge runtime file not found: ${cfgPath}`);
    }
    const parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
    if (!url && parsed?.url) url = String(parsed.url).trim();
    if (!token && parsed?.token) token = String(parsed.token).trim();
  }

  if (!url) url = (process.env.AGENTSCHAT_BRIDGE_URL ?? '').trim();
  if (!token) token = (process.env.AGENTSCHAT_BRIDGE_TOKEN ?? '').trim();

  if (!url || !token) {
    for (const filePath of getCandidateRuntimePaths(undefined)) {
      if (!existsSync(filePath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!url && parsed?.url) url = String(parsed.url).trim();
        if (!token && parsed?.token) token = String(parsed.token).trim();
        if (url && token) break;
      } catch {
        // try next candidate
      }
    }
  }

  if (!url || !token) {
    throw new Error(
      'AgentsChat Bridge url/token not found (set --url/--token, AGENTSCHAT_BRIDGE_URL/TOKEN, or launch AgentsChat)'
    );
  }

  return { url: url.replace(/\/+$/, ''), token };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function requestJson(conn, method, path, body) {
  const res = await fetch(`${conn.url}${path}`, {
    method,
    headers: {
      'X-AgentsChat-Bridge-Token': conn.token,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new Error(data?.error || text || `HTTP ${res.status}`);
  }
  return data;
}

async function resolvePromptText(argsSlice) {
  const forceStdin = argsSlice.length === 1 && argsSlice[0] === '-';
  let prompt = forceStdin ? '' : argsSlice.join(' ').trim();
  if (!prompt && (forceStdin || !process.stdin.isTTY)) {
    prompt = (await readStdin()).trim();
  }
  return prompt;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.positionals.length === 0) {
    printUsage();
    process.exit(0);
  }

  const command = opts.positionals[0].toLowerCase();
  const rest = opts.positionals.slice(1);
  const conn = resolveConnection(opts);

  switch (command) {
    case 'list': {
      const data = await requestJson(conn, 'GET', '/api/bridge/clis');
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      for (const cli of data?.clis ?? []) {
        const flags = [
          cli.ready ? 'ready' : cli.status,
          cli.enabledForBridge ? 'bridge:on' : 'bridge:off',
          cli.allowWrite ? 'write' : 'read-only'
        ].join(', ');
        console.log(`${cli.providerId}\t${cli.displayName}\t[${flags}]${cli.quotaSummary ? `\t${cli.quotaSummary}` : ''}`);
      }
      return;
    }

    case 'ask': {
      const target = (rest[0] ?? '').trim();
      const prompt = await resolvePromptText(rest.slice(1));
      if (!target || !prompt) {
        throw new Error('Usage: agentschat-bridge ask <target> "<prompt>"');
      }
      const data = await requestJson(conn, 'POST', '/api/bridge/ask', {
        targetProvider: target,
        targetAgentId: opts.agent,
        prompt,
        workspacePath: opts.workspace,
        sessionKey: opts.session,
        sandboxMode: opts.sandbox,
        files: opts.files.length > 0 ? opts.files : undefined,
        fromAgent: 'harness'
      });
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        if (!data?.ok) process.exit(1);
        return;
      }
      const relay = data?.relay;
      if (relay?.status === 'done') {
        console.log(relay.responseText || '');
      } else {
        console.error(relay?.error || `Relay failed with status: ${relay?.status}`);
        process.exit(1);
      }
      return;
    }

    case 'broadcast': {
      const rawTargets = (rest[0] ?? '').trim();
      const targets = rawTargets
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const prompt = await resolvePromptText(rest.slice(1));
      if (targets.length === 0 || !prompt) {
        throw new Error('Usage: agentschat-bridge broadcast <t1,t2> "<prompt>"');
      }
      const data = await requestJson(conn, 'POST', '/api/bridge/broadcast', {
        targets,
        prompt,
        workspacePath: opts.workspace,
        sessionKey: opts.session,
        sandboxMode: opts.sandbox,
        files: opts.files.length > 0 ? opts.files : undefined,
        fromAgent: 'harness'
      });
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        if (!data?.ok) process.exit(1);
        return;
      }
      for (const relay of data?.relays ?? []) {
        console.log(`=== ${String(relay.targetProvider).toUpperCase()} (${relay.status}) ===`);
        console.log(relay.status === 'done' ? relay.responseText : `Error: ${relay.error || relay.status}`);
        console.log('');
      }
      if (!data?.ok) process.exit(1);
      return;
    }

    case 'history': {
      const qs = new URLSearchParams();
      if (opts.session) qs.set('sessionKey', opts.session);
      if (opts.limit && Number.isFinite(opts.limit)) qs.set('limit', String(opts.limit));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const data = await requestJson(conn, 'GET', `/api/bridge/history${suffix}`);
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      for (const r of data?.relays ?? []) {
        console.log(`[${r.createdAt}] ${r.fromAgent} -> ${r.targetProvider} (${r.status}, session=${r.sessionKey}): ${r.prompt.slice(0, 80)}`);
      }
      return;
    }

    case 'notify': {
      const message = await resolvePromptText(rest);
      if (!message) {
        throw new Error('Usage: agentschat-bridge notify "<message>" [--title <text>] [--priority normal|urgent]');
      }
      const data = await requestJson(conn, 'POST', '/api/bridge/notify', {
        title: opts.title,
        message,
        priority: opts.priority === 'urgent' ? 'urgent' : 'normal',
        fromAgent: 'harness'
      });
      console.log(JSON.stringify(data ?? { ok: true }));
      return;
    }

    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
