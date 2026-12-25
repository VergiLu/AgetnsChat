#!/usr/bin/env node
/**
 * AgentsChat Bridge MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 *
 * Exposes AgentsChat's local BridgeHttpServer to a Primary DeepSeek Harness so it can
 * synchronously consult Codex / AGY, broadcast across CLIs, inspect relay history, and
 * notify the user.
 *
 * IMPORTANT: Never write non-JSON-RPC data to stdout. Diagnostics go to stderr only.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'agentschat_bridge',
  version: '0.1.0'
};

const TOOLS = [
  {
    name: 'bridge_list_clis',
    description:
      'List local Agent CLIs (Codex, AGY, etc.) currently available via AgentsChat Bridge, including readiness, models, write permissions, and quota summary.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'bridge_ask_cli',
    description:
      'Ask another local CLI (e.g. codex or agy) a question or delegate a code review / analysis via AgentsChat Bridge, awaiting its full reply. Supports multi-turn continuity via sessionKey and attaching file paths.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['codex', 'agy', 'dsh'],
          description: 'Target CLI provider id (typically "codex" or "agy").'
        },
        prompt: {
          type: 'string',
          description: 'Question, code review request, or task to relay to the target CLI.'
        },
        workspace: {
          type: 'string',
          description: 'Optional absolute workspace directory path for context / file inspection.'
        },
        sessionKey: {
          type: 'string',
          description:
            'Optional conversation key (default "default") so follow-up calls reuse the target CLI session.'
        },
        sandboxMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          description:
            'Sandbox permission mode (defaults to "read-only"; "workspace-write" requires user approval / allowlist and valid workspace).'
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of relevant file paths to attach for reference.'
        },
        targetAgentId: {
          type: 'string',
          description: 'Optional specific custom agent persona id backed by the target CLI.'
        }
      },
      required: ['target', 'prompt'],
      additionalProperties: false
    }
  },
  {
    name: 'bridge_broadcast_clis',
    description:
      'Ask multiple local CLIs (e.g. ["codex", "agy"]) the same question in parallel via AgentsChat Bridge and return all replies together.',
    inputSchema: {
      type: 'object',
      properties: {
        targets: {
          type: 'array',
          items: { type: 'string', enum: ['codex', 'agy', 'dsh'] },
          minItems: 1,
          description: 'List of target CLI provider ids to consult in parallel.'
        },
        prompt: {
          type: 'string',
          description: 'Question or review prompt sent to all target CLIs.'
        },
        workspace: {
          type: 'string',
          description: 'Optional absolute workspace directory path.'
        },
        sessionKey: {
          type: 'string',
          description: 'Optional conversation key for native session reuse.'
        },
        sandboxMode: {
          type: 'string',
          enum: ['read-only', 'workspace-write'],
          description: 'Sandbox permission mode (defaults to "read-only").'
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of file paths to reference.'
        }
      },
      required: ['targets', 'prompt'],
      additionalProperties: false
    }
  },
  {
    name: 'bridge_read_history',
    description:
      'Read recent bridge relay history between the primary Harness and downstream CLIs.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionKey: {
          type: 'string',
          description: 'Optional sessionKey filter.'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Maximum number of recent relays to return (default 20).'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'bridge_notify_user',
    description:
      'Send a notification / private message to the user in AgentsChat (e.g. when a long task finishes or needs attention).',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional short notification title.'
        },
        message: {
          type: 'string',
          description: 'Notification message text.'
        },
        priority: {
          type: 'string',
          enum: ['normal', 'urgent'],
          description: 'Notification priority (default "normal").'
        }
      },
      required: ['message'],
      additionalProperties: false
    }
  }
];

function getRuntimeCandidates() {
  const candidates = [];
  const dataDir = (
    process.env.AGENTSCHAT_DATA_DIR?.trim() ||
    process.env.AGENTWECHAT_DATA_DIR?.trim() ||
    ''
  );
  if (dataDir) {
    candidates.push(join(dataDir, 'bridge-runtime.json'));
  }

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

function resolveConnection() {
  const envUrl = process.env.AGENTSCHAT_BRIDGE_URL?.trim();
  const envToken = process.env.AGENTSCHAT_BRIDGE_TOKEN?.trim();
  if (envUrl && envToken) {
    return { url: envUrl.replace(/\/+$/, ''), token: envToken };
  }

  for (const filePath of getRuntimeCandidates()) {
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed.url === 'string' && typeof parsed.token === 'string') {
        return {
          url: parsed.url.trim().replace(/\/+$/, ''),
          token: parsed.token.trim()
        };
      }
    } catch {
      // ignore invalid runtime file and try next candidate
    }
  }

  throw new Error(
    'AgentsChat Bridge is not running (bridge-runtime.json not found and AGENTSCHAT_BRIDGE_URL/TOKEN not set). Launch AgentsChat first.'
  );
}

async function callBridgeApi(method, path, body, timeoutMs = 30_000) {
  const { url, token } = resolveConnection();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        'X-AgentsChat-Bridge-Token': token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errMsg = parsed?.error || text || `HTTP ${res.status}`;
      throw new Error(`Bridge API ${method} ${path} failed (${res.status}): ${errMsg}`);
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function formatRelayResult(relay) {
  if (!relay || typeof relay !== 'object') {
    return { text: JSON.stringify(relay), isError: false };
  }
  const header = `[${String(relay.targetProvider || '').toUpperCase()} | status=${relay.status} | session=${relay.sessionKey}${
    typeof relay.latencyMs === 'number' ? ` | ${relay.latencyMs}ms` : ''
  }]`;
  const filesLine =
    Array.isArray(relay.referencedFiles) && relay.referencedFiles.length > 0
      ? `\n[Referenced Files]: ${relay.referencedFiles.join(', ')}`
      : '';
  if (relay.status === 'done') {
    return {
      text: `${header}${filesLine}\n\n${relay.responseText || '(empty response)'}`,
      isError: false
    };
  }
  const detail = relay.error || relay.responseText || `Relay ended with status: ${relay.status}`;
  return {
    text: `${header}\nError: ${detail}`,
    isError: true
  };
}

async function handleToolCall(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  switch (name) {
    case 'bridge_list_clis': {
      const data = await callBridgeApi('GET', '/api/bridge/clis', undefined, 15_000);
      return {
        content: [{ type: 'text', text: JSON.stringify(data?.clis ?? [], null, 2) }]
      };
    }

    case 'bridge_ask_cli': {
      const target = typeof args.target === 'string' ? args.target.trim() : '';
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (!target || !prompt) {
        return {
          content: [{ type: 'text', text: 'Error: "target" and "prompt" are required.' }],
          isError: true
        };
      }
      const data = await callBridgeApi(
        'POST',
        '/api/bridge/ask',
        {
          targetProvider: target,
          targetAgentId: typeof args.targetAgentId === 'string' ? args.targetAgentId : undefined,
          prompt,
          workspacePath: typeof args.workspace === 'string' ? args.workspace : undefined,
          sessionKey: typeof args.sessionKey === 'string' ? args.sessionKey : undefined,
          sandboxMode: typeof args.sandboxMode === 'string' ? args.sandboxMode : undefined,
          files: Array.isArray(args.files) ? args.files : undefined,
          fromAgent: 'harness'
        },
        310_000
      );
      const formatted = formatRelayResult(data?.relay);
      return {
        content: [{ type: 'text', text: formatted.text }],
        ...(formatted.isError ? { isError: true } : {})
      };
    }

    case 'bridge_broadcast_clis': {
      const targets = Array.isArray(args.targets) ? args.targets : [];
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
      if (targets.length === 0 || !prompt) {
        return {
          content: [{ type: 'text', text: 'Error: "targets" (non-empty) and "prompt" are required.' }],
          isError: true
        };
      }
      const data = await callBridgeApi(
        'POST',
        '/api/bridge/broadcast',
        {
          targets,
          prompt,
          workspacePath: typeof args.workspace === 'string' ? args.workspace : undefined,
          sessionKey: typeof args.sessionKey === 'string' ? args.sessionKey : undefined,
          sandboxMode: typeof args.sandboxMode === 'string' ? args.sandboxMode : undefined,
          files: Array.isArray(args.files) ? args.files : undefined,
          fromAgent: 'harness'
        },
        310_000
      );
      const relays = Array.isArray(data?.relays) ? data.relays : [];
      const blocks = relays.map((r) => formatRelayResult(r).text);
      const allFailed = relays.length > 0 && relays.every((r) => r.status !== 'done');
      return {
        content: [{ type: 'text', text: blocks.join('\n\n---\n\n') || '(no responses)' }],
        ...(allFailed ? { isError: true } : {})
      };
    }

    case 'bridge_read_history': {
      const qs = new URLSearchParams();
      if (typeof args.sessionKey === 'string' && args.sessionKey.trim()) {
        qs.set('sessionKey', args.sessionKey.trim());
      }
      if (typeof args.limit === 'number' && Number.isFinite(args.limit)) {
        qs.set('limit', String(Math.max(1, Math.min(100, Math.floor(args.limit)))));
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const data = await callBridgeApi('GET', `/api/bridge/history${suffix}`, undefined, 15_000);
      return {
        content: [{ type: 'text', text: JSON.stringify(data?.relays ?? [], null, 2) }]
      };
    }

    case 'bridge_notify_user': {
      const message = typeof args.message === 'string' ? args.message.trim() : '';
      if (!message) {
        return {
          content: [{ type: 'text', text: 'Error: "message" is required.' }],
          isError: true
        };
      }
      const data = await callBridgeApi(
        'POST',
        '/api/bridge/notify',
        {
          title: typeof args.title === 'string' ? args.title : undefined,
          message,
          priority: args.priority === 'urgent' ? 'urgent' : 'normal',
          fromAgent: 'harness'
        },
        15_000
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(data ?? { ok: true }) }]
      };
    }

    default:
      return {
        content: [{ type: 'text', text: `Unknown tool: ${name}` }],
        isError: true
      };
  }
}

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function writeResult(id, result) {
  writeMessage({ jsonrpc: '2.0', id, result });
}

function writeError(id, code, message) {
  writeMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') {
    return;
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? msg.id : null;
  const method = typeof msg.method === 'string' ? msg.method : '';

  // Notifications (no id) never receive a JSON-RPC response
  if (!hasId) {
    return;
  }

  try {
    switch (method) {
      case 'initialize':
        writeResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: SERVER_INFO
        });
        return;

      case 'ping':
        writeResult(id, {});
        return;

      case 'tools/list':
        writeResult(id, { tools: TOOLS });
        return;

      case 'tools/call': {
        const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
        const toolName = typeof params.name === 'string' ? params.name : '';
        if (!toolName) {
          writeError(id, -32602, 'Invalid params: tool "name" is required');
          return;
        }
        try {
          const result = await handleToolCall(toolName, params.arguments);
          writeResult(id, result);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          writeResult(id, {
            content: [{ type: 'text', text: `Error: ${errMsg}` }],
            isError: true
          });
        }
        return;
      }

      case 'resources/list':
        writeResult(id, { resources: [] });
        return;

      case 'prompts/list':
        writeResult(id, { prompts: [] });
        return;

      default:
        writeError(id, -32601, `Method not found: ${method}`);
        return;
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    writeError(id, -32603, errMsg);
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      writeError(null, -32700, 'Parse error');
      continue;
    }
    void handleJsonRpc(parsed);
  }
});

process.stdin.on('end', () => {
  const trailing = buffer.trim();
  if (trailing) {
    try {
      const parsed = JSON.parse(trailing);
      void handleJsonRpc(parsed);
    } catch {
      // ignore trailing incomplete input on EOF
    }
  }
});

process.on('uncaughtException', (err) => {
  process.stderr.write(`[agentschat-bridge-mcp] uncaughtException: ${err?.message || err}\n`);
});
process.on('unhandledRejection', (err) => {
  process.stderr.write(`[agentschat-bridge-mcp] unhandledRejection: ${err}\n`);
});
