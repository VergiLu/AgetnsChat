import type {
  AdapterRunOptions,
  AdapterRunResult,
  AdapterStreamEvent,
  CliAdapter,
  CliProviderId,
  ResolvedRuntimeInfo,
  SandboxMode,
  ToolEvent
} from '../../../shared/types';

export type {
  AdapterRunOptions,
  AdapterRunResult,
  AdapterStreamEvent,
  CliAdapter,
  CliProviderId,
  ResolvedRuntimeInfo,
  SandboxMode,
  ToolEvent
};

export class AdapterError extends Error {
  readonly providerId: CliProviderId;
  readonly exitCode: number | null;
  readonly rawStderr: string;
  readonly partialText: string;

  constructor(
    providerId: CliProviderId,
    message: string,
    options: {
      exitCode?: number | null;
      rawStderr?: string;
      partialText?: string;
    } = {}
  ) {
    super(message);
    this.name = 'AdapterError';
    this.providerId = providerId;
    this.exitCode = options.exitCode ?? null;
    this.rawStderr = options.rawStderr ?? '';
    this.partialText = options.partialText ?? '';
  }
}

export function upsertToolEvent(
  list: ToolEvent[],
  incoming: ToolEvent
): { list: ToolEvent[]; event: ToolEvent } {
  const idx = list.findIndex((item) => item.id === incoming.id);
  if (idx === -1) {
    list.push(incoming);
    return { list, event: incoming };
  }

  const prev = list[idx];
  const merged: ToolEvent = {
    ...prev,
    ...incoming,
    startedAt: prev.startedAt || incoming.startedAt,
    summary: incoming.summary ?? prev.summary,
    input: incoming.input ?? prev.input,
    output: incoming.output ?? prev.output
  };
  list[idx] = merged;
  return { list, event: merged };
}

export function extractTextFromContentField(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const obj = part as Record<string, unknown>;
          if (typeof obj.text === 'string') return obj.text;
          if (typeof obj.content === 'string') return obj.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('');
  }
  return '';
}

export function safeJsonParse(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}
