// Local WizardConnect wallet for exercising the nostr_nip06, nostr_wallet_key
// and nostr_cashaccount extensions.
//
// URL query options for tests:
//   ?mode=nip06 (default) | ?mode=dedicated | ?mode=cashaccount
//   ?account=<n>         NIP-06 account index (default 0)
//   ?category=<64 hex>   CashAccount category (default fixed test category)
//   ?rotation=<n>        CashAccount Nostr rotation (default 0)
//   ?network=<name>      CashAccount network (default mainnet)
//   ?stale=1             answer signing requests with binding_changed
//   ?xpub=1              also send an xpub path (must be rejected by the dapp)
//
// NIP-06 and CashAccount modes derive from a fixed test mnemonic. Dedicated
// mode generates a key that is not derived from the seed. No key leaves this
// page; the relay only carries encrypted WizardConnect messages.

import {
  chunkExtensionAdvertisement,
  initiateWalletRelay,
  peerSupportsChunk,
  type ProtocolMessage,
  type WalletRelayResult,
} from '@wizardconnect/core';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip04 } from 'nostr-tools';
import { decrypt as nip44Decrypt, encrypt as nip44Encrypt, getConversationKey } from 'nostr-tools/nip44';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const MAX_NIP06_ACCOUNT = 0x7fffffff;
const TEST_XPUB = 'xpub661MyMwAqRbcFkPHucMnrGNzDwb6teAX1RbKQmqtEF8kK3Z7LZ59qafCjB9eCRLiTVG3uxBxgKvRgbubRhqSKXnGGb1aoaqLrpMBDrVxga8';
const TEST_CASHACCOUNT_CATEGORY = '5a'.repeat(32);

const params = new URLSearchParams(window.location.search);
const rawMode = params.get('mode');
const identityMode: WalletIdentity['mode'] = rawMode === 'dedicated'
  ? 'dedicated'
  : rawMode === 'cashaccount'
    ? 'cashaccount'
    : 'nip06';
const rawAccount = Number(params.get('account') ?? '0');
const accountIndex = Number.isInteger(rawAccount) && rawAccount >= 0 && rawAccount <= MAX_NIP06_ACCOUNT
  ? rawAccount
  : 0;
const nip06Path = `m/44'/1237'/${accountIndex}'/0/0`;
const advertiseXpub = params.get('xpub') === '1';
const staleBinding = params.get('stale') === '1';
const cashAccountNetwork = (params.get('network') || 'mainnet').toLowerCase();
const cashAccountCategory = (params.get('category') || TEST_CASHACCOUNT_CATEGORY).toLowerCase();
const rawRotation = Number(params.get('rotation') ?? '0');
const cashAccountRotation = Number.isInteger(rawRotation) && rawRotation >= 0 && rawRotation <= MAX_NIP06_ACCOUNT
  ? rawRotation
  : 0;

interface WalletIdentity {
  secretKey: Uint8Array;
  pubkey: string;
  mode: 'nip06' | 'dedicated' | 'cashaccount';
  path: string | null;
  accountIndex: number | null;
  cashAccount: {
    network: string;
    category: string;
    rotation: number;
  } | null;
}

function deriveCashAccountKey(category: string, rotation: number): Uint8Array {
  const seed = mnemonicToSeedSync(TEST_MNEMONIC, '');
  const prefix = new TextEncoder().encode('CashAccounts/Nostr');
  const categoryBytes = hexToBytes(category);
  const data = new Uint8Array(prefix.length + categoryBytes.length);
  data.set(prefix, 0);
  data.set(categoryBytes, prefix.length);
  const scopedSeed = hmac(sha512, seed, data);
  const child = HDKey.fromMasterSeed(scopedSeed).derive(`m/44'/1237'/${rotation}'/0/0`);
  if (!child.privateKey) throw new Error('CashAccount Nostr derivation failed');
  return child.privateKey;
}

function deriveIdentity(): WalletIdentity {
  if (identityMode === 'dedicated') {
    // Random per page load, deliberately not derived from the BCH seed.
    const secretKey = generateSecretKey();
    return {
      secretKey,
      pubkey: getPublicKey(secretKey),
      mode: 'dedicated',
      path: null,
      accountIndex: null,
      cashAccount: null,
    };
  }
  if (identityMode === 'cashaccount') {
    const secretKey = deriveCashAccountKey(cashAccountCategory, cashAccountRotation);
    return {
      secretKey,
      pubkey: getPublicKey(secretKey),
      mode: 'cashaccount',
      path: null,
      accountIndex: null,
      cashAccount: {
        network: cashAccountNetwork,
        category: cashAccountCategory,
        rotation: cashAccountRotation,
      },
    };
  }
  const seed = mnemonicToSeedSync(TEST_MNEMONIC, '');
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(nip06Path);
  if (!child.privateKey) throw new Error('NIP-06 derivation failed');
  const secretKey = child.privateKey;
  return {
    secretKey,
    pubkey: getPublicKey(secretKey),
    mode: 'nip06',
    path: nip06Path,
    accountIndex,
    cashAccount: null,
  };
}

