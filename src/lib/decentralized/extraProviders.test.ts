import { afterEach, describe, expect, it, vi } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  decentralizedProviderLabel,
  describeDecentralizedIdentifier,
  detectDecentralizedProvider,
  resolveDecentralizedName,
} from '../decentralizedNames';
import { parseOpenNicIdentifier } from './opennic';
import { parseEmercoinIdentifier } from './emercoin';
import {
  base58Decode, base58Encode, deriveSnsDomainAddress, deriveSnsRecordAddress, parseSnsIdentifier,
} from './sns';

const PUBKEY = '77'.repeat(32);
const NPUB = nip19.npubEncode(PUBKEY);

afterEach(() => {
  vi.unstubAllGlobals();
});

function readQuery(bytes: Uint8Array): { name: string; questionEnd: number } {
  const labels: string[] = [];
  let offset = 12;
  while (bytes[offset] !== 0) {
    const len = bytes[offset];
    labels.push(new TextDecoder().decode(bytes.slice(offset + 1, offset + 1 + len)));
    offset += 1 + len;
  }
  offset += 1;
  return { name: labels.join('.'), questionEnd: offset + 4 };
}

function dnsResponseForQuery(url: string, txt: string | null, rcode = 0): Response {
  const dns = new URL(url).searchParams.get('dns');
  if (!dns) throw new Error('missing dns query');
  const query = Buffer.from(dns, 'base64url');
  const { questionEnd } = readQuery(query);
  const question = query.subarray(12, questionEnd);
  const header = new Uint8Array(12);
  header[2] = 0x81;
  header[3] = 0x80 | rcode;
  header[5] = 1;
  header[7] = txt === null ? 0 : 1;
  const parts: Uint8Array[] = [header, question];
  if (txt !== null) {
    const text = new TextEncoder().encode(txt);
    const answer = new Uint8Array(13 + text.length);
    answer[0] = 0xc0;
    answer[1] = 0x0c;
    answer[3] = 16; // TXT
    answer[5] = 1; // IN
    answer[9] = 1; // ttl
    answer[11] = text.length + 1; // rdlength
    answer[12] = text.length;
    answer.set(text, 13);
    parts.push(answer);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return new Response(out, { status: 200, headers: { 'content-type': 'application/dns-message' } });
}

describe('extra decentralized name providers', () => {
  it('parses and detects OpenNIC, Emercoin and SNS identifiers', () => {
    expect(parseOpenNicIdentifier('alice.pirate')).toMatchObject({ name: 'alice.pirate', localPart: '_' });
    expect(parseOpenNicIdentifier('alice@bob.geek')).toMatchObject({ subname: 'alice.bob.geek', localPart: 'alice' });
    expect(parseEmercoinIdentifier('alice.emc')).toMatchObject({ name: 'alice.emc' });
    expect(parseEmercoinIdentifier('emc:alice.test')).not.toBeNull();
    expect(parseSnsIdentifier('alice.sol')).toMatchObject({ name: 'alice.sol', domain: 'alice', localPart: 'nostr' });
    expect(parseSnsIdentifier('nostr@alice.sol')).toMatchObject({ localPart: 'nostr' });

    const cases: Array<[string, string | null]> = [
      ['alice.pirate', 'opennic'],
      ['alice@bob.geek', 'opennic'],
      ['alice.emc', 'emercoin'],
      ['emc:alice.test', 'emercoin'],
      ['alice.sol', 'sns'],
      ['nostr@alice.sol', 'sns'],
    ];
    for (const [input, provider] of cases) {
      expect(detectDecentralizedProvider(input), input).toBe(provider);
    }
    expect(decentralizedProviderLabel('alice.pirate')).toBe('OpenNIC');
    expect(decentralizedProviderLabel('alice.emc')).toBe('Emercoin');
    expect(decentralizedProviderLabel('alice.sol')).toBe('Solana Name Service');
    expect(describeDecentralizedIdentifier('alice@bob.geek')).toBe('OpenNIC NIP-05');
    expect(describeDecentralizedIdentifier('alice.bnb')).toBe('Decentralized name');
    expect(describeDecentralizedIdentifier('alice.sol')).toBe('Solana Name Service');
  });

  it('resolves OpenNIC through wildroot _nostr TXT over DoH', async () => {
    const wildroot = `v=nostr1;pubkey=${PUBKEY};epoch=1;relay=wss://relay.example`;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const dns = new URL(url).searchParams.get('dns')!;
      const wire = Buffer.from(dns, 'base64url');
      const qname = readQuery(wire).name;
      if (qname.startsWith('_nostr.')) return dnsResponseForQuery(url, wildroot);
      return dnsResponseForQuery(url, null, 3);
    }));
    const out = await resolveDecentralizedName('alice.pirate');
    expect(out).toMatchObject({
      status: 'success', provider: 'opennic', providerLabel: 'OpenNIC', pubkey: PUBKEY,
      relays: ['wss://relay.example'], name: 'alice.pirate',
    });
  });

  it('resolves Emercoin root TXT named records over DoH', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const dns = new URL(url).searchParams.get('dns')!;
      const qname = readQuery(Buffer.from(dns, 'base64url')).name;
      if (qname.startsWith('_nostr.')) return dnsResponseForQuery(url, null, 3);
      return dnsResponseForQuery(url, `nostr=${NPUB}`);
    }));
    const out = await resolveDecentralizedName('bob.emc');
    expect(out).toMatchObject({
      status: 'success', provider: 'emercoin', providerLabel: 'Emercoin', pubkey: PUBKEY, name: 'bob.emc',
    });
  });

  it('rejects non-.sol SNS forms and never falls back to the default nostr record for a named local part', async () => {
    expect(parseSnsIdentifier('sns:alice.eth')).toBeNull();
    expect(detectDecentralizedProvider('alice.eth')).toBe('ens');
    const domain = deriveSnsDomainAddress('bob');
    const defaultRecord = deriveSnsRecordAddress(domain, 'nostr');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [string] };
      const address = body.params[0];
      let data: [string, string] | null = null;
      if (address === domain) data = [Buffer.from('name-account').toString('base64'), 'base64'];
      else if (address === defaultRecord) data = [Buffer.from(NPUB).toString('base64'), 'base64'];
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data } : null } }));
      return new Response(bytes, { status: 200 });
    }));
    await expect(resolveDecentralizedName('alice@bob.sol')).resolves.toMatchObject({
      status: 'no-nostr-field', provider: 'sns', localPart: 'alice',
    });
  });

  it('tries the next Solana RPC when the first returns a negative result', async () => {
    const domain = deriveSnsDomainAddress('fallback');
    const record = deriveSnsRecordAddress(domain, 'nostr');
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [string] };
      const address = body.params[0];
      const firstRpc = calls === 1;
      let data: [string, string] | null = null;
      if (!firstRpc && address === domain) data = [Buffer.from('name-account').toString('base64'), 'base64'];
      else if (!firstRpc && address === record) data = [Buffer.from(NPUB).toString('base64'), 'base64'];
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data } : null } }));
      return new Response(bytes, { status: 200 });
    }));
    await expect(resolveDecentralizedName('fallback.sol')).resolves.toMatchObject({
      status: 'success', provider: 'sns', pubkey: PUBKEY, name: 'fallback.sol',
    });
    expect(calls).toBeGreaterThan(2);
  });

  it('derives SNS accounts and resolves on-chain .sol nostr records over Solana RPC', async () => {
    expect(base58Encode(base58Decode('11111111111111111111111111111111')!)).toBe('11111111111111111111111111111111');
    const domain = deriveSnsDomainAddress('alice');
    expect(base58Decode(domain)).toHaveLength(32);
    expect(deriveSnsDomainAddress('alice')).toBe(domain);
    const record = deriveSnsRecordAddress(domain, 'nostr');
    expect(record).toBeTruthy();
    expect(deriveSnsRecordAddress(domain, 'nostr')).toBe(record);

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [string] };
      const address = body.params[0];
      let data: [string, string] | null = null;
      if (address === domain) data = [Buffer.from('name-account').toString('base64'), 'base64'];
      else if (address === record) data = [Buffer.from(NPUB).toString('base64'), 'base64'];
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data } : null } }));
      return new Response(bytes, { status: 200 });
    }));
    const out = await resolveDecentralizedName('alice.sol');
    expect(out).toMatchObject({
      status: 'success', provider: 'sns', providerLabel: 'Solana Name Service', pubkey: PUBKEY,
      name: 'alice.sol', localPart: 'nostr',
    });
  });

  it('extracts SNS identity data from a real binary record account header', async () => {
    const domain = deriveSnsDomainAddress('headed');
    const record = deriveSnsRecordAddress(domain, 'nostr');
    const header = new Uint8Array(100);
    header.fill(0xab, 0, 96);
    const payload = new TextEncoder().encode(NPUB);
    const account = new Uint8Array(header.length + payload.length);
    account.set(header);
    account.set(payload, header.length);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [string] };
      const address = body.params[0];
      let data: [string, string] | null = null;
      if (address === domain) data = [Buffer.from('name-account').toString('base64'), 'base64'];
      else if (address === record) data = [Buffer.from(account).toString('base64'), 'base64'];
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data } : null } }));
      return new Response(bytes, { status: 200 });
    }));
    await expect(resolveDecentralizedName('headed.sol')).resolves.toMatchObject({
      status: 'success', provider: 'sns', pubkey: PUBKEY, name: 'headed.sol',
    });
  });

  it('extracts a bare hex pubkey from a binary SNS record header', async () => {
    const domain = deriveSnsDomainAddress('hexed');
    const record = deriveSnsRecordAddress(domain, 'nostr');
    const header = new Uint8Array(100);
    header.fill(0xcd, 0, 96);
    const payload = new TextEncoder().encode(PUBKEY);
    const account = new Uint8Array(header.length + payload.length);
    account.set(header);
    account.set(payload, header.length);
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { params: [string] };
      const address = body.params[0];
      let data: [string, string] | null = null;
      if (address === domain) data = [Buffer.from('name-account').toString('base64'), 'base64'];
      else if (address === record) data = [Buffer.from(account).toString('base64'), 'base64'];
      const bytes = new TextEncoder().encode(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { value: data ? { data } : null } }));
      return new Response(bytes, { status: 200 });
    }));
    await expect(resolveDecentralizedName('hexed.sol')).resolves.toMatchObject({
      status: 'success', provider: 'sns', pubkey: PUBKEY, name: 'hexed.sol',
    });
  });

  it('returns name-not-found for an unregistered .sol name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0', id: 1, result: { value: null },
    }), { status: 200 })));
    await expect(resolveDecentralizedName('missing.sol')).resolves.toMatchObject({
      status: 'name-not-found', provider: 'sns', name: 'missing.sol',
    });
  });
});
