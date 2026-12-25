#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

function printUsage() {
  console.log(
    [
      'Usage: agentschat-dm [options] <message>',
      '',
      'Options:',
      '  -a, --agent <id|provider|name>   Target agent (fallback: AGENTSCHAT_AGENT_ID)',
      '  -t, --title <text>               Optional DM title',
      '  -p, --priority <normal|urgent>   Priority (default: normal)',
      '      --url <url>                  Bridge URL (fallback: AGENTSCHAT_DM_URL or config)',
      '      --token <token>              Bridge token (fallback: AGENTSCHAT_DM_TOKEN or config)',
      '  -c, --config <path>              Path to dm-bridge.json',
      '  -h, --help                       Show this help message',
      '',
      'Message can be passed as positional arguments or via stdin (use "-" or pipe).'
    ].join('\n')
  );
}

function parseArgs(argv) {
  const opts = {
    agent: undefined,
    title: undefined,
    priority: undefined,
    url: undefined,
    token: undefined,
    config: undefined,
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
      case '-a':
      case '--agent':
        opts.agent = takeValue();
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

function getCandidateConfigPaths(explicitConfig) {
  if (explicitConfig) {
    return [resolve(explicitConfig)];
  }

  const candidates = [];
  const dataDir = (
    process.env.AGENTSCHAT_DATA_DIR?.trim() ||
    process.env.AGENTWECHAT_DATA_DIR?.trim() ||
    ''
  );
  if (dataDir) {
    candidates.push(join(dataDir, 'dm-bridge.json'));
  }

  const home = homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim() || join(home, 'AppData', 'Roaming');
    candidates.push(
      join(appData, 'AgentsChat', 'data', 'dm-bridge.json'),
      join(appData, 'agentschat', 'data', 'dm-bridge.json'),
      join(appData, 'AgentWeChat', 'data', 'dm-bridge.json'),
      join(appData, 'agent-wechat', 'data', 'dm-bridge.json')
    );
  } else if (process.platform === 'darwin') {
    const appSupport = join(home, 'Library', 'Application Support');
    candidates.push(
      join(appSupport, 'AgentsChat', 'data', 'dm-bridge.json'),
      join(appSupport, 'agentschat', 'data', 'dm-bridge.json'),
      join(appSupport, 'AgentWeChat', 'data', 'dm-bridge.json'),
      join(appSupport, 'agent-wechat', 'data', 'dm-bridge.json')
    );
  } else {
    const xdgConfig = process.env.XDG_CONFIG_HOME?.trim() || join(home, '.config');
    candidates.push(
      join(xdgConfig, 'AgentsChat', 'data', 'dm-bridge.json'),
      join(xdgConfig, 'agentschat', 'data', 'dm-bridge.json'),
      join(xdgConfig, 'AgentWeChat', 'data', 'dm-bridge.json'),
      join(xdgConfig, 'agent-wechat', 'data', 'dm-bridge.json')
    );
  }

  return candidates;
}

function readBridgeConfig(explicitConfig) {
  const paths = getCandidateConfigPaths(explicitConfig);
  if (explicitConfig && !existsSync(paths[0])) {
    throw new Error(`Bridge config file not found: ${paths[0]}`);
  }

  for (const filePath of paths) {
    if (!existsSync(filePath)) continue;
    try {
      const raw = readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.url && parsed.token) {
        return { ...parsed, filePath };
      }
    } catch {
      // ignore invalid config and try next candidate
    }
  }
  return null;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const forceStdin = opts.positionals.length === 1 && opts.positionals[0] === '-';
  let content = forceStdin ? '' : opts.positionals.join(' ').trim();
  if (!content && (forceStdin || !process.stdin.isTTY)) {
    content = (await readStdin()).trim();
  }
  if (!content) {
    throw new Error('Message content is required (pass positional text or pipe via stdin)');
  }

  const agentId = (
    opts.agent ??
    process.env.AGENTSCHAT_AGENT_ID ??
    process.env.AGENTWECHAT_AGENT_ID ??
    ''
  ).trim();
  if (!agentId) {
    throw new Error('Target agent is required (--agent <id|provider|name> or AGENTSCHAT_AGENT_ID)');
  }

  let priority = 'normal';
  if (opts.priority !== undefined) {
    const normalized = opts.priority.trim().toLowerCase();
    if (normalized !== 'normal' && normalized !== 'urgent') {
      throw new Error(`Invalid priority "${opts.priority}": expected "normal" or "urgent"`);
    }
    priority = normalized;
  }

  let url = (opts.url ?? '').trim();
  let token = (opts.token ?? '').trim();

  if (opts.config && (!url || !token)) {
    const cfg = readBridgeConfig(opts.config);
    if (!url && cfg?.url) url = String(cfg.url).trim();
    if (!token && cfg?.token) token = String(cfg.token).trim();
  }

  if (!url) url = (process.env.AGENTSCHAT_DM_URL ?? process.env.AGENTWECHAT_DM_URL ?? '').trim();
  if (!token) token = (process.env.AGENTSCHAT_DM_TOKEN ?? process.env.AGENTWECHAT_DM_TOKEN ?? '').trim();

  if (!url || !token) {
    const cfg = readBridgeConfig(undefined);
    if (!url && cfg?.url) url = String(cfg.url).trim();
    if (!token && cfg?.token) token = String(cfg.token).trim();
  }

  if (!url || !token) {
    throw new Error(
      'DM Bridge url/token not found (set --url/--token, AGENTSCHAT_DM_URL/AGENTSCHAT_DM_TOKEN, or ensure AgentsChat is running)'
    );
  }

  const endpoint = `${url.replace(/\/+$/, '')}/api/dm`;
  const payload = {
    agentId,
    content,
    priority,
    ...(opts.title !== undefined && opts.title.trim() ? { title: opts.title.trim() } : {})
  };

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AgentsChat-Token': token
    },
    body: JSON.stringify(payload)
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!res.ok) {
    const errMsg = data?.error || text || `HTTP ${res.status}`;
    throw new Error(`DM push failed (${res.status}): ${errMsg}`);
  }

  console.log(JSON.stringify(data ?? { ok: true }));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
