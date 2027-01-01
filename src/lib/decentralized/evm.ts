// Small EVM ABI and namehash helpers shared by ENS and Unstoppable Domains.
// Uses the existing @noble/hashes keccak_256 implementation, no web3 library.

import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { codedError, fetchLimited } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function keccakHex(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return bytesToHex(keccak_256(bytes));
}

export function functionSelector(signature: string): string {
  return keccakHex(signature).slice(0, 8);
}

export function encodeUint256(value: number | bigint | string): string {
  const big = BigInt(value);
  if (big < 0n) throw new Error('uint256 cannot be negative');
  return big.toString(16).padStart(64, '0');
}

export function encodeBytes32(hex: string): string {
  const clean = hex.replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error('bytes32 must be 32 bytes');
  return clean;
}

/** EIP-137 namehash. Labels are ASCII-lowercased; empty labels are rejected. */
export function namehash(name: string): string {
  const normalized = name.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return '0'.repeat(64);
  const labels = normalized.split('.');
  if (labels.some((label) => !label || label.length > 63)) {
    throw new Error('invalid name');
  }
  let node = new Uint8Array(32);
  for (const label of [...labels].reverse()) {
    const labelHash = keccak_256(encoder.encode(label));
    const next = new Uint8Array(64);
    next.set(node, 0);
    next.set(labelHash, 32);
    node = keccak_256(next);
  }
  return bytesToHex(node);
}

export function encodeStringArg(value: string): string {
  const bytes = encoder.encode(value);
  return `${encodeUint256(bytes.length)}${bytesToHex(bytes).padEnd(Math.ceil(bytes.length / 32) * 64, '0')}`;
}

export function encodeTextCall(nodeHex: string, key: string): string {
  return `0x${functionSelector('text(bytes32,string)')}${encodeBytes32(nodeHex)}${encodeUint256(0x40)}${encodeStringArg(key)}`;
}

export function encodeResolverCall(nodeHex: string): string {
  return `0x${functionSelector('resolver(bytes32)')}${encodeBytes32(nodeHex)}`;
}

export function encodeMultiCoinAddrCall(nodeHex: string, coinType: number): string {
  return `0x${functionSelector('addr(bytes32,uint256)')}${encodeBytes32(nodeHex)}${encodeUint256(coinType)}`;
}

function isHexResult(result: string): boolean {
  return typeof result === 'string' && /^0x[0-9a-f]*$/i.test(result);
}

export function decodeAddressWord(result: string): string | null {
  if (!isHexResult(result)) return null;
  const hex = result.slice(2);
  if (hex.length < 64) return null;
  const word = hex.slice(0, 64);
  if (/^0+$/.test(word)) return null;
  return `0x${word.slice(24)}`.toLowerCase();
}

/** Decode an ABI dynamic bytes/string return value. */
export const MAX_ABI_VALUE_BYTES = 64 * 1024;

export function decodeDynamicBytes(result: string): Uint8Array | null {
  if (!isHexResult(result)) return null;
  const hex = result.slice(2);
  if (hex.length < 128) return null;
  const offset = Number.parseInt(hex.slice(0, 64), 16);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % 32 !== 0) return null;
  if (hex.length < offset * 2 + 64) return null;
  const length = Number.parseInt(hex.slice(offset * 2, offset * 2 + 64), 16);
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ABI_VALUE_BYTES) return null;
  const dataStart = (offset + 32) * 2;
  const dataEnd = dataStart + length * 2;
  if (hex.length < dataEnd) return null;
  try {
    return hexToBytes(hex.slice(dataStart, dataEnd));
  } catch {
    return null;
  }
}

export function decodeDynamicString(result: string): string | null {
  const bytes = decodeDynamicBytes(result);
  if (!bytes) return null;
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

const MAX_RPC_RESPONSE_BYTES = 256 * 1024;

interface JsonRpcResponse {
  result?: unknown;
  error?: { message?: string; code?: number };
}

/** One eth_call against a JSON-RPC endpoint. Returns the hex result or null. */
export async function ethCall(
  rpcUrl: string,
  to: string,
  data: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const response = await fetchLimited(
    rpcUrl,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [{ to, data }, 'latest'],
      }),
    },
    timeoutMs,
    MAX_RPC_RESPONSE_BYTES,
    signal,
  );
  if (!response.ok) {
    throw codedError('NETWORK', `RPC HTTP ${response.status}`);
  }
  let body: JsonRpcResponse;
  try {
    body = JSON.parse(new TextDecoder().decode(response.bytes)) as JsonRpcResponse;
  } catch {
    throw codedError('NETWORK', 'RPC returned invalid JSON');
  }
  if (body.error) {
    const message = body.error.message || 'RPC error';
    if (
      body.error.code === 3
      || /revert|invalid opcode|out of gas|call exception/i.test(message)
    ) {
      return null;
    }
    throw codedError('RPC', message);
  }
  if (typeof body.result !== 'string' || !isHexResult(body.result)) {
    return null;
  }
  if (body.result === '0x') return null;
  return body.result;
}
