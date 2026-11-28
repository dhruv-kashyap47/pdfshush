import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamManaged } from './managed';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('managed AI stream', () => {
  it('cancels the response body when the server sends an error frame', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('event: error\ndata: {"message":"provider said no"}\n\n'),
        );
        // Deliberately left open: the client must cancel, not wait for EOF.
      },
      cancel() {
        cancelled = true;
      },
    });

    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status: 200 })),
    );

    await expect(
      streamManaged({ system: '', messages: [], tools: [] }, {}),
    ).rejects.toThrow('provider said no');
    expect(cancelled).toBe(true);
  });
});
