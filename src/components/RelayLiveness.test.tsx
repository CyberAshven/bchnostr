import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { RELAY_DISCOVERY_KIND, RELAY_MONITOR_KIND } from '../lib/nip66';

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }));
vi.mock('../hooks/useNostrQuery', () => ({ useNostrQuery: mockQuery }));

import RelayLiveness from './RelayLiveness';

describe('RelayLiveness', () => {
  it('shows monitor age, RTT, network, type, NIPs and requirements as single-source advisory', () => {
    const secret = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    const discovery = finalizeEvent({
      kind: RELAY_DISCOVERY_KIND,
      created_at: now - 120,
      content: JSON.stringify({ name: 'Example Relay', version: '1.2.3' }),
      tags: [
        ['d', 'wss://relay.example.com/'],
        ['rtt-open', '234'],
        ['n', 'clearnet'],
        ['T', 'General'],
        ['N', '40'],
        ['N', '33'],
        ['R', 'auth'],
        ['R', '!payment'],
        ['t', 'nostr'],
      ],
    }, secret);
    const announcement = finalizeEvent({
      kind: RELAY_MONITOR_KIND,
      created_at: now - 200,
      content: '',
      tags: [['frequency', '3600'], ['c', 'open']],
    }, secret);

    mockQuery.mockImplementation((options: { filters: Array<{ kinds?: number[] }> }) => {
      const kinds = options.filters?.[0]?.kinds ?? [];
      if (kinds.includes(RELAY_DISCOVERY_KIND)) return { events: [discovery], loading: false };
      if (kinds.includes(RELAY_MONITOR_KIND)) return { events: [announcement], loading: false };
      return { events: [], loading: false };
    });

    render(<RelayLiveness relayUrl="wss://relay.example.com" />);
    expect(screen.getByText(/Relay liveness \(NIP-66\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Single source/i)).toBeInTheDocument();
    expect(screen.getByText(/open 234 ms/i)).toBeInTheDocument();
    expect(screen.getAllByText(/clearnet/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/General/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/NIP-40, NIP-33/i)).toBeInTheDocument();
    expect(screen.getByText(/auth, !payment/i)).toBeInTheDocument();
    expect(screen.getAllByText(/fresh/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/3600s/)).toBeInTheDocument();
    expect(screen.getByText(/Example Relay v1.2.3/)).toBeInTheDocument();
    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({
      filters: [{ kinds: [RELAY_DISCOVERY_KIND], '#d': ['wss://relay.example.com/'], limit: 100 }],
      enabled: true,
    }));
    expect(screen.getByText(/never changes relay connectivity or the enabled relay list/i)).toBeInTheDocument();
  });

  it('reports absence without treating it as down', () => {
    mockQuery.mockReturnValue({ events: [], loading: false });
    render(<RelayLiveness relayUrl="wss://relay.example.com" />);
    expect(screen.getByText(/No fresh monitor data/i)).toBeInTheDocument();
    expect(screen.getByText(/No kind 30166 reports found/i)).toBeInTheDocument();
    expect(screen.queryByText(/offline/i)).not.toBeInTheDocument();
  });
});
