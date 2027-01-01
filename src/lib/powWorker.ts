// NIP-13 mining worker. Keeps the SHA-256 nonce loop off the main thread so
// typing, scrolling and animation stay responsive while mining.

import { getEventHash, type UnsignedEvent } from 'nostr-tools';

interface MineRequest {
  unsigned: UnsignedEvent;
  difficulty: number;
  refreshTimestamp: boolean;
}

interface MineDone {
  type: 'done';
  unsigned: UnsignedEvent & { id: string };
}

interface MineProgress {
  type: 'progress';
  nonce: number;
}

type MineResponse = MineDone | MineProgress;

function countLeadingZeroBits(hex: string): number {
  let count = 0;
  for (let i = 0; i < hex.length; i++) {
    const nibble = parseInt(hex[i], 16);
    if (!Number.isFinite(nibble)) break;
    if (nibble === 0) count += 4;
    else {
      count += Math.clz32(nibble) - 28;
      break;
    }
  }
  return count;
}

self.onmessage = (event: MessageEvent<MineRequest>) => {
  const { unsigned, difficulty, refreshTimestamp } = event.data;
  const baseTags = unsigned.tags.filter((t) => t[0] !== 'nonce');
  let created_at = unsigned.created_at;
  let nonce = 0;

  while (true) {
    nonce += 1;
    if (refreshTimestamp) {
      const now = Math.floor(Date.now() / 1000);
      if (now > created_at) {
        created_at = now;
        nonce = 1;
      }
    }
    const candidate: UnsignedEvent = {
      ...unsigned,
      created_at,
      tags: [...baseTags, ['nonce', String(nonce), String(difficulty)]],
    };
    const id = getEventHash(candidate);
    if (countLeadingZeroBits(id) >= difficulty) {
      const response: MineResponse = { type: 'done', unsigned: { ...candidate, id } };
      self.postMessage(response);
      return;
    }
    if (nonce % 5000 === 0) {
      const response: MineProgress = { type: 'progress', nonce };
      self.postMessage(response);
    }
  }
};
