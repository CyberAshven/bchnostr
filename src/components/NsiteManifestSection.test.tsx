import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildNamedSiteTemplate, buildRootSiteTemplate, namedSiteLabel } from '../lib/nip5A';

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));
vi.mock('../hooks/useNostrQuery', () => ({ useNostrQuery: mockQuery }));

import NsiteManifestSection from './NsiteManifestSection';

const PUBKEY = '266815e0c9210dfa324c6cba3573b14bee49da4209a9456f9484e5106cd408a5';

describe('NsiteManifestSection', () => {
  it('shows valid manifests read-only with canonical link and copy control', () => {
    mockQuery.mockReturnValue({
      events: [
        {
          ...buildNamedSiteTemplate({
            identifier: 'blog',
            paths: [{ path: '/index.html', sha256: 'a'.repeat(64) }],
            title: 'My Blog',
            description: 'A blog hosted on Nostr',
            createdAt: 200,
          }),
          pubkey: PUBKEY,
          id: '1'.repeat(64),
        },
        {
          ...buildRootSiteTemplate({
            paths: [{ path: '/index.html', sha256: 'b'.repeat(64) }],
            title: 'My Root',
            createdAt: 100,
          }),
          pubkey: PUBKEY,
          id: '2'.repeat(64),
        },
        {
          ...buildNamedSiteTemplate({
            identifier: 'other',
            paths: [{ path: '/index.html', sha256: 'c'.repeat(64) }],
            title: 'Wrong Author',
            createdAt: 150,
          }),
          pubkey: 'b'.repeat(64),
          id: '4'.repeat(64),
        },
        { kind: 35128, created_at: 1, content: '', tags: [['d', 'bad-'], ['path', '/index.html', 'nothex']], pubkey: PUBKEY, id: '3'.repeat(64) },
      ],
      loading: false,
    });

    render(<NsiteManifestSection pubkey={PUBKEY.toUpperCase()} />);
    expect(screen.getByText(/Nsites \(NIP-5A\)/i)).toBeInTheDocument();
    expect(screen.getByText('My Blog')).toBeInTheDocument();
    expect(screen.getByText('My Root')).toBeInTheDocument();
    expect(screen.queryByText('Wrong Author')).not.toBeInTheDocument();
    expect(screen.queryByText(/bad-/)).not.toBeInTheDocument();
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ kinds: [15128, 35128, 5128], authors: [PUBKEY], limit: 100 }],
      enabled: true,
    }));

    const link = screen.getByRole('link', { name: /Open My Blog/i });
    expect(link.getAttribute('href')).toBe(`https://${namedSiteLabel(PUBKEY, 'blog')}.nsite.lol`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.getAllByTitle('Copy aggregate hash').length).toBe(2);
  });

  it('shows an empty state when no valid manifests are available', () => {
    mockQuery.mockReturnValue({ events: [], loading: false });
    render(<NsiteManifestSection pubkey={PUBKEY} />);
    expect(screen.getByText(/No valid NIP-5A manifests/i)).toBeInTheDocument();
  });
});
