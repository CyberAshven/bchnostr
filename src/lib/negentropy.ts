// Minimal Negentropy Protocol V1 implementation for NIP-77.
// Based on the protocol specification in NIP-77 and the reference algorithm.

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

const PROTOCOL_VERSION = 0x61;
const ID_SIZE = 32;
const FINGERPRINT_SIZE = 16;

const enum Mode {
  Skip = 0,
  Fingerprint = 1,
  IdList = 2,
}

const MAX_TIMESTAMP = Number.MAX_VALUE;

class WrappedBuffer {
  private raw: Uint8Array;
  length: number;

  constructor(buffer?: Uint8Array | number) {
    if (typeof buffer === 'number') {
      this.raw = new Uint8Array(buffer);
      this.length = 0;
    } else if (buffer instanceof Uint8Array) {
      this.raw = new Uint8Array(buffer);
      this.length = buffer.length;
    } else {
      this.raw = new Uint8Array(512);
      this.length = 0;
    }
  }

  unwrap(): Uint8Array {
    return this.raw.subarray(0, this.length);
  }

  get capacity(): number {
    return this.raw.byteLength;
  }

  extend(buf: Uint8Array | WrappedBuffer): void {
    const bytes = buf instanceof WrappedBuffer ? buf.unwrap() : buf;
    const targetSize = bytes.length + this.length;
    if (this.capacity < targetSize) {
      const old = this.raw;
      const next = new Uint8Array(Math.max(this.capacity * 2, targetSize));
      next.set(old);
      this.raw = next;
    }
    this.raw.set(bytes, this.length);
    this.length += bytes.length;
  }

  shift(): number {
    const first = this.raw[0];
    this.raw = this.raw.subarray(1);
    this.length -= 1;
    return first;
  }

  shiftN(n = 1): Uint8Array {
    const first = this.raw.subarray(0, n);
    this.raw = this.raw.subarray(n);
    this.length -= n;
    return first;
  }
}

function decodeVarInt(buf: WrappedBuffer): number {
  let result = 0;
  while (true) {
    if (buf.length === 0) throw new Error('Negentropy parse ended prematurely');
    const byte = buf.shift();
    result = result * 128 + (byte & 127);
    if ((byte & 128) === 0) break;
  }
  return result;
}

function encodeVarInt(value: number): WrappedBuffer {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid negentropy varint');
  if (value === 0) return new WrappedBuffer(new Uint8Array([0]));
  const bytes: number[] = [];
  let n = value;
  while (n !== 0) {
    bytes.push(n & 127);
    n = Math.floor(n / 128);
  }
  bytes.reverse();
  for (let i = 0; i < bytes.length - 1; i++) bytes[i] |= 128;
  return new WrappedBuffer(new Uint8Array(bytes));
}

function getByte(buf: WrappedBuffer): number {
  return getBytes(buf, 1)[0];
}

function getBytes(buf: WrappedBuffer, n: number): Uint8Array {
  if (buf.length < n) throw new Error('Negentropy parse ended prematurely');
  return buf.shiftN(n);
}

function compareUint8Array(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return a.length - b.length;
}

class Accumulator {
  private buf = new Uint8Array(ID_SIZE);

  private add(other: Uint8Array): void {
    let carry = 0;
    for (let i = 0; i < 8; i++) {
      const offset = i * 4;
      const view = new DataView(this.buf.buffer, this.buf.byteOffset, 32);
      const otherView = new DataView(other.buffer, other.byteOffset, 32);
      let sum = view.getUint32(offset, true) + otherView.getUint32(offset, true) + carry;
      carry = sum > 0xffffffff ? 1 : 0;
      sum = sum >>> 0;
      view.setUint32(offset, sum, true);
    }
  }

  addId(id: Uint8Array): void {
    this.add(id);
  }

  fingerprint(count: number): Uint8Array {
    const input = new WrappedBuffer();
    input.extend(this.buf);
    input.extend(encodeVarInt(count));
    return sha256(input.unwrap()).subarray(0, FINGERPRINT_SIZE);
  }
}

export interface NegentropyItem {
  timestamp: number;
  id: Uint8Array;
}

export interface NegentropyBound {
  timestamp: number;
  id: Uint8Array;
}

function itemCompare(a: NegentropyItem, b: NegentropyItem): number {
  if (a.timestamp === b.timestamp) return compareUint8Array(a.id, b.id);
  return a.timestamp < b.timestamp ? -1 : 1;
}

export class NegentropyStorageVector {
  private items: NegentropyItem[] = [];
  private sealed = false;

  insert(timestamp: number, id: string): void {
    if (this.sealed) throw new Error('Negentropy storage is already sealed');
    if (!Number.isFinite(timestamp) || timestamp < 0) throw new Error('Invalid negentropy timestamp');
    const bytes = hexToBytes(id);
    if (bytes.length !== ID_SIZE) throw new Error('Negentropy id must be 32 bytes');
    this.items.push({ timestamp, id: bytes });
  }

