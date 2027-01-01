import { describe, it, expect, vi } from 'vitest';
import { encryptDirectMessage } from './directMessage';

describe('encryptDirectMessage', () => {
  it('returns ciphertext from the active signer', async () => {
    const encrypt = vi.fn().mockResolvedValue('ciphertext');
    await expect(encryptDirectMessage({ nip04: { encrypt } }, 'peer', 'secret text')).resolves.toBe('ciphertext');
    expect(encrypt).toHaveBeenCalledWith('peer', 'secret text');
  });

  it('throws when the signer has no nip04 encryption', async () => {
    await expect(encryptDirectMessage(undefined, 'peer', 'secret text')).rejects.toThrow(/encryption is not available/);
    await expect(encryptDirectMessage({}, 'peer', 'secret text')).rejects.toThrow(/encryption is not available/);
  });

  it('throws and never returns readable text when encryption is refused', async () => {
    const encrypt = vi.fn().mockRejectedValue(new Error('user declined'));
    await expect(encryptDirectMessage({ nip04: { encrypt } }, 'peer', 'secret text')).rejects.toThrow('user declined');
  });

  it('throws when the signer returns an empty ciphertext', async () => {
    const encrypt = vi.fn().mockResolvedValue('');
    await expect(encryptDirectMessage({ nip04: { encrypt } }, 'peer', 'secret text')).rejects.toThrow(/empty encrypted message/);
  });
});
