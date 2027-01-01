import { describe, it, expect, vi } from 'vitest';
import { decryptLegacyDirectMessage, isSignerUnavailableError } from './directMessage';

describe('decryptLegacyDirectMessage', () => {
  it('returns plaintext from the active signer for old kind 4 events', async () => {
    const decrypt = vi.fn().mockResolvedValue('legacy secret');
    await expect(decryptLegacyDirectMessage({ nip04: { decrypt } }, 'peer', 'ciphertext')).resolves.toBe('legacy secret');
    expect(decrypt).toHaveBeenCalledWith('peer', 'ciphertext');
  });

  it('throws when the signer has no nip04 decryption', async () => {
    await expect(decryptLegacyDirectMessage(undefined, 'peer', 'ciphertext')).rejects.toThrow(/cannot decrypt legacy NIP-04/);
    await expect(decryptLegacyDirectMessage({}, 'peer', 'ciphertext')).rejects.toThrow(/cannot decrypt legacy NIP-04/);
  });

  it('propagates signer refusal instead of returning ciphertext', async () => {
    const decrypt = vi.fn().mockRejectedValue(new Error('user declined'));
    await expect(decryptLegacyDirectMessage({ nip04: { decrypt } }, 'peer', 'ciphertext')).rejects.toThrow('user declined');
  });

  it('rejects an empty result', async () => {
    const decrypt = vi.fn().mockResolvedValue(undefined);
    await expect(decryptLegacyDirectMessage({ nip04: { decrypt } }, 'peer', 'ciphertext')).rejects.toThrow(/empty legacy message/);
  });

  it('recognises signer-unavailable error codes', () => {
    expect(isSignerUnavailableError({ code: 'timeout' })).toBe(true);
    expect(isSignerUnavailableError({ code: 'not_connected' })).toBe(true);
    expect(isSignerUnavailableError(new Error('other'))).toBe(false);
  });
});
