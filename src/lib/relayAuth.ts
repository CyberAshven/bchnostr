// NIP-42: authenticate this client to a relay when it sends an AUTH challenge.
//
// The relay sends ["AUTH", <challenge>]. The client answers with a signed
// kind 22242 event carrying the relay URL and challenge. Signing goes through
// the active window.nostr signer (nsec, extension, NIP-46 or WizardConnect).

import { getEventHash, type Event, type EventTemplate, type UnsignedEvent, type VerifiedEvent } from 'nostr-tools';

export const NIP42_AUTH_KIND = 22242;

export interface RelayAuthSigner {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent & { id?: string }): Promise<Event>;
}

export interface AuthTemplate {
  kind: number;
  created_at: number;
  tags: string[][];
  content: string;
}

export interface AuthSocket {
  readyState: number;
  send(data: string): void;
}

export function buildNip42Template(
  relayUrl: string,
  challenge: string,
  createdAt = Math.floor(Date.now() / 1000),
): AuthTemplate {
  return {
    kind: NIP42_AUTH_KIND,
    created_at: createdAt,
    tags: [
      ['relay', relayUrl],
      ['challenge', challenge],
    ],
    content: '',
  };
}

function defaultSigner(): RelayAuthSigner | null {
  const signer = (window as unknown as { nostr?: RelayAuthSigner }).nostr;
  return signer ?? null;
}


export async function signRelayAuthTemplate(
  template: EventTemplate,
  signer: RelayAuthSigner | null = defaultSigner(),
): Promise<VerifiedEvent> {
  if (!signer) throw new Error('No Nostr signer available for relay AUTH');
  const pubkey = await signer.getPublicKey();
  const unsigned: UnsignedEvent = {
    kind: template.kind,
    created_at: template.created_at,
    tags: template.tags,
    content: template.content,
    pubkey,
  };
  const id = getEventHash(unsigned);
  return (await signer.signEvent({ ...unsigned, id })) as unknown as VerifiedEvent;
}

export async function signNip42Auth(
  relayUrl: string,
  challenge: string,
  signer: RelayAuthSigner | null = defaultSigner(),
): Promise<Event> {
  if (!signer) throw new Error('No Nostr signer available for relay AUTH');
  const pubkey = await signer.getPublicKey();
  const template = buildNip42Template(relayUrl, challenge);
  const unsigned: UnsignedEvent = { ...template, pubkey };
  const id = getEventHash(unsigned);
  return signer.signEvent({ ...unsigned, id });
}

interface SocketAuthState {
  sent: Set<string>;
  inFlight: Set<string>;
}

const socketStates = new WeakMap<object, SocketAuthState>();

function stateFor(ws: object): SocketAuthState {
  let state = socketStates.get(ws);
  if (!state) {
    state = { sent: new Set(), inFlight: new Set() };
    socketStates.set(ws, state);
  }
  return state;
}

export async function answerRelayAuth(
  ws: AuthSocket,
  relayUrl: string,
  challenge: string,
  signer: RelayAuthSigner | null = defaultSigner(),
): Promise<boolean> {
  if (!challenge || !signer) return false;
  const state = stateFor(ws as object);
  if (state.sent.has(challenge) || state.inFlight.has(challenge)) return false;
  state.inFlight.add(challenge);
  try {
    const event = await signNip42Auth(relayUrl, challenge, signer);
    if (ws.readyState !== 1) return false;
    ws.send(JSON.stringify(['AUTH', event]));
    state.sent.add(challenge);
    return true;
  } catch {
    return false;
  } finally {
    state.inFlight.delete(challenge);
  }
}

/** Parse a relay message; if it is AUTH, start answering it and return true. */
export function maybeAnswerRelayAuth(
  ws: AuthSocket,
  relayUrl: string,
  data: unknown,
): boolean {
  if (!Array.isArray(data) || data[0] !== 'AUTH' || typeof data[1] !== 'string') {
    return false;
  }
  void answerRelayAuth(ws, relayUrl, data[1]);
  return true;
}
