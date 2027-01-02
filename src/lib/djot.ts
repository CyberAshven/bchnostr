// Safe in-house Djot subset parser for NIP-54 wiki content.
//
// Supports: headings, paragraphs, strong/emphasis, inline code, fenced code,
// lists, blockquotes, inline/reference links, wikilinks and nostr: links.
// Produces a plain AST; the React renderer emits nodes only (never HTML).

import { nip19 } from 'nostr-tools';
import { normalizeWikiDTag } from './nip54';

export const DJOT_MAX_INPUT = 64 * 1024;
export const DJOT_MAX_BLOCKS = 2000;
const MAX_INLINE_DEPTH = 8;
const MAX_BLOCK_DEPTH = 4;
const MAX_INLINE_NODES = 4000;
const MAX_INLINE_SCAN = 500_000;

export type DjotInline =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'strong'; children: DjotInline[] }
  | { type: 'emphasis'; children: DjotInline[] }
  | { type: 'code'; value: string }
  | { type: 'link'; href: string; kind: 'internal' | 'external' | 'nostr'; children: DjotInline[] }
  | { type: 'wikilink'; dTag: string; children: DjotInline[] };

export type DjotBlock =
  | { type: 'heading'; level: number; children: DjotInline[] }
  | { type: 'paragraph'; children: DjotInline[] }
  | { type: 'code'; language: string; value: string }
  | { type: 'blockquote'; children: DjotBlock[] }
  | { type: 'list'; ordered: boolean; start?: number; items: DjotInline[][] };

export interface DjotDocument {
  blocks: DjotBlock[];
  references: Record<string, string>;
}

const REF_DEF_RE = /^\s*\[([^\]]+)\]:\s*(.+?)\s*$/;
const FENCE_OPEN_RE = /^\s{0,3}```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^\s{0,3}```\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_RE = /^\s{0,3}[-*+]\s+(.*)$/;
const OL_RE = /^\s{0,3}(\d+)[.)]\s+(.*)$/;
const NOSTR_RE = /^nostr:(npub1|nprofile1|note1|nevent1|naddr1)[0-9a-z]+/i;

