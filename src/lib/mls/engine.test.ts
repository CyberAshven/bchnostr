import { describe, it, expect } from 'vitest';
import {
  acceptAll,
  appDataUpdateProposalType,
  clientStateDecoder,
  clientStateEncoder,
  createCommit,
  createGroup,
  decode,
  defaultProposalTypes,
  encode,
  joinGroup,
  nodeTypes,
  makeCustomExtension,
  mlsMessageEncoder,
  privateKeyPackageEncoder,
  processMessage,
  protocolVersions,
  wireformats,
} from 'ts-mls';
import {
  buildKind445,
  commitAddMember,
  decryptKind445Content,
  encodeMlsBytes,
  decodeMlsBytes,
  encryptMlsMessage,
  ensureMlsCrypto,
  generateMlsKeyPackage,
  innerKind9,
  mlsContext,
  parseApplicationPayload,
  authenticatedSender,
  createMlsGroup,
  createMlsIncomingPolicy,
  leafIdentityContinuity,
  loadMlsGroups,
  joinMlsGroupFromWelcome,
  addMlsMembers,
  KIND_GROUP_EVENT,
  PRIVATE_MLS_MAX_MEMBERS,
  processMlsMessageForState,
  unsignedMlsRumor,
  assertPrivateGroupCapacity,
} from './engine';
import { getPublicKey } from 'nostr-tools';
import { createNsecSigner } from '../nsecSigner';
import { createNip17GiftWraps, unwrapNip17Wrap } from '../nip17';
import { decodeNostrGroupData, encodeNostrGroupData, MARMOT_GROUP_DATA_EXT } from './groupData';
import { encodeAdminPolicy } from './marmot';
import { hexToBytes } from '@noble/hashes/utils.js';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const RELAYS = ['wss://relay.example'];

