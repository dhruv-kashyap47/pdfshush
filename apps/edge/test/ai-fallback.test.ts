import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

let db: TestD1;
let env: ReturnType<typeof testEnv>;

beforeEach(() => {
  db = new TestD1();
  env = testEnv(db, {
    AI_MANAGED_API_KEY: 'oc_sk_test',
    AI_MANAGED_FALLBACK_API_KEY: 'sk-or-test',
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

describe('managed AI fallback chain', () => {
  it('tries Go, then OpenCode free, then OpenRouter before answering', async () => {
    const calls: string[] = [];
    const fetchSpy = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        const url = String(input);
        calls.push(url);
        if (url.includes('opencode.ai')) {
          return new Response('forbidden', { status: 403 });
        }
        return new Response(
          [
            'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
            '',
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
            '',
            'data: [DONE]',
            '',
            '',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      },
    );
    vi.stubGlobal('fetch', fetchSpy);

    const response = await post({
      system: '',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [],
      feature: 'chat',
    });

    expect(response.status).toBe(200);
    const text = await response.text();

    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain('opencode.ai/inference/go');
    expect(calls[1]).toContain('opencode.ai/inference/openai');
    expect(calls[2]).toContain('openrouter.ai');

    expect(text).toContain('"label":"opencode-go"');
    expect(text).toContain('"label":"opencode-free"');
    expect(text).toContain('"label":"openrouter"');
    expect(text).toContain('"text":"ok"');
  });
});
