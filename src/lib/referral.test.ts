import { beforeEach, describe, expect, it } from 'vitest';
import {
  captureReferral,
  REFERRAL_STORAGE_KEY,
  STAMP_STORAGE_KEY,
} from './referral';

const REF = 'a'.repeat(64);
const WIF = 'L' + '1'.repeat(51);

describe('captureReferral URL cleanup', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('keeps a plain anchor exactly as it was when removing ?ref=', () => {
    window.history.replaceState({}, '', `/?ref=${REF}#part`);
    captureReferral();

    expect(localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe(REF);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#part');
  });

  it('stores a stamp from the fragment and removes the stamp fragment', () => {
    window.history.replaceState({}, '', `/?ref=${REF}#stamp=${WIF}`);
    captureReferral();

    expect(localStorage.getItem(REFERRAL_STORAGE_KEY)).toBe(REF);
    expect(localStorage.getItem(STAMP_STORAGE_KEY)).toBe(WIF);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
  });

  it('keeps a plain anchor when removing an old query stamp', () => {
    window.history.replaceState({}, '', `/?ref=${REF}&stamp=${WIF}#part`);
    captureReferral();

    expect(localStorage.getItem(STAMP_STORAGE_KEY)).toBe(WIF);
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#part');
  });
});
