// Recover the in-browser tip wallet from its encrypted Nostr backup.
//
// null means relays answered and there is no backup (or the backup was
// explicitly deleted). Every other failure throws, so init never creates a new
// wallet and overwrites a backup it could not read.

export const TIP_WALLET_D_TAG = 'bchnostr/tip-wallet';

export class TipWalletBackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TipWalletBackupError';
  }
}

export interface TipWalletBackupSigner {
  getPublicKey(): Promise<string>;
  nip44?: {
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

export interface TipWalletBackupEvent {
  content: string;
  created_at: number;
}

export interface TipWalletBackupQueryResult {
  event: TipWalletBackupEvent | null;
  relaysResponded: number;
}

/**
 * Query relays for the newest kind 30078 bchnostr/tip-wallet event.
 * relaysResponded counts only relays that reached EOSE.
 */
export async function queryTipWalletBackup(
  relays: string[],
  pubkey: string,
  timeoutMs = 8000,
): Promise<TipWalletBackupQueryResult> {
  let bestEvent: TipWalletBackupEvent | null = null;
  let relaysResponded = 0;

  await Promise.allSettled(
    relays.map(url => new Promise<void>(resolve => {
      try {
        const ws = new WebSocket(url);
        const subId = 'wif_' + Math.random().toString(36).slice(2, 8);
        let resolved = false;
        const done = () => {
          if (resolved) return;
          resolved = true;
          try { ws.close(); } catch { /* ignore */ }
          resolve();
        };

        ws.onopen = () => {
          ws.send(JSON.stringify(['REQ', subId, {
            kinds: [30078],
            authors: [pubkey],
            '#d': [TIP_WALLET_D_TAG],
            limit: 1,
          }]));
        };
        ws.onmessage = (msg) => {
          try {
            const data = JSON.parse(msg.data);
            if (data[0] === 'EVENT' && data[1] === subId) {
              const ev = data[2];
              if (ev && typeof ev.content === 'string' && typeof ev.created_at === 'number') {
                if (!bestEvent || ev.created_at > bestEvent.created_at) {
                  bestEvent = { content: ev.content, created_at: ev.created_at };
                }
              }
            }
            if (data[0] === 'EOSE' && data[1] === subId) {
              relaysResponded++;
              done();
            }
          } catch { /* ignore malformed relay message */ }
        };
        ws.onerror = () => done();
        ws.onclose = () => done();
        setTimeout(done, timeoutMs);
      } catch {
        resolve();
      }
    })),
  );

  return { event: bestEvent, relaysResponded };
}

export interface RecoverTipWalletOptions {
  signer: TipWalletBackupSigner | null | undefined;
  relays: string[];
  query?: (relays: string[], pubkey: string) => Promise<TipWalletBackupQueryResult>;
}

function requiredRelayAnswers(relayCount: number): number {
  return Math.min(relayCount, Math.max(2, Math.ceil(relayCount / 2)));
}

function notEnoughRelaysError(): TipWalletBackupError {
  return new TipWalletBackupError(
    'Not enough relays answered while checking for a saved tip wallet. Check your connection and retry.',
  );
}

export async function recoverTipWalletFromRelays({
  signer,
  relays,
  query = queryTipWalletBackup,
}: RecoverTipWalletOptions): Promise<string | null> {
  if (!signer) {
    throw new TipWalletBackupError('Log in to check for a saved tip wallet.');
  }
  const pubkey = await signer.getPublicKey();
  const result = await query(relays, pubkey);
  const needed = requiredRelayAnswers(relays.length);

  if (result.relaysResponded === 0) {
    throw new TipWalletBackupError(
      'No relay answered while checking for a saved tip wallet. Check your connection and retry.',
    );
  }
  if (!result.event) {
    if (result.relaysResponded < needed) throw notEnoughRelaysError();
    return null;
  }
  if (!signer.nip44?.decrypt) {
    throw new TipWalletBackupError(
      'A saved tip wallet exists, but this signer cannot decrypt it. Unlock or reconnect the signer and retry.',
    );
  }

  let wif: string;
  try {
    wif = await signer.nip44.decrypt(pubkey, result.event.content);
  } catch {
    throw new TipWalletBackupError(
      'A saved tip wallet exists, but it could not be decrypted. Unlock or reconnect the signer and retry.',
    );
  }
  if (!wif || wif === '__DELETED__') {
    if (result.relaysResponded < needed) throw notEnoughRelaysError();
    return null;
  }
  if (!/^[KL5][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(wif)) {
    throw new TipWalletBackupError(
      'The saved tip wallet backup has an invalid format. No new wallet was created.',
    );
  }
  return wif;
}
