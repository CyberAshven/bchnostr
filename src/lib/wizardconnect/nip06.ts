// WizardConnect Nostr sign-in.
//
// A BCH wallet advertises either:
//   nostr_wallet_key: { pubkey: "<64 hex>" }
//     A dedicated wallet-held key that is not derived from the BCH seed. This
//     is the privacy-preferred mode because signing stays in the wallet without
//     linking the Nostr identity to the wallet's on-chain seed.
//   nostr_nip06: { pubkey: "<64 hex>", path: "m/44'/1237'/<account>'/0/0" }
//     A NIP-06 identity derived from the wallet seed. Account 0 is the default;
//     non-zero accounts let a wallet offer separate personas, but all remain
//     tied to the seed.
//
// Requests are signed and encrypted inside the wallet. The browser only
// receives the public identity and signatures.
//
// The standard hdwalletv1 handshake may include named xpubs in the wallet's
// session paths. Such xpub-bearing sessions are rejected before signing so
// xpubs never share a Nostr login session. Wallets must send `paths: []`. The
// library session cache is disabled because it would persist xpub paths in
// localStorage.
//
// Request / response actions (ProtocolMessage with sequence + time):
//   nostr_sign_event_request  { event: UnsignedEvent }
//     → nostr_sign_event_response { event: SignedEvent }
//   nostr_nip44_encrypt_request { peerPubkey, plaintext }
//     → nostr_nip44_encrypt_response { ciphertext }
//   nostr_nip44_decrypt_request { peerPubkey, ciphertext }
//     → nostr_nip44_decrypt_response { plaintext }
//   nostr_nip04_encrypt_request { peerPubkey, plaintext }
//     → nostr_nip04_encrypt_response { ciphertext }
//   nostr_nip04_decrypt_request { peerPubkey, ciphertext }
//     → nostr_nip04_decrypt_response { plaintext }
// Any response may carry { error: "message" } instead of the result field.

import {
  initiateDappRelay,
  type DappRelayOptions,
  type DappRelayResult,
  type Hdwalletv1Session,
  type ProtocolMessage,
  type RelayClient,
  type WalletReadyMessage,
} from '@wizardconnect/core';
import { DappConnectionManager } from '@wizardconnect/dapp';
import { verifyEvent, type Event, type UnsignedEvent } from 'nostr-tools';
import {
  CashAccountVerificationError,
  NOSTR_CASHACCOUNT_EXTENSION,
  migrateCashAccountLocalState,
  parseCashAccountExtension,
  parseStoredCashAccountSession,
  resolveCashAccountBinding,
  type CashAccountBinding,
  type CashAccountExtension,
  type CashAccountStorage,
  type StoredCashAccountSession,
} from '../cashaccount';

export { NOSTR_CASHACCOUNT_EXTENSION };
export type { CashAccountBinding, CashAccountExtension, StoredCashAccountSession };

export const NOSTR_NIP06_EXTENSION = 'nostr_nip06';
export const NOSTR_WALLET_KEY_EXTENSION = 'nostr_wallet_key';
export const NIP06_IDENTITY_PATH = "m/44'/1237'/0'/0/0";
export const NIP06_MAX_ACCOUNT = 0x7fffffff;
export const WIZARD_XPUB_PATHS_ERROR = 'This wallet sent xpub paths with the Nostr login. For privacy, the wallet must send an empty paths list for Nostr sign-in, or use a separate wallet/key.';
export const WIZARD_NO_NOSTR_EXTENSION_ERROR = 'This wallet does not advertise a supported Nostr signer extension (nostr_wallet_key, nostr_nip06 or nostr_cashaccount). Update the wallet or use another sign-in method.';

const STORAGE_KEY = 'bchnostr:wizardconnect-nip06';
const LEGACY_SESSION_KEY = 'wizardconnect-session';
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const RECONNECT_WAIT_MS = 8_000;
const DISCONNECT_TIMEOUT_MS = 2_000;
const HEX64 = /^[0-9a-f]{64}$/;

export type WizardConnectStatus =
  | 'idle'
  | 'pairing'
  | 'connecting'
  | 'verifying'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export type WalletNostrIdentitySource = 'nip06' | 'dedicated' | 'cashaccount';

export interface WizardConnectNip06State {
  status: WizardConnectStatus;
  uri: string | null;
  qrUri: string | null;
  walletName: string | null;
  walletIcon: string | null;
  pubkey: string | null;
  identitySource: WalletNostrIdentitySource | null;
  identityPath: string | null;
  accountIndex: number | null;
  cashAccount: StoredCashAccountSession | null;
  error: string | null;
}

export interface StoredWizardConnectSession {
  // Dapp relay credentials. No xpub paths are persisted.
  privateKey: string;
  secret: string;
  walletPublicKey: string;
  walletName?: string;
  walletIcon?: string;
  pubkey: string;
  identitySource?: WalletNostrIdentitySource;
  identityPath?: string | null;
  cashAccount?: StoredCashAccountSession;
  createdAt: number;
}

export interface NostrNip06Extension {
  pubkey: string;
  path: string;
}

export interface NostrWalletKeyExtension {
  pubkey: string;
}

export interface WalletNostrIdentity {
  pubkey: string;
  source: WalletNostrIdentitySource;
  path: string | null;
  accountIndex: number | null;
  cashAccount: CashAccountExtension | null;
}

