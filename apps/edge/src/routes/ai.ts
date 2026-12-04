/**
 * Managed AI: a streaming proxy in front of one deployment-owned key.
 *
 * The contract is fixed by `apps/web/src/lib/ai/managed.ts` and must not drift:
 * the SPA posts `{ system, messages, tools }` and reads Server-Sent Events named
 * `meta`, `delta`, `reasoning`, `tool`, `stop`, `usage`, `error`, `done`.
 *
 * Privacy: this is the one path where document text reaches the server. The
 * product's claim is therefore split — the 54 live tools never upload anything
 * through this path, and the AI panel says so plainly.
 *
 * Metering is per message (see `ai/budget.ts`), charged *before* the provider is
 * called so an aborted stream still costs its message. Charging after would let
 * a client cancel just before the billable part.
 */

import { Hono } from 'hono';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppEnv } from '../app-env.js';
import { redactSecrets, streamForProvider } from '@pdfshush/ai-provider';
import { LIMITS } from '@pdfshush/pdf-core/limits';
import { managedAiConfig, type ManagedAiFeature } from '../ai/config.js';
import { aiGlobalCaps, spendAiMessage, type Plan } from '../ai/budget.js';
import {
  isRetryableProviderError,
  markTargetFailed,
  markTargetHealthy,
  orderTargets,
} from '../ai/retry.js';
import { dodoConfig } from '../billing/dodo.js';
import { D1AuthStore, type Account } from '../db/auth-store.js';
import { sha256Hex } from '../lib/crypto.js';
import {
  BODY_LIMITS,
  SESSION_COOKIE,
  fail,
  requireCsrf,
  sameOriginRequest,
} from '../lib/http.js';
import { clientAddress } from '../lib/rate-limit.js';

export const aiRoutes = new Hono<AppEnv>();

const MAX_SYSTEM_CHARS = 64_000;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 1_000_000;
const MAX_TOOLS = 32;
/**
 * Total prompt ceiling. The per-field limits alone would allow 64k + 200 × 1M of
 * text, which is several hundred thousand tokens and would blow both the free
 * model's context window and the point of metering messages rather than tokens.
 * 120k is the Workers Free budget: JSON parsing and validation must stay under
 * the 10 ms CPU limit, and the agent compacts before this line.
 */
const MAX_TOTAL_CHARS = LIMITS.ai.managedMaxRequestChars;
/**
 * Hard request-body ceiling. The free Worker has 128 MiB of memory and no
 * reason to parse a larger JSON document: the real prompt cap is 120k
 * characters, and the largest legitimate tool history is well under this.
 * Checked from the header *and* while streaming, because the header is optional
 * and must not be trusted on its own.
 */
const MAX_BODY_BYTES = BODY_LIMITS.ai;

interface ChatBody {
  system: string;
  messages: Record<string, unknown>[];
  tools: Record<string, unknown>[];
  /** Which managed surface is asking; absent means infer from the tools. */
  feature?: ManagedAiFeature;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Read a request body with a hard byte ceiling. `content-length` is checked
 * first (a cheap refusal before any work), then the stream itself, so a missing
 * or lying header cannot make the Worker buffer an oversized JSON body.
 */
async function readBodyCapped(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const declared = Number.parseInt(request.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, message: `The request body may not exceed ${maxBytes} bytes.` };
  }
  if (!request.body) return { ok: true, text: '' };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, message: `The request body may not exceed ${maxBytes} bytes.` };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

/**
 * Approximate character cost of any JSON value. Tool calls and tool results
 * travel as nested objects, so counting only `message.text` left the prompt
 * ceiling trivially bypassable (and could push a large provider request).
 */
function valueChars(value: unknown, depth = 0): number {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return 8;
  if (depth > 6) return 64;
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) total += valueChars(item, depth + 1);
    return total;
  }
  if (isRecord(value)) {
    let total = 0;
    for (const [key, item] of Object.entries(value)) total += key.length + valueChars(item, depth + 1);
    return total;
  }
  return 0;
}

function textualLength(message: Record<string, unknown>): number {
  return (
    valueChars(message.text) +
    valueChars(message.reasoning) +
    valueChars(message.images) +
    valueChars(message.toolCalls) +
    valueChars(message.results)
  );
}

