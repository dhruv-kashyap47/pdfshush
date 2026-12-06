/** Regression tests for the billing audit fixes that protect money and access. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dodoConfig } from '../src/billing/dodo.js';
import { activateSubscription, endSubscription } from '../src/billing/entitlements.js';
import { markGranted, markRefunded, recordPayment } from '../src/billing/ledger.js';
import { productMismatch } from '../src/billing/refunds.js';
import { applyBillingEvent } from '../src/billing/webhook.js';
import { D1SponsorStore } from '../src/db/sponsor-store.js';
import { TestD1 } from './support/db.js';
import { PRODUCTS, seedAccount, testEnv } from './support/env.js';

const DAY = 86_400_000;

describe('billing hardening', () => {
  it('infers a yearly term from the paid product when metadata is missing', async () => {
    const db = new TestD1();
    const buyer = await seedAccount(db);
    const config = dodoConfig(testEnv(db));
    const now = Date.now();

    await applyBillingEvent(
      db,
      'subscription.active',
      {
        metadata: { kind: 'pro', account_id: buyer.accountId },
        product_cart: [{ product_id: PRODUCTS['pro-yearly'], quantity: 1 }],
      },
      now,
      config,
    );

    const row = await db
      .prepare('SELECT plan_expires_at FROM accounts WHERE id = ?')
      .bind(buyer.accountId)
      .first<{ plan_expires_at: number }>();
    expect(row!.plan_expires_at).toBeGreaterThanOrEqual(now + 365 * DAY);
  });

  it('does not let a stale expiry end a later paid term', async () => {
    const db = new TestD1();
    const buyer = await seedAccount(db);
    const now = Date.now();
    const activated = await activateSubscription(
      db,
      { accountId: buyer.accountId, subscriptionId: 'sub_existing', endsAt: now + 10 * DAY },
      now,
    );

    expect(await endSubscription(db, 'sub_existing', now, now + DAY)).toBe(false);
    const after = await db
      .prepare('SELECT plan, plan_expires_at FROM accounts WHERE id = ?')
      .bind(buyer.accountId)
      .first<{ plan: string; plan_expires_at: number }>();
    expect(after).toMatchObject({ plan: 'pro', plan_expires_at: activated!.planExpiresAt });

    expect(await endSubscription(db, 'sub_existing', now, now + 20 * DAY)).toBe(true);
  });

  it('moves the Pro subscription id to a genuinely newer term only', async () => {
    const db = new TestD1();
    const buyer = await seedAccount(db);
    const now = Date.now();

    await activateSubscription(
      db,
      { accountId: buyer.accountId, subscriptionId: 'sub_old', endsAt: now + DAY },
      now,
    );
    const newer = await activateSubscription(
      db,
      { accountId: buyer.accountId, subscriptionId: 'sub_new', endsAt: now + 10 * DAY },
      now,
    );
    expect(newer!.subscriptionId).toBe('sub_new');

    // A duplicate delivery for the same period must not steal the newer id.
    const duplicate = await activateSubscription(
      db,
      { accountId: buyer.accountId, subscriptionId: 'sub_duplicate', endsAt: newer!.planExpiresAt! },
      now,
    );
    expect(duplicate!.subscriptionId).toBe('sub_new');
  });

  it('keeps a refunded sponsor card down and records the payment id', async () => {
    const db = new TestD1();
    const now = Date.now();
    const store = new D1SponsorStore(db as never);
    const draft = await store.createDraft({
      slot: 'featured-2',
      name: 'Legacy Sponsor',
      url: 'https://legacy.example',
      blurb: 'A test card',
      email: 'legacy@example.test',
      brandColor: '#123456',
      logo: null,
    });
    const endsAt = now + 5 * DAY;
    await store.activate({
      id: draft.id,
      subscriptionId: 'sub_sponsor',
      endsAt,
      paymentId: 'pay_sponsor',
    });
    expect((await store.byId(draft.id))!.dodoPaymentId).toBe('pay_sponsor');

    await recordPayment(db, {
      paymentId: 'pay_refunded',
      accountId: null,
      customerId: null,
      kind: 'sponsor',
      productId: null,
      subscriptionId: 'sub_sponsor',
      sponsorId: draft.id,
      amount: null,
      currency: null,
      createdAt: now,
    });
    await markGranted(db, 'pay_refunded', { grantedAt: now, grantedUntil: now + 10 * DAY });
    await markRefunded(db, 'pay_refunded', now);

    await applyBillingEvent(
      db,
      'subscription.renewed',
      {
        subscription_id: 'sub_sponsor',
        next_billing_date: new Date(now + 10 * DAY).toISOString(),
        metadata: { kind: 'sponsor', sponsor_id: draft.id, slot: 'featured-2' },
      },
      now,
    );

    expect((await store.byId(draft.id))!.endsAt).toBe(endsAt);
  });

  it('checks every product in the cart against the claimed rail', () => {
    const config = dodoConfig(testEnv(new TestD1()))!;
    const mismatch = productMismatch(config, {
      metadata: { kind: 'pro', interval: 'year' },
      product_cart: [
        { product_id: PRODUCTS['pro-yearly'], quantity: 1 },
        { product_id: PRODUCTS['pro-monthly'], quantity: 1 },
      ],
    });
    expect(mismatch?.expected).toBe(PRODUCTS['pro-yearly']);
    expect(mismatch?.actual).toContain(PRODUCTS['pro-monthly']);
  });

  it('maps legacy tier slots into free slots of the 12-slot catalogue', async () => {
    const db = new TestD1();
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO sponsors
           (id, slot, status, name, url, blurb, email, created_at, ends_at)
         VALUES ('spn_legacy', 'featured', 'active', 'Legacy', 'https://legacy.example',
                 'Legacy card', 'legacy@example.test', ?, ?)`,
      )
      .bind(now, now + 30 * DAY)
      .run();

    const sql = readFileSync(
      new URL('../migrations/0011_legacy_sponsor_slots.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sql);

    const row = await db
      .prepare('SELECT slot, status FROM sponsors WHERE id = ?')
      .bind('spn_legacy')
      .first<{ slot: string; status: string }>();
    expect(row).toMatchObject({ slot: 'featured-2', status: 'active' });
  });
});
