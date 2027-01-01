import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import SwapPage from './SwapPage';

describe('SwapPage', () => {
  it('links only to the hosted THORChain swap page in a new tab', () => {
    render(<SwapPage />);
    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      expect(href.startsWith('https://swap.thorchain.org/')).toBe(true);
      expect(href).not.toContain('thorchain-widget');
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    }
    const launch = screen.getByRole('link', { name: /Launch Swap/i });
    const url = new URL(launch.getAttribute('href') || '');
    expect(url.searchParams.get('sellAsset')).toBe('BTC.BTC');
    expect(url.searchParams.get('buyAsset')).toBe('ETH.ETH');
  });
});
