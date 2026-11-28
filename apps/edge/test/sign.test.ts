/**
 * Sign workflow at the HTTP boundary.
 *
 * Real D1 schema, in-memory R2 and a stubbed Email binding. The test follows one
 * document from upload to signature to sealed download, then exercises decline,
 * expiry, the create cap and retention.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { cronSign, deliverOutbox, handleSignQueue } from '../src/sign/email.js';
import { ipHashFor } from '../src/sign/tokens.js';
import type { Env, R2Bucket, R2ObjectBody, SendEmail } from '../src/env.js';
import { TestD1 } from './support/db.js';
import { ORIGIN, executionContext, testEnv } from './support/env.js';

const PDF = new TextEncoder().encode('%PDF-1.7\nsign fixture\n%%EOF\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const OWNER = 'owner_fixture_token_abcdefghijklmnop';

class TestR2 implements R2Bucket {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, value: ArrayBuffer | Uint8Array | string | ReadableStream) {
    const bytes =
      typeof value === 'string'
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? new Uint8Array(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(await new Response(value).arrayBuffer());
    this.objects.set(key, bytes);
  }
  async get(key: string): Promise<R2ObjectBody | null> {
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return {
      body: new Response(bytes).body,
      arrayBuffer: async () => bytes.slice().buffer,
      size: bytes.byteLength,
    };
  }
  async delete(key: string | string[]) {
    for (const entry of Array.isArray(key) ? key : [key]) this.objects.delete(entry);
  }
}

let db: TestD1;
let r2: TestR2;
let env: Env;

beforeEach(() => {
  db = new TestD1();
  r2 = new TestR2();
  env = testEnv(db, {
    DOCUMENTS: r2,
    SIGN_TOKEN_KEY: 'a'.repeat(64),
    SIGN_LINK_TTL_DAYS: '14',
    SIGN_RETENTION_DAYS: '30',
    SIGN_DAILY_DOCS_PER_IP: '10',
  }) as Env;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fileForm(overrides: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.set('file', new File([PDF], 'contract.pdf', { type: 'application/pdf' }));
  form.set('title', 'Consulting agreement');
  form.set('pageCount', '2');
  form.set('documentHash', 'b'.repeat(64));
  form.set('signers', JSON.stringify([{ name: 'Ada', email: 'ada@example.test' }, { name: 'Grace' }]));
  form.set(
    'fields',
    JSON.stringify([
      { signerIndex: 0, pageIndex: 0, x: 0.6, y: 0.8, width: 0.25, height: 0.08 },
      { signerIndex: 1, pageIndex: 1, x: 0.6, y: 0.8, width: 0.25, height: 0.08 },
    ]),
  );
  for (const [key, value] of Object.entries(overrides)) form.set(key, value);
  return form;
}

async function createDocument(
  overrides: Record<string, string> = {},
  options: { owner?: string; ip?: string; targetEnv?: Env } = {},
): Promise<Response> {
  return app.fetch(
    new Request(`${ORIGIN}/api/sign/documents`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'x-sign-owner': options.owner ?? OWNER,
        'cf-connecting-ip': options.ip ?? '203.0.113.20',
      },
      body: fileForm(overrides),
    }),
    (options.targetEnv ?? env) as never,
    executionContext as never,
  );
}

async function createdDocument(): Promise<{
  id: string;
  links: { id: string; name: string; email: string | null; link: string }[];
}> {
  const response = await createDocument();
  expect(response.status).toBe(201);
  return (await response.json()) as {
    id: string;
    links: { id: string; name: string; email: string | null; link: string }[];
  };
}

function tokenFrom(link: string): string {
  return link.slice(link.lastIndexOf('/') + 1);
}

function ownerHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { origin: ORIGIN, 'x-sign-owner': OWNER, ...extra };
}

describe('sign workflow', () => {
  it('is unreachable unless the switch and object storage are both present', async () => {
    for (const disabled of [
      testEnv(db, { SIGN_ROUTE_ENABLED: 'off', DOCUMENTS: r2 }) as Env,
      testEnv(db, { SIGN_ROUTE_ENABLED: 'on', DOCUMENTS: undefined }) as Env,
    ]) {
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/sign/documents`, { headers: ownerHeaders() }),
        disabled as never,
        executionContext as never,
      );
      expect(response.status).toBe(404);
      expect(((await response.json()) as { code: string }).code).toBe('not_found');
    }
  });

  it('uploads, signs, bundles and seals a document', async () => {
    const created = await createDocument();
    expect(created.status).toBe(201);
    const payload = (await created.json()) as {
      id: string;
      emailConfigured: boolean;
      signers: { id: string; name: string; email: string | null; link: string }[];
    };
    expect(payload.emailConfigured).toBe(false);
    expect(payload.signers).toHaveLength(2);
    expect(payload.signers[0]!.link).toContain('/sign/');

    const docId = payload.id;
    const row = db.get<{ owner_key: string; status: string; document_hash: string }>(
      'SELECT owner_key, status, document_hash FROM sign_documents WHERE id = ?',
      docId,
    );
    expect(row?.owner_key).not.toBe(OWNER);
    expect(row?.status).toBe('sent');
    expect(row?.document_hash).toBe('b'.repeat(64));

    const token = tokenFrom(payload.signers[0]!.link);
    const signerRow = db.get<{ token_hash: string; token_enc: string }>(
      'SELECT token_hash, token_enc FROM sign_signers WHERE id = ?',
      payload.signers[0]!.id,
    );
    expect(signerRow?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(signerRow?.token_hash).not.toBe(token);
    expect(signerRow?.token_enc.length).toBeGreaterThan(20);

    const session = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}`, {
        headers: { 'cf-connecting-ip': '198.51.100.9' },
      }),
      env as never,
      executionContext as never,
    );
    expect(session.status).toBe(200);
    const sessionBody = (await session.json()) as {
      canSign: boolean;
      fields: unknown[];
      document: { status: string };
    };
    expect(sessionBody.canSign).toBe(true);
    expect(sessionBody.fields).toHaveLength(1);
    expect(sessionBody.document.status).toBe('sent');

    const signed = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}/sign`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
      }),
      env as never,
      executionContext as never,
    );
    expect(signed.status).toBe(200);
    expect(((await signed.json()) as { allSigned: boolean }).allSigned).toBe(false);

    const secondToken = tokenFrom(payload.signers[1]!.link);
    const second = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${secondToken}/sign`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
      }),
      env as never,
      executionContext as never,
    );
    expect(second.status).toBe(200);
    expect(((await second.json()) as { allSigned: boolean }).allSigned).toBe(true);

    const bundle = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${docId}/signatures`, {
        headers: ownerHeaders(),
      }),
      env as never,
      executionContext as never,
    );
    expect(bundle.status).toBe(200);
    const bundleBody = (await bundle.json()) as {
      signatures: { signerId: string; pngBase64: string }[];
      fields: unknown[];
      events: { kind: string }[];
    };
    expect(bundleBody.signatures).toHaveLength(2);
    expect(bundleBody.signatures[0]!.pngBase64.length).toBeGreaterThan(5);
    expect(bundleBody.events.map((event) => event.kind)).toContain('signed');

    const sealed = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${docId}/sealed`, {
        method: 'PUT',
        headers: {
          ...ownerHeaders(),
          'content-type': 'application/pdf',
          'x-sealed-hash': 'c'.repeat(64),
        },
        body: PDF,
      }),
      env as never,
      executionContext as never,
    );
    expect(sealed.status).toBe(200);

    const ownerDownload = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${docId}/sealed`, { headers: ownerHeaders() }),
      env as never,
      executionContext as never,
    );
    expect(ownerDownload.status).toBe(200);
    expect(new TextDecoder().decode(new Uint8Array(await ownerDownload.arrayBuffer()).subarray(0, 5))).toBe('%PDF-');

    const signerDownload = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}/sealed`),
      env as never,
      executionContext as never,
    );
    expect(signerDownload.status).toBe(200);
  });

  it('records a decline and closes the request', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const token = tokenFrom(created.signers[0]!.link);
    const declined = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}/decline`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Wrong amount' }),
      }),
      env as never,
      executionContext as never,
    );
    expect(declined.status).toBe(200);
    const status = db.get<{ status: string }>('SELECT status FROM sign_documents WHERE id = ?', created.id);
    expect(status?.status).toBe('declined');
    const second = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${tokenFrom(created.signers[1]!.link)}/sign`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
      }),
      env as never,
      executionContext as never,
    );
    expect(second.status).toBe(409);
  });

  it('voids a sent document and refuses the signer afterwards', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const voided = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/void`, {
        method: 'POST',
        headers: { ...ownerHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Sent to the wrong person' }),
      }),
      env as never,
      executionContext as never,
    );
    expect(voided.status).toBe(200);
    const token = tokenFrom(created.signers[0]!.link);
    const session = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}`),
      env as never,
      executionContext as never,
    );
    expect(session.status).toBe(410);
  });

  it('marks a signer session response as private and uncacheable', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const session = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${tokenFrom(created.signers[0]!.link)}`),
      env as never,
      executionContext as never,
    );
    expect(session.status).toBe(200);
    expect(session.headers.get('cache-control')).toBe('private, no-store');
  });

  it('expires a link by its own clock', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    db.sqlite.prepare('UPDATE sign_documents SET expires_at = 0 WHERE id = ?').run(created.id);
    const session = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${tokenFrom(created.signers[0]!.link)}`),
      env as never,
      executionContext as never,
    );
    expect(session.status).toBe(410);
    expect(((await session.json()) as { code: string }).code).toBe('link_expired');
  });

  it('expires the sealed download with the link too', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    db.sqlite.prepare('UPDATE sign_documents SET expires_at = 0 WHERE id = ?').run(created.id);
    const sealed = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${tokenFrom(created.signers[0]!.link)}/sealed`),
      env as never,
      executionContext as never,
    );
    expect(sealed.status).toBe(410);
    expect(((await sealed.json()) as { code: string }).code).toBe('link_expired');
  });

  it('enforces the per-IP create cap', async () => {
    env = testEnv(db, { DOCUMENTS: r2, SIGN_DAILY_DOCS_PER_IP: '1' }) as Env;
    expect((await createDocument({}, { ip: '203.0.113.30' })).status).toBe(201);
    const second = await createDocument({}, { ip: '203.0.113.30' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as { code: string }).code).toBe('sign_daily_quota');
  });

  it('refuses an upload over the configured size before parsing the form', async () => {
    const small = testEnv(db, {
      DOCUMENTS: r2,
      SIGN_TOKEN_KEY: 'a'.repeat(64),
      SIGN_MAX_DOC_BYTES: String(1024 * 1024),
    }) as Env;
    const form = fileForm();
    form.set(
      'file',
      new File([new Uint8Array(3 * 1024 * 1024).fill(0x41)], 'large.pdf', {
        type: 'application/pdf',
      }),
    );
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'x-sign-owner': OWNER },
        body: form,
      }),
      small as never,
      executionContext as never,
    );
    expect(response.status).toBe(413);
    expect(((await response.json()) as { code: string }).code).toBe('file_too_large');
  });

  it('skips a corrupt outbox payload instead of failing the whole queue', async () => {
    const created = (await (await createDocument()).json()) as { id: string };
    db.sqlite
      .prepare(
        `INSERT INTO sign_outbox (id, document_id, signer_id, kind, payload, created_at)
         VALUES (?, ?, NULL, 'invite', ?, ?)`,
      )
      .run('outbox_corrupt', created.id, '{not json', Date.now());

    // No EMAIL binding is configured, so the row is skipped (not sent); the
    // point is that a malformed payload does not reject.
    await expect(deliverOutbox(env, 'outbox_corrupt')).resolves.toBe('skipped');
    const row = db.get<{ last_error: string | null }>(
      'SELECT last_error FROM sign_outbox WHERE id = ?',
      'outbox_corrupt',
    );
    expect(row?.last_error).toBe('email_not_configured');
  });

  it('strips header breaks from a sender-supplied title', async () => {
    const created = (await (await createDocument()).json()) as { id: string };
    const send = vi.fn(async (_message: Parameters<SendEmail['send']>[0]) => ({
      messageId: 'msg_fixture',
    }));
    env.EMAIL = { send } as unknown as SendEmail;
    env.SIGN_FROM_EMAIL = 'sign@example.test';
    db.sqlite
      .prepare(
        `INSERT INTO sign_outbox (id, document_id, signer_id, kind, payload, created_at)
         VALUES (?, ?, NULL, 'invite', ?, ?)`,
      )
      .run(
        'outbox_header',
        created.id,
        JSON.stringify({
          to: 'ada@example.test',
          name: 'Ada',
          title: 'Invoice\r\nBcc: victim@example.test',
          link: `${ORIGIN}/sign/token_fixture`,
          kind: 'invite',
        }),
        Date.now(),
      );

    await expect(deliverOutbox(env, 'outbox_header')).resolves.toBe('sent');
    const message = send.mock.calls[0]?.[0] as { subject: string };
    expect(message.subject).not.toMatch(/[\r\n]/);
    expect(message.subject).toContain('Bcc: victim@example.test');
  });

  it('deletes retained files from R2 and D1', async () => {
    const created = (await (await createDocument()).json()) as { id: string };
    expect(r2.objects.size).toBe(1);
    db.sqlite.prepare('UPDATE sign_documents SET retention_until = 0 WHERE id = ?').run(created.id);
    const result = await cronSign(env, Date.now());
    expect(result.purged).toBe(1);
    expect(r2.objects.size).toBe(0);
    expect(db.get('SELECT id FROM sign_documents WHERE id = ?', created.id)).toBeUndefined();
  });

  it('does not let a sign request that started before a void resurrect the document', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const token = tokenFrom(created.signers[0]!.link);

    let enqueue: ((chunk: Uint8Array) => void) | undefined;
    let close: (() => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        enqueue = (chunk) => controller.enqueue(chunk);
        close = () => controller.close();
      },
    });
    const signResponsePromise = app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}/sign`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body,
        // Node requires this for a streaming request body; workerd does not.
        duplex: 'half',
      } as RequestInit),
      env as never,
      executionContext as never,
    );

    // The route reads the signer and checks the document before it awaits the
    // body. Void in that window, then let the body arrive.
    await new Promise((resolve) => setTimeout(resolve, 40));
    const voided = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/void`, {
        method: 'POST',
        headers: { ...ownerHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'race test' }),
      }),
      env as never,
      executionContext as never,
    );
    expect(voided.status).toBe(200);
    enqueue?.(new TextEncoder().encode(JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') })));
    close?.();

    const signResponse = await signResponsePromise;
    expect([409, 410]).toContain(signResponse.status);
    const doc = db.get<{ status: string }>('SELECT status FROM sign_documents WHERE id = ?', created.id);
    const signer = db.get<{ status: string }>('SELECT status FROM sign_signers WHERE id = ?', created.signers[0]!.id);
    expect(doc?.status).toBe('void');
    expect(signer?.status).toBe('pending');
  });

  it('refuses to replace an already-sealed file with different bytes', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    for (const signer of created.signers) {
      const token = tokenFrom(signer.link);
      const response = await app.fetch(
        new Request(`${ORIGIN}/api/sign/session/${token}/sign`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
        }),
        env as never,
        executionContext as never,
      );
      expect(response.status).toBe(200);
    }

    const first = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/sealed`, {
        method: 'PUT',
        headers: { ...ownerHeaders(), 'content-type': 'application/pdf', 'x-sealed-hash': 'c'.repeat(64) },
        body: PDF,
      }),
      env as never,
      executionContext as never,
    );
    expect(first.status).toBe(200);

    const second = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/sealed`, {
        method: 'PUT',
        headers: { ...ownerHeaders(), 'content-type': 'application/pdf', 'x-sealed-hash': 'd'.repeat(64) },
        body: new TextEncoder().encode('%PDF-1.7\ndifferent sealed bytes\n%%EOF\n'),
      }),
      env as never,
      executionContext as never,
    );
    expect(second.status).toBe(409);
    expect(((await second.json()) as { code: string }).code).toBe('sealed_mismatch');
  });

  it('keeps a completed request from being replayed', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { id: string; link: string }[];
    };
    const token = tokenFrom(created.signers[0]!.link);
    const sign = () =>
      app.fetch(
        new Request(`${ORIGIN}/api/sign/session/${token}/sign`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
        }),
        env as never,
        executionContext as never,
      );
    expect((await sign()).status).toBe(200);
    const keyBefore = db.get<{ signature_key: string }>(
      'SELECT signature_key FROM sign_signers WHERE id = ?',
      created.signers[0]!.id,
    )?.signature_key;
    expect(keyBefore).toMatch(/^sign\//);
    expect((await sign()).status).toBe(409);
    const keyAfter = db.get<{ signature_key: string }>(
      'SELECT signature_key FROM sign_signers WHERE id = ?',
      created.signers[0]!.id,
    )?.signature_key;
    expect(keyAfter).toBe(keyBefore);
  });

  it('serializes two signers signing at once without losing the all-signed state', async () => {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const responses = await Promise.all(
      created.signers.map((signer) =>
        app.fetch(
          new Request(`${ORIGIN}/api/sign/session/${tokenFrom(signer.link)}/sign`, {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
            body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
          }),
          env as never,
          executionContext as never,
        ),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const doc = db.get<{ status: string }>('SELECT status FROM sign_documents WHERE id = ?', created.id);
    const signers = db
      .sqlite.prepare('SELECT status FROM sign_signers WHERE document_id = ?')
      .all(created.id) as { status: string }[];
    expect(doc?.status).toBe('signed');
    expect(signers.map((signer) => signer.status)).toEqual(['signed', 'signed']);

    // Two appends read the same previous hash; the unique link index must make
    // one retry instead of forking the chain.
    const detail = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}`, { headers: ownerHeaders() }),
      env as never,
      executionContext as never,
    );
    const body = (await detail.json()) as { auditChain: { state: string } };
    expect(body.auditChain.state).toBe('intact');
  });

  it('isolates documents and bundles by owner', async () => {
    const created = (await (await createDocument()).json()) as { id: string };
    const otherOwner = 'other_owner_token_abcdefghijklmnop';
    const detail = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}`, {
        headers: { origin: ORIGIN, 'x-sign-owner': otherOwner },
      }),
      env as never,
      executionContext as never,
    );
    expect(detail.status).toBe(404);
    const bundle = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/signatures`, {
        headers: { origin: ORIGIN, 'x-sign-owner': otherOwner },
      }),
      env as never,
      executionContext as never,
    );
    expect(bundle.status).toBe(404);
    const noOwner = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${created.id}/signatures`),
      env as never,
      executionContext as never,
    );
    expect(noOwner.status).toBe(401);
  });

  it('rejects a cross-origin sign request', async () => {
    const created = (await (await createDocument()).json()) as { signers: { link: string }[] };
    const token = tokenFrom(created.signers[0]!.link);
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}/sign`, {
        method: 'POST',
        headers: { origin: 'https://evil.test', 'content-type': 'application/json' },
        body: JSON.stringify({ signaturePng: Buffer.from(PNG).toString('base64') }),
      }),
      env as never,
      executionContext as never,
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('origin');
  });

  it('peppers the stored IP hash with the server key', async () => {
    const plain = await ipHashFor('203.0.113.1', 'doc_fixture');
    const peppered = await ipHashFor('203.0.113.1', 'doc_fixture', 'secret-pepper');
    expect(peppered).not.toBe(plain);
    expect(peppered).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sends email through the queue when a sender is configured', async () => {
    const send = vi.fn(async () => ({ messageId: 'mail_1' }));
    const email: SendEmail = { send };
    const queueSend = vi.fn(async () => undefined);
    env = testEnv(db, {
      DOCUMENTS: r2,
      EMAIL: email,
      SIGN_FROM_EMAIL: 'sign@pdfshush.test',
      SIGN_EMAIL_QUEUE: { send: queueSend },
    }) as Env;
    const created = (await (await createDocument()).json()) as { id: string };
    expect(queueSend).toHaveBeenCalled();
    const outbox = db.get<{ id: string; payload: string }>(
      'SELECT id, payload FROM sign_outbox WHERE document_id = ? LIMIT 1',
      created.id,
    );
    expect(outbox?.payload).toContain('/sign/');

    const message = { body: { outboxId: outbox!.id }, ack: vi.fn(), retry: vi.fn() };
    await handleSignQueue({ queue: 'q', messages: [message] }, env);
    expect(send).toHaveBeenCalledTimes(1);
    expect(message.ack).toHaveBeenCalled();
    expect(((send.mock.calls[0] as unknown[])[0] as { subject: string }).subject).toContain('Signature requested');
  });

  it('marks an outbox row as skipped when email is not configured', async () => {
    const created = (await (await createDocument()).json()) as { id: string };
    const outbox = db.get<{ id: string }>(
      'SELECT id FROM sign_outbox WHERE document_id = ? LIMIT 1',
      created.id,
    );
    expect(await deliverOutbox(env, outbox!.id)).toBe('skipped');
    const row = db.get<{ last_error: string; sent_at: number | null }>(
      'SELECT last_error, sent_at FROM sign_outbox WHERE id = ?',
      outbox!.id,
    );
    expect(row?.last_error).toBe('email_not_configured');
    expect(row?.sent_at).toBeNull();
  });
});

describe('sign audit chain', () => {
  interface DetailBody {
    auditChain: {
      state: 'intact' | 'broken' | 'unchained' | 'unverifiable';
      chained: number;
      legacy: number;
      brokenAt?: number;
      brokenEventId?: string;
      keyed: boolean;
    };
    events: { id: string; kind: string; at: number }[];
  }

  async function detail(id: string, targetEnv: Env = env) {
    const response = await app.fetch(
      new Request(`${ORIGIN}/api/sign/documents/${id}`, { headers: ownerHeaders() }),
      targetEnv as never,
      executionContext as never,
    );
    expect(response.status).toBe(200);
    return (await response.json()) as DetailBody;
  }

  function eventRows(id: string) {
    return db.sqlite
      .prepare('SELECT id, kind, at FROM sign_events WHERE document_id = ? ORDER BY at ASC, rowid ASC')
      .all(id) as { id: string; kind: string; at: number }[];
  }

  /** Adds a third event (viewed) so a middle-row deletion is testable. */
  async function createdWithViewed(): Promise<{ id: string; token: string }> {
    const created = (await (await createDocument()).json()) as {
      id: string;
      signers: { link: string }[];
    };
    const token = tokenFrom(created.signers[0]!.link);
    const session = await app.fetch(
      new Request(`${ORIGIN}/api/sign/session/${token}`),
      env as never,
      executionContext as never,
    );
    expect(session.status).toBe(200);
    return { id: created.id, token };
  }

  it('verifies an untouched chain when the owner opens the audit page', async () => {
    const created = await createdWithViewed();
    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('intact');
    expect(body.auditChain.keyed).toBe(true);
    expect(body.auditChain.chained).toBe(body.events.length);
    expect(body.auditChain.legacy).toBe(0);
  });

  it('reports the event where a row was edited', async () => {
    const created = await createdWithViewed();
    const events = eventRows(created.id);
    const target = events[1]!;
    db.sqlite.prepare(`UPDATE sign_events SET kind = 'forged' WHERE id = ?`).run(target.id);

    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('broken');
    expect(body.auditChain.brokenEventId).toBe(target.id);
    expect(body.auditChain.brokenAt).toBe(2);
  });

  it('reports the gap when a middle row is deleted', async () => {
    const created = await createdWithViewed();
    const events = eventRows(created.id);
    const removed = events[1]!;
    const next = events[2]!;
    db.sqlite.prepare('DELETE FROM sign_events WHERE id = ?').run(removed.id);

    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('broken');
    expect(body.auditChain.brokenEventId).toBe(next.id);
  });

  it('reports a reordered trail as broken', async () => {
    const created = await createdWithViewed();
    const events = eventRows(created.id);
    const first = events[0]!;
    const last = events[events.length - 1]!;
    const firstAt = first.at;
    const lastAt = last.at === firstAt ? firstAt + 1 : last.at;
    db.sqlite.prepare('UPDATE sign_events SET at = ? WHERE id = ?').run(lastAt, first.id);
    db.sqlite.prepare('UPDATE sign_events SET at = ? WHERE id = ?').run(firstAt, last.id);

    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('broken');
  });

  it('degrades gracefully for a document with no chain', async () => {
    const created = await createdWithViewed();
    db.sqlite
      .prepare('UPDATE sign_events SET prev_hash = NULL, chain_hash = NULL WHERE document_id = ?')
      .run(created.id);

    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('unchained');
    expect(body.auditChain.chained).toBe(0);
    expect(body.auditChain.legacy).toBe(body.events.length);
  });

  it('records events but reports them unverifiable without a key', async () => {
    env = testEnv(db, { DOCUMENTS: r2 }) as Env;
    const created = (await (await createDocument()).json()) as { id: string };
    const body = await detail(created.id);
    expect(body.auditChain.state).toBe('unchained');
    expect(body.auditChain.keyed).toBe(false);
    expect(body.auditChain.legacy).toBe(body.events.length);
  });
});
