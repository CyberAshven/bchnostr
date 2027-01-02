import { describe, expect, it } from 'vitest';
import {
  buildNip43JoinRequestTemplate,
  buildNip43LeaveRequestTemplate,
  currentRelayMembers,
  parseRelayMemberChange,
  parseRelayMembershipList,
  parseRelayRole,
  relaySupportsNip43,
} from './nip43';

const SELF = 'a'.repeat(64);
const MEMBER_A = 'b'.repeat(64);
const MEMBER_B = 'c'.repeat(64);

describe('NIP-43 relay access metadata', () => {
  it('parses relay-authored role and membership events only from the relay self pubkey', () => {
    const role = parseRelayRole({
      kind: 33534,
      pubkey: SELF,
      created_at: 10,
      tags: [['-'], ['d', 'mod'], ['label', 'Moderator'], ['description', 'Keeps order'], ['color', '120'], ['order', '2']],
    }, SELF);
    expect(role).toEqual({
      id: 'mod',
      label: 'Moderator',
      description: 'Keeps order',
      color: 120,
      order: 2,
      pubkey: SELF,
      createdAt: 10,
    });
    expect(parseRelayRole({ kind: 33534, pubkey: MEMBER_A, created_at: 10, tags: [['-'], ['d', 'mod']] }, SELF)).toBeNull();
    expect(parseRelayRole({ kind: 33534, pubkey: SELF, created_at: 10, tags: [['d', 'mod']] }, SELF)).toBeNull();

    const list = parseRelayMembershipList({
      kind: 13534,
      pubkey: SELF,
      created_at: 11,
      tags: [['-'], ['member', MEMBER_A, 'mod'], ['member', MEMBER_B], ['member', 'not-hex']],
    }, SELF);
    expect(list?.members).toEqual([
      { pubkey: MEMBER_A, roles: ['mod'] },
      { pubkey: MEMBER_B, roles: [] },
    ]);
    expect(parseRelayMembershipList({ kind: 13534, pubkey: MEMBER_A, created_at: 11, tags: [['-'], ['member', MEMBER_A]] }, SELF)).toBeNull();
  });

  it('applies add/remove member changes and builds join/leave requests', () => {
    const base = parseRelayMembershipList({ kind: 13534, pubkey: SELF, created_at: 1, tags: [['-'], ['member', MEMBER_A]] }, SELF);
    const add = parseRelayMemberChange({ kind: 8000, pubkey: SELF, created_at: 2, tags: [['-'], ['p', MEMBER_B]] }, SELF);
    const remove = parseRelayMemberChange({ kind: 8001, pubkey: SELF, created_at: 3, tags: [['-'], ['p', MEMBER_A]] }, SELF);
    expect(add && remove).toBeTruthy();
    expect(currentRelayMembers(base, [remove!, add!])).toEqual([{ pubkey: MEMBER_B, roles: [] }]);
    expect(parseRelayMemberChange({ kind: 8000, pubkey: MEMBER_A, created_at: 2, tags: [['-'], ['p', MEMBER_B]] }, SELF)).toBeNull();

    const join = buildNip43JoinRequestTemplate('invite-123', 20);
    expect(join).toEqual({ kind: 28934, content: '', tags: [['-'], ['claim', 'invite-123']], created_at: 20 });
    expect(buildNip43LeaveRequestTemplate(21)).toEqual({ kind: 28936, content: '', tags: [['-']], created_at: 21 });
    expect(() => buildNip43JoinRequestTemplate('  ')).toThrow(/claim/i);
    expect(relaySupportsNip43([1, '43'])).toBe(true);
    expect(relaySupportsNip43([1, 11])).toBe(false);
  });
});
