import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Event } from 'nostr-tools';

const { mockUseBookmarks, mockUseNostrQuery, mockUseWebBookmarks } = vi.hoisted(() => ({
  mockUseBookmarks: vi.fn(),
  mockUseNostrQuery: vi.fn(),
  mockUseWebBookmarks: vi.fn(),
}));

vi.mock('../hooks/useAppContext', () => ({
  useAppContext: () => ({ user: { pubkey: 'a'.repeat(64) } }),
}));
vi.mock('../hooks/useBookmarks', () => ({ useBookmarks: mockUseBookmarks }));
vi.mock('../hooks/useNostrQuery', () => ({ useNostrQuery: mockUseNostrQuery }));
vi.mock('../hooks/useWebBookmarks', () => ({ useWebBookmarks: mockUseWebBookmarks }));
vi.mock('../components/PostCard', () => ({
  default: ({ event }: { event: { id: string } }) => React.createElement('div', { 'data-testid': 'post-card' }, event.id),
}));

import BookmarksPage from './BookmarksPage';

const event: Event = {
  id: 'a'.repeat(64),
  pubkey: 'b'.repeat(64),
  created_at: 1,
  kind: 1,
  tags: [],
  content: 'saved post',
  sig: 'f'.repeat(128),
};

beforeEach(() => {
  mockUseBookmarks.mockReset();
  mockUseNostrQuery.mockReset();
  mockUseWebBookmarks.mockReset();
  mockUseBookmarks.mockReturnValue({
    bookmarks: [event.id],
    loading: false,
    refetch: vi.fn(),
  });
  mockUseWebBookmarks.mockReturnValue({
    bookmarks: [],
    loading: false,
    saving: false,
    error: null,
    addBookmark: vi.fn(),
    updateBookmark: vi.fn(),
    deleteBookmark: vi.fn(),
    refetch: vi.fn(),
    clearError: vi.fn(),
  });
});

describe('BookmarksPage Posts tab retention', () => {
  it('keeps the previous non-empty events visible while a refetch temporarily returns empty', () => {
    mockUseNostrQuery.mockReturnValue({ events: [event], loading: false, refetch: vi.fn() });
    const { rerender } = render(<BookmarksPage />);
    expect(screen.getByTestId('post-card')).toHaveTextContent(event.id);

    mockUseNostrQuery.mockReturnValue({ events: [], loading: true, refetch: vi.fn() });
    rerender(<BookmarksPage />);
    expect(screen.getByTestId('post-card')).toHaveTextContent(event.id);
  });

  it('shows the Web tab add form without removing the Posts tab', () => {
    mockUseNostrQuery.mockReturnValue({ events: [event], loading: false, refetch: vi.fn() });
    render(<BookmarksPage />);
    expect(screen.getByRole('button', { name: /Posts/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Web/i }));
    expect(screen.getByText(/Add web bookmark/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/https:\/\/example.com\/page/i)).toBeInTheDocument();
  });
});
