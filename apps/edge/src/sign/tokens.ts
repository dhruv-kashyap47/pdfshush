/**
 * Sign-workflow tokens and at-rest protection.
 *
 * The lookup value is always a SHA-256 of the token, so a D1 dump cannot be
 * replayed as a set of live links. Reminders need the original token, so when
 * `SIGN_TOKEN_KEY` is set the token is also stored as AES-GCM ciphertext. With
 * no key the workflow still runs; reminders simply do not contain a link.
 */

import { randomToken, sha256Hex, toBase64Url } from '../lib/crypto.js';

const encoder = new TextEncoder();

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function keyFromHex(value: string | undefined): Promise<CryptoKey | null> {
  const hex = value?.trim() ?? '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function newSignToken(): string {
  return randomToken(32);
}

export function tokenHash(token: string): Promise<string> {
  return sha256Hex(`sign-token:${token}`);
}

export function ownerKey(ownerToken: string): Promise<string> {
  return sha256Hex(`sign-owner:${ownerToken}`);
}

export function ipHashFor(ip: string, documentId: string, pepper?: string): Promise<string> {
  return sha256Hex(`sign-ip:${pepper?.trim() ?? ''}:${ip}:${documentId}`);
}

/** Empty string when no valid key is configured. */
export async function encryptToken(token: string, hexKey: string | undefined): Promise<string> {
  const key = await keyFromHex(hexKey);
  if (!key) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(token)),
  );
  return `${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

export async function decryptToken(
  payload: string | null | undefined,
  hexKey: string | undefined,
): Promise<string | undefined> {
  if (!payload) return undefined;
  const [ivText, ciphertextText] = payload.split('.');
  if (!ivText || !ciphertextText) return undefined;
  const key = await keyFromHex(hexKey);
  if (!key) return undefined;
  try {
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(ivText) },
      key,
      fromBase64Url(ciphertextText),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    return undefined;
  }
}

/** A 64-hex SHA-256 value, or undefined when the client sent something else. */
export function readSha256(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined;
}

/** The owner header: random, long enough to be unguessable, never a cookie. */
export function readOwnerToken(value: string | undefined): string | undefined {
  const token = value?.trim() ?? '';
  return /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : undefined;
}
