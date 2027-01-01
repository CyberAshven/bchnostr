import { describe, it, expect, vi, afterEach } from 'vitest';
import type { DappConnectionManager } from '@wizardconnect/dapp';
import type { DappRelayResult, RelayClient } from '@wizardconnect/core';
import {
  WizardConnectNip06Session,
  type StoredWizardConnectSession,
  type WizardConnectSessionDeps,
} from './nip06';

const PUBKEY_A = 'a'.repeat(64);
const WALLET_PUBKEY = '1'.repeat(64);
const STORAGE_KEY = 'bchnostr:wizardconnect-nip06';

type Handler = (...args: unknown[]) => void;

class FakeManager {
  walletName: string | null = null;
  walletIcon: string | null = null;
  private listeners = new Map<string, Handler[]>();
  private seq = 0;
  updateConnection = vi.fn();
  nextSequence = vi.fn(() => ++this.seq);
  destroy = vi.fn(async () => {});
  sendDisconnect = vi.fn(async () => {});

  on(event: string, handler: Handler): this {
    const list = this.listeners.get(event) ?? [];
    list.push(handler);
    this.listeners.set(event, list);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const handler of this.listeners.get(event) ?? []) handler(...args);
  }
}

class FakeRelay {
  client: RelayClient;
  uri: string;
  qrUri: string;
  credentials: { privateKey: string; publicKey: string; secret: string };
  cleanup = vi.fn();
  events = { on: vi.fn() };