  seal(): void {
    if (this.sealed) throw new Error('Negentropy storage is already sealed');
    this.sealed = true;
    this.items.sort(itemCompare);
    for (let i = 1; i < this.items.length; i++) {
      if (itemCompare(this.items[i - 1], this.items[i]) === 0) throw new Error('Duplicate negentropy item');
    }
  }

  unseal(): void {
    this.sealed = false;
  }

  size(): number {
    this.checkSealed();
    return this.items.length;
  }

  getItem(i: number): NegentropyItem {
    this.checkSealed();
    if (i < 0 || i >= this.items.length) throw new Error('Negentropy item out of range');
    return this.items[i];
  }

  iterate(begin: number, end: number, cb: (item: NegentropyItem, index: number) => boolean): void {
    this.checkSealed();
    this.checkBounds(begin, end);
    for (let i = begin; i < end; i++) {
      if (!cb(this.items[i], i)) break;
    }
  }

  findLowerBound(begin: number, end: number, bound: NegentropyBound): number {
    this.checkSealed();
    this.checkBounds(begin, end);
    return this.binarySearch(this.items, begin, end, (item) => itemCompare(item, bound) < 0);
  }

  fingerprint(begin: number, end: number): Uint8Array {
    const acc = new Accumulator();
    this.iterate(begin, end, (item) => {
      acc.addId(item.id);
      return true;
    });
    return acc.fingerprint(end - begin);
  }

  private checkSealed(): void {
    if (!this.sealed) throw new Error('Negentropy storage is not sealed');
  }

  private checkBounds(begin: number, end: number): void {
    if (begin > end || end > this.items.length) throw new Error('Negentropy bad range');
  }

  private binarySearch(
    arr: NegentropyItem[],
    first: number,
    last: number,
    cmp: (item: NegentropyItem) => boolean,
  ): number {
    let count = last - first;
    while (count > 0) {
      const step = Math.floor(count / 2);
      const it = first + step;
      if (cmp(arr[it])) {
        first = it + 1;
        count -= step + 1;
      } else {
        count = step;
      }
    }
    return first;
  }
}

export class Negentropy {
  lastTimestampIn = 0;
  lastTimestampOut = 0;

  constructor(
    readonly storage: NegentropyStorageVector,
    readonly frameSizeLimit = 60000,
  ) {
    if (frameSizeLimit < 4096) throw new Error('Negentropy frame size limit too small');
  }

  private bound(timestamp: number, id?: Uint8Array): NegentropyBound {
    return { timestamp, id: id || new Uint8Array(0) };
  }

  initiate(): string {
    const output = new WrappedBuffer();
    output.extend(new Uint8Array([PROTOCOL_VERSION]));
    this.splitRange(0, this.storage.size(), this.bound(MAX_TIMESTAMP), output);
    return bytesToHex(output.unwrap());
  }

