import { describe, expect, it, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import DjotContent from './DjotContent';
import NoteContent from './NoteContent';
import { setSlashCommandsCache } from '../hooks/useSlashCommands';
import {
  buildSlashCommandTemplate,
  parseSlashCommand,
  type SlashCommandDef,
} from '../lib/nipCD';

const hex = (c: string) => c.repeat(64);
const author = hex('a');
const target = hex('b');

function makeCommandDef(): SlashCommandDef {
  const template = buildSlashCommandTemplate({
    d: 'ban-1',
    command: 'ban',
    title: 'Ban a user',
    description: 'Removes a user.',
    args: [
      { name: 'target', type: 'pubkey', required: true, label: 'Who' },
      { name: 'reason', type: 'text', required: false, label: 'Why' },
    ],
    scopes: ['kind:1'],
  });
  return parseSlashCommand({ ...template, pubkey: author, id: hex('1') })!;
}

describe('DjotContent safe React renderer (NIP-54)', () => {
  beforeEach(() => {
    setSlashCommandsCache([], [], '');
  });

  it('renders the Djot subset as React nodes and sanitizes unsafe markup', () => {
    const npub = nip19.npubEncode(author);
    const content = [
      '# Wiki Heading',
      '',
      'A *strong* and _emphasized_ word with `inline`.',
      'Links: [proof of work][] and [Bob](nostr:' + npub + ') and [evil](javascript:alert(1)).',
      '',
      '- item one',
      '- item two',
      '',
      '> quoted wisdom',
      '',
      '```ts',
      'const a = "<b>hi</b>";',
      '```',
      '',
      '<script>window.__xss = 1</script>',
    ].join('\n');
    const { container } = render(
      <MemoryRouter>
        <DjotContent content={content} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Wiki Heading' })).toBeInTheDocument();
    expect(screen.getByText('strong').tagName).toBe('STRONG');
    expect(screen.getByText('emphasized').tagName).toBe('EM');
    expect(screen.getByText('inline').tagName).toBe('CODE');
    expect(screen.getByText('item one')).toBeInTheDocument();
    expect(screen.getByText('quoted wisdom')).toBeInTheDocument();
    expect(container.querySelector('pre code')?.textContent).toBe('const a = "<b>hi</b>";');

    const wikiLink = screen.getByRole('link', { name: 'proof of work' });
    expect(wikiLink).toHaveAttribute('href', '/wiki/proof-of-work');
    const profileLink = screen.getByRole('link', { name: 'Bob' });
    expect(profileLink).toHaveAttribute('href', `/profile/${author}`);
    expect(screen.queryByRole('link', { name: 'evil' })).not.toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).toContain('&lt;script&gt;');
  });
});

describe('NIP-CD slash invocation chips in NoteContent', () => {
  const def = makeCommandDef();

  beforeEach(() => {
    setSlashCommandsCache([def], [], '');
  });

  it('renders a chip for a valid invocation and leaves failed parses as ordinary text', () => {
    const npub = nip19.npubEncode(target);
    const { unmount } = render(
      <MemoryRouter>
        <NoteContent content={`/ban nostr:${npub} repeated spam`} tags={[]} kind={1} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('slash-invocation')).toBeInTheDocument();
    expect(screen.getByText('/ban')).toBeInTheDocument();
    expect(screen.getByText('Ban a user')).toBeInTheDocument();
    expect(screen.getByText(target)).toBeInTheDocument();
    expect(screen.getByText('repeated spam')).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter>
        <NoteContent content={`/ban not-a-pubkey repeated spam`} tags={[]} kind={1} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('slash-invocation')).not.toBeInTheDocument();
    expect(screen.getByText('/ban not-a-pubkey repeated spam')).toBeInTheDocument();
  });

  it('does not treat a slash command after index 0 as an invocation', () => {
    const npub = nip19.npubEncode(target);
    render(
      <MemoryRouter>
        <NoteContent content={`hello /ban ${npub}`} tags={[]} kind={1} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('slash-invocation')).not.toBeInTheDocument();
    expect(screen.getByText(`hello /ban ${npub}`)).toBeInTheDocument();
  });

  it('displays a forum title from the kind 11 title tag', () => {
    render(
      <MemoryRouter>
        <NoteContent content="Hello forum" tags={[['title', 'GM thread']]} kind={11} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.getByText('GM thread')).toBeInTheDocument();
    expect(screen.getByText('Hello forum')).toBeInTheDocument();
  });

  it('fails closed for missing kind, author and relay scope context', () => {
    const npub = nip19.npubEncode(target);
    const content = `/ban nostr:${npub} repeated spam`;

    // Missing event kind must not be assumed to be kind 1.
    const missingKind = render(
      <MemoryRouter>
        <NoteContent content={content} tags={[]} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('slash-invocation')).not.toBeInTheDocument();
    missingKind.unmount();

    // Author-scoped definition without author context fails closed.
    const authorScopedTemplate = buildSlashCommandTemplate({
      d: 'ban-author',
      command: 'ban',
      title: 'Ban a user',
      description: 'Removes a user.',
      args: [{ name: 'target', type: 'pubkey', required: true, label: 'Who' }],
      scopes: [`author:${author}`, 'kind:1'],
    });
    const authorDef = parseSlashCommand({ ...authorScopedTemplate, pubkey: author, id: hex('2') })!;
    setSlashCommandsCache([authorDef], [], '');
    const missingAuthor = render(
      <MemoryRouter>
        <NoteContent content={content} tags={[]} kind={1} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('slash-invocation')).not.toBeInTheDocument();
    missingAuthor.unmount();

    // Relay-scoped definition without relay context fails closed even when kind/author match.
    const relayScopedTemplate = buildSlashCommandTemplate({
      d: 'ban-relay',
      command: 'ban',
      title: 'Ban a user',
      description: 'Removes a user.',
      args: [{ name: 'target', type: 'pubkey', required: true, label: 'Who' }],
      scopes: ['kind:1', 'relay:wss://relay.example'],
    });
    const relayDef = parseSlashCommand({ ...relayScopedTemplate, pubkey: author, id: hex('3') })!;
    setSlashCommandsCache([relayDef], [], '');
    render(
      <MemoryRouter>
        <NoteContent content={content} tags={[]} kind={1} authorPubkey={author} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('slash-invocation')).not.toBeInTheDocument();
  });
});