  constructor(privateKey: string, index: number) {
    this.uri = `wiz://?p=pair${index}&s=secret`;
    this.qrUri = this.uri;
    this.credentials = {
      privateKey,
      publicKey: `2${index}`.padEnd(64, '2'),
      secret: `secret-${index}`,
    };
    this.client = {
      isConnected: () => true,
      relay: vi.fn(async () => {}),
    } as unknown as RelayClient;
  }
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function walletReadyMessage(pubkey: string) {
  return {
    action: 'wallet_ready',
    time: Math.floor(Date.now() / 1000),
    wallet_name: 'Test Wallet',
    wallet_icon: '',
    dapp_discovered: false,
    supported_protocols: ['hdwalletv1'],
    session: {
      hdwalletv1: {
        paths: [],
        extensions: { nostr_nip06: { pubkey } },
      },
    },
    public_key: WALLET_PUBKEY,
    secret: 'secret',
    extensions: {},
  };
}

interface Harness {
  session: WizardConnectNip06Session;
  storage: ReturnType<typeof memoryStorage>;
  managers: FakeManager[];
  relays: FakeRelay[];
  initiated: Array<{ manager: FakeManager; relay: FakeRelay; existing?: unknown }>;
  initiateRelay: ReturnType<typeof vi.fn>;
}

function setupHarness(overrides: Partial<{ sendDisconnectImpl: () => Promise<void> }> = {}): Harness {
  const storage = memoryStorage();
  const managers: FakeManager[] = [];
  const relays: FakeRelay[] = [];
  const initiated: Array<{ manager: FakeManager; relay: FakeRelay; existing?: unknown }> = [];
  const createManager = vi.fn(() => {
    const manager = new FakeManager();
    if (overrides.sendDisconnectImpl) {
      manager.sendDisconnect = vi.fn(overrides.sendDisconnectImpl);
    }
    managers.push(manager);
    return manager as unknown as DappConnectionManager;
  });
  const initiateRelay = vi.fn((callback: (payload: unknown) => void, options?: { existingCredentials?: { privateKey: string } }) => {
    const manager = managers[managers.length - 1];
    const managerIndex = managers.length;
    const privateKey = options?.existingCredentials?.privateKey ?? `dapp-key-${managerIndex}`;
    const relay = new FakeRelay(privateKey, managerIndex);
    relays.push(relay);
    initiated.push({ manager, relay, existing: options?.existingCredentials });
    void callback;
    return relay as unknown as DappRelayResult;
  });
  const deps: Partial<WizardConnectSessionDeps> = {
    createManager,
    initiateRelay: initiateRelay as unknown as WizardConnectSessionDeps['initiateRelay'],
    storage,
    iconUrl: () => '',
    now: () => 1_700_000_000_000,
  };
  return {
    session: new WizardConnectNip06Session(deps),
    storage,
    managers,
    relays,
    initiated,
    initiateRelay,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WizardConnect NIP-06 session restore', () => {
  it('restores twice at the same time with one relay and one manager', async () => {
    const h = setupHarness();
    const stored: StoredWizardConnectSession = {
      privateKey: 'stored-pairing-key',
      secret: 'stored-secret',
      walletPublicKey: WALLET_PUBKEY,
      walletName: 'Saved Wallet',
      pubkey: PUBKEY_A,
      createdAt: 1,
    };
    h.storage.setItem(STORAGE_KEY, JSON.stringify(stored));

    const [first, second] = await Promise.all([h.session.restore(), h.session.restore()]);

    expect(first).toEqual({ pubkey: PUBKEY_A, walletName: 'Saved Wallet' });
    expect(second).toEqual(first);
    expect(h.managers).toHaveLength(1);
    expect(h.relays).toHaveLength(1);
    expect(h.relays[0].cleanup).not.toHaveBeenCalled();
    expect(h.initiateRelay).toHaveBeenCalledTimes(1);
    expect(h.session.getState().status).toBe('connecting');
  });

  it('reuses a running session for the same stored pairing', async () => {
    const h = setupHarness();
    h.storage.setItem(STORAGE_KEY, JSON.stringify({
      privateKey: 'stored-pairing-key',
      secret: 'stored-secret',
      walletPublicKey: WALLET_PUBKEY,
      pubkey: PUBKEY_A,
      createdAt: 1,
    }));

    await h.session.restore();
    await h.session.restore();

    expect(h.managers).toHaveLength(1);
    expect(h.relays).toHaveLength(1);
  });
});

describe('WizardConnect NIP-06 old session isolation', () => {
  it('ignores wallet_ready from an old manager after logout and a new pairing', async () => {
    const h = setupHarness();
    await h.session.pair();
    const oldManager = h.managers[0];
    oldManager.emit('walletready', walletReadyMessage(PUBKEY_A));
    expect(h.session.getState().status).toBe('connected');
    expect(h.session.getIdentityPubkey()).toBe(PUBKEY_A);

    await h.session.disconnect();
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();

    await h.session.pair();
    expect(h.session.getState().status).toBe('pairing');
    expect(h.managers).toHaveLength(2);

    // The old wallet answers on the torn down session.
    oldManager.emit('walletready', walletReadyMessage(PUBKEY_A));

    expect(h.session.getState().status).toBe('pairing');
    expect(h.session.getIdentityPubkey()).toBeNull();
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });
});

describe('WizardConnect NIP-06 disconnect during pairing', () => {
  it('closes only the old pairing when a new pairing starts during goodbye', async () => {
    let releaseGoodbye: (() => void) | null = null;
    const goodbye = new Promise<void>((resolve) => { releaseGoodbye = resolve; });
    const h = setupHarness({ sendDisconnectImpl: () => goodbye });

    await h.session.pair();
    const oldManager = h.managers[0];
    const oldRelay = h.relays[0];
    h.storage.setItem(STORAGE_KEY, 'old-session');

    const disconnectPromise = h.session.disconnect();
    // The saved login is gone and state is idle before the network goodbye.
    expect(h.session.getState().status).toBe('idle');
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();

    await h.session.pair();
    const newManager = h.managers[1];
    const newRelay = h.relays[1];
    expect(h.session.getState().status).toBe('pairing');
    expect(h.session.getState().qrUri).toBe(newRelay.qrUri);

    releaseGoodbye!();
    await disconnectPromise;

    // The old goodbye finished after the new pairing started. Only old objects closed.
    expect(oldManager.destroy).toHaveBeenCalled();
    expect(oldRelay.cleanup).toHaveBeenCalled();
    expect(newManager.destroy).not.toHaveBeenCalled();
    expect(newRelay.cleanup).not.toHaveBeenCalled();
    expect(h.session.getState().status).toBe('pairing');
    expect(h.session.getState().qrUri).toBe(newRelay.qrUri);
  });
});
