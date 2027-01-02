import { describe, expect, it, vi } from 'vitest';
import {
  CASHACCOUNT_MIGRATION_NOTICE_KEY,
  CASHACCOUNT_RESOLVER_URL_KEY,
  CashAccountVerificationError,
  clearCashAccountMigrationNotice,
  fetchCashAccountState,
  fetchResolvedCashAccount,
  getCashAccountResolverUrl,
  isMigratableLocalKey,
  migrateCashAccountLocalState,
  parseCashAccountExtension,
  readCashAccountMigrationNotice,
  readCashAccountRecord,
  resolveCashAccountBinding,
  sanitizeResolverUrl,
  setCashAccountResolverUrl,
  type CashAccountBinding,
  type CashAccountExtension,
  type CashAccountStorage,
} from './cashaccount';

const PUBKEY_A = 'a'.repeat(64);
const PUBKEY_B = 'b'.repeat(64);
const CATEGORY = 'c'.repeat(64);
const SPEND = '02' + 'd'.repeat(64);
const OTHER_SPEND = '03' + 'e'.repeat(64);
const TXID = 'f'.repeat(64);
const RESOLVER = 'https://resolver.example';
const BINDING: CashAccountExtension = {
  network: 'mainnet',
  category: CATEGORY,
  rotation: 1,
  pubkey: PUBKEY_A,
};

function memoryStorage(): CashAccountStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