describe('MLS Marmot engine', () => {
  it('encodes and decodes 0xF2EE group data', () => {
    const data = encodeNostrGroupData({
      nostrGroupId: new Uint8Array(32).fill(7),
      name: 'crew',
      description: 'test group',
      adminPubKeys: [A],
      relays: RELAYS,
    });
    expect(data[1]).toBe(2);
    const decoded = decodeNostrGroupData(data);
    expect(decoded?.name).toBe('crew');
    expect(decoded?.adminPubKeys).toEqual([A]);
    expect(decoded?.relays).toEqual(RELAYS);
  });

  it('adds a member, joins by welcome and decrypts a kind 9 message', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const bKp = await generateMlsKeyPackage(B);
    const groupId = new Uint8Array(32).fill(4);
    const nostrGroupId = new Uint8Array(32).fill(9);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId,
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
      extensions: [
        makeCustomExtension({
          extensionType: MARMOT_GROUP_DATA_EXT,
          extensionData: encodeNostrGroupData({
            nostrGroupId,
            name: 'crew',
            description: '',
            adminPubKeys: [A],
            relays: RELAYS,
          }),
        }),
      ],
    });
    const step = await commitAddMember(state, bKp.publicPackage);
    expect(step.welcome).toBeDefined();
    const bState = await joinGroup({
      context: mlsContext(impl),
      welcome: step.welcome!.welcome,
      keyPackage: bKp.publicPackage,
      privateKeys: bKp.privatePackage,
    });
    const decryptedWelcome = decodeMlsBytes(encodeMlsBytes(step.welcome!));
    expect(decryptedWelcome?.wireformat).toBe(wireformats.mls_welcome);
    const payload = JSON.stringify(innerKind9(A, 'gm MLS'));
    const sent = await encryptMlsMessage(step.newState, payload);
    const event = await buildKind445(sent.newState, sent.message, '09'.repeat(32));
    expect(event.kind).toBe(445);
    expect(event.pubkey).not.toBe(A);
    expect(JSON.stringify(event)).not.toContain('gm MLS');
    expect(JSON.stringify(event)).not.toContain('44'.repeat(32));
    const decrypted = await decryptKind445Content(step.newState, event.content);
    expect(decrypted).not.toBeNull();
    if (
      !decrypted ||
      (decrypted.wireformat !== wireformats.mls_private_message &&
        decrypted.wireformat !== wireformats.mls_public_message)
    ) {
      throw new Error('expected a framed MLS application message');
    }
    const processed = await processMessage({
      context: mlsContext(impl),
      state: bState,
      message: decrypted,
      callback: acceptAll,
    });
    expect(processed.kind).toBe('applicationMessage');
    if (processed.kind === 'applicationMessage') {
      const parsed = parseApplicationPayload(processed.message);
      expect(parsed.text).toBe('gm MLS');
      expect(parsed.from).toBe(A);
      expect(authenticatedSender(processed.newState, processed.senderLeafIndex, A)).toBe(A);
      expect(authenticatedSender(processed.newState, processed.senderLeafIndex, B)).toBeNull();
    }
  });

  it('decrypts a commit with the previous epoch group-event key', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const bKp = await generateMlsKeyPackage(B);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(1),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const oldMessage = await encryptMlsMessage(state, JSON.stringify(innerKind9(A, 'old epoch')));
    const oldEvent = await buildKind445(oldMessage.newState, oldMessage.message, 'bb'.repeat(32));
    const step = await commitAddMember(state, bKp.publicPackage);
    const oldExporter = state.keySchedule.exporterSecret;
    expect(await decryptKind445Content(step.newState, oldEvent.content)).toBeNull();
    expect(await decryptKind445Content(step.newState, oldEvent.content, [oldExporter])).not.toBeNull();
    const commitEvent = await buildKind445(state, step.commit, 'aa'.repeat(32));
    const decoded = await decryptKind445Content(state, commitEvent.content);
    expect(decoded).not.toBeNull();
    if (
      decoded &&
      (decoded.wireformat === wireformats.mls_private_message ||
        decoded.wireformat === wireformats.mls_public_message)
    ) {
      const bState = await joinGroup({
        context: mlsContext(impl),
        welcome: step.welcome!.welcome,
        keyPackage: bKp.publicPackage,
        privateKeys: bKp.privatePackage,
      });
      expect(bState.groupContext.epoch).toBeGreaterThan(0n);
    }
  });

  it('rejects a duplicate-identity Add proposal and accepts a fresh member', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(31),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const duplicateA = await generateMlsKeyPackage(A);
    const freshB = await generateMlsKeyPackage(B);
    const policy = createMlsIncomingPolicy(state, [A]);
    const input = (keyPackage: typeof freshB.publicPackage) => ({
      kind: 'proposal',
      proposal: {
        proposal: { proposalType: defaultProposalTypes.add, add: { keyPackage } },
        senderLeafIndex: 0,
      },
    }) as unknown as Parameters<typeof policy>[0];
    expect(policy(input(duplicateA.publicPackage))).toBe('reject');
    expect(policy(input(freshB.publicPackage))).toBe('accept');
  });

  it('gates app data update proposals to admins and validates component data', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const bKp = await generateMlsKeyPackage(B);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(33),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const step = await commitAddMember(state, bKp.publicPackage);
    expect(authenticatedSender(step.newState, 1)).toBe(B);
    const policy = createMlsIncomingPolicy(step.newState, [A]);
    const input = (senderLeafIndex: number, componentId: number, update: Uint8Array) => ({
      kind: 'proposal',
      proposal: {
        proposal: {
          proposalType: appDataUpdateProposalType,
          appDataUpdate: { componentId, operation: 'update', update },
        },
        senderLeafIndex,
      },
    }) as unknown as Parameters<typeof policy>[0];
    expect(policy(input(1, 0x8003, encodeAdminPolicy([B])))).toBe('reject');
    expect(policy(input(0, 0x8003, encodeAdminPolicy([B])))).toBe('accept');
    expect(policy(input(0, 0x8003, encodeAdminPolicy([])))).toBe('reject');
    expect(policy(input(0, 0x7fff, new Uint8Array([1])))).toBe('reject');
    expect(policy(input(0, 0x7f01, new Uint8Array([2])))).toBe('reject');
  });

  it('rejects credential identity changes in updates and self-update commits', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const bKp = await generateMlsKeyPackage(B);
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(41),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const added = await commitAddMember(state, bKp.publicPackage);
    expect(leafIdentityContinuity(state, added.newState, [bKp.publicPackage])).toBe(true);
    const tamperedTree = added.newState.ratchetTree.slice();
    for (let i = 0; i < tamperedTree.length; i += 2) {
      const node = tamperedTree[i];
      if (node?.nodeType !== nodeTypes.leaf) continue;
      if (node.leaf.signaturePublicKey.every((b, idx) => b === bKp.publicPackage.leafNode.signaturePublicKey[idx])) {
        tamperedTree[i] = {
          ...node,
          leaf: {
            ...node.leaf,
            credential: { credentialType: 1, identity: hexToBytes(A) },
          },
        };
      }
    }
    const tampered = { ...added.newState, ratchetTree: tamperedTree };
    expect(leafIdentityContinuity(state, tampered, [])).toBe(false);
    const policy = createMlsIncomingPolicy(added.newState, [A]);
    const updateInput = {
      kind: 'proposal',
      proposal: {
        proposal: {
          proposalType: defaultProposalTypes.update,
          update: { leafNode: { credential: { credentialType: 1, identity: hexToBytes(A) } } },
        },
        senderLeafIndex: 1,
      },
    } as unknown as Parameters<typeof policy>[0];
    expect(policy(updateInput)).toBe('reject');
  });

  it('rejects an update-path leaf colliding with an added key package signature key', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(A);
    const bKp = await generateMlsKeyPackage(B);
    const cKp = await generateMlsKeyPackage('c'.repeat(64));
    const state = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(51),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const withB = await commitAddMember(state, bKp.publicPackage);
    const tree = withB.newState.ratchetTree.slice();
    const addedLeafNode = {
      nodeType: nodeTypes.leaf,
      leaf: cKp.publicPackage.leafNode,
    };
    // Replace leaf 0 (A) with B's credential but C's added signature key, and
    // also place C's added leaf in the tree (duplicate signature key).
    const firstLeafIndex = tree.findIndex((n) => n?.nodeType === nodeTypes.leaf);
    const bLeafIndex = tree.findIndex(
      (n) => n?.nodeType === nodeTypes.leaf &&
        n.leaf.signaturePublicKey.every((b, i) => b === bKp.publicPackage.leafNode.signaturePublicKey[i]),
    );
    if (firstLeafIndex >= 0 && bLeafIndex >= 0) {
      const bLeaf = tree[bLeafIndex];
      if (bLeaf?.nodeType === nodeTypes.leaf) {
        tree[firstLeafIndex] = {
          ...addedLeafNode,
          leaf: {
            ...cKp.publicPackage.leafNode,
            credential: bLeaf.leaf.credential,
          },
        };
      }
    }
    tree.push(addedLeafNode);
    const crafted = { ...withB.newState, ratchetTree: tree };
    expect(leafIdentityContinuity(withB.newState, crafted, [cKp.publicPackage])).toBe(false);
  });
  it('caps private MLS groups at 8 members', async () => {
    expect(PRIVATE_MLS_MAX_MEMBERS).toBe(8);
    const members = Array.from({ length: 8 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
    const ninth = '99'.repeat(32);
    expect(() => assertPrivateGroupCapacity(members, [])).not.toThrow();
    expect(() => assertPrivateGroupCapacity(members.slice(0, 7), [members[7]!])).not.toThrow();
    expect(() => assertPrivateGroupCapacity(members, [ninth])).toThrow(/capped at 8 members/i);
    // Already counted members do not consume another slot.
    expect(() => assertPrivateGroupCapacity(members, [members[0]!])).not.toThrow();

    const owner = 'e1'.repeat(32);
    const group = await createMlsGroup(owner, 'private crew', '', [], { visibility: 'private' });
    expect(group.visibility).toBe('private');
    const indexKey = `bchnostr:mls:index:${owner}`;
    const stored = JSON.parse(localStorage.getItem(indexKey) || '[]') as Array<Record<string, unknown>>;
    const rec = stored.find((r) => r.nostrGroupIdHex === group.nostrGroupIdHex);
    expect(rec).toBeDefined();
    rec!.memberPubKeys = [owner, ...members.slice(0, 7)];
    localStorage.setItem(indexKey, JSON.stringify(stored));
    await expect(addMlsMembers(owner, group.nostrGroupIdHex, [ninth])).rejects.toThrow(/capped at 8 members/i);
  });

  it('stores open/private visibility on created groups', async () => {
    const owner = 'e2'.repeat(32);
    const open = await createMlsGroup(owner, 'open crew');
    const priv = await createMlsGroup(owner, 'secret crew', '', [], { visibility: 'private' });
    expect(open.visibility).toBe('open');
    expect(priv.visibility).toBe('private');
    const groups = await loadMlsGroups(owner);
    expect(groups.find((g) => g.nostrGroupIdHex === open.nostrGroupIdHex)?.visibility).toBe('open');
    expect(groups.find((g) => g.nostrGroupIdHex === priv.nostrGroupIdHex)?.visibility).toBe('private');
  });

  it('gift-wraps private MLS rumors without exposing h or text on the outer wrap', async () => {
    const aliceSk = new Uint8Array(32).fill(0x11);
    const bobSk = new Uint8Array(32).fill(0x22);
    const alicePk = getPublicKey(aliceSk);
    const bobPk = getPublicKey(bobSk);
    const alice = createNsecSigner(aliceSk);
    const bob = createNsecSigner(bobSk);
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage(alicePk);
    const bKp = await generateMlsKeyPackage(bobPk);
    const aState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(61),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const added = await commitAddMember(aState, bKp.publicPackage);
    const bState = await joinGroup({
      context: mlsContext(impl),
      welcome: added.welcome!.welcome,
      keyPackage: bKp.publicPackage,
      privateKeys: bKp.privatePackage,
    });
    const payload = JSON.stringify(innerKind9(alicePk, 'hidden private group text'));
    const sent = await encryptMlsMessage(added.newState, payload);
    const h = 'ab'.repeat(32);
    const rumor = unsignedMlsRumor(alicePk, h, sent.message);
    expect(rumor.kind).toBe(KIND_GROUP_EVENT);
    expect(rumor.tags).toEqual([['h', h]]);
    expect(rumor.content).toMatch(/^[0-9a-f]+$/);

    const privateWraps = await createNip17GiftWraps(rumor, alice, [bobPk], { includeSelfTag: false });
    for (const wrap of privateWraps) {
      expect(wrap.kind).toBe(1059);
      expect(wrap.tags.every((tag) => tag[0] === 'p')).toBe(true);
      expect(wrap.tags.some((tag) => tag[0] === 'h')).toBe(false);
      expect(wrap.tags.some((tag) => tag[0] === 'self')).toBe(false);
      expect(JSON.stringify(wrap)).not.toContain('hidden private group text');
      expect(JSON.stringify(wrap)).not.toContain(h);
    }
    const selfWrap = privateWraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === alicePk))!;
    expect(selfWrap.tags).toEqual([['p', alicePk]]);
    const wraps = privateWraps;
    const forBob = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!;
    expect(forBob).toBeDefined();

    const opened = await unwrapNip17Wrap(forBob, bob);
    expect(opened.rumor.kind).toBe(KIND_GROUP_EVENT);
    expect(opened.rumor.content).toBe(rumor.content);
    const mlsMsg = decodeMlsBytes(hexToBytes(opened.rumor.content));
    expect(mlsMsg).not.toBeNull();
    const processed = await processMessage({
      context: mlsContext(impl),
      state: bState,
      message: mlsMsg! as unknown as Parameters<typeof processMessage>[0]['message'],
      callback: acceptAll,
    });
    expect(processed.kind).toBe('applicationMessage');
    if (processed.kind === 'applicationMessage') {
      expect(parseApplicationPayload(processed.message).text).toBe('hidden private group text');
    }
  });

  it('does not duplicate or rewind a group when the same welcome is replayed', async () => {
    const owner = 'e3'.repeat(32);
    const joiner = 'e4'.repeat(32);
    const { impl } = await ensureMlsCrypto();
    const ownerKp = await generateMlsKeyPackage(owner);
    const joinerKp = await generateMlsKeyPackage(joiner);
    const ownerState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(71),
      keyPackage: ownerKp.publicPackage,
      privateKeyPackage: ownerKp.privatePackage,
    });
    const added = await commitAddMember(ownerState, joinerKp.publicPackage);
    expect(added.welcome).toBeDefined();
    const toB64 = (bytes: Uint8Array) => {
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return btoa(bin);
    };
    const fromB64 = (text: string) => {
      const bin = atob(text);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    };
    const publicB64 = toB64(encode(mlsMessageEncoder, {
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: joinerKp.publicPackage,
    }));
    const privateB64 = toB64(encode(privateKeyPackageEncoder, joinerKp.privatePackage));
    localStorage.setItem(
      `bchnostr:mls:kp:${joiner}`,
      JSON.stringify({ publicB64, privateB64 }),
    );
    const welcomeBytes = encodeMlsBytes(added.welcome!);
    const first = await joinMlsGroupFromWelcome(joiner, welcomeBytes);
    expect(first.visibility).toBe('private');

    // Advance the joiner to a newer epoch with a second commit (adds a third member).
    const thirdKp = await generateMlsKeyPackage('e5'.repeat(32));
    const secondCommit = await commitAddMember(added.newState, thirdKp.publicPackage);
    const stateKey = `bchnostr:mls:state:${joiner}:${first.nostrGroupIdHex}`;
    const storedStateRaw = localStorage.getItem(stateKey);
    expect(storedStateRaw).toBeTruthy();
    const state1 = decode(clientStateDecoder, fromB64(storedStateRaw!));
    expect(state1).toBeDefined();
    const advanced = await processMessage({
      context: mlsContext(impl),
      state: state1!,
      message: secondCommit.commit,
      callback: acceptAll,
    });
    expect(advanced.newState.groupContext.epoch).toBeGreaterThan(state1!.groupContext.epoch);
    localStorage.setItem(stateKey, toB64(encode(clientStateEncoder, advanced.newState)));

    const second = await joinMlsGroupFromWelcome(joiner, welcomeBytes);
    const groups = await loadMlsGroups(joiner);
    expect(groups).toHaveLength(1);
    expect(second.nostrGroupIdHex).toBe(first.nostrGroupIdHex);
    const afterReplayRaw = localStorage.getItem(stateKey);
    const afterReplay = decode(clientStateDecoder, fromB64(afterReplayRaw!));
    expect(afterReplay?.groupContext.epoch).toBe(advanced.newState.groupContext.epoch);
  });

  it('rejects a message sent by a removed member after the removal commit', async () => {
    const { impl } = await ensureMlsCrypto();
    const aKp = await generateMlsKeyPackage('a1'.repeat(32));
    const bKp = await generateMlsKeyPackage('b1'.repeat(32));
    const aState = await createGroup({
      context: mlsContext(impl),
      groupId: new Uint8Array(32).fill(81),
      keyPackage: aKp.publicPackage,
      privateKeyPackage: aKp.privatePackage,
    });
    const added = await commitAddMember(aState, bKp.publicPackage);
    const bState = await joinGroup({
      context: mlsContext(impl),
      welcome: added.welcome!.welcome,
      keyPackage: bKp.publicPackage,
      privateKeys: bKp.privatePackage,
    });
    const removed = await createCommit({
      context: mlsContext(impl),
      state: added.newState,
      extraProposals: [{
        proposalType: defaultProposalTypes.remove,
        remove: { removed: 1 },
      }],
    });
    const sentByRemoved = await encryptMlsMessage(
      bState,
      JSON.stringify(innerKind9('b1'.repeat(32), 'from removed member')),
    );
    const outcome = await processMlsMessageForState(
      removed.newState,
      sentByRemoved.message,
      ['a1'.repeat(32)],
    );
    expect(outcome.kind).toBe('rejected');
    expect(outcome.message).toBeUndefined();
  });

});
