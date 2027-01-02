import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import UserStatusPill from './UserStatusPill';
import BridgedBadge from './BridgedBadge';
import BotBadge from './BotBadge';

describe('social badges', () => {
  it('renders a status pill with NIP-30 emoji and a safe external link', () => {
    render(
      <UserStatusPill
        status={{
          type: 'music',
          content: 'Listening :bch:',
          url: 'https://example.com/song',
          emojiTags: [['emoji', 'bch', 'https://example.com/bch.png']],
          createdAt: 1,
        }}
        compact
      />,
    );
    expect(screen.getByText(/Listening/)).toBeInTheDocument();
    expect(screen.getByAltText(':bch:')).toHaveAttribute('src', 'https://example.com/bch.png');
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://example.com/song');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveClass('no-navigate');
  });

  it('renders non-http status URLs as plain text', () => {
    const { container } = render(
      <UserStatusPill
        status={{ type: 'music', content: 'Song', url: 'spotify:track:abc', emojiTags: [], createdAt: 1 }}
      />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText('Song')).toBeInTheDocument();
  });

  it('renders a bridged badge linking safe sources with no-navigate', () => {
    render(<BridgedBadge tags={[['proxy', 'https://example.com/post', 'activitypub']]} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://example.com/post');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveClass('no-navigate');
    expect(link).toHaveTextContent('Bridged · ActivityPub');
  });

  it('renders an unsafe bridged source as a non-link badge', () => {
    const { container } = render(
      <BridgedBadge tags={[['proxy', 'javascript:alert(1)', 'web']]} />,
    );
    expect(container.querySelector('a')).toBeNull();
    expect(container).toHaveTextContent('Bridged · Web');
  });

  it('renders the bot badge', () => {
    render(<BotBadge />);
    expect(screen.getByText('Bot')).toBeInTheDocument();
  });
});