export type WizardConnectRequestErrorCode =
  | 'timeout'
  | 'not_connected'
  | 'reconnecting'
  | 'session_closed'
  | 'wallet_error'
  | 'binding_changed';

export class WizardConnectRequestError extends Error {
  readonly code: WizardConnectRequestErrorCode;

  constructor(message: string, code: WizardConnectRequestErrorCode) {
    super(message);
    this.name = 'WizardConnectRequestError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readExtensionValue(
  msg: Pick<WalletReadyMessage, 'session' | 'extensions'>,
  name: string,
): unknown {
  const session = msg.session?.['hdwalletv1'];
  const sessionExtensions = isRecord(session)
    ? (session as Partial<Hdwalletv1Session>).extensions
    : undefined;
  return (isRecord(sessionExtensions) ? sessionExtensions[name] : undefined)
    ?? (isRecord(msg.extensions) ? msg.extensions[name] : undefined);
}

function validPubkey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const pubkey = value.toLowerCase();
  if (!HEX64.test(pubkey) || /^0+$/.test(pubkey)) return null;
  return pubkey;
}

/**
 * Parse standard NIP-06 account paths: m/44'/1237'/<account>'/0/0.
 * The account is a non-negative BIP-32 hardened index.
 */
export function parseNip06Path(path: unknown): { path: string; accountIndex: number } | null {
  if (typeof path !== 'string') return null;
  const match = /^m\/44'\/1237'\/(0|[1-9][0-9]*)'\/0\/0$/.exec(path);
  if (!match) return null;
  const accountIndex = Number(match[1]);
  if (!Number.isSafeInteger(accountIndex) || accountIndex < 0 || accountIndex > NIP06_MAX_ACCOUNT) {
    return null;
  }
  return { path, accountIndex };
}

/**
 * True when the wallet advertises any hdwalletv1 xpub paths. The Nostr login
 * rejects such sessions before accepting or storing the login identity.
 */
export function walletReadyHasXpubPaths(
  msg: Pick<WalletReadyMessage, 'session'>,
): boolean {
  const session = msg.session?.['hdwalletv1'];
  if (!isRecord(session)) return false;
  const paths = session.paths;
  if (paths === undefined || paths === null) return false;
  if (!Array.isArray(paths)) return true;
  return paths.length > 0;
}

/** Read and validate the wallet's NIP-06 extension advertisement. */
export function parseNostrNip06Extension(
  msg: Pick<WalletReadyMessage, 'session' | 'extensions'>,
): NostrNip06Extension | null {
  const extension = readExtensionValue(msg, NOSTR_NIP06_EXTENSION);
  if (!isRecord(extension)) return null;
  const pubkey = validPubkey(extension.pubkey);
  if (!pubkey) return null;
  const rawPath = extension.path === undefined ? NIP06_IDENTITY_PATH : extension.path;
  const parsed = parseNip06Path(rawPath);
  if (!parsed) return null;
  return { pubkey, path: parsed.path };
}

/** Read and validate a dedicated wallet-held key advertisement. */
export function parseNostrWalletKeyExtension(
  msg: Pick<WalletReadyMessage, 'session' | 'extensions'>,
): NostrWalletKeyExtension | null {
  const extension = readExtensionValue(msg, NOSTR_WALLET_KEY_EXTENSION);
  if (!isRecord(extension)) return null;
  const pubkey = validPubkey(extension.pubkey);
  if (!pubkey) return null;
  // A dedicated key has no seed derivation path. Reject a path-bearing
  // advertisement so a seed-derived key cannot masquerade as dedicated.
  if (typeof extension.path === 'string' && extension.path.length > 0) return null;
  return { pubkey };
}

/** Read and validate a CashAccounts v2 bound key advertisement. */
export function parseNostrCashAccountExtension(
  msg: Pick<WalletReadyMessage, 'session' | 'extensions'>,
): CashAccountExtension | null {
  return parseCashAccountExtension(readExtensionValue(msg, NOSTR_CASHACCOUNT_EXTENSION));
}

/**
 * Resolve the wallet's Nostr identity. A dedicated wallet key wins when it is
 * advertised together with a seed-derived extension because it is not tied to
 * the BCH seed. Otherwise a CashAccount-bound key wins over plain NIP-06,
 * because it carries the stronger CashAccount identity binding.
 */
export function resolveWalletNostrIdentity(
  msg: Pick<WalletReadyMessage, 'session' | 'extensions'>,
): WalletNostrIdentity | null {
  const dedicated = parseNostrWalletKeyExtension(msg);
  if (dedicated) {
    return {
      pubkey: dedicated.pubkey,
      source: 'dedicated',
      path: null,
      accountIndex: null,
      cashAccount: null,
    };
  }
  const cashAccount = parseNostrCashAccountExtension(msg);
  if (cashAccount) {
    return {
      pubkey: cashAccount.pubkey,
      source: 'cashaccount',
      path: null,
      accountIndex: null,
      cashAccount,
    };
  }
  const nip06 = parseNostrNip06Extension(msg);
  if (nip06) {
    const parsed = parseNip06Path(nip06.path);
    return {
      pubkey: nip06.pubkey,
      source: 'nip06',
      path: nip06.path,
      accountIndex: parsed?.accountIndex ?? null,
      cashAccount: null,
    };
  }
  return null;
}

