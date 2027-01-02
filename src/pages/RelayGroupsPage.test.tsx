import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupPublishResult } from '../hooks/useRelayGroups';

const { mockUseRelayGroups, mockSaveMyGroups } = vi.hoisted(() => ({
  mockUseRelayGroups: vi.fn(),
  mockSaveMyGroups: vi.fn(),
}));

vi.mock('../hooks/useAppContext', () => ({
  useAppContext: () => ({ user: { pubkey: 'a'.repeat(64) }, login: vi.fn() }),
}));
vi.mock('../hooks/useRelayGroups', () => ({ useRelayGroups: mockUseRelayGroups }));

import RelayGroupsPage from './RelayGroupsPage';

const USER = 'a'.repeat(64);
const RELAY_SELF = 'b'.repeat(64);
const OLD_RELAY = 'wss://old.example.com/';
const NEW_RELAY = 'wss://new.example.com/';
const warning = {
  groupId: 'pizza',
  currentRelayUrl: OLD_RELAY,
  newRelayUrl: NEW_RELAY,
  sources: [{ pubkey: 'c'.repeat(64), role: 'admin' as const, createdAt: 100 }],
  message: 'Group may have moved',
};
let newConnection: 'connecting' | 'connected' | 'disconnected' = 'connecting';
let hideWarningsOnNewRelay = false;

function hookState(relay: string) {
  const onNew = relay === NEW_RELAY;
  return {
    relayUrl: relay,
    relayError: null,
    connection: onNew ? newConnection : 'connected',
    connectionError: null,
    relaySelfPubkey: RELAY_SELF,
    relaySelfMismatch: false,
    relaySelfUnverified: false,
    expectedRelaySelfPubkey: null,
    relayInfoError: null,
    loading: false,
    groups: [],
    groupTree: { roots: [], byId: new Map(), orphans: [], cycles: [] },
    myGroupList: null,
    myGroups: [
      { groupId: 'tea', relayUrl: OLD_RELAY, name: 'Tea' },
      { groupId: 'pizza', relayUrl: OLD_RELAY, name: 'Pizza' },
    ],
    selectedGroupId: 'pizza',
    selectGroup: vi.fn(),
    selectedGroup: {
      groupId: 'pizza',
      metadata: undefined,
      admins: undefined,
      members: undefined,
      roles: undefined,
      pins: undefined,
      messages: [],
      membership: {
        pubkey: USER,
        isMember: false,
        roles: [],
        latestKind: null,
        latestEventId: null,
        latestCreatedAt: null,
      },
      isAdmin: false,
      subgroups: [],
    },
    migrationWarnings: onNew && hideWarningsOnNewRelay ? [] : [warning],
    lastNotice: null,
    refresh: vi.fn(),
    publishTemplate: vi.fn(),
    sendMessage: vi.fn(),
    joinGroup: vi.fn(),
    leaveGroup: vi.fn(),
    saveMyGroups: mockSaveMyGroups,
  };
}

beforeEach(() => {
  localStorage.clear();
  newConnection = 'connecting';
  hideWarningsOnNewRelay = false;
  mockUseRelayGroups.mockReset();
  mockSaveMyGroups.mockReset();
  mockUseRelayGroups.mockImplementation((options: { relay: string }) => hookState(options.relay));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RelayGroupsPage migration accept lifecycle', () => {
  it('keeps one timeout alive across connection state rerenders and fails after 12 seconds', () => {
    vi.useFakeTimers();
    const { rerender } = render(<RelayGroupsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Accept and switch relay/i }));
    expect(screen.getByText(/Switching to/i)).toBeInTheDocument();
    newConnection = 'connecting';
    rerender(<RelayGroupsPage />);
    act(() => {
      vi.advanceTimersByTime(12000);
    });
    expect(screen.getByText(/Timed out waiting for wss:\/\/new\.example\.com\/ and saving kind 10009/i)).toBeInTheDocument();
    expect(mockSaveMyGroups).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Accept and switch relay/i })).not.toBeDisabled();
  });

  it('fails immediately on connection disconnected and resets busy', async () => {
    newConnection = 'disconnected';
    render(<RelayGroupsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Accept and switch relay/i }));
    await waitFor(() => {
      expect(screen.getByText(/Could not connect to wss:\/\/new\.example\.com\/ \(disconnected\)/i)).toBeInTheDocument();
    });
    expect(mockSaveMyGroups).not.toHaveBeenCalled();
    expect(screen.queryByText(/Switching to/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Accept and switch relay/i })).not.toBeDisabled();
  });

  it('publishes the merged kind 10009 on the new relay after it connects and shows result even if warnings clear', async () => {
    hideWarningsOnNewRelay = true;
    let resolveSave: ((result: GroupPublishResult) => void) | null = null;
    mockSaveMyGroups.mockImplementation(() => new Promise<GroupPublishResult>((resolve) => { resolveSave = resolve; }));
    const { rerender } = render(<RelayGroupsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Accept and switch relay/i }));
    expect(mockSaveMyGroups).not.toHaveBeenCalled();

    newConnection = 'connected';
    rerender(<RelayGroupsPage />);
    await waitFor(() => expect(mockSaveMyGroups).toHaveBeenCalledTimes(1));
    expect(mockSaveMyGroups).toHaveBeenCalledWith(
      [
        { groupId: 'tea', relayUrl: OLD_RELAY, name: 'Tea' },
        { groupId: 'pizza', relayUrl: NEW_RELAY, name: 'Pizza' },
      ],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByText(/Switched to/i)).not.toBeInTheDocument();

    act(() => {
      resolveSave?.({ accepted: true, message: 'accepted', errorKind: null, eventId: 'd'.repeat(64) });
    });
    await waitFor(() => {
      expect(screen.getByText(/Switched to wss:\/\/new\.example\.com\/ and saved kind 10009 for pizza/i)).toBeInTheDocument();
    });
  });

  it('aborts an in-flight save on timeout and ignores a late accepted result', async () => {
    vi.useFakeTimers();
    let resolveSave: ((result: GroupPublishResult) => void) | null = null;
    let signalSeen: AbortSignal | undefined;
    mockSaveMyGroups.mockImplementation((_entries: unknown, options?: { signal?: AbortSignal }) => {
      signalSeen = options?.signal;
      return new Promise<GroupPublishResult>((resolve) => { resolveSave = resolve; });
    });
    const { rerender } = render(<RelayGroupsPage />);
    fireEvent.click(screen.getByRole('button', { name: /Accept and switch relay/i }));
    newConnection = 'connected';
    rerender(<RelayGroupsPage />);
    await act(async () => { await Promise.resolve(); });
    expect(mockSaveMyGroups).toHaveBeenCalledTimes(1);
    expect(signalSeen?.aborted).toBe(false);

    act(() => {
      vi.advanceTimersByTime(12000);
    });
    expect(signalSeen?.aborted).toBe(true);
    expect(screen.getByText(/Timed out waiting for wss:\/\/new\.example\.com\/ and saving kind 10009/i)).toBeInTheDocument();

    act(() => {
      resolveSave?.({ accepted: true, message: 'late accepted', errorKind: null, eventId: 'e'.repeat(64) });
    });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/Switched to/i)).not.toBeInTheDocument();
  });
});
