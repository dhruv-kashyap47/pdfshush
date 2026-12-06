/** Sponsor-only HTTP surface: checkout readiness and the verified return page. */

import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { D1SponsorStore } from '../src/db/sponsor-store.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

async function get(path: string, env: ReturnType<typeof testEnv>): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}${path}`),
    env as never,
    executionContext as never,
  );
}

describe('sponsor checkout readiness', () => {
  it('reports sponsor products separately from generic billing', async () => {
    const db = new TestD1();
    const ready = await (await get('/api/sponsors', testEnv(db))).json() as {
      billing: { enabled: boolean; sponsor: boolean };
    };
    expect(ready.billing).toEqual({ enabled: true, sponsor: true });

    const unconfigured = testEnv(db, {
      DODO_PRODUCT_SPONSOR_FEATURED: undefined,
      DODO_PRODUCT_SPONSOR_STANDARD: undefined,
    });
    const notReady = await (await get('/api/sponsors', unconfigured)).json() as {
      billing: { enabled: boolean; sponsor: boolean };
    };
    expect(notReady.billing).toEqual({ enabled: true, sponsor: false });
  });

  it('returns only public status for a sponsor draft', async () => {
    const db = new TestD1();
    const env = testEnv(db);
    const store = new D1SponsorStore(db as never);
    const draft = await store.createDraft({
      slot: 'featured-2',
      name: 'Acme',
      url: 'https://acme.example',
      blurb: 'Private PDFs',
      email: 'sponsor@acme.example',
      brandColor: '#123456',
      logo: null,
    });

    const response = await get(`/api/sponsors/${draft.id}/status`, env);
    expect(response.status).toBe(200);
    const body = await response.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      id: draft.id,
      slot: 'featured-2',
      status: 'draft',
      name: 'Acme',
    });
    expect(body).not.toHaveProperty('email');
    expect(body).not.toHaveProperty('dodoSubscriptionId');
    expect((await get('/api/sponsors/missing/status', env)).status).toBe(404);
  });
});
