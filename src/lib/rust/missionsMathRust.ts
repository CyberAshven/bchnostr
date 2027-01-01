import { MISSIONS_MATH_WASM_BASE64 } from './missionsMathWasm';

interface MissionsMathExports {
  memory: WebAssembly.Memory;
  wasm_alloc(len: number): number;
  wasm_dealloc(ptr: number, len: number): void;
  wasm_free_result(ptr: number, len: number): void;
  wasm_fiat_reward_to_sats_json(
    rewardPtr: number,
    rewardLen: number,
    pricePtr: number,
    priceLen: number,
  ): bigint;
  wasm_verify_sat_amount(
    rewardPtr: number,
    rewardLen: number,
    pricePtr: number,
    priceLen: number,
    recordedPtr: number,
    recordedLen: number,
  ): number;
  wasm_fiat_amounts_equal(
    aPtr: number,
    aLen: number,
    bPtr: number,
    bLen: number,
  ): number;
}

function decodeBase64(input: string): Uint8Array<ArrayBuffer> {
  const binary = atob(input);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

const wasmExports = (() => {
  const module = new WebAssembly.Module(decodeBase64(MISSIONS_MATH_WASM_BASE64));
  const instance = new WebAssembly.Instance(module, {});
  return instance.exports as unknown as MissionsMathExports;
})();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface Allocation {
  ptr: number;
  len: number;
  allocLen: number;
}

function allocate(text: string): Allocation {
  const bytes = encoder.encode(text);
  const allocLen = Math.max(1, bytes.length);
  const ptr = wasmExports.wasm_alloc(allocLen);
  if (!ptr) throw new Error('Rust core allocation failed');
  if (bytes.length > 0) {
    new Uint8Array(wasmExports.memory.buffer, ptr, bytes.length).set(bytes);
  }
  return { ptr, len: bytes.length, allocLen };
}

function withStrings<T>(
  values: string[],
  run: (ptrs: number[], lens: number[]) => T,
): T {
  const allocated: Allocation[] = [];
  try {
    for (const value of values) allocated.push(allocate(value));
    return run(
      allocated.map(a => a.ptr),
      allocated.map(a => a.len),
    );
  } finally {
    for (const allocation of allocated) {
      wasmExports.wasm_dealloc(allocation.ptr, allocation.allocLen);
    }
  }
}

function readResult(packed: bigint): string {
  const ptr = Number(packed & 0xffffffffn);
  const len = Number(packed >> 32n);
  try {
    const bytes = new Uint8Array(wasmExports.memory.buffer, ptr, len).slice();
    return decoder.decode(bytes);
  } finally {
    wasmExports.wasm_free_result(ptr, len);
  }
}

interface ConversionSuccess {
  ok: true;
  sats: string;
  rewardFiat: string;
  bchFiat: string;
}

interface ConversionFailure {
  ok: false;
  error: string;
}

type ConversionJson = ConversionSuccess | ConversionFailure;

export interface RustSatConversion {
  sats: bigint;
  rewardFiat: string;
  bchFiat: string;
}

export function fiatRewardToSatsRust(rewardFiat: string, bchFiat: string): RustSatConversion {
  const json = withStrings([rewardFiat, bchFiat], (ptrs, lens) => {
    const packed = wasmExports.wasm_fiat_reward_to_sats_json(
      ptrs[0], lens[0], ptrs[1], lens[1],
    );
    return readResult(packed);
  });
  const parsed = JSON.parse(json) as ConversionJson;
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    sats: BigInt(parsed.sats),
    rewardFiat: parsed.rewardFiat,
    bchFiat: parsed.bchFiat,
  };
}

export function verifySatAmountRust(
  rewardFiat: string,
  bchFiat: string,
  recordedSats: string,
): boolean {
  return withStrings([rewardFiat, bchFiat, recordedSats], (ptrs, lens) => (
    wasmExports.wasm_verify_sat_amount(
      ptrs[0], lens[0], ptrs[1], lens[1], ptrs[2], lens[2],
    ) !== 0
  ));
}

export function fiatAmountsEqualRust(a: string, b: string): boolean {
  return withStrings([a, b], (ptrs, lens) => (
    wasmExports.wasm_fiat_amounts_equal(ptrs[0], lens[0], ptrs[1], lens[1]) !== 0
  ));
}
