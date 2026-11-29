/**
 * Managed-mode client transport.
 *
 * The pdfshush trial: the browser posts the same turn shape it would send
 * directly to a provider (system + messages + tools) to `/api/ai/chat`, and the
 * server streams Server-Sent Events back from the pdfshush-owned key. This is
 * the one path where document text reaches our server; BYOK keeps it in the tab.
 *
 * One SSE consumer serves both uses: the agent loop (streaming `stream`) and the
 * one-shot asks behind smart redaction (`managedAsk` in ./ask.ts).
 */

import type {
  AgentMessage,
  AgentStreamCallbacks,
  AgentStreamHandle,
  AgentStreamRequest,
  AgentTokenUsage,
  AgentToolCall,
  AgentToolDef,
  AgentTransport,
} from '@pdfshush/ai-agent';
import { csrfToken } from '@/lib/api';
import { serverDeployed } from '@/lib/deployment';

const ENDPOINT = '/api/ai/chat';
const STATUS_ENDPOINT = '/api/tools';

/** Cached capability probe: the SPA asks once per session. */
let probe: Promise<boolean> | null = null;

/** Whether this deployment offers the managed trial (server has a key + model). */
export function managedAvailable(): Promise<boolean> {
  // A frontend-only deployment has no gateway to ask. The trial is the one
  // path where document text would reach our server, so its absence is a fact
  // about the deployment, not a transient outage to retry.
  if (!serverDeployed) return Promise.resolve(false);
  probe ??= (async () => {
    try {
      const response = await fetch(STATUS_ENDPOINT, { credentials: 'same-origin' });
      if (!response.ok) {
        // A transient outage must not disable the trial for the whole session;
        // the next mount may retry.
        probe = null;
        return false;
      }
      const data = (await response.json()) as { ai?: { enabled?: boolean } };
      return Boolean(data.ai?.enabled);
    } catch {
      probe = null;
      return false;
    }
  })();
  return probe;
}

/** The double-submit CSRF token, when the SPA has one (the API does not require it, but echoes the convention). */
function csrfHeader(): Record<string, string> {
  const token = csrfToken();
  return token ? { 'x-csrf-token': token } : {};
}

export interface ManagedHandlers {
  onMeta?(meta: { provider?: string; model?: string; remainingTokens?: number | null }): void;
  onDelta?(text: string): void;
  onReasoning?(text: string): void;
  onToolCall?(call: AgentToolCall): void;
  onStopReason?(reason: string): void;
  onUsage?(usage: AgentTokenUsage): void;
}

export type ManagedFeature = 'chat' | 'summarize' | 'edit' | 'redact';

export interface ManagedRequestBody {
  system: string;
  messages: AgentMessage[];
  tools: AgentToolDef[];
  /** Which managed surface is asking; lets the server pick the model chain. */
  feature?: ManagedFeature;
}

function dispatchFrame(frame: string, handlers: ManagedHandlers): void {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return;
  let data: unknown;
  try {
    data = JSON.parse(dataLines.join('\n'));
  } catch {
    return;
  }
  const payload = (data ?? {}) as Record<string, unknown>;
  switch (event) {
    case 'meta':
      handlers.onMeta?.(payload as { provider?: string; model?: string; remainingTokens?: number | null });
      break;
    case 'delta':
      if (typeof payload.text === 'string') handlers.onDelta?.(payload.text);
      break;
    case 'reasoning':
      if (typeof payload.text === 'string') handlers.onReasoning?.(payload.text);
      break;
    case 'tool':
      if (typeof payload.name === 'string') {
        handlers.onToolCall?.({
          id: typeof payload.id === 'string' ? payload.id : `tool-${Math.random().toString(36).slice(2)}`,
          name: payload.name,
          input: (payload.input as Record<string, unknown>) ?? {},
        });
      }
      break;
    case 'stop':
      if (typeof payload.reason === 'string') handlers.onStopReason?.(payload.reason);
      break;
    case 'usage':
      handlers.onUsage?.(payload as AgentTokenUsage);
      break;
    case 'error':
      throw new Error(typeof payload.message === 'string' ? payload.message : 'The AI request failed.');
    default:
      break;
  }
}

/**
 * Post one turn and drive `handlers` from the SSE response. Resolves when the
 * stream ends; rejects when the request fails or the server sends an error
 * event. Aborting `signal` rejects with an `AbortError`, like `fetch`.
 */
export async function streamManaged(
  body: ManagedRequestBody,
  handlers: ManagedHandlers,
  signal?: AbortSignal,
  sessionId: string = crypto.randomUUID(),
): Promise<void> {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // OpenCode Go requires a stable conversation id on every request.
      'x-opencode-session': sessionId,
      ...csrfHeader(),
    },
    credentials: 'same-origin',
    body: JSON.stringify({
      system: body.system,
      messages: body.messages,
      tools: body.tools,
      ...(body.feature ? { feature: body.feature } : {}),
    }),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    let message = `The AI request failed (${response.status}).`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) message = payload.error;
    } catch {
      // Non-JSON body: keep the generic message.
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error('The AI stream could not be opened.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.indexOf('\n\n');
      while (separator >= 0) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        dispatchFrame(frame, handlers);
        separator = buffer.indexOf('\n\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) dispatchFrame(buffer, handlers);
  } catch (error) {
    // An `error` frame (or a handler that throws) leaves the response body
    // locked and the provider request open. Cancel it before rethrowing so the
    // connection is not kept alive for a call nobody will read again.
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/** The agent transport that proxies every turn through the managed endpoint. */
export function createManagedTransport(options: { feature?: ManagedFeature } = {}): AgentTransport {
  // One stable id per chat; every turn in this conversation reuses it so
  // OpenCode can keep routing and prompt caching consistent.
  const sessionId = crypto.randomUUID();
  return {
    stream(request: AgentStreamRequest, cb: AgentStreamCallbacks): AgentStreamHandle {
      const controller = new AbortController();
      let announced = false;
      cb.onPhase?.({ kind: 'requesting' });

      streamManaged(
        {
          system: request.system,
          messages: request.messages,
          tools: request.tools,
          ...(options.feature ? { feature: options.feature } : {}),
        },
        {
          onDelta(text) {
            if (!announced) {
              announced = true;
              cb.onPhase?.({ kind: 'responding' });
            }
            cb.onDelta(text);
          },
          onReasoning: (text) => cb.onReasoning?.(text),
          onToolCall: (call) => cb.onToolCall(call),
          onStopReason: (reason) => cb.onStopReason?.(reason),
          onUsage: (usage) => cb.onUsage?.(usage),
        },
        controller.signal,
        sessionId,
      )
        .then(() => cb.onDone())
        .catch((error: unknown) => {
          // A user cancel is a normal end, not an error bubble.
          if (controller.signal.aborted) {
            cb.onDone();
            return;
          }
          cb.onError(error instanceof Error ? error.message : String(error));
          cb.onDone();
        });

      return {
        cancel() {
          controller.abort();
        },
      };
    },
  };
}
