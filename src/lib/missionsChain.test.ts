import { describe, it, expect } from 'vitest';
import {
  verifyOutput,
  resolveDuplicateOutputs,
  outputKey,
  normalizeBchAddress,
  type OutputVerificationRequest,
} from './missionsChain';

const TXID = 'a'.repeat(64);
const ADDR = 'bitcoincash:qqrecipientaddress00000000000000000000000';
const ADDR_NORM = normalizeBchAddress(ADDR);

// Build a stub explorer with a fixed tx + tip. `tx === null` simulates failure.
function stubExplorer(opts: {
  name?: string;
  tx: { outputs: { index: number; address: string; valueSat: bigint }[]; blockHeight?: number } | null;
  tip: number | null;
}) {
  return {
    name: opts.name ?? 'stub',
    async fetchTx() {
      return opts.tx;
    },
    async fetchTipHeight() {
      return opts.tip;
    },
  };
}

const baseReq: OutputVerificationRequest = {
  txid: TXID,
  outputIndex: 1,
  expectedAddress: ADDR,
  minAmountSat: 10_000n,
  confirmationsRequired: 1,
};

describe('verifyOutput', () => {
  it('confirms a valid payment with enough confirmations', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [
        { index: 0, address: 'other', valueSat: 500n },
        { index: 1, address: ADDR_NORM, valueSat: 10_000n },
      ], blockHeight: 100 },
      tip: 100, // 100 - 100 + 1 = 1 confirmation
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('confirmed');
    expect(r.paidSat).toBe(10_000n);
    expect(r.confirmations).toBe(1);
    expect(r.source).toBe('stub');
  });

  it('accepts an output paying MORE than the minimum', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 25_000n }], blockHeight: 90 },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('confirmed');
    expect(r.paidSat).toBe(25_000n);
    expect(r.confirmations).toBe(11);
  });

  it('returns pending when confirmations are insufficient', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 10_000n }], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput({ ...baseReq, confirmationsRequired: 6 }, [explorer]);
    expect(r.status).toBe('pending');
    expect(r.confirmations).toBe(1);
  });

  it('returns pending when the tx is unconfirmed (in mempool)', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 10_000n }], blockHeight: undefined },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('pending');
    expect(r.confirmations).toBe(0);
  });

  it('returns pending (not confirmed) when depth is unknown', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 10_000n }], blockHeight: 100 },
      tip: null, // can't measure depth
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('pending');
  });

  it('flags the wrong recipient at the given index', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: 'someoneelse', valueSat: 10_000n }], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('wrong-recipient');
  });

  it('flags an insufficient amount', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 9_999n }], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('insufficient-amount');
    expect(r.paidSat).toBe(9_999n);
  });

  it('does not accept a correct amount at the WRONG output index', async () => {
    // The right payment exists at index 0, but the claim cites index 1.
    const explorer = stubExplorer({
      tx: { outputs: [
        { index: 0, address: ADDR_NORM, valueSat: 10_000n },
        { index: 1, address: 'change-address', valueSat: 50n },
      ], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [explorer]); // index 1
    expect(r.status).toBe('wrong-recipient'); // index 1 pays the change addr
  });

  it('returns output-not-found when the index does not exist', async () => {
    const explorer = stubExplorer({
      tx: { outputs: [{ index: 0, address: ADDR_NORM, valueSat: 10_000n }], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput({ ...baseReq, outputIndex: 5 }, [explorer]);
    expect(r.status).toBe('output-not-found');
  });

  it('returns tx-not-found when the explorer answered with no outputs', async () => {
    const explorer = stubExplorer({ tx: { outputs: [] }, tip: 100 });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('tx-not-found');
  });

  it('returns unavailable when every explorer fails', async () => {
    const explorer = stubExplorer({ tx: null, tip: null });
    const r = await verifyOutput(baseReq, [explorer]);
    expect(r.status).toBe('unavailable');
  });

  it('falls through to a second explorer when the first fails', async () => {
    const failing = stubExplorer({ name: 'down', tx: null, tip: null });
    const working = stubExplorer({
      name: 'up',
      tx: { outputs: [{ index: 1, address: ADDR_NORM, valueSat: 10_000n }], blockHeight: 100 },
      tip: 100,
    });
    const r = await verifyOutput(baseReq, [failing, working]);
    expect(r.status).toBe('confirmed');
    expect(r.source).toBe('up');
  });

  it('rejects a malformed txid without calling explorers', async () => {
    const r = await verifyOutput({ ...baseReq, txid: 'not-a-txid' }, []);
    expect(r.status).toBe('tx-not-found');
  });

  it('rejects a negative output index', async () => {
    const r = await verifyOutput({ ...baseReq, outputIndex: -1 }, []);
    expect(r.status).toBe('output-not-found');
  });
});

describe('resolveDuplicateOutputs', () => {
  it('accepts the earliest citation and rejects later duplicates', () => {
    const res = resolveDuplicateOutputs([
      { id: 'late', txid: TXID, outputIndex: 0, createdAt: 200 },
      { id: 'early', txid: TXID, outputIndex: 0, createdAt: 100 },
    ]);
    expect(res.accepted.has('early')).toBe(true);
    expect(res.duplicates.has('late')).toBe(true);
    expect(res.accepted.has('late')).toBe(false);
  });

  it('breaks createdAt ties by smaller event id', () => {
    const res = resolveDuplicateOutputs([
      { id: 'bbb', txid: TXID, outputIndex: 0, createdAt: 100 },
      { id: 'aaa', txid: TXID, outputIndex: 0, createdAt: 100 },
    ]);
    expect(res.accepted.has('aaa')).toBe(true);
    expect(res.duplicates.has('bbb')).toBe(true);
  });

  it('treats different output indexes of one tx as distinct', () => {
    const res = resolveDuplicateOutputs([
      { id: 'a', txid: TXID, outputIndex: 0, createdAt: 100 },
      { id: 'b', txid: TXID, outputIndex: 1, createdAt: 110 },
    ]);
    expect(res.accepted.has('a')).toBe(true);
    expect(res.accepted.has('b')).toBe(true);
    expect(res.duplicates.size).toBe(0);
  });

  it('is deterministic regardless of input order', () => {
    const entries = [
      { id: 'c', txid: TXID, outputIndex: 0, createdAt: 300 },
      { id: 'a', txid: TXID, outputIndex: 0, createdAt: 100 },
      { id: 'b', txid: TXID, outputIndex: 0, createdAt: 200 },
    ];
    const r1 = resolveDuplicateOutputs(entries);
    const r2 = resolveDuplicateOutputs([...entries].reverse());
    expect([...r1.accepted]).toEqual([...r2.accepted]);
    expect(r1.accepted.has('a')).toBe(true);
  });
});

describe('outputKey / normalizeBchAddress', () => {
  it('builds a canonical output key', () => {
    expect(outputKey('AA' + 'a'.repeat(62), 2)).toBe('aa' + 'a'.repeat(62) + ':2');
  });
  it('normalizes addresses by dropping prefix and lowercasing', () => {
    expect(normalizeBchAddress('bitcoincash:QQAbC')).toBe('qqabc');
    expect(normalizeBchAddress('QQAbC')).toBe('qqabc');
  });
});