const identity = deriveIdentity();
document.getElementById('npub')!.textContent = nip19.npubEncode(identity.pubkey);
document.getElementById('pubkey')!.textContent = identity.pubkey;
document.getElementById('mode')!.textContent = identity.mode === 'dedicated'
  ? 'Dedicated wallet key (not derived from the BCH seed)'
  : identity.mode === 'cashaccount'
    ? `CashAccount-bound ${identity.cashAccount!.network}:${identity.cashAccount!.category.slice(0, 12)}… rotation ${identity.cashAccount!.rotation}`
    : `NIP-06 ${identity.path}`;
document.getElementById('title')!.textContent = identity.mode === 'dedicated'
  ? 'WizardConnect Dedicated Wallet Key'
  : identity.mode === 'cashaccount'
    ? 'WizardConnect CashAccount-bound Wallet'
    : 'WizardConnect NIP-06 Wallet';

const logEl = document.getElementById('log')!;
const statusEl = document.getElementById('status')!;
function log(message: string, lines: string[]): void {
  lines.push(`${new Date().toISOString().slice(11, 19)} ${message}`);
  if (lines.length > 120) lines.length = lines.length - 120;
  logEl.textContent = lines.join('\n');
}
const lines: string[] = [];
const setStatus = (text: string, cls = '') => {
  statusEl.textContent = text;
  statusEl.className = cls;
};

let relayResult: WalletRelayResult | null = null;
let readySent = false;
let messageListenerAttached = false;

function timeNow(): number {
  return Math.floor(Date.now() / 1000);
}

function relayWalletKey(uri: string): Uint8Array {
  const digest = sha256(new TextEncoder().encode(`${bytesToHex(identity.secretKey)}:wizardconnect:${uri}`));
  return digest;
}

function walletReadyMessage(): ProtocolMessage & Record<string, unknown> {
  if (!relayResult) throw new Error('not connected');
  const extension = identity.mode === 'dedicated'
    ? { nostr_wallet_key: { pubkey: identity.pubkey } }
    : identity.mode === 'cashaccount'
      ? {
          nostr_cashaccount: {
            network: identity.cashAccount!.network,
            category: identity.cashAccount!.category,
            rotation: identity.cashAccount!.rotation,
            pubkey: identity.pubkey,
          },
        }
      : { nostr_nip06: { pubkey: identity.pubkey, path: identity.path } };
  return {
    action: 'wallet_ready',
    supported_protocols: ['hdwalletv1'],
    wallet_name: identity.mode === 'dedicated'
      ? 'WizardConnect Dedicated Key Wallet'
      : identity.mode === 'cashaccount'
        ? `WizardConnect CashAccount Wallet (rotation ${identity.cashAccount!.rotation})`
        : `WizardConnect NIP-06 Wallet (account ${identity.accountIndex})`,
    wallet_icon: '',
    dapp_discovered: false,
    session: {
      hdwalletv1: {
        paths: advertiseXpub ? [{ name: 'receive', xpub: TEST_XPUB }] : [],
        extensions: extension,
      },
    },
    public_key: bytesToHex(relayResult.walletPublicKey),
    secret: relayResult.secret,
    extensions: { chunk: chunkExtensionAdvertisement() },
    time: timeNow(),
  };
}

async function sendWalletReady(): Promise<void> {
  if (!relayResult) return;
  await relayResult.client.relay(walletReadyMessage());
  readySent = true;
  log('sent wallet_ready', lines);
}

function publicKeyOfEvent(event: unknown): string {
  if (!event || typeof event !== 'object') throw new Error('missing event');
  const pubkey = (event as { pubkey?: unknown }).pubkey;
  if (typeof pubkey !== 'string') throw new Error('missing pubkey');
  return pubkey.toLowerCase();
}