function account(overrides: Record<string, unknown> = {}) {
  return {
    network: 'mainnet',
    category: CATEGORY,
    status: 'active',
    txid: TXID,
    rotation: 1,
    nostr: PUBKEY_A,
    identifier: 'alice#1234.00',
    name: 'alice',
    spend: SPEND,
    history: [
      {
        txid: '1'.repeat(64),
        height: 1,
        status: 'active',
        spend: SPEND,
        nostr: PUBKEY_B,
        rotation: 0,
      },
      {
        txid: TXID,
        height: 2,
        status: 'active',
        spend: SPEND,
        nostr: PUBKEY_A,
        rotation: 1,
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function binding(overrides: Partial<CashAccountBinding> = {}): CashAccountBinding {
  return {
    ...BINDING,
    identifier: 'alice#1234.00',
    txid: TXID,
    spend: SPEND,
    retiredBindings: [
      { pubkey: PUBKEY_B, rotation: 0, spend: SPEND, txid: '1'.repeat(64), status: 'active' },
    ],
    ...overrides,
  };
}

describe('CashAccount extension parsing', () => {
  it('normalizes a valid extension', () => {
    expect(parseCashAccountExtension({
      network: 'MAINNET',
      category: CATEGORY.toUpperCase(),
      rotation: 2,
      pubkey: PUBKEY_A.toUpperCase(),
    })).toEqual({
      network: 'mainnet',
      category: CATEGORY,
      rotation: 2,
      pubkey: PUBKEY_A,
    });
  });

  it('rejects invalid, path-bearing and out-of-range fields', () => {
    for (const raw of [
      null,
      [],
      { ...BINDING, path: "m/44'/1237'/1'/0/0" },
      { ...BINDING, network: '' },
      { ...BINDING, network: 'bad network' },
      { ...BINDING, category: 'short' },
      { ...BINDING, category: '0'.repeat(64) },
      { ...BINDING, rotation: -1 },
      { ...BINDING, rotation: 0x80000000 },
      { ...BINDING, rotation: 1.5 },
      { ...BINDING, rotation: '1' },
      { ...BINDING, pubkey: '0'.repeat(64) },
      { ...BINDING, pubkey: 'nope' },
    ]) {
      expect(parseCashAccountExtension(raw)).toBeNull();
    }
  });
});

describe('CashAccount resolver verification', () => {
  it('accepts the current active binding and parses retired history', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ accounts: [account()], pending: [] }));
    const resolved = await fetchResolvedCashAccount(BINDING, RESOLVER, { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledWith(
      `${RESOLVER}/resolve?id=${CATEGORY}`,
      expect.objectContaining({ method: 'GET' }),
    );
    expect(resolved).toMatchObject({
      ...BINDING,
      identifier: 'alice#1234.00',
      txid: TXID,
      spend: SPEND,
    });
    expect(resolved.retiredBindings).toEqual([
      { pubkey: PUBKEY_B, rotation: 0, spend: SPEND, txid: '1'.repeat(64), status: 'active' },
    ]);
  });

  it('rejects a changed binding, wrong network, pending binding and missing account', async () => {
    const cases: Array<[unknown, RegExp]> = [
      [{ accounts: [account({ nostr: PUBKEY_B })], pending: [] }, /different Nostr key or rotation/],
      [{ accounts: [account({ rotation: 0 })], pending: [] }, /different Nostr key or rotation/],
      [{ accounts: [], pending: [account({ status: 'pending' })] }, /not confirmed yet/],
      [{ accounts: [], pending: [] }, /does not show this Nostr key/],
    ];
    for (const [body, message] of cases) {
      await expect(fetchResolvedCashAccount(BINDING, RESOLVER, {
        fetchImpl: vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch,
      })).rejects.toThrow(message);
    }
    await expect(fetchResolvedCashAccount({ ...BINDING, network: 'chipnet' }, RESOLVER, {
      fetchImpl: vi.fn(async () => jsonResponse({ accounts: [account()], pending: [] })) as unknown as typeof fetch,
    })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('looks up the current account state and chronological binding history', async () => {
    const state = await fetchCashAccountState(CATEGORY, RESOLVER, {
      fetchImpl: vi.fn(async () => jsonResponse({ accounts: [account()], pending: [] })) as unknown as typeof fetch,
    });
    expect(state).toMatchObject({
      network: 'mainnet',
      category: CATEGORY,
      status: 'active',
      identifier: 'alice#1234.00',
      spend: SPEND,
      nostr: PUBKEY_A,
      rotation: 1,
    });
    expect(state?.bindings).toEqual([
      { pubkey: PUBKEY_B, rotation: 0, spend: SPEND, txid: '1'.repeat(64), status: 'active' },
      { pubkey: PUBKEY_A, rotation: 1, spend: SPEND, txid: TXID, status: 'active' },
    ]);
    expect(await fetchCashAccountState('not-a-category', RESOLVER)).toBeNull();
    expect(await fetchCashAccountState(CATEGORY, RESOLVER, {
      fetchImpl: vi.fn(async () => jsonResponse({ accounts: [], pending: [] })) as unknown as typeof fetch,
    })).toBeNull();
  });

  it('fails closed on network, HTTP and invalid JSON errors', async () => {
    await expect(fetchResolvedCashAccount(BINDING, RESOLVER, {
      fetchImpl: vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch,
    })).rejects.toMatchObject({ code: 'resolver_unavailable' });
    await expect(fetchResolvedCashAccount(BINDING, RESOLVER, {
      fetchImpl: vi.fn(async () => jsonResponse({}, 500)) as unknown as typeof fetch,
    })).rejects.toMatchObject({ code: 'resolver_unavailable' });
    await expect(fetchResolvedCashAccount(BINDING, RESOLVER, {
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => { throw new Error('bad json'); },
      })) as unknown as typeof fetch,
    })).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('requires a configured resolver URL and uses the stored or build value', async () => {
    const storage = memoryStorage();
    expect(getCashAccountResolverUrl(storage)).toBeNull();
    expect(setCashAccountResolverUrl(storage, 'http://resolver.example')).toBeNull();
    expect(setCashAccountResolverUrl(storage, 'https://resolver.example/')).toBe(RESOLVER);
    expect(storage.getItem(CASHACCOUNT_RESOLVER_URL_KEY)).toBe(RESOLVER);
    expect(getCashAccountResolverUrl(storage)).toBe(RESOLVER);
    expect(sanitizeResolverUrl('http://127.0.0.1:8756/')).toBe('http://127.0.0.1:8756');
    expect(sanitizeResolverUrl('https://user:pass@resolver.example')).toBeNull();
    await expect(resolveCashAccountBinding(BINDING, { storage }))
      .rejects.toBeInstanceOf(CashAccountVerificationError);
  });
});

describe('CashAccount local migration', () => {
  it('copies eligible local keys on same-owner rotation and preserves exclusions', () => {
    const storage = memoryStorage();
    storage.setItem(`bchnostr:profile:${PUBKEY_B}`, '{"name":"alice"}');
    storage.setItem(`bchnostr:follows:${PUBKEY_B}`, `["${PUBKEY_A}"]`);
    storage.setItem(`bchnostr:tip-wallet-wif:${PUBKEY_B}`, '"K-test"');
    storage.setItem(`bchnostr:mls:state:${PUBKEY_B}:group`, 'mls-state');
    storage.setItem(`bchnostr:nip4e:encryption:${PUBKEY_B}`, 'nip4e-key');
    storage.setItem(`bchnostr:profile:${PUBKEY_A}`, '{"name":"already-here"}');
    storage.setItem('bchnostr:cashaccount-accounts', JSON.stringify({
      [`mainnet:${CATEGORY}`]: {
        network: 'mainnet',
        category: CATEGORY,
        rotation: 0,
        pubkey: PUBKEY_B,
        identifier: 'alice#1234.00',
        txid: '1'.repeat(64),
        spend: SPEND,
        retiredBindings: [],
        updatedAt: 1,
        migrations: [],
      },
    }));

    const result = migrateCashAccountLocalState(storage, binding(), 100);
    expect(result.outcome).toBe('rotated');
    expect(result.fromPubkey).toBe(PUBKEY_B);
    expect(result.copiedKeys.sort()).toEqual([
      `bchnostr:follows:${PUBKEY_A}`,
      `bchnostr:tip-wallet-wif:${PUBKEY_A}`,
    ]);
    // Existing target data is not overwritten.
    expect(storage.getItem(`bchnostr:profile:${PUBKEY_A}`)).toBe('{"name":"already-here"}');
    expect(storage.getItem(`bchnostr:mls:state:${PUBKEY_A}:group`)).toBeNull();
    expect(storage.getItem(`bchnostr:nip4e:encryption:${PUBKEY_A}`)).toBeNull();
    expect(isMigratableLocalKey(`bchnostr:mls:state:${PUBKEY_A}:group`, PUBKEY_A)).toBe(false);

    expect(readCashAccountRecord(storage, 'mainnet', CATEGORY)).toMatchObject({
      pubkey: PUBKEY_A,
      rotation: 1,
      spend: SPEND,
    });
    expect(readCashAccountMigrationNotice(storage)).toMatchObject({
      fromPubkey: PUBKEY_B,
      toPubkey: PUBKEY_A,
      copiedKeys: 2,
    });
    clearCashAccountMigrationNotice(storage);
    expect(storage.getItem(CASHACCOUNT_MIGRATION_NOTICE_KEY)).toBeNull();
  });

  it('copies nothing on transfer and records the new owner', () => {
    const storage = memoryStorage();
    storage.setItem(`bchnostr:profile:${PUBKEY_B}`, '{"name":"old-owner"}');
    storage.setItem('bchnostr:cashaccount-accounts', JSON.stringify({
      [`mainnet:${CATEGORY}`]: {
        network: 'mainnet',
        category: CATEGORY,
        rotation: 0,
        pubkey: PUBKEY_B,
        identifier: 'alice#1234.00',
        txid: '1'.repeat(64),
        spend: SPEND,
        retiredBindings: [],
        updatedAt: 1,
        migrations: [],
      },
    }));
    const result = migrateCashAccountLocalState(storage, binding({
      pubkey: PUBKEY_A,
      spend: OTHER_SPEND,
      retiredBindings: [],
    }), 100);
    expect(result.outcome).toBe('transfer');
    expect(result.copiedKeys).toEqual([]);
    expect(storage.getItem(`bchnostr:profile:${PUBKEY_A}`)).toBeNull();
    expect(storage.getItem(`bchnostr:profile:${PUBKEY_B}`)).toBe('{"name":"old-owner"}');
    expect(readCashAccountMigrationNotice(storage)).toBeNull();
  });

  it('moves business ownership and owner-session references on same-owner rotation', () => {
    const storage = memoryStorage();
    storage.setItem(`bchnostr:profile:${PUBKEY_B}`, '{"name":"alice"}');
    storage.setItem('bchnostr:business-identities', JSON.stringify([
      { pubkey: '9'.repeat(64), ownerPubkey: PUBKEY_B, name: 'Cafe', picture: '', createdAt: 1 },
      { pubkey: '8'.repeat(64), ownerPubkey: '7'.repeat(64), name: 'Other', picture: '', createdAt: 2 },
    ]));
    storage.setItem('bchnostr:owner-session', JSON.stringify({ pubkey: PUBKEY_B, method: 'wizardconnect' }));
    storage.setItem('bchnostr:profiles', JSON.stringify({ [PUBKEY_B]: { name: 'alice' } }));
    const result = migrateCashAccountLocalState(storage, binding(), 100);
    expect(result.copiedKeys).toEqual(expect.arrayContaining([
      'bchnostr:business-identities',
      'bchnostr:owner-session',
      'bchnostr:profiles',
    ]));
    const businesses = JSON.parse(storage.getItem('bchnostr:business-identities')!) as Array<{ ownerPubkey: string }>;
    expect(businesses[0].ownerPubkey).toBe(PUBKEY_A);
    expect(businesses[1].ownerPubkey).toBe('7'.repeat(64));
    expect(JSON.parse(storage.getItem('bchnostr:owner-session')!)).toMatchObject({ pubkey: PUBKEY_A });
    expect(JSON.parse(storage.getItem('bchnostr:profiles')!)).toMatchObject({
      [PUBKEY_A]: { name: 'alice' },
    });
    expect(storage.getItem(`bchnostr:profile:${PUBKEY_A}`)).toBe('{"name":"alice"}');
  });

  it('migrates from historical same-owner bindings when no local record exists', () => {
    const storage = memoryStorage();
    storage.setItem(`bchnostr:profile:${PUBKEY_B}`, '{"name":"alice"}');
    const result = migrateCashAccountLocalState(storage, binding(), 100);
    expect(result.outcome).toBe('rotated');
    expect(result.fromPubkey).toBe(PUBKEY_B);
    expect(storage.getItem(`bchnostr:profile:${PUBKEY_A}`)).toBe('{"name":"alice"}');
  });

  it('does not notice or copy when there is no prior data', () => {
    const storage = memoryStorage();
    const result = migrateCashAccountLocalState(storage, binding({
      pubkey: PUBKEY_A,
      retiredBindings: [],
    }), 100);
    expect(result.outcome).toBe('new');
    expect(result.copiedKeys).toEqual([]);
    expect(readCashAccountMigrationNotice(storage)).toBeNull();
    expect(readCashAccountRecord(storage, 'mainnet', CATEGORY)?.pubkey).toBe(PUBKEY_A);
  });
});
