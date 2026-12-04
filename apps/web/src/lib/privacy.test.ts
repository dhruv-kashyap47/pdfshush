import { beforeEach, describe, expect, it, vi } from 'vitest';

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock('sonner', () => ({ toast: { info: toastInfo } }));

import {
  announceLocalProcessing,
  resetLocalProcessingAnnouncement,
} from './privacy.ts';

describe('local processing receipt', () => {
  beforeEach(() => {
    toastInfo.mockClear();
    resetLocalProcessingAnnouncement();
  });

  it('claims zero uploads only for work done in the tab', () => {
    announceLocalProcessing(3);
    expect(toastInfo).toHaveBeenCalledOnce();
    expect(toastInfo.mock.calls[0]?.[0]).toContain('0 bytes uploaded');
  });

  it('never claims zero uploads for an AI job', () => {
    announceLocalProcessing(3, false);
    expect(toastInfo).toHaveBeenCalledOnce();
    const message = String(toastInfo.mock.calls[0]?.[0]);
    expect(message).toContain('left this device');
    expect(message).not.toContain('0 bytes uploaded');
  });

  it('announces once per session regardless of the mode', () => {
    announceLocalProcessing(1, true);
    announceLocalProcessing(2, false);
    expect(toastInfo).toHaveBeenCalledOnce();
  });
});
