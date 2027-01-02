// NIP-BE: Nostr BLE Communications Protocol (draft, unrecommended).
// Mirrors the NIP reference framing: DEFLATE-compressed NIP-01 messages,
// split into [index byte][chunk data][total chunks byte] batches.
// The browser can only act as a GATT client over Web Bluetooth; it cannot
// advertise a GATT server, so relay role is exposed for native peers/tests.

export const NIP_BE_SERVICE_UUID = '0000180f-0000-1000-8000-00805f9b34fb';
export const NIP_BE_READ_UUID = '12345678-0000-1000-8000-00805f9b34fb';
export const NIP_BE_WRITE_UUID = '87654321-0000-1000-8000-00805f9b34fb';
export const NIP_BE_RELAY_ROLE_UUID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
export const NIP_BE_CLIENT_ROLE_UUID = '00000000-0000-0000-0000-000000000000';
export const NIP_BE_MAX_MESSAGE_BYTES = 64 * 1024;
export const NIP_BE_DEFAULT_CHUNK_SIZE = 500;

export type NipBleRole = 'relay' | 'client';

function cleanUuid(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, '');
}

/** Compare two device UUIDs; the highest byte array takes the GATT relay role. */
export function chooseNipBleRole(localId: string, peerId: string): NipBleRole {
  const local = cleanUuid(localId);
  const peer = cleanUuid(peerId);
  if (!/^[0-9a-f]{32}$/.test(local)) throw new Error('Local BLE device UUID must be a 128-bit UUID');
  if (!/^[0-9a-f]{32}$/.test(peer)) throw new Error('Peer BLE device UUID must be a 128-bit UUID');
  if (local === cleanUuid(NIP_BE_RELAY_ROLE_UUID)) return 'relay';
  if (local === cleanUuid(NIP_BE_CLIENT_ROLE_UUID)) return 'client';
  if (peer === cleanUuid(NIP_BE_RELAY_ROLE_UUID)) return 'client';
  if (peer === cleanUuid(NIP_BE_CLIENT_ROLE_UUID)) return 'relay';
  return local > peer ? 'relay' : 'client';
}

async function runCompressionTransform(
  stream: CompressionStream | DecompressionStream,
  input: Uint8Array,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(input as unknown as BufferSource)
    .then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += bytes.byteLength;
      if (total > NIP_BE_MAX_MESSAGE_BYTES) throw new Error('BLE message exceeds 64 KiB');
      chunks.push(bytes);
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function deflateBleBytes(input: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('CompressionStream is unavailable in this browser');
  }
  return runCompressionTransform(new CompressionStream('deflate'), input);
}

export async function inflateBleBytes(input: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is unavailable in this browser');
  }
  return runCompressionTransform(new DecompressionStream('deflate'), input);
}

/**
 * Encode a NIP-01 message into BLE batches using the NIP-BE reference layout:
 * [chunk index (1 byte)] [chunk data] [total chunks (1 byte)].
 */
export async function encodeNipBleMessage(
  message: unknown,
  chunkSize = NIP_BE_DEFAULT_CHUNK_SIZE,
): Promise<Uint8Array[]> {
  const text = typeof message === 'string' ? message : JSON.stringify(message);
  if (typeof text !== 'string') throw new Error('BLE message is not serializable');
  const raw = new TextEncoder().encode(text);
  if (raw.byteLength === 0) throw new Error('BLE message is empty');
  if (raw.byteLength > NIP_BE_MAX_MESSAGE_BYTES) throw new Error('BLE message exceeds 64 KiB');
  const compressed = await deflateBleBytes(raw);
  const size = Math.floor(chunkSize);
  if (!Number.isFinite(size) || size < 1 || size > 65533) throw new Error('Invalid BLE chunk size');
  const count = Math.ceil(compressed.byteLength / size);
  if (count > 255) throw new Error('BLE message needs more than 255 batches; use a larger MTU');
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = i * size;
    const end = Math.min(compressed.byteLength, start + size);
    const batch = new Uint8Array((end - start) + 2);
    batch[0] = i;
    batch.set(compressed.subarray(start, end), 1);
    batch[batch.length - 1] = count;
    chunks.push(batch);
  }
  return chunks;
}

