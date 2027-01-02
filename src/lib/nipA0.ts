// NIP-A0 Voice Messages (kinds 1222 root, 1244 NIP-22 reply).

export const VOICE_ROOT_KIND = 1222;
export const VOICE_REPLY_KIND = 1244;
export const VOICE_MAX_DURATION_SECONDS = 60;

export interface VoiceReplyTarget {
  id: string;
  pubkey: string;
  kind?: number;
  rootId?: string;
  rootPubkey?: string;
  rootKind?: number;
}

export interface VoiceMessageInput {
  audioUrl: string;
  duration?: number;
  waveform?: number[];
  replyTo?: VoiceReplyTarget;
  extraTags?: string[][];
  mimeType?: string;
  createdAt?: number;
}

export interface VoiceEventTemplate {
  kind: typeof VOICE_ROOT_KIND | typeof VOICE_REPLY_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

export interface ParsedVoiceMessage {
  kind: number;
  audioUrl: string;
  duration?: number;
  waveform?: number[];
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function inferAudioMime(audioUrl: string, explicit?: string): string | undefined {
  if (explicit && /^audio\/[a-z0-9.+-]+$/i.test(explicit.trim())) return explicit.trim().toLowerCase();
  const pathname = audioUrl.toLowerCase().split(/[?#]/)[0];
  if (pathname.endsWith('.mp4') || pathname.endsWith('.m4a')) return 'audio/mp4';
  if (pathname.endsWith('.webm')) return 'audio/webm';
  if (pathname.endsWith('.ogg') || pathname.endsWith('.opus')) return 'audio/ogg';
  if (pathname.endsWith('.mp3')) return 'audio/mpeg';
  if (pathname.endsWith('.wav')) return 'audio/wav';
  if (pathname.endsWith('.aac')) return 'audio/aac';
  if (pathname.endsWith('.flac')) return 'audio/flac';
  return undefined;
}

export function buildVoiceEventTemplate(input: VoiceMessageInput): VoiceEventTemplate {
  const audioUrl = input.audioUrl.trim();
  if (!isHttpUrl(audioUrl)) throw new Error('Voice message content must be an http(s) audio URL');
  let duration: number | undefined;
  if (input.duration !== undefined) {
    if (!Number.isFinite(input.duration) || input.duration <= 0) throw new Error('Invalid voice duration');
    if (input.duration > VOICE_MAX_DURATION_SECONDS) {
      throw new Error(`Voice messages are limited to ${VOICE_MAX_DURATION_SECONDS} seconds`);
    }
    duration = Math.round(input.duration * 10) / 10;
  }

  const tags: string[][] = [];
  const imeta = ['imeta', `url ${audioUrl}`];
  const mimeType = inferAudioMime(audioUrl, input.mimeType);
  if (mimeType) imeta.push(`m ${mimeType}`);
  // `duration`/`waveform` also let receivers recognize external NIP-A0 voice
  // notes whose imeta omits the optional `m` MIME line.
  if (duration !== undefined) imeta.push(`duration ${duration}`);
  if (input.waveform && input.waveform.length > 0) {
    const wave = input.waveform.slice(0, 100);
    if (!wave.every((v) => Number.isInteger(v) && v >= 0)) throw new Error('Waveform values must be non-negative integers');
    imeta.push(`waveform ${wave.join(' ')}`);
  }
  tags.push(imeta);

  if (input.replyTo) {
    const target = input.replyTo;
    if (!/^[0-9a-f]{64}$/i.test(target.id)) throw new Error('Reply target id must be 64 hex characters');
    if (!/^[0-9a-f]{64}$/i.test(target.pubkey)) throw new Error('Reply target pubkey must be 64 hex characters');
    const targetKind = target.kind ?? 1;
    const rootId = target.rootId || target.id;
    const isNested = rootId !== target.id;
    if (isNested && !target.rootPubkey) {
      throw new Error('Reply root pubkey is required for a nested voice reply');
    }
    const rootPubkey = target.rootPubkey || target.pubkey;
    if (!/^[0-9a-f]{64}$/i.test(rootPubkey)) throw new Error('Reply root pubkey must be 64 hex characters');
    const rootKind = target.rootKind ?? (isNested ? 1 : targetKind);
    if (!Number.isInteger(rootKind) || rootKind < 0) throw new Error('Invalid reply root kind');
    tags.push(['E', rootId]);
    tags.push(['K', String(rootKind)]);
    tags.push(['P', rootPubkey.toLowerCase()]);
    tags.push(['e', target.id]);
    tags.push(['k', String(targetKind)]);
    tags.push(['p', target.pubkey.toLowerCase()]);
  }
  if (input.extraTags) {
    for (const tag of input.extraTags) {
      if (Array.isArray(tag) && tag.length > 0 && tag.every((v) => typeof v === 'string')) tags.push(tag);
    }
  }

  return {
    kind: input.replyTo ? VOICE_REPLY_KIND : VOICE_ROOT_KIND,
    content: audioUrl,
    tags,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function parseVoiceMessage(event: {
  kind?: number;
  content?: string;
  tags?: string[][];
}): ParsedVoiceMessage | null {
  if (event.kind !== VOICE_ROOT_KIND && event.kind !== VOICE_REPLY_KIND) return null;
  if (typeof event.content !== 'string' || !isHttpUrl(event.content.trim())) return null;
  if (!Array.isArray(event.tags)) return null;
  const imeta = event.tags.find((t) => t[0] === 'imeta');
  let duration: number | undefined;
  let waveform: number[] | undefined;
  if (imeta) {
    for (const part of imeta.slice(1)) {
      const space = part.indexOf(' ');
      if (space < 0) continue;
      const key = part.slice(0, space);
      const value = part.slice(space + 1).trim();
      if (key === 'duration') {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) duration = n;
      } else if (key === 'waveform') {
        const values = value.split(/\s+/).map(Number).filter((v) => Number.isInteger(v) && v >= 0);
        if (values.length > 0) waveform = values.slice(0, 100);
      }
    }
  }
  return {
    kind: event.kind,
    audioUrl: event.content.trim(),
    ...(duration !== undefined ? { duration } : {}),
    ...(waveform ? { waveform } : {}),
  };
}
