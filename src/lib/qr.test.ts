import { describe, it, expect } from 'vitest';
import { qrDataUrl } from './qr';

describe('local QR helper', () => {
  it('encodes text as a local data URL without a network service', () => {
    const url = qrDataUrl('wiz://?p=test&s=secret', { cellSize: 3, margin: 2 });
    expect(url.startsWith('data:image/')).toBe(true);
    expect(url).not.toContain('qrserver');
  });
});
