import { describe, it, expect, vi, afterEach } from 'vitest';
import type { DappConnectionManager } from '@wizardconnect/dapp';
import type { DappRelayResult, RelayClient } from '@wizardconnect/core';
import {
  NIP06_IDENTITY_PATH,
  WizardConnectNip06Session,
  WIZARD_XPUB_PATHS_ERROR,
  type CashAccountBinding,
  type CashAccountExtension,
  type StoredWizardConnectSession,
  type WizardConnectSessionDeps,
} from './nip06';
import { CashAccountVerificationError } from '../cashaccount';

const PUBKEY_A = 'a'.repeat(64);
const CATEGORY = 'b'.repeat(64);
const SPEND = '02' + 'c'.repeat(64);
const WALLET_PUBKEY = '1'.repeat(64);
const STORAGE_KEY = 'bchnostr:wizardconnect-nip06';
const CASHACCOUNT: CashAccountExtension = {
  network: 'mainnet',
  category: CATEGORY,
  rotation: 0,
  pubkey: PUBKEY_A,
};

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
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

function walletReadyMessage(
  pubkey: string,
  options: { paths?: unknown; extensions?: Record<string, unknown> } = {},
) {
  return {
    action: 'wallet_ready',
    time: Math.floor(Date.now() / 1000),
    wallet_name: 'Test Wallet',
    wallet_icon: '',
    dapp_discovered: false,
    supported_protocols: ['hdwalletv1'],
    session: {
      hdwalletv1: {
        paths: options.paths ?? [],
        extensions: options.extensions ?? { nostr_nip06: { pubkey } },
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

function setupHarness(
  overrides: Partial<WizardConnectSessionDeps> & { sendDisconnectImpl?: () => Promise<void> } = {},
): Harness {
  const { sendDisconnectImpl, ...sessionOverrides } = overrides;
  const storage = memoryStorage();
  const managers: FakeManager[] = [];
  const relays: FakeRelay[] = [];
  const initiated: Array<{ manager: FakeManager; relay: FakeRelay; existing?: unknown }> = [];
  const createManager = vi.fn(() => {
    const manager = new FakeManager();
    if (sendDisconnectImpl) {
      manager.sendDisconnect = vi.fn(sendDisconnectImpl);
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
  const defaultResolver = vi.fn(async (binding: CashAccountExtension): Promise<CashAccountBinding> => ({
    ...binding,
    identifier: 'alice#1234',
    txid: 'd'.repeat(64),
    spend: SPEND,
    retiredBindings: [],
  }));
  const deps: Partial<WizardConnectSessionDeps> = {
    createManager,
    initiateRelay: initiateRelay as unknown as WizardConnectSessionDeps['initiateRelay'],
    storage,
    iconUrl: () => '',
    now: () => 1_700_000_000_000,
    cashAccountResolver: defaultResolver,
    ...sessionOverrides,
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
    // Stored sessions from before the privacy change restore as NIP-06 account 0.
    expect(h.session.getState().identitySource).toBe('nip06');
    expect(h.session.getState().identityPath).toBe(NIP06_IDENTITY_PATH);
    expect(h.session.getState().accountIndex).toBe(0);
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

describe('WizardConnect identity capability separation', () => {
  it('rejects a nostr_nip06 wallet_ready that also carries xpub paths', async () => {
    const h = setupHarness();
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      paths: [{ name: 'receive', xpub: 'xpub-test-placeholder' }],
    }));

    expect(h.session.getState().status).toBe('error');
    expect(h.session.getState().error).toBe(WIZARD_XPUB_PATHS_ERROR);
    expect(h.session.getIdentityPubkey()).toBeNull();
    expect(h.session.getState().identitySource).toBeNull();
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('accepts a dedicated wallet key and stores its source without a path', async () => {
    const h = setupHarness();
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      extensions: { nostr_wallet_key: { pubkey: PUBKEY_A } },
    }));

    expect(h.session.getState()).toMatchObject({
      status: 'connected',
      pubkey: PUBKEY_A,
      identitySource: 'dedicated',
      identityPath: null,
      accountIndex: null,
    });
    const stored = JSON.parse(h.storage.getItem(STORAGE_KEY)!) as StoredWizardConnectSession;
    expect(stored).toMatchObject({
      pubkey: PUBKEY_A,
      identitySource: 'dedicated',
      identityPath: null,
    });
  });

  it('accepts and stores a non-zero NIP-06 account index', async () => {
    const h = setupHarness();
    const path = "m/44'/1237'/2'/0/0";
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      extensions: { nostr_nip06: { pubkey: PUBKEY_A, path } },
    }));

    expect(h.session.getState()).toMatchObject({
      status: 'connected',
      pubkey: PUBKEY_A,
      identitySource: 'nip06',
      identityPath: path,
      accountIndex: 2,
    });
    const stored = JSON.parse(h.storage.getItem(STORAGE_KEY)!) as StoredWizardConnectSession;
    expect(stored).toMatchObject({
      pubkey: PUBKEY_A,
      identitySource: 'nip06',
      identityPath: path,
    });
  });

  it('verifies and stores a CashAccount-bound identity', async () => {
    const resolver = vi.fn(async (binding: CashAccountExtension): Promise<CashAccountBinding> => ({
      ...binding,
      identifier: 'alice#1234.00',
      txid: 'd'.repeat(64),
      spend: SPEND,
      retiredBindings: [],
    }));
    const h = setupHarness({ cashAccountResolver: resolver });
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      extensions: { nostr_cashaccount: CASHACCOUNT },
    }));
    expect(h.session.getState().status).toBe('verifying');
    await vi.waitFor(() => expect(h.session.getState().status).toBe('connected'));

    expect(resolver).toHaveBeenCalledWith(CASHACCOUNT);
    expect(h.session.getState()).toMatchObject({
      status: 'connected',
      pubkey: PUBKEY_A,
      identitySource: 'cashaccount',
      identityPath: null,
      accountIndex: null,
      cashAccount: {
        ...CASHACCOUNT,
        identifier: 'alice#1234.00',
        spend: SPEND,
      },
    });
    const stored = JSON.parse(h.storage.getItem(STORAGE_KEY)!) as StoredWizardConnectSession;
    expect(stored).toMatchObject({
      pubkey: PUBKEY_A,
      identitySource: 'cashaccount',
      cashAccount: {
        ...CASHACCOUNT,
        identifier: 'alice#1234.00',
        spend: SPEND,
      },
    });
    expect(JSON.stringify(stored)).not.toContain('xpub');
  });

  it('rejects a stale CashAccount binding before storing or connecting', async () => {
    const resolver = vi.fn(async (): Promise<CashAccountBinding> => {
      throw new CashAccountVerificationError(
        'This CashAccount now resolves to a different Nostr key or rotation.',
        'binding_changed',
      );
    });
    const h = setupHarness({ cashAccountResolver: resolver });
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      extensions: { nostr_cashaccount: CASHACCOUNT },
    }));
    await vi.waitFor(() => expect(h.session.getState().status).toBe('error'));
    expect(h.session.getState().error).toMatch(/different Nostr key/);
    expect(h.session.getIdentityPubkey()).toBeNull();
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('rejects a CashAccount wallet_ready that also carries xpub paths', async () => {
    const h = setupHarness();
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      paths: [{ name: 'receive', xpub: 'xpub-test-placeholder' }],
      extensions: { nostr_cashaccount: CASHACCOUNT },
    }));
    expect(h.session.getState().status).toBe('error');
    expect(h.session.getState().error).toBe(WIZARD_XPUB_PATHS_ERROR);
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('migrates local data on a same-owner rotation and copies nothing on transfer', async () => {
    const resolver = vi.fn(async (binding: CashAccountExtension): Promise<CashAccountBinding> => ({
      ...binding,
      identifier: 'alice#1234',
      txid: 'd'.repeat(64),
      spend: SPEND,
      retiredBindings: [],
    }));
    const h = setupHarness({ cashAccountResolver: resolver });
    const oldPubkey = 'e'.repeat(64);
    const newPubkey = PUBKEY_A;
    h.storage.setItem(`bchnostr:profile:${oldPubkey}`, '{"name":"alice"}');
    h.storage.setItem(`bchnostr:follows:${oldPubkey}`, '["f"]');
    h.storage.setItem(`bchnostr:mls:state:${oldPubkey}:group`, 'secret-state');
    h.storage.setItem('bchnostr:cashaccount-accounts', JSON.stringify({
      [`mainnet:${CATEGORY}`]: {
        network: 'mainnet',
        category: CATEGORY,
        rotation: 0,
        pubkey: oldPubkey,
        identifier: 'alice#1234',
        txid: 'd'.repeat(64),
        spend: SPEND,
        retiredBindings: [],
        updatedAt: 1,
        migrations: [],
      },
    }));

    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(newPubkey, {
      extensions: { nostr_cashaccount: { ...CASHACCOUNT, pubkey: newPubkey, rotation: 1 } },
    }));
    await vi.waitFor(() => expect(h.session.getState().status).toBe('connected'));
    expect(h.storage.getItem(`bchnostr:profile:${newPubkey}`)).toBe('{"name":"alice"}');
    expect(h.storage.getItem(`bchnostr:follows:${newPubkey}`)).toBe('["f"]');
    expect(h.storage.getItem(`bchnostr:mls:state:${newPubkey}:group`)).toBeNull();
    expect(h.storage.getItem(`bchnostr:mls:state:${oldPubkey}:group`)).toBe('secret-state');

    // A transfer changes the spend key and must not copy any local data.
    const transferredPubkey = 'f'.repeat(64);
    h.storage.setItem(`bchnostr:profile:${oldPubkey}`, '{"name":"old-owner"}');
    resolver.mockImplementation(async (binding: CashAccountExtension): Promise<CashAccountBinding> => ({
      ...binding,
      identifier: 'alice#1234',
      txid: 'e'.repeat(64),
      spend: '03' + 'a'.repeat(64),
      retiredBindings: [],
    }));
    await h.session.disconnect();
    await h.session.pair();
    h.managers[1].emit('walletready', walletReadyMessage(transferredPubkey, {
      extensions: { nostr_cashaccount: { ...CASHACCOUNT, pubkey: transferredPubkey, rotation: 2 } },
    }));
    await vi.waitFor(() => expect(h.session.getState().status).toBe('connected'));
    expect(h.storage.getItem(`bchnostr:profile:${transferredPubkey}`)).toBeNull();
    expect(h.storage.getItem(`bchnostr:profile:${oldPubkey}`)).toBe('{"name":"old-owner"}');
  });

  it('stops a CashAccount session when the wallet reports binding_changed', async () => {
    const h = setupHarness();
    await h.session.pair();
    h.managers[0].emit('walletready', walletReadyMessage(PUBKEY_A, {
      extensions: { nostr_cashaccount: CASHACCOUNT },
    }));
    await vi.waitFor(() => expect(h.session.getState().status).toBe('connected'));
    const manager = h.managers[0];
    const signed = h.session.signEvent({
      pubkey: PUBKEY_A,
      kind: 1,
      created_at: 1,
      tags: [],
      content: 'hello',
    });
    await Promise.resolve();
    manager.emit('messagereceived', {
      action: 'nostr_sign_event_response',
      sequence: 1,
      time: 1,
      error: 'The CashAccount binding changed.',
      errorCode: 'binding_changed',
    });
    await expect(signed).rejects.toMatchObject({ code: 'binding_changed' });
    expect(h.session.getState().status).toBe('error');
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('verifies a stored CashAccount binding on restore', async () => {
    const h = setupHarness();
    const stored: StoredWizardConnectSession = {
      privateKey: 'stored-pairing-key',
      secret: 'stored-secret',
      walletPublicKey: WALLET_PUBKEY,
      walletName: 'CashAccount Wallet',
      pubkey: PUBKEY_A,
      identitySource: 'cashaccount',
      identityPath: null,
      cashAccount: {
        ...CASHACCOUNT,
        identifier: 'alice#1234',
        txid: 'd'.repeat(64),
        spend: SPEND,
        retiredBindings: [],
      },
      createdAt: 1,
    };
    h.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    const restored = await h.session.restore();
    expect(restored).toEqual({ pubkey: PUBKEY_A, walletName: 'CashAccount Wallet' });
    expect(h.session.getState()).toMatchObject({
      status: 'connecting',
      pubkey: PUBKEY_A,
      identitySource: 'cashaccount',
      cashAccount: { category: CATEGORY, rotation: 0, pubkey: PUBKEY_A },
    });
  });

  it('refuses to restore a CashAccount session whose binding is stale', async () => {
    const resolver = vi.fn(async (): Promise<CashAccountBinding> => {
      throw new CashAccountVerificationError('CashAccount binding changed.', 'binding_changed');
    });
    const h = setupHarness({ cashAccountResolver: resolver });
    const stored: StoredWizardConnectSession = {
      privateKey: 'stored-pairing-key',
      secret: 'stored-secret',
      walletPublicKey: WALLET_PUBKEY,
      walletName: 'CashAccount Wallet',
      pubkey: PUBKEY_A,
      identitySource: 'cashaccount',
      identityPath: null,
      cashAccount: {
        ...CASHACCOUNT,
        identifier: 'alice#1234',
        txid: 'd'.repeat(64),
        spend: SPEND,
        retiredBindings: [],
      },
      createdAt: 1,
    };
    h.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    await expect(h.session.restore()).resolves.toBeNull();
    expect(h.session.getState().status).toBe('error');
    expect(h.session.getState().error).toMatch(/binding changed/);
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('restores a stored dedicated wallet key session', async () => {
    const h = setupHarness();
    const path = "m/44'/1237'/1'/0/0";
    const stored: StoredWizardConnectSession = {
      privateKey: 'stored-pairing-key',
      secret: 'stored-secret',
      walletPublicKey: WALLET_PUBKEY,
      walletName: 'Dedicated Wallet',
      pubkey: PUBKEY_A,
      identitySource: 'dedicated',
      identityPath: null,
      createdAt: 1,
    };
    h.storage.setItem(STORAGE_KEY, JSON.stringify(stored));
    await h.session.restore();
    expect(h.session.getState()).toMatchObject({
      status: 'connecting',
      pubkey: PUBKEY_A,
      identitySource: 'dedicated',
      identityPath: null,
      accountIndex: null,
    });

    // A stored NIP-06 account keeps its path across restore.
    const nip06: StoredWizardConnectSession = {
      ...stored,
      identitySource: 'nip06',
      identityPath: path,
    };
    h.storage.setItem(STORAGE_KEY, JSON.stringify(nip06));
    await h.session.disconnect();
    h.storage.setItem(STORAGE_KEY, JSON.stringify(nip06));
    await h.session.restore();
    expect(h.session.getState()).toMatchObject({
      identitySource: 'nip06',
      identityPath: path,
      accountIndex: 1,
    });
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