/** Verify the wallet signed exactly the event the dapp asked for. */
export function validateSignedEvent(
  unsigned: UnsignedEvent,
  response: unknown,
): Event {
  if (!isRecord(response) || !isRecord(response.event)) {
    throw new Error('The wallet returned an invalid signed event.');
  }
  const signed = response.event as unknown as Event;
  if (
    typeof signed.id !== 'string' ||
    typeof signed.sig !== 'string' ||
    typeof signed.pubkey !== 'string' ||
    typeof signed.kind !== 'number' ||
    typeof signed.created_at !== 'number' ||
    typeof signed.content !== 'string' ||
    !Array.isArray(signed.tags)
  ) {
    throw new Error('The wallet returned an invalid signed event.');
  }
  if (signed.pubkey !== unsigned.pubkey) {
    throw new Error('The wallet signed with a different pubkey than the active NIP-06 identity.');
  }
  if (
    signed.kind !== unsigned.kind ||
    signed.created_at !== unsigned.created_at ||
    signed.content !== unsigned.content ||
    JSON.stringify(signed.tags) !== JSON.stringify(unsigned.tags)
  ) {
    throw new Error('The wallet changed the event content before signing.');
  }
  // Verify a clean copy so a cached verification symbol on the object cannot
  // bypass the real signature check.
  const clean: Event = {
    id: signed.id,
    pubkey: signed.pubkey,
    created_at: signed.created_at,
    kind: signed.kind,
    tags: signed.tags,
    content: signed.content,
    sig: signed.sig,
  };
  if (!verifyEvent(clean)) {
    throw new Error('The wallet returned an event with an invalid signature.');
  }
  return clean;
}

/** Remove the upstream WizardConnect cache that stored xpub paths. */
export function clearLegacyWizardConnectSession(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_SESSION_KEY);
    }
  } catch {
    // ignore
  }
}

if (typeof localStorage !== 'undefined') {
  clearLegacyWizardConnectSession();
}

interface PendingRequest {
  resolve: (response: ProtocolMessage) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type Listener = (state: WizardConnectNip06State) => void;
type RelayCallback = Parameters<typeof initiateDappRelay>[0];
type ExistingCredentials = {
  privateKey: string;
  secret: string;
  walletPublicKey: string;
};
type StorageLike = CashAccountStorage;

export interface WizardConnectSessionDeps {
  createManager: (dappName: string, dappIcon: string) => DappConnectionManager;
  initiateRelay: (
    callback: RelayCallback,
    options?: { existingCredentials?: ExistingCredentials },
  ) => DappRelayResult;
  storage: StorageLike;
  iconUrl: () => string;
  now: () => number;
  cashAccountResolver: (binding: CashAccountExtension) => Promise<CashAccountBinding>;
}

const memoryStorage = (): StorageLike => {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
    get length() { return values.size; },
    key: (index) => [...values.keys()][index] ?? null,
  };
};