function parseBody(value: unknown): { ok: true; body: ChatBody } | { ok: false; message: string } {
  if (!isRecord(value)) return { ok: false, message: 'The request body must be an object.' };

  const feature = value.feature;
  if (
    feature !== undefined &&
    feature !== 'chat' &&
    feature !== 'summarize' &&
    feature !== 'edit' &&
    feature !== 'redact'
  ) {
    return { ok: false, message: 'feature must be chat, summarize, edit or redact.' };
  }

  if (typeof value.system !== 'string' || value.system.length > MAX_SYSTEM_CHARS) {
    return { ok: false, message: `system must be a string of at most ${MAX_SYSTEM_CHARS} characters.` };
  }

  if (!Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > MAX_MESSAGES) {
    return { ok: false, message: `messages must be an array of 1-${MAX_MESSAGES} turns.` };
  }

  const messages: Record<string, unknown>[] = [];
  let total = value.system.length;

  for (const message of value.messages) {
    if (!isRecord(message)) return { ok: false, message: 'Each message must be an object.' };
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool') {
      return { ok: false, message: 'Each message needs role user, assistant or tool.' };
    }
    const length = textualLength(message);
    if (length > MAX_MESSAGE_CHARS) {
      return { ok: false, message: `A single message may not exceed ${MAX_MESSAGE_CHARS} characters.` };
    }
    total += length;
    messages.push(message);
  }

  if (total > MAX_TOTAL_CHARS) {
    return { ok: false, message: 'That request is too large for the AI panel. Try fewer pages or a shorter conversation.' };
  }

  const tools: Record<string, unknown>[] = [];
  if (value.tools !== undefined) {
    if (!Array.isArray(value.tools) || value.tools.length > MAX_TOOLS) {
      return { ok: false, message: `tools must be an array of at most ${MAX_TOOLS} entries.` };
    }
    for (const tool of value.tools) {
      if (!isRecord(tool) || typeof tool.name !== 'string' || !isRecord(tool.inputSchema)) {
        return { ok: false, message: 'Each tool needs a name and an inputSchema object.' };
      }
      total += valueChars(tool);
      tools.push(tool);
    }
  }

  if (total > MAX_TOTAL_CHARS) {
    return { ok: false, message: 'That request is too large for the AI panel. Try fewer pages or a shorter conversation.' };
  }

  return {
    ok: true,
    body: { system: value.system, messages, tools, ...(feature ? { feature } : {}) },
  };
}

/**
 * Metering subject. Signed-in callers are metered by account (and get the Pro
 * allowance); anonymous callers by a hash of their address, never the address
 * itself — the same rule the Express surface followed.
 */
async function subjectFor(
  c: Context<AppEnv>,
): Promise<{ subject: string; plan: Plan; accountId?: string }> {
  const token = getCookie(c, SESSION_COOKIE) ?? '';
  const account: Account | undefined = token
    ? await new D1AuthStore(c.env.DB).resolveSession(token).catch(() => undefined)
    : undefined;

  if (account) return { subject: `acct:${account.id}`, plan: account.plan, accountId: account.id };

  return { subject: `visit:${await sha256Hex(clientAddress(c))}`, plan: 'free' };
}

/**
 * The structural head of a provider error, without the quoted response body.
 * `<what happened>: <body detail>` — the text before the first colon identifies
 * the failure, everything after it may be the request echoed back.
 */
