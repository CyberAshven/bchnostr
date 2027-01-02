import { describe, expect, it, vi } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  LINKED_ACCOUNTS_KIND,
  VERIFICATION_TEXT_PREFIX,
  buildLinkedAccountsTemplate,
  clearLinkedAccountVerificationCache,
  getCachedLinkedAccountVerification,
  linkedAccountProofUrl,
  normalizeLinkedAccount,
  parseLinkedAccounts,
  parseLinkedAccountsEvent,
  proofContainsNpub,
  verificationText,
  verificationTextForPubkey,
  verifyBlueskyClaim,
  verifyGithubClaim,
  verifyLinkedAccount,
  verifyMastodonClaim,
} from './nip39';

const pubkey = 'a'.repeat(64);
const npub = nip19.npubEncode(pubkey);

function mockResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  const headers = new Map(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    body: null,
    text: async () => body,
  } as unknown as Response;
}

describe('NIP-39 linked accounts', () => {
  it('normalizes and validates platform claims', () => {
    expect(normalizeLinkedAccount({
      platform: 'GitHub', identity: ' Semisol ', proof: '9721CE4EE4FCEB91C9711CA2A6C9A5AB',
    })).toMatchObject({
      platform: 'github',
      identity: 'semisol',
      proof: '9721ce4ee4fceb91c9711ca2a6c9a5ab',
      proofUrl: 'https://gist.github.com/semisol/9721ce4ee4fceb91c9711ca2a6c9a5ab',
      verification: 'github',
    });
    expect(normalizeLinkedAccount({ platform: 'twitter', identity: 'Semisol_Public', proof: '1619358434134196225' })).toMatchObject({
      identity: 'semisol_public',
      proofUrl: 'https://twitter.com/semisol_public/status/1619358434134196225',
      verification: 'unsupported',
    });
    expect(normalizeLinkedAccount({
      platform: 'mastodon', identity: 'bitcoinhackers.org/@Semisol', proof: '109775066355589974',
    })).toMatchObject({
      identity: 'bitcoinhackers.org/@semisol',
      proofUrl: 'https://bitcoinhackers.org/@semisol/109775066355589974',
      verification: 'mastodon',
    });
    expect(normalizeLinkedAccount({ platform: 'telegram', identity: '1087295469', proof: 'nostrdirectory/770' })).toMatchObject({
      proofUrl: 'https://t.me/nostrdirectory/770',
      verification: 'unsupported',
    });
    expect(normalizeLinkedAccount({ platform: 'bluesky', identity: 'Alice.Bsky.Social', proof: '3jt5hlibeol2i' })).toMatchObject({
      identity: 'alice.bsky.social',
      proofUrl: 'https://bsky.app/profile/alice.bsky.social/post/3jt5hlibeol2i',
      verification: 'bluesky',
    });
    expect(normalizeLinkedAccount({
      platform: 'discord', identity: 'Alice_1', proof: '12345/67890/111213',
    })).toMatchObject({
      identity: 'alice_1',
      proofUrl: 'https://discord.com/channels/12345/67890/111213',
      verification: 'unsupported',
    });
    expect(linkedAccountProofUrl('github', 'semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab')).toBe(
      'https://gist.github.com/semisol/9721ce4ee4fceb91c9711ca2a6c9a5ab',
    );
  });

  it('rejects malformed platform, identity and proof values', () => {
    expect(normalizeLinkedAccount({ platform: 'unknown', identity: 'x', proof: 'y' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'github', identity: '-bad', proof: '9721ce4ee4fceb91c9711ca2a6c9a5ab' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'github', identity: 'alice', proof: 'short' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'twitter', identity: 'a'.repeat(16), proof: '123' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'twitter', identity: 'alice', proof: 'not-a-tweet' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'mastodon', identity: 'mastodon.social', proof: '123' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'mastodon', identity: 'mastodon.social/@alice', proof: 'abc' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'telegram', identity: 'alice', proof: 'chan/1' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'telegram', identity: '123', proof: 'x/y' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'bluesky', identity: '@alice.bsky.social', proof: 'abc' })).toBeNull();
    expect(normalizeLinkedAccount({ platform: 'discord', identity: 'alice', proof: '123/456' })).toBeNull();
  });

  it('builds verification text and accepts any proof containing the npub', () => {
    expect(verificationText(npub)).toBe(`${VERIFICATION_TEXT_PREFIX}${npub}`);
    expect(verificationTextForPubkey(pubkey)).toBe(`${VERIFICATION_TEXT_PREFIX}${npub}`);
    expect(verificationTextForPubkey('not-hex')).toBeNull();
    expect(() => verificationText('   ')).toThrow();
    expect(proofContainsNpub(`old style proof ${npub} thanks`, npub)).toBe(true);
    expect(proofContainsNpub('no key here', npub)).toBe(false);
  });

  it('parses i tags preserving extra cells and unknown tags', () => {
    const parsed = parseLinkedAccounts([
      ['i', 'github:semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', 'extra-cell', 'another'],
      ['i', 'twitter:semisol_public', '1619358434134196225'],
      ['i', 'mastodon:bitcoinhackers.org/@semisol', '109775066355589974'],
      ['i', 'telegram:1087295469', 'nostrdirectory/770'],
      ['i', 'github:bad-user', 'not-a-gist'],
      ['i', 'futureplatform:alice', 'proof'],
      ['i', 'missing-proof'],
      ['p', pubkey, 'wss://relay.example.com'],
      ['r', 'https://example.com/extra'],
    ]);
    expect(parsed.accounts).toHaveLength(4);
    expect(parsed.accounts[0]).toMatchObject({
      platform: 'github',
      identity: 'semisol',
      extraCells: ['extra-cell', 'another'],
    });
    expect(parsed.unknownTags).toEqual([
      ['i', 'github:bad-user', 'not-a-gist'],
      ['i', 'futureplatform:alice', 'proof'],
      ['i', 'missing-proof'],
      ['p', pubkey, 'wss://relay.example.com'],
      ['r', 'https://example.com/extra'],
    ]);
    expect(parseLinkedAccounts('not-an-array')).toEqual({ accounts: [], unknownTags: [] });
    expect(parseLinkedAccountsEvent({ kind: 1, tags: [] })).toBeNull();
    expect(parseLinkedAccountsEvent({ kind: LINKED_ACCOUNTS_KIND, tags: [] })).toEqual({ accounts: [], unknownTags: [] });
  });

  it('builds kind 10011 templates preserving extra cells and unknown tags', () => {
    const template = buildLinkedAccountsTemplate({
      accounts: [
        {
          platform: 'github',
          identity: 'Semisol',
          proof: '9721CE4EE4FCEB91C9711CA2A6C9A5AB',
          extraCells: ['future-proof-cell'],
        },
        { platform: 'bluesky', identity: 'alice.bsky.social', proof: '3jt5hlibeol2i' },
      ],
      unknownTags: [['p', pubkey, 'wss://relay.example.com'], ['i', 'futureplatform:alice', 'proof']],
      createdAt: 123,
    });
    expect(template.kind).toBe(LINKED_ACCOUNTS_KIND);
    expect(template.content).toBe('');
    expect(template.created_at).toBe(123);
    expect(template.tags).toEqual([
      ['i', 'github:semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', 'future-proof-cell'],
      ['i', 'bluesky:alice.bsky.social', '3jt5hlibeol2i'],
      ['p', pubkey, 'wss://relay.example.com'],
      ['i', 'futureplatform:alice', 'proof'],
    ]);
    expect(() => buildLinkedAccountsTemplate({ accounts: [{ platform: 'github', identity: 'x', proof: 'bad' }] })).toThrow(/Invalid/);
    expect(() => buildLinkedAccountsTemplate({
      accounts: [],
      unknownTags: [['bad', 1 as unknown as string]],
    })).toThrow(/Invalid/);
  });

  it('verifies a GitHub gist through api.github.com with owner and npub checks', async () => {
    const gist = {
      owner: { login: 'Semisol' },
      files: { 'nostr.txt': { content: verificationText(npub) } },
    };
    const fetchImpl = vi.fn(async (_input: string, _init?: RequestInit) => mockResponse(JSON.stringify(gist)));
    const result = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, { fetchImpl });
    expect(result).toEqual({ status: 'verified' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.github.com/gists/9721ce4ee4fceb91c9711ca2a6c9a5ab');
    expect(init?.signal).toBeInstanceOf(AbortSignal);

    const wrongOwner = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse(JSON.stringify({ ...gist, owner: { login: 'someoneelse' } })),
    });
    expect(wrongOwner.status).toBe('unverified');

    const missingNpub = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse(JSON.stringify({ ...gist, files: { 'a.txt': { content: 'hello' } } })),
    });
    expect(missingNpub.status).toBe('unverified');

    const notFound = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse('{}', { status: 404 }),
    });
    expect(notFound.status).toBe('unverified');

    const serverError = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse('oops', { status: 500 }),
    });
    expect(serverError.status).toBe('error');

    const badJson = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse('not json'),
    });
    expect(badJson.status).toBe('error');

    const tooLarge = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: async () => mockResponse(JSON.stringify(gist)),
      maxResponseBytes: 5,
    });
    expect(tooLarge.status).toBe('error');

    const abortedFetch = (_input: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
    const timedOut = await verifyGithubClaim('semisol', '9721ce4ee4fceb91c9711ca2a6c9a5ab', npub, {
      fetchImpl: abortedFetch,
      timeoutMs: 5,
    });
    expect(timedOut).toMatchObject({ status: 'error', reason: 'Request timed out' });
  });

  it('verifies Bluesky and Mastodon posts via their public APIs', async () => {
    const bskyFetch = vi.fn(async (_input: string, _init?: RequestInit) => mockResponse(JSON.stringify({
      thread: {
        post: {
          author: { handle: 'alice.bsky.social' },
          record: { text: verificationText(npub) },
        },
      },
    })));
    expect(await verifyBlueskyClaim('alice.bsky.social', '3jt5hlibeol2i', npub, { fetchImpl: bskyFetch })).toEqual({ status: 'verified' });
    expect(bskyFetch.mock.calls[0][0]).toBe(
      `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(`at://alice.bsky.social/app.bsky.feed.post/3jt5hlibeol2i`)}`,
    );
    const wrongHandle = await verifyBlueskyClaim('alice.bsky.social', '3jt5hlibeol2i', npub, {
      fetchImpl: async () => mockResponse(JSON.stringify({
        thread: { post: { author: { handle: 'bob.bsky.social' }, record: { text: verificationText(npub) } } },
      })),
    });
    expect(wrongHandle.status).toBe('unverified');

    const mastoFetch = vi.fn(async (_input: string, _init?: RequestInit) => mockResponse(JSON.stringify({
      account: { username: 'semisol', acct: 'semisol@bitcoinhackers.org' },
      content: `<p>${verificationText(npub)}</p>`,
    })));
    expect(await verifyMastodonClaim('bitcoinhackers.org/@semisol', '109775066355589974', npub, { fetchImpl: mastoFetch }))
      .toEqual({ status: 'verified' });
    expect(mastoFetch.mock.calls[0][0]).toBe('https://bitcoinhackers.org/api/v1/statuses/109775066355589974');
    const wrongInstance = await verifyMastodonClaim('bitcoinhackers.org/@semisol', '109775066355589974', npub, {
      fetchImpl: async () => mockResponse(JSON.stringify({
        account: { username: 'semisol', acct: 'semisol@other.example' },
        content: verificationText(npub),
      })),
    });
    expect(wrongInstance.status).toBe('unverified');
  });

  it('caches verification results and marks unsupported platforms unverified-but-unsupported', async () => {
    clearLinkedAccountVerificationCache();
    const fetchImpl = vi.fn(async () => mockResponse(JSON.stringify({
      owner: { login: 'semisol' },
      files: { 'nostr.txt': { content: verificationText(npub) } },
    })));
    const account = { platform: 'github', identity: 'semisol', proof: '9721ce4ee4fceb91c9711ca2a6c9a5ab' };
    const first = await verifyLinkedAccount(account, npub, { fetchImpl });
    expect(first).toEqual({ status: 'verified' });
    expect(getCachedLinkedAccountVerification(account, npub)).toEqual({ status: 'verified' });
    const second = await verifyLinkedAccount(account, npub, { fetchImpl });
    expect(second).toEqual({ status: 'verified' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(getCachedLinkedAccountVerification(account, npub)).toEqual({ status: 'verified' });

    const unsupportedFetch = vi.fn(async () => mockResponse('{}'));
    const unsupported = await verifyLinkedAccount(
      { platform: 'twitter', identity: 'semisol', proof: '12345' },
      npub,
      { fetchImpl: unsupportedFetch },
    );
    expect(unsupported.status).toBe('unsupported');
    expect(unsupportedFetch).not.toHaveBeenCalled();

    const sharedFetch = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return mockResponse(JSON.stringify({
        owner: { login: 'other' },
        files: { 'a.txt': { content: npub } },
      }));
    });
    const otherAccount = { platform: 'github', identity: 'other', proof: 'aaaaaaaaaaaaaaaa' };
    const [a, b] = await Promise.all([
      verifyLinkedAccount(otherAccount, npub, { fetchImpl: sharedFetch }),
      verifyLinkedAccount(otherAccount, npub, { fetchImpl: sharedFetch }),
    ]);
    expect(a).toEqual({ status: 'verified' });
    expect(b).toEqual({ status: 'verified' });
    expect(sharedFetch).toHaveBeenCalledTimes(1);

    clearLinkedAccountVerificationCache();
    await verifyLinkedAccount(account, npub, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