/** Reassemble batches and decompress them back to the original message text. */
export async function decodeNipBleChunks(chunks: Uint8Array[]): Promise<{ message: unknown; text: string }> {
  if (!Array.isArray(chunks) || chunks.length === 0) throw new Error('No BLE batches');
  const count = chunks[0][chunks[0].length - 1];
  if (count < 1) throw new Error('Invalid BLE batch count');
  const ordered = new Array<Uint8Array | undefined>(count);
  for (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array) || chunk.length < 2) throw new Error('Malformed BLE batch');
    const index = chunk[0];
    const total = chunk[chunk.length - 1];
    if (total !== count || index >= count) throw new Error('BLE batch index/count mismatch');
    if (ordered[index]) throw new Error('Duplicate BLE batch');
    ordered[index] = chunk.subarray(1, chunk.length - 1);
  }
  if (ordered.some((part) => !part)) throw new Error('Missing BLE batch');
  return decodeNipBleParts(ordered as Uint8Array[]);
}

/** Decompress ordered raw batch payload parts into a NIP-01 message. */
export async function decodeNipBleParts(parts: Uint8Array[]): Promise<{ message: unknown; text: string }> {
  const totalLength = parts.reduce((sum, part) => sum + part.byteLength, 0);
  if (totalLength > NIP_BE_MAX_MESSAGE_BYTES) throw new Error('BLE message exceeds 64 KiB');
  const compressed = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    compressed.set(part, offset);
    offset += part.byteLength;
  }
  const inflated = await inflateBleBytes(compressed);
  if (inflated.byteLength > NIP_BE_MAX_MESSAGE_BYTES) throw new Error('BLE message exceeds 64 KiB');
  const text = new TextDecoder().decode(inflated);
  let message: unknown = text;
  try {
    message = JSON.parse(text);
  } catch {
    /* raw text message */
  }
  return { message, text };
}

export async function decodeNipBleMessage(chunks: Uint8Array[]): Promise<unknown> {
  return (await decodeNipBleChunks(chunks)).message;
}

/** Incremental receiver for one incoming BLE message at a time. */
export class NipBleChunkAssembler {
  private total: number | null = null;
  private batches = new Map<number, Uint8Array>();

  addChunk(chunk: Uint8Array): Uint8Array[] | null {
    if (!(chunk instanceof Uint8Array) || chunk.length < 2) throw new Error('Malformed BLE batch');
    const index = chunk[0];
    const total = chunk[chunk.length - 1];
    if (total < 1) throw new Error('Invalid BLE batch count');
    if (this.total === null) this.total = total;
    else if (this.total !== total) throw new Error('BLE batch count changed mid-message');
    if (index >= total) throw new Error('BLE batch index out of range');
    const data = chunk.slice(1, chunk.length - 1);
    this.batches.set(index, data);
    if (this.batches.size < total) return null;
    const out: Uint8Array[] = [];
    for (let i = 0; i < total; i += 1) {
      const part = this.batches.get(i);
      if (!part) throw new Error('Missing BLE batch');
      out.push(part);
    }
    this.reset();
    return out;
  }

  reset(): void {
    this.total = null;
    this.batches.clear();
  }

  get pendingCount(): number {
    return this.batches.size;
  }
}

/** Build a NIP-77 NEG-OPEN message used as the first BLE sync step. */
export function buildNipBleNegOpen(
  subscriptionId: string,
  filter: Record<string, unknown>,
  initialMessage: string,
): [string, string, Record<string, unknown>, string] {
  if (!subscriptionId || subscriptionId.length > 64) throw new Error('Invalid BLE sync subscription id');
  if (!initialMessage) throw new Error('Missing negentropy initial message');
  return ['NEG-OPEN', subscriptionId, filter, initialMessage];
}

export interface NipBleLink {
  write(bytes: Uint8Array): Promise<void>;
  onData(handler: (data: Uint8Array) => void): void;
  close(): Promise<void>;
}

export interface NipBleChannelEvents {
  onMessage?: (message: unknown, text: string) => void;
  onError?: (error: Error) => void;
  onDisconnect?: () => void;
}

