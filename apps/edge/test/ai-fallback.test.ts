import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { resetTargetHealth } from '../src/ai/retry.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

let db: TestD1;
let env: ReturnType<typeof testEnv>;

beforeEach(() => {
  resetTargetHealth();
  db = new TestD1();
  env = testEnv(db, {
    AI_MANAGED_OPENROUTER_API_KEY: 'sk-or-test',
    AI_MANAGED_API_KEY: 'oc_sk_test',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function post(body: unknown): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}/api/ai/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'x-opencode-session': 'ses_test_1234',
      },
      body: JSON.stringify(body),
    }),
    env as never,
    executionContext as never,
  );
}

/** A minimal valid OpenAI-compatible SSE turn. */
function openAiStream(text: string): Response {
  return new Response(
    [
      `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}}}]}`,
      '',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      '',
      'data: [DONE]',
      '',
      '',
    ].join('\n'),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

/** A stream that emits text and then ends before a finish_reason. */
function partialOpenAiStream(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}}}]}\n\n`,
        ),
      );
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('managed AI provider order', () => {
  it('uses OpenRouter first and never calls OpenCode when it answers', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push(url);
        return url.includes('openrouter.ai')
          ? openAiStream('ok')
          : new Response('forbidden', { status: 403 });
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    const text = await response.text();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('openrouter.ai');
    expect(text).toContain('"label":"openrouter"');
    expect(text).not.toContain('"label":"opencode-go"');
    expect(text).toContain('"text":"ok"');
  });

  it('falls back to OpenCode Go when OpenRouter fails before output', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push(url);
        if (url.includes('openrouter.ai')) return new Response('nope', { status: 500 });
        if (url.includes('opencode.ai/inference/go')) return openAiStream('fallback ok');
        return new Response('forbidden', { status: 403 });
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    const text = await response.text();

    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('openrouter.ai');
    expect(calls[1]).toContain('opencode.ai/inference/go');
    expect(text).toContain('"label":"openrouter"');
    expect(text).toContain('"label":"opencode-go"');
    expect(text).toContain('"text":"fallback ok"');
  });

  it('routes a tool-bearing chat turn through the tool-capable chain', async () => {
    const models: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as { model: string };
        models.push(body.model);
        if (url.includes('openrouter.ai')) return new Response('nope', { status: 500 });
        return openAiStream('tool ok');
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'read it' }],
      tools: [
        {
          name: 'read_pages',
          description: 'Read pages',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      feature: 'chat',
    });
    await response.text();

    expect(models).toEqual(['openrouter/free', 'deepseek-v4.1-flash']);
  });

  it('routes redaction without tools through the tool-capable chain', async () => {
    const models: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const body = JSON.parse(String(init?.body)) as { model: string };
        models.push(body.model);
        if (url.includes('openrouter.ai')) return new Response('nope', { status: 500 });
        return openAiStream('redact ok');
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'find sensitive data' }],
      tools: [],
      feature: 'redact',
    });
    await response.text();

    expect(models).toEqual(['openrouter/free', 'deepseek-v4.1-flash']);
  });

  it('does not fall back after a provider already streamed output', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        calls.push(String(input));
        return partialOpenAiStream('partial');
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    const text = await response.text();

    expect(calls).toHaveLength(1);
    expect(text).toContain('"text":"partial"');
    expect(text).toContain('event: error');
  });

  it('does not retry a malformed request across the chain', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        calls.push(String(input));
        return new Response('invalid request: messages must not be empty', { status: 400 });
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    const text = await response.text();

    // The same payload cannot succeed on the next provider.
    expect(calls).toHaveLength(1);
    expect(text).toContain('event: error');
    expect(text).not.toContain('event: done');
  });

  it('scopes the provider conversation to the caller, not the client header alone', async () => {
    const sessions: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        if (url.includes('openrouter.ai')) return new Response('nope', { status: 500 });
        const headers = new Headers(init?.headers);
        sessions.push(headers.get('x-opencode-session') ?? '');
        return openAiStream('ok');
      }),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    // The provider chain runs while the SSE body is read, not when the
    // Response is returned.
    await response.text();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).not.toBe('ses_test_1234');
    expect(sessions[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not echo upstream URLs or quoted bodies into the error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (): Promise<Response> =>
        new Response('bad request from https://internal.example/private "whole document"', {
          status: 400,
        }),
      ),
    );

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });
    const text = await response.text();
    expect(text).toContain('event: error');
    expect(text).not.toContain('internal.example');
    expect(text).not.toContain('whole document');
  });

  it('tries the healthy target first after the primary was rate-limited', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push(url);
        return url.includes('openrouter.ai')
          ? new Response('rate limit', { status: 429 })
          : openAiStream('go ok');
      }),
    );

    const body = {
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    };
    await (await post(body)).text();
    await (await post(body)).text();

    // First turn: OpenRouter 429, then Go. Second turn: Go only — the cooled
    // primary is not paid for again while a healthy target exists.
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain('openrouter.ai');
    expect(calls[1]).toContain('opencode.ai/inference/go');
    expect(calls[2]).toContain('opencode.ai/inference/go');
    expect(calls.filter((url) => url.includes('openrouter.ai'))).toHaveLength(1);
  });
});
