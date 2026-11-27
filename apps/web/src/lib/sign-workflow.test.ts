import { describe, expect, it } from 'vitest';
import {
  SIGN_LIMITS,
  SignApiError,
  clampFieldRect,
  describeSignError,
  formatDocumentStatus,
  formatSignerStatus,
  newOwnerToken,
  sha256Hex,
  signFileIssue,
} from './sign-workflow';

describe('sign workflow helpers', () => {
  it('guards the PDF, size and extension', () => {
    expect(signFileIssue({ name: 'contract.pdf', size: 1000 })).toBeUndefined();
    expect(signFileIssue({ name: 'contract.docx', size: 1000 })).toContain('PDF');
    expect(signFileIssue({ name: 'empty.pdf', size: 0 })).toContain('empty');
    expect(
      signFileIssue({ name: 'big.pdf', size: SIGN_LIMITS.maxFileBytes + 1 }),
    ).toContain('20 MB');
  });

  it('creates a 43-character base64url owner token', () => {
    const token = newOwnerToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newOwnerToken()).not.toBe(token);
  });

  it('hashes bytes with SHA-256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('clamps a field to its page', () => {
    const rect = clampFieldRect(0.95, 0.95, 0.4, 0.1);
    expect(rect.x).toBeCloseTo(0.6, 5);
    expect(rect.y).toBeCloseTo(0.9, 5);
    expect(rect.width).toBe(0.4);
    expect(rect.height).toBe(0.1);
    expect(clampFieldRect(-1, -1, 0.01, 0.01)).toEqual({
      x: 0,
      y: 0,
      width: 0.08,
      height: 0.04,
    });
  });

  it('names document and signer states honestly', () => {
    expect(formatDocumentStatus('signed')).toContain('ready to seal');
    expect(formatDocumentStatus('void')).toBe('Voided');
    expect(formatSignerStatus('pending')).toBe('Pending');
    expect(formatSignerStatus('declined')).toBe('Declined');
  });

  it('maps the stable server codes to actionable copy', () => {
    expect(describeSignError(new SignApiError(410, 'link_expired', 'gone'))).toContain(
      'expired',
    );
    expect(describeSignError(new SignApiError(503, 'sign_storage_unavailable', 'off'))).toContain(
      'not configured',
    );
    expect(describeSignError(new SignApiError(429, 'sign_daily_quota', 'quota'))).toContain(
      '00:00 UTC',
    );
  });
});