  reconcile(
    queryMsg: string,
    onhave?: (id: string) => void,
    onneed?: (id: string) => void,
  ): string | null {
    const query = new WrappedBuffer(hexToBytes(queryMsg));
    this.lastTimestampIn = 0;
    this.lastTimestampOut = 0;
    const fullOutput = new WrappedBuffer();
    fullOutput.extend(new Uint8Array([PROTOCOL_VERSION]));

    const protocolVersion = getByte(query);
    if (protocolVersion < 96 || protocolVersion > 111) throw new Error('Invalid negentropy protocol byte');
    if (protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported negentropy protocol version');

    const storageSize = this.storage.size();
    let prevBound = this.bound(0);
    let prevIndex = 0;
    let skip = false;

    while (query.length !== 0) {
      const out = new WrappedBuffer();
      const doSkip = () => {
        if (skip) {
          skip = false;
          out.extend(this.encodeBound(prevBound));
          out.extend(encodeVarInt(Mode.Skip));
        }
      };
      const currBound = this.decodeBound(query);
      const mode = decodeVarInt(query);
      const lower = prevIndex;
      const upper = this.storage.findLowerBound(prevIndex, storageSize, currBound);

      if (mode === Mode.Skip) {
        skip = true;
      } else if (mode === Mode.Fingerprint) {
        const theirFingerprint = getBytes(query, FINGERPRINT_SIZE);
        const ourFingerprint = this.storage.fingerprint(lower, upper);
        if (compareUint8Array(theirFingerprint, ourFingerprint) !== 0) {
          doSkip();
          this.splitRange(lower, upper, currBound, out);
        } else {
          skip = true;
        }
      } else if (mode === Mode.IdList) {
        const numIds = decodeVarInt(query);
        const theirElems = new Map<string, Uint8Array>();
        for (let i = 0; i < numIds; i++) {
          const elem = getBytes(query, ID_SIZE);
          theirElems.set(bytesToHex(elem), elem);
        }
        skip = true;
        this.storage.iterate(lower, upper, (item) => {
          const key = bytesToHex(item.id);
          if (!theirElems.has(key)) onhave?.(key);
          else theirElems.delete(key);
          return true;
        });
        for (const id of theirElems.keys()) onneed?.(id);
      } else {
        throw new Error('Unexpected negentropy mode');
      }

      if (this.exceededFrameSizeLimit(fullOutput.length + out.length)) {
        const remaining = this.storage.fingerprint(upper, storageSize);
        fullOutput.extend(this.encodeBound(this.bound(MAX_TIMESTAMP)));
        fullOutput.extend(encodeVarInt(Mode.Fingerprint));
        fullOutput.extend(remaining);
        break;
      }
      fullOutput.extend(out);
      prevIndex = upper;
      prevBound = currBound;
    }

    return fullOutput.length === 1 ? null : bytesToHex(fullOutput.unwrap());
  }

  private splitRange(lower: number, upper: number, upperBound: NegentropyBound, out: WrappedBuffer): void {
    const numElems = upper - lower;
    const buckets = 16;
    if (numElems < buckets * 2) {
      out.extend(this.encodeBound(upperBound));
      out.extend(encodeVarInt(Mode.IdList));
      out.extend(encodeVarInt(numElems));
      this.storage.iterate(lower, upper, (item) => {
        out.extend(item.id);
        return true;
      });
      return;
    }
    const itemsPerBucket = Math.floor(numElems / buckets);
    const bucketsWithExtra = numElems % buckets;
    let curr = lower;
    for (let i = 0; i < buckets; i++) {
      const bucketSize = itemsPerBucket + (i < bucketsWithExtra ? 1 : 0);
      const ourFingerprint = this.storage.fingerprint(curr, curr + bucketSize);
      curr += bucketSize;
      let nextBound: NegentropyBound;
      if (curr === upper) {
        nextBound = upperBound;
      } else {
        let prevItem: NegentropyItem | null = null;
        let currItem: NegentropyItem | null = null;
        this.storage.iterate(curr - 1, curr + 1, (item, index) => {
          if (index === curr - 1) prevItem = item;
          else currItem = item;
          return true;
        });
        nextBound = this.getMinimalBound(prevItem!, currItem!);
      }
      out.extend(this.encodeBound(nextBound));
      out.extend(encodeVarInt(Mode.Fingerprint));
      out.extend(ourFingerprint);
    }
  }

  private exceededFrameSizeLimit(n: number): boolean {
    return n > this.frameSizeLimit - 200;
  }

  private decodeTimestampIn(encoded: WrappedBuffer): number {
    const raw = decodeVarInt(encoded);
    const timestamp = raw === 0 ? MAX_TIMESTAMP : raw - 1;
    if (this.lastTimestampIn === MAX_TIMESTAMP || timestamp === MAX_TIMESTAMP) {
      this.lastTimestampIn = MAX_TIMESTAMP;
      return MAX_TIMESTAMP;
    }
    const result = timestamp + this.lastTimestampIn;
    this.lastTimestampIn = result;
    return result;
  }

  private decodeBound(encoded: WrappedBuffer): NegentropyBound {
    const timestamp = this.decodeTimestampIn(encoded);
    const len = decodeVarInt(encoded);
    if (len > ID_SIZE) throw new Error('Negentropy bound key too long');
    return { timestamp, id: getBytes(encoded, len) };
  }

  private encodeTimestampOut(timestamp: number): WrappedBuffer {
    if (timestamp === MAX_TIMESTAMP) {
      this.lastTimestampOut = MAX_TIMESTAMP;
      return encodeVarInt(0);
    }
    const previous = this.lastTimestampOut;
    this.lastTimestampOut = timestamp;
    return encodeVarInt(Math.max(0, timestamp - previous) + 1);
  }

  private encodeBound(bound: NegentropyBound): WrappedBuffer {
    const output = new WrappedBuffer();
    output.extend(this.encodeTimestampOut(bound.timestamp));
    output.extend(encodeVarInt(bound.id.length));
    output.extend(bound.id);
    return output;
  }

  private getMinimalBound(prev: NegentropyItem, curr: NegentropyItem): NegentropyBound {
    if (curr.timestamp !== prev.timestamp) return this.bound(curr.timestamp);
    let shared = 0;
    while (shared < ID_SIZE && prev.id[shared] === curr.id[shared]) shared += 1;
    return this.bound(curr.timestamp, curr.id.subarray(0, shared + 1));
  }
}
