import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const { mockStatus } = vi.hoisted(() => ({ mockStatus: vi.fn() }));

vi.mock('../hooks/useNip05Verified', () => ({
  useNip05Status: mockStatus,
}));

import Nip05StatusSection from './Nip05Status';

describe('Nip05StatusSection', () => {
  beforeEach(() => {
    mockStatus.mockReset();
  });

  it('shows green verified text only when the directory confirms the name', () => {
    mockStatus.mockReturnValue('verified');
    render(<Nip05StatusSection currentNip05="alice@bchnostr.com" pubkey={'a'.repeat(64)} />);
    expect(screen.getByText(/You're verified as/i)).toBeInTheDocument();
    expect(screen.queryByText(/claimed, not confirmed yet/i)).not.toBeInTheDocument();
  });

  it('shows claimed, not confirmed yet when unverified', () => {
    mockStatus.mockReturnValue('unverified');
    render(<Nip05StatusSection currentNip05="alice@bchnostr.com" pubkey={'a'.repeat(64)} />);
    expect(screen.getByText(/claimed, not confirmed yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/You're verified as/i)).not.toBeInTheDocument();
  });

  it('does not claim verified when the directory is unknown', () => {
    mockStatus.mockReturnValue('unknown');
    render(<Nip05StatusSection currentNip05="alice@bchnostr.com" pubkey={'a'.repeat(64)} />);
    expect(screen.getByText(/claimed, not confirmed yet/i)).toBeInTheDocument();
  });

  it('handles mixed case, whitespace and the @bchnostr shorthand', () => {
    mockStatus.mockReturnValue('unverified');
    const { rerender } = render(
      <Nip05StatusSection currentNip05="  Alice@BCHNostr.com  " pubkey={'a'.repeat(64)} />,
    );
    expect(screen.getByText(/claimed, not confirmed yet/i)).toBeInTheDocument();
    rerender(<Nip05StatusSection currentNip05="alice@bchnostr" pubkey={'a'.repeat(64)} />);
    expect(screen.getByText(/claimed, not confirmed yet/i)).toBeInTheDocument();
  });

  it('renders nothing for a different NIP-05 domain', () => {
    mockStatus.mockReturnValue('unverified');
    const { container } = render(
      <Nip05StatusSection currentNip05="alice@example.com" pubkey={'a'.repeat(64)} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
