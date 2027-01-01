// Legacy NIP-04 kind 4 read path.
//
// New private messages go out as NIP-17 gift wraps (src/lib/nip17.ts); there
// is no kind 4 send path and no silent fallback. Old kind 4 messages stay
// readable through this helper and the UI marks them as old kind 4.

export interface LegacyDirectMessageSigner {
  nip04?: {
    decrypt?: (senderPubkey: string, ciphertext: string) => Promise<string>;
  };
}

export async function decryptLegacyDirectMessage(
  signer: LegacyDirectMessageSigner | null | undefined,
  senderPubkey: string,
  ciphertext: string,
): Promise<string> {
  if (!signer?.nip04?.decrypt) {
    throw new Error('This signer cannot decrypt legacy NIP-04 messages.');
  }
  const plaintext = await signer.nip04.decrypt(senderPubkey, ciphertext);
  if (typeof plaintext !== 'string') {
    throw new Error('The signer returned an empty legacy message.');
  }
  return plaintext;
}

/** Errors that mean the signer is temporarily unavailable, so a decrypt loop should stop and offer retry. */
export function isSignerUnavailableError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';
  return code === 'timeout' || code === 'not_connected' || code === 'reconnecting' || code === 'session_closed';
}
