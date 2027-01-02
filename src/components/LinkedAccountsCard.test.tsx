import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { nip19, type Event } from 'nostr-tools';
import LinkedAccountsCard from './LinkedAccountsCard';
import { clearLinkedAccountVerificationCache } from '../lib/nip39';

const pubkey = 'a'.repeat(64);
const npub = nip19.npubEncode(pubkey);
const gistId = '9721ce4ee4fceb91c9711ca2a6c9a5ab';

const mocks = vi.hoisted(() => ({
  events: [] as Event[],
  fetch: vi.fn(async (_input: string, _init?: RequestInit): Promise<Response> => {
    throw new Error('unexpected fetch');
  }),
}));

vi.mock('../hooks/useNostrQuery', () => ({
  useNostrQuery: () => ({
    events: mocks.events,
    loading: false,
    refetch: () => {},
    hasMore: false,
  }),
}));

function mockResponse(body: string): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: null,
    text: async () => body,
  } as unknown as Response;
}

function linkedAccountsEvent(): Event {
  return {
    id: '1'.repeat(64),
    pubkey,
    kind: 10011,
    created_at: 100,
    content: '',
    tags: [['i', 'github:semisol', gistId]],
    sig: 'sig',
  };
}

function githubGistResponse(): Response {
  return mockResponse(JSON.stringify({
    owner: { login: 'semisol' },
    files: {
      'nostr.txt': {
        content: `Verifying that I control the following Nostr public key: ${npub}`,
      },
    },
  }));
}

describe('LinkedAccountsCard', () => {
  beforeEach(() => {
    clearLinkedAccountVerificationCache();
    mocks.events.length = 0;
    mocks.fetch.mockReset();
    vi.stubGlobal('fetch', mocks.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not fetch third-party proof URLs automatically on profile render', () => {
    mocks.events.push(linkedAccountsEvent());
    const { rerender } = render(<LinkedAccountsCard pubkey={pubkey} />);

    expect(screen.getByText('Unverified')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Verify proof' })).toBeInTheDocument();
    expect(screen.queryByText('Verified')).not.toBeInTheDocument();
    expect(mocks.fetch).not.toHaveBeenCalled();

    rerender(<LinkedAccountsCard pubkey={pubkey} />);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.queryByText('Verified')).not.toBeInTheDocument();
  });

  it('verifies a claim only when the user clicks the manual verify button', async () => {
    mocks.events.push(linkedAccountsEvent());
    mocks.fetch.mockResolvedValue(githubGistResponse());

    render(<LinkedAccountsCard pubkey={pubkey} />);
    expect(mocks.fetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Verify proof' }));

    expect(await screen.findByText('Verified')).toBeInTheDocument();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe(`https://api.github.com/gists/${gistId}`);
  });
});
