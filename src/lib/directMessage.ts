// Direct message encryption boundary.
//
// A private message must never be published as readable text. If the active
// signer cannot encrypt, or refuses, the send must fail and leave the text
// with the user.

export interface DirectMessageSigner {
  nip04?: {
    encrypt?: (peerPubkey: string, plaintext: string) => Promise<string>;
  };
}

export async function encryptDirectMessage(
  signer: DirectMessageSigner | null | undefined,
  peerPubkey: string,
  plaintext: string,
): Promise<string> {
  if (!signer?.nip04?.encrypt) {
    throw new Error('NIP-04 encryption is not available in the active signer. The message was not sent.');
  }
  const ciphertext = await signer.nip04.encrypt(peerPubkey, plaintext);
  if (typeof ciphertext !== 'string' || ciphertext.length === 0) {
    throw new Error('The signer returned an empty encrypted message. The message was not sent.');
  }
  return ciphertext;
}

/** Errors that mean the signer is temporarily unavailable, so a decrypt loop should stop and offer retry. */
export function isSignerUnavailableError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';
  return code === 'timeout' || code === 'not_connected' || code === 'reconnecting' || code === 'session_closed';
}
