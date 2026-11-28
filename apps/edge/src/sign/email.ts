/**
 * Sign-workflow email and housekeeping.
 *
 * Email is optional by design. With no `EMAIL` binding or `SIGN_FROM_EMAIL`,
 * the sender still gets copyable invite links and the document still works.
 * The queue is also optional: with no `SIGN_EMAIL_QUEUE`, the Cron sweep drains
 * the same outbox directly.
 */

import type { Env, MessageBatch } from '../env.js';
import {
  deleteDocumentRow,
  dueReminderSigners,
  dueRetention,
  expireDueDocuments,
  getOutbox,
  getSigners,
  insertOutbox,
  markOutboxError,
  markOutboxSent,
  pendingOutbox,
  type SignOutboxRow,
} from './store.js';
import { decryptToken } from './tokens.js';

/** A provider error can quote the recipient; keep addresses out of the log. */
function logSafe(value: string): string {
  return value
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .slice(0, 200);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface EmailPayload {
  to?: string;
  name?: string;
  link?: string;
  title?: string;
  expiresAt?: number;
  kind?: string;
}

/** A display string that cannot smuggle a header break into a subject. */
function headerSafe(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function emailCopy(payload: EmailPayload): { subject: string; text: string; html: string } {
  const title = payload.title?.trim() || 'a document';
  const name = payload.name?.trim() || 'there';
  const link = payload.link ?? '';
  const expiry = payload.expiresAt
    ? new Date(payload.expiresAt).toUTCString()
    : 'the date shown on the signing page';
  const reminder = payload.kind === 'reminder';
  const subjectTitle = headerSafe(title) || 'a document';
  const subject = reminder
    ? `Reminder: sign “${subjectTitle}”`
    : `Signature requested: “${subjectTitle}”`;
  const text = [
    `Hello ${name},`,
    '',
    reminder
      ? `This is a reminder that “${title}” is still waiting for your signature.`
      : `You have been asked to sign “${title}”.`,
    '',
    link ? `Open the signing page: ${link}` : 'Open the original signing email for your link.',
    '',
    `The link expires ${expiry}.`,
    '',
    'If you were not expecting this request, do not open the link.',
  ].join('\n');
  const html = `<p>Hello ${escapeHtml(name)},</p><p>${
    reminder
      ? `This is a reminder that “${escapeHtml(title)}” is still waiting for your signature.`
      : `You have been asked to sign “${escapeHtml(title)}”.`
  }</p>${link ? `<p><a href="${escapeHtml(link)}">Open the signing page</a></p>` : '<p>Open the original signing email for your link.</p>'}<p>The link expires ${escapeHtml(expiry)}.</p><p>If you were not expecting this request, do not open the link.</p>`;
  return { subject, text, html };
}

function emailReady(env: Env): boolean {
  return Boolean(env.EMAIL && env.SIGN_FROM_EMAIL?.trim());
}

/** Sends one outbox row, or records why it could not be sent. */
export async function deliverOutbox(env: Env, outboxId: string): Promise<'sent' | 'skipped' | 'failed'> {
  const row = await getOutbox(env.DB, outboxId);
  if (!row || row.sent_at !== null) return 'sent';
  // A corrupt or truncated payload must degrade to "this row cannot be sent",
  // not reject the whole queue batch (which would retry every message and
  // never drain the healthy ones).
  const payload = outboxPayload(row);
  if (!emailReady(env)) {
    await markOutboxError(env.DB, row.id, 'email_not_configured');
    return 'skipped';
  }
  if (!payload.to) {
    await markOutboxError(env.DB, row.id, 'missing_recipient');
    return 'skipped';
  }
  if (!payload.link && payload.kind !== 'void' && payload.kind !== 'sealed') {
    await markOutboxError(env.DB, row.id, 'missing_link');
    return 'skipped';
  }

  const copy = emailCopy(payload);
  try {
    await env.EMAIL!.send({
      to: payload.to,
      from: env.SIGN_FROM_EMAIL!,
      subject: copy.subject,
      text: copy.text,
      html: copy.html,
    });
    await markOutboxSent(env.DB, row.id, Date.now());
    return 'sent';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('sign email failed', { outboxId: row.id, message: logSafe(message) });
    await markOutboxError(env.DB, row.id, message);
    return 'failed';
  }
}

/** Queue when available, direct send otherwise. */
export async function dispatchOutbox(env: Env, outboxId: string): Promise<void> {
  if (env.SIGN_EMAIL_QUEUE) {
    try {
      await env.SIGN_EMAIL_QUEUE.send({ outboxId });
      return;
    } catch (error) {
      console.warn('sign queue send failed; trying direct', error);
    }
  }
  await deliverOutbox(env, outboxId);
}

/** Queue consumer: one retry per batch on a transport failure. */
export async function handleSignQueue(batch: MessageBatch<{ outboxId: string }>, env: Env): Promise<void> {
  const failed: typeof batch.messages = [];
  for (const message of batch.messages) {
    try {
      const outcome = await deliverOutbox(env, message.body.outboxId);
      if (outcome === 'failed') failed.push(message);
      else message.ack();
    } catch (error) {
      // A database or binding failure is retryable; a thrown exception from one
      // message must not stop the rest of the batch from being acknowledged.
      console.warn('sign outbox delivery threw', {
        outboxId: message.body.outboxId,
        error: logSafe(error instanceof Error ? error.message : String(error)),
      });
      failed.push(message);
    }
  }
  for (const message of failed) message.retry({ delaySeconds: 60 });
}

export async function drainOutbox(env: Env, limit = 20): Promise<number> {
  if (!emailReady(env)) return 0;
  const rows = await pendingOutbox(env.DB, limit);
  let sent = 0;
  for (const row of rows) {
    try {
      if ((await deliverOutbox(env, row.id)) === 'sent') sent += 1;
    } catch (error) {
      // One failed row must not stop the sweep from draining the rest.
      console.warn('sign outbox drain row failed', {
        outboxId: row.id,
        error: logSafe(error instanceof Error ? error.message : String(error)),
      });
    }
  }
  return sent;
}

/**
 * Inserts reminder rows for links that expire within `windowMs`. A link can only
 * be included when SIGN_TOKEN_KEY was configured; otherwise the reminder says to
 * open the original email, which is still true and still useful.
 */
export async function enqueueReminders(
  env: Env,
  now: number,
  windowMs = 3 * 24 * 60 * 60 * 1000,
): Promise<number> {
  if (!emailReady(env)) return 0;
  const signers = await dueReminderSigners(env.DB, now, windowMs);
  let queued = 0;
  for (const signer of signers) {
    if (!signer.email) continue;
    const token = await decryptToken(signer.token_enc, env.SIGN_TOKEN_KEY);
    const origin = env.WEB_ORIGIN?.trim().replace(/\/+$/, '');
    // An email needs an absolute URL. Without a configured origin the reminder
    // omits the link rather than sending a relative path the recipient cannot use.
    const link = token && origin ? `${origin}/sign/${token}` : undefined;
    const id = crypto.randomUUID();
    await insertOutbox(env.DB, {
      id,
      documentId: signer.document_id,
      signerId: signer.id,
      kind: 'reminder',
      createdAt: now,
      payload: {
        to: signer.email,
        name: signer.name,
        title: signer.title,
        expiresAt: signer.expires_at,
        kind: 'reminder',
        ...(link ? { link } : {}),
      },
    });
    await dispatchOutbox(env, id);
    queued += 1;
  }
  return queued;
}

/** Deletes retained documents from R2 and then their D1 rows. */
export async function purgeRetention(env: Env, now: number): Promise<number> {
  if (!env.DOCUMENTS) return 0;
  const rows = await dueRetention(env.DB, now);
  let deleted = 0;
  for (const row of rows) {
    const signers = await getSigners(env.DB, row.id);
    const keys = [
      row.original_key,
      ...(row.sealed_key ? [row.sealed_key] : []),
      ...signers.flatMap((signer) => [
        ...(signer.signature_key ? [signer.signature_key] : []),
        // Pre-0008 rows predate signature_key; keep cleaning the old convention.
        `sign/${row.id}/signature-${signer.id}.png`,
      ]),
    ];
    try {
      await env.DOCUMENTS.delete(keys);
      await deleteDocumentRow(env.DB, row.id);
      deleted += 1;
    } catch (error) {
      console.warn('sign retention delete failed', { id: row.id, error });
    }
  }
  return deleted;
}

/** The Cron housekeeping for the sign workflow. */
export async function cronSign(env: Env, now = Date.now()): Promise<{
  expired: number;
  reminders: number;
  emailed: number;
  purged: number;
}> {
  const expired = await expireDueDocuments(env.DB, now);
  const reminders = await enqueueReminders(env, now);
  const emailed = await drainOutbox(env);
  const purged = await purgeRetention(env, now);
  return { expired, reminders, emailed, purged };
}

export function outboxPayload(row: SignOutboxRow): EmailPayload {
  try {
    const parsed: unknown = JSON.parse(row.payload);
    // `JSON.parse` can return null, an array or a scalar; those are not a
    // payload and must read as "missing recipient" rather than throw on
    // `payload.to`.
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as EmailPayload)
      : {};
  } catch {
    return {};
  }
}
