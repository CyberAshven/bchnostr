import { describe, it, expect } from 'vitest';
import {
  acceptAll,
  createGroup,
  defaultProposalTypes,
  joinGroup,
  nodeTypes,
  makeCustomExtension,
  processMessage,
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
  createMlsIncomingPolicy,
  leafIdentityContinuity,
} from './engine';
import { decodeNostrGroupData, encodeNostrGroupData, MARMOT_GROUP_DATA_EXT } from './groupData';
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
});