/** Full-duplex application channel over a serialized BLE characteristic link. */
export class NipBleChannel {
  private readonly link: NipBleLink;
  private readonly chunkSize: number;
  private readonly assembler = new NipBleChunkAssembler();
  private queue: Promise<void> = Promise.resolve();
  private handler: ((message: unknown, text: string) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;
  private disconnectHandler: (() => void) | null = null;
  private closed = false;

  constructor(link: NipBleLink, chunkSize = NIP_BE_DEFAULT_CHUNK_SIZE) {
    this.link = link;
    this.chunkSize = chunkSize;
    this.link.onData((data) => {
      if (this.closed) return;
      void this.receiveChunk(data).catch((error: unknown) => {
        this.errorHandler?.(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  setHandlers(events: NipBleChannelEvents): void {
    this.handler = events.onMessage || null;
    this.errorHandler = events.onError || null;
    this.disconnectHandler = events.onDisconnect || null;
  }

  async send(message: unknown): Promise<void> {
    if (this.closed) throw new Error('BLE channel is closed');
    const chunks = await encodeNipBleMessage(message, this.chunkSize);
    const task = this.queue.then(async () => {
      for (const chunk of chunks) {
        if (this.closed) throw new Error('BLE channel is closed');
        await this.link.write(chunk);
      }
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  private async receiveChunk(data: Uint8Array): Promise<void> {
    const parts = this.assembler.addChunk(data);
    if (!parts) return;
    const { message, text } = await decodeNipBleParts(parts);
    this.handler?.(message, text);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.queue.catch(() => undefined);
    await this.link.close().catch(() => undefined);
    this.disconnectHandler?.();
  }
}

// Minimal Web Bluetooth structural types so the module stays testable with fakes.
export interface BluetoothCharacteristicLike {
  value?: DataView;
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<BluetoothCharacteristicLike>;
  addEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
  removeEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
}

export interface BluetoothServiceLike {
  getCharacteristic(uuid: string): Promise<BluetoothCharacteristicLike>;
}

export interface BluetoothDeviceLike {
  gatt?: {
    connected: boolean;
    connect(): Promise<unknown>;
    disconnect(): void;
    getPrimaryService(uuid: string): Promise<BluetoothServiceLike>;
  };
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void;
}

export interface BluetoothLike {
  requestDevice(options: {
    filters: Array<{ services: string[] }>;
    optionalServices?: string[];
  }): Promise<BluetoothDeviceLike>;
}

export function getWebBluetooth(): BluetoothLike | null {
  const nav = (globalThis as unknown as { navigator?: { bluetooth?: BluetoothLike } }).navigator;
  return nav?.bluetooth ?? null;
}

/** Connect to a NIP-BE GATT peer as the Web Bluetooth client. */
export async function connectNipBleDevice(
  options: { bluetooth?: BluetoothLike; chunkSize?: number; serviceUuid?: string; readUuid?: string; writeUuid?: string } = {},
): Promise<{ channel: NipBleChannel; device: BluetoothDeviceLike }> {
  const bluetooth = options.bluetooth ?? getWebBluetooth();
  if (!bluetooth) throw new Error('Web Bluetooth is not available in this browser');
  const serviceUuid = options.serviceUuid || NIP_BE_SERVICE_UUID;
  const readUuid = options.readUuid || NIP_BE_READ_UUID;
  const writeUuid = options.writeUuid || NIP_BE_WRITE_UUID;
  const device = await bluetooth.requestDevice({
    filters: [{ services: [serviceUuid] }],
    optionalServices: [serviceUuid],
  });
  if (!device.gatt) throw new Error('BLE device does not expose a GATT server');
  await device.gatt.connect();
  const service = await device.gatt.getPrimaryService(serviceUuid);
  const readChar = await service.getCharacteristic(readUuid);
  const writeChar = await service.getCharacteristic(writeUuid);
  const dataHandlers: Array<(data: Uint8Array) => void> = [];
  let disconnectHandler: (() => void) | null = null;

  const handleNotification = (event: Event) => {
    const target = event.target as unknown as { value?: DataView };
    if (!target.value) return;
    const bytes = new Uint8Array(
      target.value.buffer.slice(target.value.byteOffset, target.value.byteOffset + target.value.byteLength),
    );
    for (const handler of dataHandlers) handler(bytes);
  };
  readChar.addEventListener('characteristicvaluechanged', handleNotification);
  await readChar.startNotifications();
  device.addEventListener('gattserverdisconnected', () => {
    disconnectHandler?.();
  });

  const link: NipBleLink = {
    async write(bytes: Uint8Array): Promise<void> {
      if (writeChar.writeValueWithoutResponse) {
        await writeChar.writeValueWithoutResponse(bytes as unknown as BufferSource);
      } else {
        await writeChar.writeValue(bytes as unknown as BufferSource);
      }
    },
    onData(handler: (data: Uint8Array) => void): void {
      dataHandlers.push(handler);
    },
    async close(): Promise<void> {
      readChar.removeEventListener('characteristicvaluechanged', handleNotification);
      try { device.gatt?.disconnect(); } catch { /* ignore disconnect errors */ }
    },
  };

  const channel = new NipBleChannel(link, options.chunkSize);
  const originalClose = channel.close.bind(channel);
  disconnectHandler = () => {
    void originalClose();
  };
  return { channel, device };
}
