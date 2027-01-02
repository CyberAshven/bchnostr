// NIP-64 Chess (Portable Game Notation) events.

export const CHESS_PGN_KIND = 64;

export type PgnResult = '1-0' | '0-1' | '1/2-1/2' | '*';
export const PGN_RESULTS: readonly PgnResult[] = ['1-0', '0-1', '1/2-1/2', '*'];

export interface ParsedPgn {
  headers: Record<string, string>;
  moves: string[];
  result: PgnResult;
  comments: string[];
}

export interface BuildPgnInput {
  moves: string[];
  headers?: Record<string, string>;
  result?: PgnResult;
}

export interface PgnEventTemplate {
  kind: typeof CHESS_PGN_KIND;
  content: string;
  tags: string[][];
  created_at: number;
}

function escapeHeaderValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ').trim();
}

function unescapeHeaderValue(value: string): string {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

/** Format a sequence of SAN moves and optional headers as strict PGN. */
export function buildPgn({ moves, headers = {}, result = '*' }: BuildPgnInput): string {
  if (!PGN_RESULTS.includes(result)) throw new Error(`Invalid PGN result: ${result}`);
  const cleanMoves = moves.map((m) => m.trim()).filter(Boolean);
  if (cleanMoves.some((m) => /\s/.test(m))) {
    throw new Error('PGN moves must be individual SAN tokens without whitespace');
  }

  const lines: string[] = [];
  for (const [key, raw] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9_]+$/.test(key)) throw new Error(`Invalid PGN header name: ${key}`);
    lines.push(`[${key} "${escapeHeaderValue(String(raw))}"]`);
  }
  if (lines.length > 0) lines.push('');

  const parts: string[] = [];
  for (let i = 0; i < cleanMoves.length; i += 2) {
    const moveNumber = Math.floor(i / 2) + 1;
    if (i % 2 === 0) {
      const white = cleanMoves[i];
      const black = cleanMoves[i + 1];
      parts.push(`${moveNumber}. ${white}${black ? ` ${black}` : ''}`);
    } else {
      parts.push(`${moveNumber}... ${cleanMoves[i]}`);
    }
  }
  // PGN export format always terminates movetext with the game result,
  // including `*` for an unfinished game.
  parts.push(result);

  if (lines.length > 0) return `${lines.join('\n')}\n${parts.join(' ')}\n`;
  return `${parts.join(' ')}\n`;
}

/** Parse PGN import format, preserving headers, SAN moves and comments. */
export function parsePgn(input: string): ParsedPgn {
  if (typeof input !== 'string' || !input.trim()) throw new Error('PGN content is empty');
  const headers: Record<string, string> = {};
  const comments: string[] = [];
  let text = input.replace(/\r\n?/g, '\n');

  // Strip comments but keep their text in order.
  text = text.replace(/\{([^}]*)\}/g, (_m, comment: string) => {
    const clean = comment.trim();
    if (clean) comments.push(clean);
    return ' ';
  });
  text = text.replace(/;[^\n]*/g, ' ');

  const headerRe = /^\s*\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]\s*$/gm;
  let headerMatch: RegExpExecArray | null;
  while ((headerMatch = headerRe.exec(text)) !== null) {
    headers[headerMatch[1]] = unescapeHeaderValue(headerMatch[2]);
  }
  const movetext = text.replace(headerRe, ' ').trim();
  if (!movetext && Object.keys(headers).length === 0) throw new Error('PGN contains no headers or moves');

  const rawTokens = movetext
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  let result: PgnResult = '*';
  const moves: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i];
    if ((PGN_RESULTS as readonly string[]).includes(token)) {
      result = token as PgnResult;
      continue;
    }
    if (/^\d+\.(?:\.\.)?$/.test(token)) continue;
    if (/^\d+\.\.\.$/.test(token)) continue;
    if (/^\d+\./.test(token)) {
      const rest = token.replace(/^\d+\.(?:\.\.)?/, '');
      if (rest) moves.push(rest);
      continue;
    }
    if (/^[a-hOoKQRBNkqrnPN0-9x=+#!?@-]+$/.test(token)) {
      moves.push(token);
      continue;
    }
    if (token === '$' || /^\$\d+$/.test(token) || /^(NAG|e\.p\.)$/i.test(token)) continue;
    throw new Error(`Unrecognized PGN token: ${token}`);
  }

  if (!movetext && Object.keys(headers).length === 0) throw new Error('PGN contains no moves');
  return { headers, moves, result, comments };
}

export function validatePgn(input: string): boolean {
  try {
    parsePgn(input);
    return true;
  } catch {
    return false;
  }
}

export function buildChessPgnEventTemplate(pgn: string, alt?: string, createdAt?: number): PgnEventTemplate {
  if (!validatePgn(pgn)) throw new Error('Invalid PGN content');
  const tags: string[][] = [];
  if (alt?.trim()) tags.push(['alt', alt.trim().slice(0, 1000)]);
  return {
    kind: CHESS_PGN_KIND,
    content: pgn.trim(),
    tags,
    created_at: createdAt ?? Math.floor(Date.now() / 1000),
  };
}

export function isChessPgnEvent(event: { kind?: number; content?: string } | null | undefined): boolean {
  return event?.kind === CHESS_PGN_KIND && typeof event.content === 'string' && validatePgn(event.content);
}

export function describePgn(input: string): string {
  const parsed = parsePgn(input);
  const white = parsed.headers.White || 'White';
  const black = parsed.headers.Black || 'Black';
  const result = parsed.result === '*' ? 'in progress' : parsed.result;
  return `${white} vs ${black} · ${parsed.moves.length} plies · ${result}`;
}