async function handleRequest(message: ProtocolMessage & Record<string, unknown>): Promise<void> {
  const client = relayResult?.client;
  if (!client) return;
  const sequence = message.sequence;
  const action = message.action;

  if (action === 'dapp_ready') {
    if (typeof message.wallet_discovered === 'boolean' && !message.wallet_discovered) {
      readySent = false;
      await sendWalletReady();
    }
    if (client) {
      client.setPeerCapabilities({ chunk: peerSupportsChunk(message.extensions as Record<string, unknown> | undefined) });
    }
    return;
  }
  if (action === 'ping') {
    await client.relay({ action: 'pong', time: timeNow() });
    return;
  }
  if (action === 'disconnect') {
    log(`dapp disconnect: ${String(message.reason ?? '')}`, lines);
    return;
  }
  if (typeof sequence !== 'number' || !action.startsWith('nostr_')) return;

  const reply: ProtocolMessage & Record<string, unknown> = {
    action: action.replace(/_request$/, '_response'),
    sequence,
    time: timeNow(),
  };
  try {
    if (action === 'nostr_sign_event_request') {
      if (staleBinding) {
        reply.error = 'The CashAccount binding changed.';
        reply.errorCode = 'binding_changed';
        await client.relay(reply);
        return;
      }
      const event = message.event as {
        pubkey?: string;
        kind?: number;
        created_at?: number;
        tags?: string[][];
        content?: string;
      };
      if (!event || typeof event !== 'object') throw new Error('missing event');
      if (publicKeyOfEvent(event) !== identity.pubkey) throw new Error('pubkey does not match wallet identity');
      if (
        typeof event.kind !== 'number'
        || typeof event.created_at !== 'number'
        || typeof event.content !== 'string'
        || !Array.isArray(event.tags)
      ) {
        throw new Error('malformed event');
      }
      const signed = finalizeEvent(
        {
          kind: event.kind,
          created_at: event.created_at,
          tags: event.tags,
          content: event.content,
        },
        identity.secretKey,
      );
      reply.event = signed;
      log(`signed kind ${signed.kind} event ${signed.id.slice(0, 12)} "${signed.content.slice(0, 40)}"`, lines);
    } else if (action === 'nostr_nip44_encrypt_request') {
      const peer = String(message.peerPubkey ?? '');
      const plaintext = String(message.plaintext ?? '');
      const key = getConversationKey(identity.secretKey, peer);
      reply.ciphertext = nip44Encrypt(plaintext, key);
    } else if (action === 'nostr_nip44_decrypt_request') {
      const peer = String(message.peerPubkey ?? '');
      const ciphertext = String(message.ciphertext ?? '');
      const key = getConversationKey(identity.secretKey, peer);
      reply.plaintext = nip44Decrypt(ciphertext, key);
    } else if (action === 'nostr_nip04_encrypt_request') {
      const peer = String(message.peerPubkey ?? '');
      const plaintext = String(message.plaintext ?? '');
      reply.ciphertext = nip04.encrypt(identity.secretKey, peer, plaintext);
    } else if (action === 'nostr_nip04_decrypt_request') {
      const peer = String(message.peerPubkey ?? '');
      const ciphertext = String(message.ciphertext ?? '');
      reply.plaintext = nip04.decrypt(identity.secretKey, peer, ciphertext);
    } else {
      reply.error = `unsupported action ${action}`;
    }
  } catch (error) {
    reply.error = error instanceof Error ? error.message : String(error);
    log(`error ${action}: ${reply.error}`, lines);
  }
  await client.relay(reply);
}

async function connect(uri: string): Promise<void> {
  relayResult?.cleanup();
  relayResult = null;
  readySent = false;
  messageListenerAttached = false;
  setStatus('Connecting…');
  const walletPrivateKey = relayWalletKey(uri);
  let attached = false;
  relayResult = initiateWalletRelay((payload) => {
    const client = payload.client;
    if (!attached) {
      attached = true;
      messageListenerAttached = true;
      client.on('message', (message: ProtocolMessage) => {
        void handleRequest(message as ProtocolMessage & Record<string, unknown>).catch((error) => {
          log(`request error: ${error instanceof Error ? error.message : String(error)}`, lines);
        });
      });
    }
    if (payload.status.status === 'connected') {
      setStatus('Connected', 'ok');
      if (!readySent) void sendWalletReady().catch((error) => log(`wallet_ready error: ${String(error)}`, lines));
    } else if (payload.status.status === 'reconnecting') {
      setStatus('Reconnecting…');
    } else if (payload.status.status === 'disconnected' || payload.status.status === 'session_deleted') {
      setStatus('Disconnected', 'err');
      readySent = false;
    }
  }, { uri, walletPrivateKey });
  log(`connecting with ${identity.mode} identity`, lines);
}

const uriInput = document.getElementById('uri') as HTMLTextAreaElement;
document.getElementById('connect')!.addEventListener('click', () => {
  const uri = uriInput.value.trim();
  if (!uri.startsWith('wiz://') && !uri.toUpperCase().startsWith('WIZ://')) {
    setStatus('Enter a wiz:// connection URI', 'err');
    return;
  }
  connect(uri).catch((error) => {
    setStatus(error instanceof Error ? error.message : String(error), 'err');
  });
});

// Expose read-only test status for browser automation.
(window as typeof window & {
  __nip06Wallet?: {
    pubkey: string;
    npub: string;
    mode: WalletIdentity['mode'];
    path: string | null;
    accountIndex: number | null;
    cashAccount: WalletIdentity['cashAccount'];
    connected: () => boolean;
    readySent: () => boolean;
  };
}).__nip06Wallet = {
  pubkey: identity.pubkey,
  npub: nip19.npubEncode(identity.pubkey),
  mode: identity.mode,
  path: identity.path,
  accountIndex: identity.accountIndex,
  cashAccount: identity.cashAccount,
  connected: () => !!relayResult && messageListenerAttached,
  readySent: () => readySent,
};