function errorShape(message: string): string {
  const head = message.split(':', 1)[0] ?? '';
  return head
    // A provider can put the full request URL or a quoted body before the
    // first colon too; neither belongs in a browser SSE event.
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/["'].*["']/g, '')
    .trim()
    .slice(0, 80);
}

aiRoutes.post('/api/ai/chat', async (c) => {
  const config = managedAiConfig(c.env);
  if (!config) {
    return fail(c, 503, 'ai_disabled', 'Managed AI is not enabled on this deployment.');
  }

  // Every browser call is same-origin. Without this check a cross-site page
  // could spend a visitor's anonymous allowance with a blind POST, even though
  // it cannot read the reply.
  if (!sameOriginRequest(c)) {
    return fail(c, 403, 'origin', 'Same-origin requests only.');
  }

  // A call carrying the session cookie is spending that account's allowance, so
  // it must prove same-origin intent like every other cookie-authenticated
  // write. Anonymous calls have no cookie to protect.
  if (getCookie(c, SESSION_COOKIE) ?? '') {
    const denied = requireCsrf(c);
    if (denied) return denied;
  }

  const raw = await readBodyCapped(c.req.raw, MAX_BODY_BYTES);
  if (!raw.ok) return fail(c, 413, 'body_too_large', raw.message);

  let payload: unknown;
  try {
    payload = JSON.parse(raw.text);
  } catch {
    return fail(c, 400, 'validation', 'The request body must be valid JSON.');
  }
  const parsed = parseBody(payload);
  if (!parsed.ok) return fail(c, 400, 'validation', parsed.message);

  // Any turn carrying tools needs a tool-capable model. The chat and summarize
  // skills read the document through tools, so in practice they use the tools
  // chain too; `feature` still distinguishes a genuinely tool-less ask and is
  // forwarded in the meta event.
  const feature: ManagedAiFeature =
    parsed.body.feature ?? (parsed.body.tools.length > 0 ? 'edit' : 'chat');
  const targets =
    feature === 'edit' || feature === 'redact' || parsed.body.tools.length > 0
      ? config.tools
      : config.chat;
  // A target that just failed moves to the back for a short cooldown; it is
  // still attempted when every other target is cooling.
  const attempts = orderTargets(targets);

  const { subject, plan, accountId } = await subjectFor(c);

  // OpenCode Go needs a stable conversation id for continuity, but every
  // managed caller here shares one deployment-owned API key. A client-chosen
  // value would let two visitors read or contaminate the same provider-side
  // conversation, so derive it from the metered subject as well. The browser can
  // still ask for a *stable* thread; it just cannot claim someone else's.
  const requestedSession = (c.req.header('x-opencode-session') ?? '').trim();
  const sessionSeed = /^[A-Za-z0-9._-]{8,128}$/.test(requestedSession)
    ? requestedSession
    : crypto.randomUUID();
  const sessionId = await sha256Hex(`${subject}:${sessionSeed}`);
  const spend = await spendAiMessage(c.env.DB, {
    subject,
    plan,
    ...(accountId ? { accountId } : {}),
    offerCredits: dodoConfig(c.env) !== undefined,
    globalCaps: aiGlobalCaps(c.env),
  });
  if (!spend.ok) {
    c.header('retry-after', String(spend.retryAfterSeconds ?? 60));
    return fail(c, 429, spend.code ?? 'ai_budget', spend.message ?? 'The AI allowance is used up.');
  }

  const abort = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => abort.abort());

  const encoder = new TextEncoder();
  /** Set when the client disconnects or the stream closes; enqueueing after that throws. */
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // The reader is gone (tab closed or request aborted); stop writing.
          closed = true;
        }
      };

      let started = false;
      let lastError: unknown;
      const attempted: string[] = [];

      try {
        for (const target of attempts) {
          attempted.push(target.label);
          try {
            send('meta', {
              provider: target.provider,
              model: target.model,
              label: target.label,
              feature,
              remainingTokens: null,
              remainingMessages: spend.remaining ?? null,
              usedCredit: spend.usedCredit === true,
            });

            await streamForProvider(
              target.provider,
              { apiKey: target.apiKey, model: target.model, baseUrl: target.baseUrl },
              parsed.body.system,
              parsed.body.messages as unknown as Parameters<typeof streamForProvider>[3],
              parsed.body.tools as unknown as Parameters<typeof streamForProvider>[4],
              config.maxOutputTokens,
              {
                signal: abort.signal,
                sessionId,
                onDelta: (text) => {
                  started = true;
                  send('delta', { text });
                },
                onReasoningDelta: (text) => {
                  started = true;
                  send('reasoning', { text });
                },
                onToolCall: (call) => {
                  started = true;
                  send('tool', { id: call.id, name: call.name, input: call.input });
                },
                onStopReason: (reason) => {
                  started = true;
                  send('stop', { reason });
                },
                onUsage: (usage) => send('usage', usage),
              },
            );

            markTargetHealthy(target);
            send('done', {});
            return;
          } catch (error) {
            lastError = error;
            const raw = error instanceof Error ? error.message : String(error);
            const retryable = !started && !abort.signal.aborted && isRetryableProviderError(error);
            console.warn('managed ai attempt failed', {
              target: target.label,
              model: target.model,
              feature,
              retryable,
              name: error instanceof Error ? error.name : typeof error,
              shape: errorShape(raw),
              detailChars: raw.length,
            });
            // Output already reached the client, or the visitor left: a retry
            // would either duplicate the answer or waste another provider call.
            if (started || abort.signal.aborted) throw error;
            // A malformed request fails identically on every target; stop
            // instead of paying for two more rejections. Every other error is
            // target-specific (key, quota, availability) and moves on.
            if (!retryable) throw error;
            markTargetFailed(target, error);
          }
        }

        throw lastError instanceof Error
          ? lastError
          : new Error('Every managed AI provider failed.');
      } catch (error) {
        const raw = error instanceof Error ? error.message : 'The AI request failed.';
        // Upstream errors can echo internal URLs or configuration details. The
        // browser gets only the structural shape; full detail stays in logs.
        let shape = errorShape(raw);
        for (const secret of new Set(targets.map((target) => target.apiKey))) {
          shape = redactSecrets(shape, secret);
        }
        const message = shape || 'The AI request failed.';
        console.warn('managed ai stream failed', {
          feature,
          attempts: attempted,
          name: error instanceof Error ? error.name : typeof error,
          shape: errorShape(raw),
          detailChars: raw.length,
        });
        send('error', { message });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed by a client disconnect.
        }
      }
    },
    cancel() {
      closed = true;
      abort.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      // `private` keeps a shared cache from storing one visitor's document
      // text; `no-transform` also stops a proxy from buffering the whole reply.
      'cache-control': 'private, no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
});