/** Comma-separated relay override for local interop tests and self-hosting. */
function configuredRelayUrls(): string[] | undefined {
  const raw = import.meta.env.VITE_WIZARDCONNECT_RELAY_URLS;
  if (typeof raw !== 'string') return undefined;
  const urls = raw
    .split(',')
    .map((url) => url.trim())
    .filter((url) => /^wss?:\/\//i.test(url));
  return urls.length > 0 ? urls : undefined;
}

function defaultDeps(): WizardConnectSessionDeps {
  const storage: StorageLike = typeof localStorage !== 'undefined' ? localStorage : memoryStorage();
  return {
    createManager: (dappName, dappIcon) =>
      new DappConnectionManager(dappName, dappIcon, { session: false }),
    initiateRelay: (callback, options) => {
      const explicitRelayUrls = configuredRelayUrls();
      const relayOptions: DappRelayOptions = {
        ...(options ?? {}),
        ...(explicitRelayUrls ? { explicitRelayUrls } : {}),
      };
      return initiateDappRelay(callback, relayOptions);
    },
    storage,
    iconUrl: () =>
      typeof window === 'undefined' ? '' : `${window.location.origin}/icons/icon-512x512.png`,
    now: () => Date.now(),
    cashAccountResolver: (binding) => resolveCashAccountBinding(binding, { storage }),
  };
}

const INITIAL_STATE: WizardConnectNip06State = {
  status: 'idle',
  uri: null,
  qrUri: null,
  walletName: null,
  walletIcon: null,
  pubkey: null,
  identitySource: null,
  identityPath: null,
  accountIndex: null,
  cashAccount: null,
  error: null,
};

type RestoreResult = { pubkey: string; walletName?: string };

export class WizardConnectNip06Session {
  private readonly deps: WizardConnectSessionDeps;
  private manager: DappConnectionManager | null = null;
  private relay: DappRelayResult | null = null;
  private client: RelayClient | null = null;
  private pending = new Map<string, PendingRequest>();
  private listeners = new Set<Listener>();
  private state: WizardConnectNip06State = { ...INITIAL_STATE };
  private identityPubkey: string | null = null;
  private identitySource: WalletNostrIdentitySource | null = null;
  private identityPath: string | null = null;
  private identityAccountIndex: number | null = null;
  private identityCashAccount: StoredCashAccountSession | null = null;
  private expectedPubkey: string | null = null;
  private currentPairingKey: string | null = null;
  private walletReadySeen = false;
  private isRestoredSession = false;
  private generation = 0;
  private restorePromise: Promise<RestoreResult | null> | null = null;
  private restoreKey: string | null = null;

  constructor(deps: Partial<WizardConnectSessionDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  getState(): WizardConnectNip06State {
    return { ...this.state };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => this.listeners.delete(listener);
  }

  getIdentityPubkey(): string | null {
    return this.identityPubkey;
  }

  private setState(next: WizardConnectNip06State): void {
    this.state = next;
    for (const listener of this.listeners) {
      try { listener({ ...next }); } catch { /* isolate listeners */ }
    }
  }

  private readStoredSession(): StoredWizardConnectSession | null {
    try {
      const raw = this.deps.storage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      if (
        typeof parsed.privateKey !== 'string' ||
        !parsed.privateKey ||
        typeof parsed.secret !== 'string' ||
        !parsed.secret ||
        typeof parsed.walletPublicKey !== 'string' ||
        !HEX64.test(parsed.walletPublicKey.toLowerCase()) ||
        typeof parsed.pubkey !== 'string' ||
        !HEX64.test(parsed.pubkey.toLowerCase())
      ) {
        return null;
      }
      let identitySource: WalletNostrIdentitySource;
      let identityPath: string | null;
      let cashAccount: StoredCashAccountSession | undefined;
      if (parsed.identitySource === 'dedicated') {
        identitySource = 'dedicated';
        identityPath = null;
      } else if (parsed.identitySource === 'nip06' || parsed.identitySource === undefined) {
        identitySource = 'nip06';
        if (parsed.identityPath === undefined || parsed.identityPath === null) {
          identityPath = NIP06_IDENTITY_PATH;
        } else {
          const parsedPath = parseNip06Path(parsed.identityPath);
          if (!parsedPath) return null;
          identityPath = parsedPath.path;
        }
      } else if (parsed.identitySource === 'cashaccount') {
        identitySource = 'cashaccount';
        identityPath = null;
        const storedCashAccount = parseStoredCashAccountSession(parsed.cashAccount, parsed.pubkey);
        if (!storedCashAccount) return null;
        cashAccount = storedCashAccount;
      } else {
        return null;
      }
      return {
        privateKey: parsed.privateKey,
        secret: parsed.secret,
        walletPublicKey: parsed.walletPublicKey.toLowerCase(),
        walletName: typeof parsed.walletName === 'string' ? parsed.walletName : undefined,
        walletIcon: typeof parsed.walletIcon === 'string' ? parsed.walletIcon : undefined,
        pubkey: parsed.pubkey.toLowerCase(),
        identitySource,
        identityPath,
        ...(cashAccount ? { cashAccount } : {}),
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : this.deps.now(),
      };
    } catch {
      return null;
    }
  }

  private writeStoredSession(session: StoredWizardConnectSession): void {
    try {
      this.deps.storage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Storage full or private mode: the live session still works in memory.
    }
  }

  private clearStoredSession(): void {
    try { this.deps.storage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    try { this.deps.storage.removeItem(LEGACY_SESSION_KEY); } catch { /* ignore */ }
  }

  private startRelay(
    existingCredentials: ExistingCredentials | undefined,
    isRestored: boolean,
  ): DappRelayResult {
    const manager = this.deps.createManager('BCHNostr', this.deps.iconUrl());
    this.manager = manager;
    this.walletReadySeen = false;
    this.isRestoredSession = isRestored;

    const relay = this.deps.initiateRelay(
      (update) => {
        if (this.manager !== manager) return;
        const client = update.client;
        if (client) this.client = client;
        manager.updateConnection(client, update.status);
        const status = update.status.status;
        if (status === 'connected') {
          if (this.identityPubkey && this.walletReadySeen) {
            this.setState({ ...this.state, status: 'connected', error: null });
          }
        } else if (status === 'reconnecting' && this.identityPubkey) {
          this.setState({ ...this.state, status: 'reconnecting', error: null });
        } else if ((status === 'disconnected' || status === 'session_deleted') && this.identityPubkey) {
          this.setState({
            ...this.state,
            status: 'disconnected',
            error: update.status.error ?? 'The WizardConnect relay disconnected.',
          });
        }
      },
      existingCredentials ? { existingCredentials } : undefined,
    );

    this.relay = relay;
    this.client = relay.client;
    this.currentPairingKey = relay.credentials.privateKey;
    manager.on('walletready', (msg) => {
      if (this.manager !== manager) return;
      this.walletReadySeen = true;
      this.handleWalletReady(msg, relay);
    });
    manager.on('messagereceived', (msg) => {
      if (this.manager !== manager) return;
      this.handleMessage(msg);
    });
    manager.on('disconnect', (reason, message) => {
      if (this.manager !== manager) return;
      this.handleDisconnect(message || `Wallet disconnected (${String(reason)}).`);
    });
    manager.on('reconnecting', () => {
      if (this.manager !== manager) return;
      if (this.identityPubkey) {
        this.setState({ ...this.state, status: 'reconnecting', error: null });
      }
    });
    return relay;
  }

  /** Start a fresh pairing. Show state.qrUri as a locally generated QR code. */
  async pair(): Promise<void> {
    this.generation++;
    this.teardown();
    clearLegacyWizardConnectSession();
    this.expectedPubkey = null;
    this.identityPubkey = null;
    this.identitySource = null;
    this.identityPath = null;
    this.identityAccountIndex = null;
    this.identityCashAccount = null;
    this.currentPairingKey = null;
    this.isRestoredSession = false;
    try {
      const relay = this.startRelay(undefined, false);
      this.setState({
        status: 'pairing',
        uri: relay.uri,
        qrUri: relay.qrUri || relay.uri,
        walletName: null,
        walletIcon: null,
        pubkey: null,
        identitySource: null,
        identityPath: null,
        accountIndex: null,
        cashAccount: null,
        error: null,
      });
    } catch (e) {
      this.setState({
        ...INITIAL_STATE,
        status: 'error',
        error: e instanceof Error ? e.message : 'Could not start WizardConnect.',
      });
    }
  }

  private isRunningFor(stored: StoredWizardConnectSession): boolean {
    return (
      this.manager !== null &&
      this.currentPairingKey === stored.privateKey &&
      this.expectedPubkey === stored.pubkey &&
      this.identityPubkey === stored.pubkey &&
      (this.state.status === 'connecting' ||
        this.state.status === 'verifying' ||
        this.state.status === 'connected' ||
        this.state.status === 'reconnecting')
    );
  }

  /**
   * Restore a saved NIP-06 login from its pairing credentials. Returns the
   * stored identity immediately while the encrypted relay reconnects. A live
   * session for the same pairing is reused and concurrent calls share one
   * restore promise.
   */
  async restore(): Promise<RestoreResult | null> {
    const stored = this.readStoredSession();
    if (!stored) return null;
    if (this.isRunningFor(stored)) {
      return { pubkey: stored.pubkey, walletName: this.state.walletName ?? stored.walletName };
    }
    const key = `${stored.privateKey}:${stored.pubkey}`;
    if (this.restorePromise && this.restoreKey === key) {
      return this.restorePromise;
    }
    const promise = this.doRestore(stored).finally(() => {
      if (this.restorePromise === promise) {
        this.restorePromise = null;
        this.restoreKey = null;
      }
    });
    this.restorePromise = promise;
    this.restoreKey = key;
    return promise;
  }

  private async doRestore(stored: StoredWizardConnectSession): Promise<RestoreResult | null> {
    const gen = ++this.generation;
    this.teardown();
    if (gen !== this.generation) return null;
    this.expectedPubkey = stored.pubkey;
    this.identityPubkey = stored.pubkey;
    this.identitySource = stored.identitySource ?? 'nip06';
    this.identityPath = this.identitySource === 'cashaccount'
      ? null
      : (stored.identityPath === undefined ? NIP06_IDENTITY_PATH : stored.identityPath);
    this.identityAccountIndex = this.identityPath
      ? parseNip06Path(this.identityPath)?.accountIndex ?? null
      : null;
    this.identityCashAccount = this.identitySource === 'cashaccount'
      ? stored.cashAccount ?? null
      : null;
    this.currentPairingKey = null;

    let cashAccount = this.identityCashAccount;
    if (this.identitySource === 'cashaccount') {
      if (!cashAccount) {
        this.clearStoredSession();
        this.setState({
          ...INITIAL_STATE,
          status: 'error',
          walletName: stored.walletName ?? null,
          walletIcon: stored.walletIcon ?? null,
          pubkey: stored.pubkey,
          identitySource: 'cashaccount',
          error: 'The saved CashAccount binding metadata is missing. Pair the wallet again.',
        });
        return null;
      }
      try {
        const verified = await this.deps.cashAccountResolver(cashAccount);
        if (gen !== this.generation) return null;
        cashAccount = {
          network: verified.network,
          category: verified.category,
          rotation: verified.rotation,
          pubkey: verified.pubkey,
          identifier: verified.identifier,
          txid: verified.txid,
          spend: verified.spend,
          retiredBindings: verified.retiredBindings,
        };
        this.identityCashAccount = cashAccount;
        migrateCashAccountLocalState(this.deps.storage, verified, this.deps.now());
        this.writeStoredSession({
          ...stored,
          identitySource: 'cashaccount',
          identityPath: null,
          cashAccount,
        });
      } catch (e) {
        if (gen !== this.generation) return null;
        const message = e instanceof Error ? e.message : 'Could not verify the CashAccount binding.';
        if (e instanceof CashAccountVerificationError
          && (e.code === 'binding_changed' || e.code === 'not_found' || e.code === 'not_confirmed')) {
          this.clearStoredSession();
        }
        this.identityPubkey = stored.pubkey;
        this.setState({
          ...INITIAL_STATE,
          status: 'error',
          walletName: stored.walletName ?? null,
          walletIcon: stored.walletIcon ?? null,
          pubkey: stored.pubkey,
          identitySource: 'cashaccount',
          cashAccount,
          error: message,
        });
        return null;
      }
    }

    const identityState = {
      identitySource: this.identitySource,
      identityPath: this.identityPath,
      accountIndex: this.identityAccountIndex,
      cashAccount,
    };
    try {
      this.startRelay({
        privateKey: stored.privateKey,
        secret: stored.secret,
        walletPublicKey: stored.walletPublicKey,
      }, true);
      this.setState({
        status: 'connecting',
        uri: null,
        qrUri: null,
        walletName: stored.walletName ?? null,
        walletIcon: stored.walletIcon ?? null,
        pubkey: stored.pubkey,
        ...identityState,
        error: null,
      });
      return { pubkey: stored.pubkey, walletName: stored.walletName };
    } catch (e) {
      this.identityPubkey = stored.pubkey;
      this.setState({
        ...INITIAL_STATE,
        status: 'error',
        walletName: stored.walletName ?? null,
        walletIcon: stored.walletIcon ?? null,
        pubkey: stored.pubkey,
        ...identityState,
        error: e instanceof Error ? e.message : 'Could not restore WizardConnect.',
      });
      return { pubkey: stored.pubkey, walletName: stored.walletName };
    }
  }

  private handleWalletReady(msg: WalletReadyMessage, relay: DappRelayResult): void {
    if (this.manager === null || this.relay !== relay) return;
    const identity = resolveWalletNostrIdentity(msg);
    if (!identity) {
      this.fail(WIZARD_NO_NOSTR_EXTENSION_ERROR);
      return;
    }
    if (walletReadyHasXpubPaths(msg)) {
      this.fail(WIZARD_XPUB_PATHS_ERROR);
      return;
    }
    if (this.expectedPubkey && identity.pubkey !== this.expectedPubkey) {
      this.fail('The wallet returned a different Nostr identity than the saved login.');
      return;
    }
    if (identity.source === 'cashaccount' && identity.cashAccount) {
      const manager = this.manager;
      const gen = this.generation;
      this.identityPubkey = identity.pubkey;
      this.identitySource = identity.source;
      this.identityPath = null;
      this.identityAccountIndex = null;
      this.identityCashAccount = null;
      this.setState({
        status: 'verifying',
        uri: null,
        qrUri: null,
        walletName: msg.wallet_name || this.manager?.walletName || 'BCH Wallet',
        walletIcon: msg.wallet_icon || this.manager?.walletIcon || null,
        pubkey: identity.pubkey,
        identitySource: 'cashaccount',
        identityPath: null,
        accountIndex: null,
        cashAccount: null,
        error: null,
      });
      void this.verifyCashAccountWalletReady(msg, relay, manager, gen, identity.cashAccount);
      return;
    }
    this.applyWalletReady(msg, relay, identity, null);
  }

  private async verifyCashAccountWalletReady(
    msg: WalletReadyMessage,
    relay: DappRelayResult,
    manager: DappConnectionManager,
    gen: number,
    extension: CashAccountExtension,
  ): Promise<void> {
    let verified: CashAccountBinding;
    try {
      verified = await this.deps.cashAccountResolver(extension);
    } catch (e) {
      if (this.manager !== manager || this.relay !== relay || this.generation !== gen) return;
      const message = e instanceof Error ? e.message : 'Could not verify the CashAccount binding.';
      if (e instanceof CashAccountVerificationError
        && (e.code === 'binding_changed' || e.code === 'not_found' || e.code === 'not_confirmed')) {
        this.clearStoredSession();
      }
      this.clearIdentity();
      this.fail(message);
      return;
    }
    if (this.manager !== manager || this.relay !== relay || this.generation !== gen) return;
    if (this.expectedPubkey && verified.pubkey !== this.expectedPubkey) {
      this.clearIdentity();
      this.fail('The CashAccount resolver returned a different Nostr key than the saved login.');
      return;
    }
    const resolved: StoredCashAccountSession = {
      network: verified.network,
      category: verified.category,
      rotation: verified.rotation,
      pubkey: verified.pubkey,
      identifier: verified.identifier,
      txid: verified.txid,
      spend: verified.spend,
      retiredBindings: verified.retiredBindings,
    };
    try {
      migrateCashAccountLocalState(this.deps.storage, verified, this.deps.now());
    } catch {
      // Migration is best effort; the verified signer still works if storage is unavailable.
    }
    this.applyWalletReady(msg, relay, {
      pubkey: resolved.pubkey,
      source: 'cashaccount',
      path: null,
      accountIndex: null,
      cashAccount: extension,
    }, resolved);
  }

  private applyWalletReady(
    msg: WalletReadyMessage,
    relay: DappRelayResult,
    identity: WalletNostrIdentity,
    cashAccount: StoredCashAccountSession | null,
  ): void {
    if (this.manager === null || this.relay !== relay) return;
    this.identityPubkey = identity.pubkey;
    this.identitySource = identity.source;
    this.identityPath = identity.path;
    this.identityAccountIndex = identity.accountIndex;
    this.identityCashAccount = cashAccount;
    const walletPublicKey = typeof msg.public_key === 'string'
      ? msg.public_key.toLowerCase()
      : '';
    let mayWrite = true;
    if (this.isRestoredSession) {
      const stored = this.readStoredSession();
      mayWrite = !!stored && stored.privateKey === relay.credentials.privateKey;
    }
    if (mayWrite && HEX64.test(walletPublicKey)) {
      this.writeStoredSession({
        privateKey: relay.credentials.privateKey,
        secret: relay.credentials.secret,
        walletPublicKey,
        walletName: msg.wallet_name || this.manager?.walletName || undefined,
        walletIcon: msg.wallet_icon || this.manager?.walletIcon || undefined,
        pubkey: identity.pubkey,
        identitySource: identity.source,
        identityPath: identity.path,
        ...(cashAccount ? { cashAccount } : {}),
        createdAt: this.deps.now(),
      });
    }
    this.setState({
      status: 'connected',
      uri: null,
      qrUri: null,
      walletName: msg.wallet_name || this.manager?.walletName || 'BCH Wallet',
      walletIcon: msg.wallet_icon || this.manager?.walletIcon || null,
      pubkey: identity.pubkey,
      identitySource: identity.source,
      identityPath: identity.path,
      accountIndex: identity.accountIndex,
      cashAccount,
      error: null,
    });
  }

  private clearIdentity(): void {
    this.identityPubkey = null;
    this.identitySource = null;
    this.identityPath = null;
    this.identityAccountIndex = null;
    this.identityCashAccount = null;
  }

  private fail(message: string): void {
    const walletName = this.state.walletName;
    const walletIcon = this.state.walletIcon;
    const pubkey = this.identityPubkey;
    const identitySource = this.identitySource;
    const identityPath = this.identityPath;
    const accountIndex = this.identityAccountIndex;
    const cashAccount = this.identityCashAccount;
    this.rejectAll(new WizardConnectRequestError(message, 'wallet_error'));
    this.teardown();
    this.setState({
      ...INITIAL_STATE,
      status: 'error',
      walletName,
      walletIcon,
      pubkey,
      identitySource,
      identityPath,
      accountIndex,
      cashAccount,
      error: message,
    });
  }

  private handleDisconnect(message: string): void {
    const identity = this.identityPubkey;
    const walletName = this.state.walletName;
    const walletIcon = this.state.walletIcon;
    const identitySource = this.identitySource;
    const identityPath = this.identityPath;
    const accountIndex = this.identityAccountIndex;
    const cashAccount = this.identityCashAccount;
    this.rejectAll(new WizardConnectRequestError(message, 'session_closed'));
    this.teardown();
    if (identity) {
      this.setState({
        ...INITIAL_STATE,
        status: 'disconnected',
        walletName,
        walletIcon,
        pubkey: identity,
        identitySource,
        identityPath,
        accountIndex,
        cashAccount,
        error: message,
      });
    } else {
      this.setState({ ...INITIAL_STATE, status: 'error', error: message });
    }
  }

  private handleBindingChanged(message: string): void {
    const walletName = this.state.walletName;
    const walletIcon = this.state.walletIcon;
    const pubkey = this.identityPubkey;
    const identitySource = this.identitySource;
    const identityPath = this.identityPath;
    const accountIndex = this.identityAccountIndex;
    const cashAccount = this.identityCashAccount;
    this.clearIdentity();
    this.clearStoredSession();
    this.rejectAll(new WizardConnectRequestError(message, 'binding_changed'));
    this.teardown();
    this.setState({
      ...INITIAL_STATE,
      status: 'error',
      walletName,
      walletIcon,
      pubkey,
      identitySource,
      identityPath,
      accountIndex,
      cashAccount,
      error: message,
    });
  }

  private handleMessage = (msg: ProtocolMessage): void => {
    if (!msg || typeof msg.action !== 'string') return;
    const sequence = (msg as { sequence?: unknown }).sequence;
    if (typeof sequence !== 'number') return;
    const key = `${msg.action}:${sequence}`;
    const waiter = this.pending.get(key);
    if (!waiter) return;
    this.pending.delete(key);
    clearTimeout(waiter.timer);
    const error = (msg as { error?: unknown }).error;
    const errorCode = (msg as { errorCode?: unknown }).errorCode;
    if (typeof error === 'string' && error) {
      if (errorCode === 'binding_changed') {
        waiter.reject(new WizardConnectRequestError(error, 'binding_changed'));
        this.handleBindingChanged(error);
      } else {
        waiter.reject(new WizardConnectRequestError(error, 'wallet_error'));
      }
    } else {
      waiter.resolve(msg);
    }
  };

  private rejectAll(error: Error): void {
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  private teardown(): void {
    this.rejectAll(new WizardConnectRequestError('WizardConnect session closed.', 'session_closed'));
    const manager = this.manager;
    const relay = this.relay;
    this.manager = null;
    this.relay = null;
    this.client = null;
    this.currentPairingKey = null;
    this.walletReadySeen = false;
    if (manager) {
      try {
        const result = manager.destroy();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* ignore */ }
    }
    if (relay) {
      try { relay.cleanup(); } catch { /* ignore */ }
    }
  }

  /** Stop pairing or disconnect the active session and forget the saved login. */
  async disconnect(): Promise<void> {
    // Forget the saved login and stop accepting old callbacks synchronously.
    this.generation++;
    this.clearStoredSession();
    clearLegacyWizardConnectSession();
    const manager = this.manager;
    const relay = this.relay;
    this.manager = null;
    this.relay = null;
    this.client = null;
    this.walletReadySeen = false;
    this.identityPubkey = null;
    this.identitySource = null;
    this.identityPath = null;
    this.identityAccountIndex = null;
    this.identityCashAccount = null;
    this.expectedPubkey = null;
    this.currentPairingKey = null;
    this.isRestoredSession = false;
    this.restorePromise = null;
    this.restoreKey = null;
    this.rejectAll(new WizardConnectRequestError('WizardConnect session closed.', 'session_closed'));
    this.setState({ ...INITIAL_STATE });

    if (manager) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          manager.sendDisconnect('User disconnected').catch(() => {}),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, DISCONNECT_TIMEOUT_MS);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      try {
        const result = manager.destroy();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* ignore */ }
    }
    if (relay) {
      try { relay.cleanup(); } catch { /* ignore */ }
    }
  }

  /** Stop an in-progress pairing without touching a saved login. */
  async cancelPairing(): Promise<void> {
    this.generation++;
    this.teardown();
    this.identityPubkey = null;
    this.identitySource = null;
    this.identityPath = null;
    this.identityAccountIndex = null;
    this.identityCashAccount = null;
    this.expectedPubkey = null;
    this.isRestoredSession = false;
    this.restorePromise = null;
    this.restoreKey = null;
    this.setState({ ...INITIAL_STATE });
  }

  private async request<T>(
    requestAction: string,
    responseAction: string,
    payload: Record<string, unknown>,
    validate: (response: ProtocolMessage) => T,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<T> {
    let manager = this.manager;
    let client = this.client;
    if (!manager || !client || !this.identityPubkey) {
      throw new WizardConnectRequestError(
        'The BCH wallet is not connected. Connect it with WizardConnect and try again.',
        'not_connected',
      );
    }
    if (!client.isConnected()) {
      // After a page reload the relay client can be between reconnect attempts.
      // Give it a short window so signer calls do not fail on that race.
      const deadline = Date.now() + Math.min(RECONNECT_WAIT_MS, timeoutMs);
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        manager = this.manager;
        client = this.client;
        if (!manager || !client || !this.identityPubkey) {
          throw new WizardConnectRequestError(
            'The BCH wallet is not connected. Connect it with WizardConnect and try again.',
            'not_connected',
          );
        }
        if (client.isConnected()) break;
      }
      if (!client.isConnected()) {
        throw new WizardConnectRequestError(
          'The BCH wallet relay is reconnecting. Open your wallet and try again.',
          'reconnecting',
        );
      }
    }
    const sequence = manager.nextSequence();
    const key = `${responseAction}:${sequence}`;
    const message: ProtocolMessage & Record<string, unknown> = {
      ...payload,
      action: requestAction,
      sequence,
      time: Math.floor(Date.now() / 1000),
    };
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(key)) {
          reject(new WizardConnectRequestError(
            'The BCH wallet did not answer in time. Open the wallet and try again.',
            'timeout',
          ));
        }
      }, timeoutMs);
      this.pending.set(key, {
        resolve: (response) => {
          try {
            resolve(validate(response));
          } catch (e) {
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        },
        reject,
        timer,
      });
      client.relay(message).catch((error: unknown) => {
        const waiter = this.pending.get(key);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pending.delete(key);
        }
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  async signEvent(event: UnsignedEvent): Promise<Event> {
    const pubkey = this.identityPubkey;
    if (!pubkey) {
      throw new WizardConnectRequestError(
        'No wallet Nostr identity is connected. Sign in with a BCH wallet first.',
        'not_connected',
      );
    }
    const unsigned: UnsignedEvent = {
      pubkey,
      kind: event.kind,
      created_at: event.created_at,
      tags: event.tags ?? [],
      content: event.content,
    };
    const userPrompt = this.identitySource === 'dedicated'
      ? 'Sign Nostr event with your wallet identity'
      : this.identitySource === 'cashaccount'
        ? 'Sign Nostr event with your CashAccount identity'
        : 'Sign Nostr event with your NIP-06 identity';
    return this.request<Event>(
      'nostr_sign_event_request',
      'nostr_sign_event_response',
      { event: unsigned, userPrompt },
      (msg) => validateSignedEvent(unsigned, msg),
    );
  }

  private async requestString(
    requestAction: string,
    responseAction: string,
    payload: Record<string, unknown>,
    field: string,
    timeoutMs = 120_000,
  ): Promise<string> {
    return this.request<string>(
      requestAction,
      responseAction,
      payload,
      (msg) => {
        const value = (msg as unknown as Record<string, unknown>)[field];
        if (typeof value !== 'string') {
          throw new Error(`The wallet returned an invalid ${field}.`);
        }
        return value;
      },
      timeoutMs,
    );
  }

  async nip44Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    return this.requestString(
      'nostr_nip44_encrypt_request',
      'nostr_nip44_encrypt_response',
      { peerPubkey, plaintext },
      'ciphertext',
    );
  }

  async nip44Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    return this.requestString(
      'nostr_nip44_decrypt_request',
      'nostr_nip44_decrypt_response',
      { peerPubkey, ciphertext },
      'plaintext',
    );
  }

  async nip04Encrypt(peerPubkey: string, plaintext: string): Promise<string> {
    return this.requestString(
      'nostr_nip04_encrypt_request',
      'nostr_nip04_encrypt_response',
      { peerPubkey, plaintext },
      'ciphertext',
    );
  }

  async nip04Decrypt(peerPubkey: string, ciphertext: string): Promise<string> {
    return this.requestString(
      'nostr_nip04_decrypt_request',
      'nostr_nip04_decrypt_response',
      { peerPubkey, ciphertext },
      'plaintext',
    );
  }
}

export const wizardConnectNip06 = new WizardConnectNip06Session();

/** Build the NIP-07 style signer object used by the rest of the app. */
export function createWizardConnectNip06Signer(session: WizardConnectNip06Session) {
  return {
    getPublicKey: async (): Promise<string> => {
      const pubkey = session.getIdentityPubkey();
      if (!pubkey) throw new Error('No wallet Nostr identity is connected.');
      return pubkey;
    },
    signEvent: async (event: UnsignedEvent): Promise<Event> => {
      return session.signEvent(event);
    },
    nip04: {
      encrypt: async (recipientPubkey: string, plaintext: string): Promise<string> => {
        return session.nip04Encrypt(recipientPubkey, plaintext);
      },
      decrypt: async (senderPubkey: string, ciphertext: string): Promise<string> => {
        return session.nip04Decrypt(senderPubkey, ciphertext);
      },
    },
    nip44: {
      encrypt: async (recipientPubkey: string, plaintext: string): Promise<string> => {
        return session.nip44Encrypt(recipientPubkey, plaintext);
      },
      decrypt: async (senderPubkey: string, ciphertext: string): Promise<string> => {
        return session.nip44Decrypt(senderPubkey, ciphertext);
      },
    },
  };
}