function refKey(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function nostrLinkTarget(raw: string): { href: string; kind: 'internal' | 'nostr' } | null {
  if (!raw.toLowerCase().startsWith('nostr:')) return null;
  const bech32 = raw.slice(6);
  try {
    const decoded = nip19.decode(bech32);
    switch (decoded.type) {
      case 'npub':
        return { href: `/profile/${decoded.data}`, kind: 'internal' };
      case 'nprofile':
        return { href: `/profile/${decoded.data.pubkey}`, kind: 'internal' };
      case 'note':
        return { href: `/note/${decoded.data}`, kind: 'internal' };
      case 'nevent':
        return { href: `/note/${decoded.data.id}`, kind: 'internal' };
      case 'naddr': {
        const data = decoded.data;
        if (data.kind === 30818) {
          return { href: `/wiki/u/${data.pubkey}/${encodeURIComponent(normalizeWikiDTag(data.identifier))}`, kind: 'internal' };
        }
        if (data.kind === 30023) {
          return { href: `/ink/${bech32}`, kind: 'internal' };
        }
        return null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Resolve a link target into a safe href, or null when it must not be linked. */
export function resolveDjotHref(rawTarget: string): { href: string; kind: 'internal' | 'external' | 'nostr' } | null {
  const target = rawTarget.trim();
  if (!target) return null;
  const nostr = nostrLinkTarget(target);
  if (nostr) return nostr;
  if (target.startsWith('/') && !target.startsWith('//')) {
    return { href: target, kind: 'internal' };
  }
  if (target.startsWith('#')) return { href: target, kind: 'internal' };
  if (isHttpsUrl(target)) return { href: target, kind: 'external' };
  if (/^mailto:[^\s]+@[^\s]+$/i.test(target)) return { href: target, kind: 'external' };
  return null;
}

interface InlineContext {
  refs: Record<string, string>;
  depth: number;
  budget: { count: number; scan: number };
}

interface DelimiterMaps {
  brackets: Map<number, number>;
  parens: Map<number, number>;
}

function pushText(out: DjotInline[], value: string): void {
  if (!value) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') last.value += value;
  else out.push({ type: 'text', value });
}

/**
 * Precompute matching `]`/`)` positions in one linear pass (honoring escapes).
 * This keeps adversarial repeated `[` / `[a](` inputs from going quadratic.
 */
function buildDelimiterMaps(text: string): DelimiterMaps | null {
  if (!text.includes('[') && !text.includes('(')) return null;
  const brackets = new Map<number, number>();
  const parens = new Map<number, number>();
  const bracketStack: number[] = [];
  const parenStack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '[') bracketStack.push(i);
    else if (ch === ']') {
      const open = bracketStack.pop();
      if (open !== undefined) brackets.set(open, i);
    } else if (ch === '(') parenStack.push(i);
    else if (ch === ')') {
      const open = parenStack.pop();
      if (open !== undefined) parens.set(open, i);
    }
  }
  return { brackets, parens };
}

function makeLink(
  text: string,
  target: string | null,
  refLabel: string | null,
  ctx: InlineContext,
): DjotInline | null {
  const display = parseInline(text, { ...ctx, depth: ctx.depth + 1 });
  if (ctx.depth >= MAX_INLINE_DEPTH) return null;

  if (target !== null) {
    const resolved = resolveDjotHref(target);
    if (!resolved) return null;
    return { type: 'link', href: resolved.href, kind: resolved.kind, children: display };
  }

  // Reference link: [text][label] or [text][].
  const lookup = refLabel !== null && refLabel.trim() ? refLabel : text;
  const refTarget = ctx.refs[refKey(lookup)];
  if (refTarget) {
    const resolved = resolveDjotHref(refTarget);
    return resolved ? { type: 'link', href: resolved.href, kind: resolved.kind, children: display } : null;
  }
  // Missing reference -> wikilink (NIP-54).
  const dTag = normalizeWikiDTag(lookup);
  if (!dTag) return null;
  return { type: 'wikilink', dTag, children: display };
}

function parseInline(text: string, ctx: InlineContext): DjotInline[] {
  if (ctx.depth > MAX_INLINE_DEPTH) return [{ type: 'text', value: text }];
  const maps = buildDelimiterMaps(text);
  const out: DjotInline[] = [];
  let i = 0;
  let buffer = '';

  const flush = () => {
    if (buffer) {
      pushText(out, buffer);
      buffer = '';
    }
  };
  const emit = (node: DjotInline) => {
    flush();
    if (ctx.budget.count >= MAX_INLINE_NODES) {
      pushText(out, node.type === 'text' ? node.value : '');
      return;
    }
    ctx.budget.count += 1;
    out.push(node);
  };

  while (i < text.length) {
    const ch = text[i];

    if (ch === '\\' && i + 1 < text.length) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === '\n') {
      emit({ type: 'break' });
      i++;
      continue;
    }

    // Inline code
    if (ch === '`') {
      let run = 1;
      while (text[i + run] === '`') run++;
      const close = text.indexOf('`'.repeat(run), i + run);
      if (close !== -1) {
        emit({ type: 'code', value: text.slice(i + run, close) });
        i = close + run;
        continue;
      }
      buffer += text.slice(i, i + run);
      i += run;
      continue;
    }

    // Auto nostr: links
    if (text.startsWith('nostr:', i)) {
      const match = NOSTR_RE.exec(text.slice(i));
      if (match) {
        const raw = match[0];
        const resolved = nostrLinkTarget(raw);
        if (resolved) {
          const display = raw.length > 28 ? `${raw.slice(0, 24)}…` : raw;
          emit({ type: 'link', href: resolved.href, kind: 'nostr', children: [{ type: 'text', value: display }] });
        } else {
          buffer += raw;
        }
        i += raw.length;
        continue;
      }
    }

    // Strong / emphasis
    if (ch === '*' || ch === '_') {
      const double = text[i + 1] === ch;
      const delim = double ? ch + ch : ch;
      const contentStart = i + delim.length;
      // Find a closing delimiter with matching length.
      let close = -1;
      for (let j = contentStart; j < text.length; j++) {
        if (ctx.budget.scan >= MAX_INLINE_SCAN) break;
        ctx.budget.scan += 1;
        if (text[j] === '\\') { j++; continue; }
        if (text.startsWith(delim, j)) {
          if (double) {
            if (j > contentStart) { close = j; break; }
          } else {
            // Single delimiter must not be part of a double run.
            if (text[j - 1] === ch || text[j + 1] === ch) continue;
            if (j > contentStart) { close = j; break; }
          }
        }
      }
      if (close !== -1 && close > contentStart) {
        const inner = text.slice(contentStart, close);
        const children = parseInline(inner, { ...ctx, depth: ctx.depth + 1 });
        // Djot: *strong* / _emphasis_; also accept **strong** / __strong__.
        const type = double || (ch === '*' && !double) ? 'strong' : 'emphasis';
        emit({ type, children });
        i = close + delim.length;
        continue;
      }
    }

    // Links / references / wikilinks
    if (ch === '[') {
      const closeBracket = maps?.brackets.get(i) ?? -1;
      if (closeBracket !== -1) {
        const label = text.slice(i + 1, closeBracket);
        const next = text[closeBracket + 1];
        if (next === '(') {
          const closeParen = maps?.parens.get(closeBracket + 1) ?? -1;
          if (closeParen !== -1) {
            const target = text.slice(closeBracket + 2, closeParen);
            const node = makeLink(label, target, null, ctx);
            if (node) { emit(node); i = closeParen + 1; continue; }
          }
        } else if (next === '[') {
          const closeRef = maps?.brackets.get(closeBracket + 1) ?? -1;
          if (closeRef !== -1) {
            const refLabel = text.slice(closeBracket + 2, closeRef);
            const node = makeLink(label, null, refLabel, ctx);
            if (node) { emit(node); i = closeRef + 1; continue; }
          }
        } else {
          const refTarget = ctx.refs[refKey(label)];
          if (refTarget) {
            const resolved = resolveDjotHref(refTarget);
            if (resolved) {
              const children = parseInline(label, { ...ctx, depth: ctx.depth + 1 });
              emit({ type: 'link', href: resolved.href, kind: resolved.kind, children });
              i = closeBracket + 1;
              continue;
            }
          }
        }
      }
    }

    buffer += ch;
    i++;
  }

  flush();
  return out;
}

function collectReferences(lines: string[]): Record<string, string> {
  const refs: Record<string, string> = {};
  let inFence = false;
  for (const line of lines) {
    if (FENCE_OPEN_RE.test(line)) { inFence = !inFence; continue; }
    if (inFence || FENCE_CLOSE_RE.test(line)) continue;
    const match = REF_DEF_RE.exec(line);
    if (!match) continue;
    const key = refKey(match[1]);
    let target = match[2].trim();
    if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
      target = target.slice(1, -1).trim();
    } else if (/\s/.test(target)) {
      target = target.split(/\s+/)[0];
    }
    if (key && target && Object.keys(refs).length < 500) refs[key] = target;
  }
  return refs;
}

function isBlockStart(line: string): boolean {
  return FENCE_OPEN_RE.test(line)
    || HEADING_RE.test(line)
    || /^\s{0,3}>\s?/.test(line)
    || UL_RE.test(line)
    || OL_RE.test(line)
    || REF_DEF_RE.test(line);
}

function parseBlocks(lines: string[], refs: Record<string, string>, depth: number, budget: { blocks: number }): DjotBlock[] {
  const blocks: DjotBlock[] = [];
  const pushBlock = (block: DjotBlock) => {
    if (budget.blocks >= DJOT_MAX_BLOCKS) return;
    budget.blocks += 1;
    blocks.push(block);
  };
  let i = 0;
  while (i < lines.length && budget.blocks < DJOT_MAX_BLOCKS) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Skip reference definitions.
    if (REF_DEF_RE.test(line)) { i++; continue; }

    // Fenced code
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const language = /^[a-z0-9_+#.-]{1,32}$/i.test(fence[1] || '') ? fence[1].toLowerCase() : '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      pushBlock({ type: 'code', language, value: codeLines.join('\n') });
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      const children = parseInline(heading[2].trim(), { refs, depth: 0, budget: { count: 0, scan: 0 } });
      pushBlock({ type: 'heading', level, children });
      i++;
      continue;
    }

    // Blockquote
    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      if (depth < MAX_BLOCK_DEPTH) {
        pushBlock({ type: 'blockquote', children: parseBlocks(quoteLines, refs, depth + 1, budget) });
      } else {
        pushBlock({ type: 'paragraph', children: parseInline(quoteLines.join('\n'), { refs, depth: 0, budget: { count: 0, scan: 0 } }) });
      }
      continue;
    }

    // Lists
    const ul = UL_RE.exec(line);
    const ol = OL_RE.exec(line);
    if (ul || ol) {
      const ordered = !!ol;
      const start = ol ? Number(ol[1]) : undefined;
      const items: DjotInline[][] = [];
      let markerRe = ordered ? OL_RE : UL_RE;
      while (i < lines.length) {
        const current = markerRe.exec(lines[i]);
        if (!current) break;
        let itemText = ordered ? current[2] : current[1];
        i++;
        // Simple continuation lines with indentation.
        while (i < lines.length && lines[i].trim() && /^\s{2,}/.test(lines[i]) && !markerRe.test(lines[i])) {
          itemText += '\n' + lines[i].trim();
          i++;
        }
        items.push(parseInline(itemText, { refs, depth: 0, budget: { count: 0, scan: 0 } }));
        if (items.length >= 500) break;
        markerRe = ordered ? OL_RE : UL_RE;
      }
      pushBlock({ type: 'list', ordered, ...(ordered && start !== undefined && Number.isFinite(start) ? { start } : {}), items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paraLines.push(lines[i]);
      i++;
    }
    pushBlock({
      type: 'paragraph',
      children: parseInline(paraLines.join('\n'), { refs, depth: 0, budget: { count: 0, scan: 0 } }),
    });
  }
  return blocks;
}

export function parseDjot(content: string): DjotDocument {
  if (typeof content !== 'string' || !content.trim()) {
    return { blocks: [], references: {} };
  }
  const bounded = content.length > DJOT_MAX_INPUT ? content.slice(0, DJOT_MAX_INPUT) : content;
  const lines = bounded.replace(/\r\n?/g, '\n').split('\n');
  const references = collectReferences(lines);
  const budget = { blocks: 0 };
  const blocks = parseBlocks(lines, references, 0, budget);
  return { blocks, references };
}
