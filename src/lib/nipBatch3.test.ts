import { describe, expect, it } from 'vitest';
import { nip19 } from 'nostr-tools';
import {
  COMMENT_KIND,
  FORUM_THREAD_KIND,
  buildForumThreadTemplate,
  parseForumThread,
  getForumTitle,
  buildCommentTemplate,
  parseComment,
  buildReplyToEventTemplate,
  getCommentParentIds,
  isNip22ReplyTarget,
  buildCommentReactionTemplate,
} from './nip22';
import {
  WIKI_ARTICLE_KIND,
  WIKI_REDIRECT_KIND,
  WIKI_MERGE_REQUEST_KIND,
  normalizeWikiDTag,
  buildWikiArticleTemplate,
  parseWikiArticle,
  buildWikiRedirectTemplate,
  parseWikiRedirect,
  resolveWikiRedirect,
  buildWikiMergeRequestTemplate,
  parseWikiMergeRequest,
  resolveMergeRequestStatus,
  buildMergeRequestReactionTemplate,
  wikiAddress,
} from './nip54';
import { parseDjot, resolveDjotHref } from './djot';
import {
  REPO_ANNOUNCEMENT_KIND,
  REPO_STATE_KIND,
  PATCH_KIND,
  PR_KIND,
  PR_UPDATE_KIND,
  ISSUE_KIND,
  STATUS_OPEN_KIND,
  STATUS_APPLIED_KIND,
  STATUS_CLOSED_KIND,
  PATCH_MAX_BYTES,
  buildRepoAnnouncementTemplate,
  parseRepoAnnouncement,
  buildRepoStateTemplate,
  parseRepoState,
  buildPatchTemplate,
  parsePatch,
  buildPullRequestTemplate,
  parsePullRequest,
  buildPrUpdateTemplate,
  parsePrUpdate,
  buildIssueTemplate,
  parseIssue,
  buildStatusTemplate,
  parseStatus,
  resolveStatus,
  statusLabel,
  buildGraspListTemplate,
  parseGraspList,
  buildNostrCloneUrl,
  buildNostrNaddrCloneUrl,
  parseNostrCloneUrl,
  isValidCloneUrl,
  isValidRepoDTag,
  isValidCommit,
  repoAddress,
} from './nip34';
import {
  SLASH_COMMAND_KIND,
  INSTALLED_COMMANDS_KIND,
  buildSlashCommandTemplate,
  parseSlashCommand,
  buildInstalledCommandsTemplate,
  parseInstalledCommands,
  parseSlashScope,
  matchesSlashScopes,
  parseSlashArgumentValue,
  parseSlashInvocationHead,
  parseSlashInvocations,
  type SlashCommandDef,
} from './nipCD';

const hex = (c: string) => c.repeat(64);
const pubkey = hex('a');
const pubkey2 = hex('b');
const pubkey3 = hex('c');
const eventId = hex('1');
const commit = 'd'.repeat(40);
const commit2 = 'e'.repeat(40);

describe('NIP-7D forums and NIP-22 comments', () => {
  it('builds and parses kind 11 forum threads with bounded required title', () => {
    const template = buildForumThreadTemplate({
      title: '  Good\nMorning  ',
      content: 'Hello forum',
      createdAt: 1000,
    });
    expect(template.kind).toBe(FORUM_THREAD_KIND);
    expect(template.tags).toContainEqual(['title', 'Good Morning']);
    expect(template.created_at).toBe(1000);
    const parsed = parseForumThread({ ...template, pubkey });
    expect(parsed).toMatchObject({ kind: 11, title: 'Good Morning', content: 'Hello forum', pubkey });
    expect(getForumTitle(template.tags)).toBe('Good Morning');
    expect(() => buildForumThreadTemplate({ title: '   ', content: 'x' })).toThrow();
    expect(() => buildForumThreadTemplate({ title: 'x'.repeat(201), content: 'x' })).toThrow();
    expect(() => buildForumThreadTemplate({ title: 'ok', content: '' })).toThrow();
    expect(parseForumThread({ kind: 11, content: 'x', tags: [] })).toBeNull();
    expect(parseForumThread({ kind: 1, content: 'x', tags: [['title', 'x']] })).toBeNull();
  });

  it('builds NIP-22 kind 1111 flat forum replies with uppercase and lowercase tags', () => {
    const root = { kind: 11, eventId, author: pubkey };
    const template = buildCommentTemplate({ content: 'Cool beans', root, createdAt: 2000 });
    expect(template.kind).toBe(COMMENT_KIND);
    expect(template.tags).toContainEqual(['K', '11']);
    expect(template.tags).toContainEqual(['P', pubkey]);
    expect(template.tags).toContainEqual(['k', '11']);
    expect(template.tags).toContainEqual(['p', pubkey]);
    expect(template.tags.find((t) => t[0] === 'E')?.[1]).toBe(eventId);
    expect(template.tags.find((t) => t[0] === 'e')?.[1]).toBe(eventId);
    const parsed = parseComment({ ...template, pubkey: pubkey2, id: eventId });
    expect(parsed?.root).toMatchObject({ kind: 11, eventId, author: pubkey });
    expect(parsed?.parent).toMatchObject({ kind: 11, eventId, author: pubkey });
    expect(getCommentParentIds(template)).toMatchObject({ parentEventId: eventId, rootEventId: eventId, parentKind: 11 });
    expect(() => buildCommentTemplate({ content: '', root })).toThrow();
    expect(() => buildCommentTemplate({ content: 'x', root: { kind: 11, eventId: 'bad', author: pubkey } })).toThrow();
    expect(parseComment({ kind: 1111, content: 'x', tags: [['K', '11']] })).toBeNull();
  });

  it('replies flat to kind 11/git roots and preserves the root for nested comments', () => {
    const forumRoot = { id: eventId, kind: 11, pubkey, tags: [['title', 'T']] };
    const reply = buildReplyToEventTemplate(forumRoot, 'reply');
    expect(reply.kind).toBe(1111);
    expect(parseComment({ ...reply, pubkey: pubkey2, id: hex('2') })?.root.eventId).toBe(eventId);
    expect(parseComment({ ...reply, pubkey: pubkey2, id: hex('2') })?.parent.eventId).toBe(eventId);

    const gitIssue = { id: hex('3'), kind: 1621, pubkey: pubkey2, tags: [] };
    expect(isNip22ReplyTarget(gitIssue.kind)).toBe(true);
    const gitReply = buildReplyToEventTemplate(gitIssue, 'issue reply');
    expect(gitReply.tags).toContainEqual(['K', '1621']);
    expect(gitReply.tags).toContainEqual(['k', '1621']);

    const nested = buildReplyToEventTemplate(
      { id: hex('4'), kind: 1111, pubkey: pubkey3, tags: reply.tags },
      'nested reply',
    );
    const parsed = parseComment({ ...nested, pubkey, id: hex('5') });
    expect(parsed?.root).toMatchObject({ kind: 11, eventId, author: pubkey });
    expect(parsed?.parent).toMatchObject({ kind: 1111, eventId: hex('4'), author: pubkey3 });
    expect(isNip22ReplyTarget(1)).toBe(false);
    expect(buildCommentReactionTemplate({ id: eventId, pubkey }, pubkey2, '+').content).toBe('+');
  });
});

describe('NIP-54 wiki', () => {
  it('normalizes d tags per the NIP-54 examples', () => {
    expect(normalizeWikiDTag('Wiki Article')).toBe('wiki-article');
    expect(normalizeWikiDTag("What's Up?")).toBe('whats-up');
    expect(normalizeWikiDTag('  Hello  World  ')).toBe('hello-world');
    expect(normalizeWikiDTag('Article 1')).toBe('article-1');
    expect(normalizeWikiDTag('ウィキペディア')).toBe('ウィキペディア');
    expect(normalizeWikiDTag('Ñoño')).toBe('ñoño');
    expect(normalizeWikiDTag('Москва')).toBe('москва');
    expect(normalizeWikiDTag('日本語 Article')).toBe('日本語-article');
  });

  it('builds/parses articles with fork and defer markers', () => {
    const originalAddr = wikiAddress(pubkey2, 'Bitcoin');
    const template = buildWikiArticleTemplate({
      d: 'Bitcoin',
      title: 'Bitcoin',
      summary: 'Digital cash',
      content: 'Bitcoin is a [cryptocurrency][].',
      forks: [{ address: originalAddr, eventId, relay: 'wss://relay.example' }],
      defers: [{ address: originalAddr }],
      createdAt: 100,
    });
    expect(template.kind).toBe(WIKI_ARTICLE_KIND);
    expect(template.tags).toContainEqual(['d', 'bitcoin']);
    expect(template.tags).toContainEqual(['title', 'Bitcoin']);
    expect(template.tags).toContainEqual(['summary', 'Digital cash']);
    expect(template.tags).toContainEqual(['a', originalAddr, 'wss://relay.example', 'fork']);
    expect(template.tags).toContainEqual(['e', eventId, 'wss://relay.example', 'fork']);
    expect(template.tags).toContainEqual(['a', originalAddr, '', 'defer']);
    const parsed = parseWikiArticle({ ...template, pubkey, id: eventId });
    expect(parsed).toMatchObject({ d: 'bitcoin', title: 'Bitcoin', summary: 'Digital cash', content: template.content });
    expect(parsed?.forks).toHaveLength(2);
    expect(parsed?.forks.some((f) => f.address === originalAddr)).toBe(true);
    expect(parsed?.defers.some((d) => d.address === originalAddr)).toBe(true);
    expect(() => buildWikiArticleTemplate({ d: '', content: 'x' })).toThrow();
    expect(() => buildWikiArticleTemplate({ d: 'ok', content: 'x'.repeat(70 * 1024) })).toThrow();
    expect(parseWikiArticle({ kind: 30818, tags: [], content: 'x' })).toBeNull();
  });

  it('builds redirects and resolves chains loop-safely with newest redirect', () => {
    const target = { pubkey: pubkey2, d: 'Bitcoin' };
    const template = buildWikiRedirectTemplate({ d: 'BTC', target, createdAt: 50 });
    expect(template.kind).toBe(WIKI_REDIRECT_KIND);
    expect(template.tags).toContainEqual(['d', 'btc']);
    expect(template.tags).toContainEqual(['a', `30818:${pubkey2}:bitcoin`]);
    const redirect = parseWikiRedirect({ ...template, pubkey, id: eventId });
    expect(redirect).toMatchObject({ d: 'btc', target: { pubkey: pubkey2, d: 'bitcoin' } });

    const entries = [
      { pubkey, d: 'a', target: { pubkey, d: 'b' }, createdAt: 1, id: '1' },
      { pubkey, d: 'b', target: { pubkey, d: 'c' }, createdAt: 2, id: '2' },
      { pubkey, d: 'a', target: { pubkey, d: 'z' }, createdAt: 5, id: '5' },
      { pubkey, d: 'z', target: { pubkey, d: 'a' }, createdAt: 6, id: '6' },
    ];
    const resolved = resolveWikiRedirect({ pubkey, d: 'A' }, entries);
    expect(resolved).toMatchObject({ looped: true, target: null });
    const chain = resolveWikiRedirect({ pubkey, d: 'b' }, entries.slice(0, 2));
    expect(chain.target).toEqual({ pubkey, d: 'c' });
    expect(chain.path).toEqual([{ pubkey, d: 'b' }, { pubkey, d: 'c' }]);
    const newest = resolveWikiRedirect({ pubkey, d: 'a' }, entries.slice(0, 3));
    expect(newest.target).toEqual({ pubkey, d: 'z' });
    expect(entries).toHaveLength(4);
  });

  it('builds merge requests and resolves destination-author +/- reactions', () => {
    const destination = { pubkey: pubkey2, d: 'Bitcoin' };
    const addr = wikiAddress(destination.pubkey, destination.d);
    const template = buildWikiMergeRequestTemplate({
      destination,
      sourceEventId: hex('9'),
      baseEventId: eventId,
      content: 'Added block size info',
      createdAt: 10,
    });
    expect(template.kind).toBe(WIKI_MERGE_REQUEST_KIND);
    expect(template.tags).toContainEqual(['a', addr]);
    expect(template.tags).toContainEqual(['p', pubkey2]);
    expect(template.tags).toContainEqual(['e', hex('9'), '', 'source']);
    const parsed = parseWikiMergeRequest({ ...template, pubkey, id: eventId });
    expect(parsed).toMatchObject({ sourceEventId: hex('9'), baseEventId: eventId, destinationPubkey: pubkey2 });
    expect(parseWikiMergeRequest({ ...template, tags: template.tags.map((t) => t[0] === 'p' ? ['p', pubkey3] : t), pubkey, id: eventId })).toBeNull();

    const reaction = (author: string, content: string, createdAt: number, id: string) => ({
      id, kind: 7, pubkey: author, content, created_at: createdAt, tags: [['e', eventId]],
    });
    expect(resolveMergeRequestStatus(pubkey2, eventId, [
      reaction(pubkey, '+', 1, 'r1'),
    ])).toBe('pending');
    expect(resolveMergeRequestStatus(pubkey2, eventId, [
      reaction(pubkey2, '+', 1, 'r2'),
      reaction(pubkey, '-', 5, 'r3'),
    ])).toBe('accepted');
    expect(resolveMergeRequestStatus(pubkey2, eventId, [
      reaction(pubkey2, '+', 1, 'r4'),
      reaction(pubkey2, '-', 2, 'r5'),
    ])).toBe('rejected');
    const reactionTemplate = buildMergeRequestReactionTemplate({
      mergeRequestId: eventId,
      mergeRequestAuthor: pubkey,
      destinationAddress: addr,
      accept: true,
      createdAt: 77,
    });
    expect(reactionTemplate).toMatchObject({ kind: 7, content: '+', created_at: 77 });
    expect(reactionTemplate.tags).toContainEqual(['e', eventId]);
    expect(reactionTemplate.tags).toContainEqual(['k', '818']);
  });
});

describe('Djot subset parser', () => {
  it('parses headings, paragraphs, emphasis, code, lists, blockquotes and links safely', () => {
    const npub = nip19.npubEncode(pubkey);
    const doc = parseDjot([
      '# Heading',
      '',
      'Bitcoin is a [cryptocurrency][] and *strong* _emphasis_ `code`.',
      'See [Satoshi][] and [proof of work][].',
      '',
      '- one',
      '- two',
      '',
      '1. first',
      '2. second',
      '',
      '> quoted',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '[Satoshi]: nostr:' + npub,
    ].join('\n'));
    expect(doc.blocks.map((b) => b.type)).toEqual([
      'heading', 'paragraph', 'list', 'list', 'blockquote', 'code',
    ]);
    const heading = doc.blocks[0];
    expect(heading.type === 'heading' && heading.level).toBe(1);
    const para = doc.blocks[1];
    expect(para.type).toBe('paragraph');
    if (para.type === 'paragraph') {
      const types = para.children.map((c) => c.type);
      expect(types).toContain('wikilink');
      expect(types).toContain('strong');
      expect(types).toContain('emphasis');
      expect(types).toContain('code');
      expect(para.children.some((c) => c.type === 'wikilink' && c.dTag === 'cryptocurrency')).toBe(true);
      expect(para.children.some((c) => c.type === 'wikilink' && c.dTag === 'proof-of-work')).toBe(true);
      expect(para.children.some((c) => c.type === 'link' && c.href === `/profile/${pubkey}`)).toBe(true);
    }
    const codeBlock = doc.blocks[5];
    expect(codeBlock.type === 'code' && codeBlock.language).toBe('js');
    expect(doc.references.satoshi).toContain('nostr:');
  });

  it('rejects unsafe link protocols and bounds oversized input', () => {
    expect(resolveDjotHref('javascript:alert(1)')).toBeNull();
    expect(resolveDjotHref('data:text/html,<script>')).toBeNull();
    expect(resolveDjotHref('https://example.com')).toEqual({ href: 'https://example.com', kind: 'external' });
    const doc = parseDjot('[click](javascript:alert(1)) <script>alert(1)</script>');
    const paragraph = doc.blocks[0];
    expect(paragraph.type).toBe('paragraph');
    if (paragraph.type === 'paragraph') {
      expect(paragraph.children.every((c) => c.type === 'text')).toBe(true);
    }
    const huge = parseDjot('a'.repeat(100_000));
    expect(huge.blocks.length).toBeGreaterThan(0);
  });
});

describe('NIP-34 git events', () => {
  const addr = repoAddress(pubkey, 'my-repo');

  it('validates slugs, commits and URLs', () => {
    expect(isValidRepoDTag('my-repo')).toBe(true);
    expect(isValidRepoDTag('My Repo')).toBe(false);
    expect(isValidRepoDTag('../x')).toBe(false);
    expect(isValidCommit(commit)).toBe(true);
    expect(isValidCommit('abc')).toBe(false);
    expect(repoAddress(pubkey, 'my-repo')).toBe(`30617:${pubkey}:my-repo`);
  });

  it('builds/parses repository announcements and state', () => {
    const template = buildRepoAnnouncementTemplate({
      d: 'my-repo',
      name: 'My Repo',
      description: 'BCH tooling',
      web: ['https://git.example/my-repo'],
      clone: ['https://git.example/my-repo.git'],
      relays: ['wss://relay.example'],
      euc: commit,
      maintainers: [pubkey2],
      forkOf: { reference: `30617:${pubkey2}:upstream|https://git.example/upstream`, relay: 'wss://relay.example', author: pubkey2 },
      topics: ['BCH', 'nostr'],
      createdAt: 10,
    });
    expect(template.kind).toBe(REPO_ANNOUNCEMENT_KIND);
    expect(template.tags).toContainEqual(['d', 'my-repo']);
    expect(template.tags).toContainEqual(['r', commit, 'euc']);
    expect(template.tags).toContainEqual(['maintainers', pubkey2]);
    const parsed = parseRepoAnnouncement({ ...template, pubkey, id: eventId });
    expect(parsed).toMatchObject({
      d: 'my-repo', name: 'My Repo', address: addr, euc: commit, maintainers: [pubkey2],
      topics: ['bch', 'nostr'],
    });
    expect(parsed?.forkOf?.reference).toContain('|https://git.example/upstream');
    expect(() => buildRepoAnnouncementTemplate({ d: 'Bad Slug' })).toThrow();
    expect(() => buildRepoAnnouncementTemplate({ d: 'ok', clone: ['ftp://bad'] })).toThrow();
    expect(() => buildRepoAnnouncementTemplate({ d: 'ok', euc: 'xyz' })).toThrow();

    const state = buildRepoStateTemplate({
      d: 'my-repo',
      head: 'main',
      refs: [
        { type: 'heads', name: 'main', commit },
        { type: 'tags', name: 'v1', commit: commit2 },
      ],
      createdAt: 11,
    });
    expect(state.kind).toBe(REPO_STATE_KIND);
    expect(state.tags).toContainEqual(['HEAD', 'ref: refs/heads/main']);
    const parsedState = parseRepoState({ ...state, pubkey });
    expect(parsedState?.head).toBe('main');
    expect(parsedState?.refs).toEqual([
      { type: 'heads', name: 'main', commit },
      { type: 'tags', name: 'v1', commit: commit2 },
    ]);
    expect(() => buildRepoStateTemplate({ d: 'ok', refs: [{ type: 'heads', name: 'bad name', commit }] })).toThrow();
  });

  it('builds/parses patches with 60 KiB bound, PRs, PR updates, issues', () => {
    const patch = buildPatchTemplate({
      repo: addr,
      repoEuc: commit2,
      recipients: [pubkey3],
      root: true,
      rootRevision: true,
      commit,
      parentCommit: commit2,
      pgpSig: '',
      committer: { name: 'Alice', email: 'alice@example.com', timestamp: 123, timezoneOffset: 0 },
      replyTo: eventId,
      content: 'From abc Mon Sep 17 00:00:00 2001\nSubject: [PATCH] Fix',
      createdAt: 20,
    });
    expect(patch.kind).toBe(PATCH_KIND);
    expect(patch.tags).toContainEqual(['a', addr]);
    expect(patch.tags).toContainEqual(['p', pubkey]);
    expect(patch.tags).toContainEqual(['p', pubkey3]);
    expect(patch.tags).toContainEqual(['t', 'root']);
    expect(patch.tags).toContainEqual(['t', 'root-revision']);
    expect(patch.tags).toContainEqual(['commit', commit]);
    expect(patch.tags).toContainEqual(['e', eventId, '', 'reply']);
    const parsedPatch = parsePatch({ ...patch, pubkey, id: eventId });
    expect(parsedPatch).toMatchObject({
      repoAddress: addr, repoEuc: commit2, commit, parentCommit: commit2, root: true, rootRevision: true, replyTo: eventId,
    });
    expect(parsedPatch?.committer).toMatchObject({ name: 'Alice', timestamp: 123 });
    expect(() => buildPatchTemplate({ repo: addr, content: 'x'.repeat(PATCH_MAX_BYTES + 1) })).toThrow(/60 KiB/);
    expect(parsePatch({ ...patch, content: 'x'.repeat(PATCH_MAX_BYTES + 1), pubkey })).toBeNull();

    const pr = buildPullRequestTemplate({
      repo: addr,
      repoEuc: commit2,
      recipients: [pubkey3],
      subject: 'Add feature',
      labels: ['feature'],
      commit,
      clone: ['https://git.example/fork.git'],
      branchName: 'feature/x',
      rootPatchEventId: eventId,
      mergeBase: commit2,
      content: 'Details',
      createdAt: 21,
    });
    expect(pr.kind).toBe(PR_KIND);
    expect(pr.tags).toContainEqual(['subject', 'Add feature']);
    expect(pr.tags).toContainEqual(['c', commit]);
    const parsedPr = parsePullRequest({ ...pr, pubkey });
    expect(parsedPr).toMatchObject({ subject: 'Add feature', commit, branchName: 'feature/x', rootPatchEventId: eventId });
    expect(() => buildPullRequestTemplate({ repo: addr, subject: 'x', commit, clone: [] })).toThrow();
    expect(() => buildPullRequestTemplate({ repo: addr, subject: 'x', commit: 'bad', clone: ['https://x.test/a'] })).toThrow();

    const update = buildPrUpdateTemplate({
      repo: addr,
      prEventId: eventId,
      prAuthor: pubkey2,
      commit,
      clone: ['https://git.example/fork.git'],
      mergeBase: commit2,
      createdAt: 22,
    });
    expect(update.kind).toBe(PR_UPDATE_KIND);
    expect(update.tags).toContainEqual(['E', eventId]);
    expect(update.tags).toContainEqual(['P', pubkey2]);
    expect(parsePrUpdate({ ...update, pubkey })).toMatchObject({ prEventId: eventId, prAuthor: pubkey2, commit });

    const issue = buildIssueTemplate({
      repo: addr,
      subject: 'Bug',
      labels: ['bug'],
      content: 'It broke',
      createdAt: 23,
    });
    expect(issue.kind).toBe(ISSUE_KIND);
    expect(issue.tags).toContainEqual(['subject', 'Bug']);
    expect(parseIssue({ ...issue, pubkey })).toMatchObject({ subject: 'Bug', labels: ['bug'], content: 'It broke' });
  });

  it('builds/parses statuses and resolves with author/maintainer and patch revision rules', () => {
    const status = buildStatusTemplate({
      kind: STATUS_APPLIED_KIND,
      rootEventId: eventId,
      revisionEventId: hex('2'),
      repo: addr,
      rootAuthor: pubkey2,
      revisionAuthor: pubkey3,
      content: 'Merged',
      appliedEventIds: [hex('3')],
      mergeCommit: commit,
      appliedCommits: [commit2],
      repoEuc: commit,
      relay: 'wss://relay.example',
      createdAt: 30,
    });
    expect(status.kind).toBe(STATUS_APPLIED_KIND);
    expect(status.tags).toContainEqual(['e', eventId, '', 'root']);
    expect(status.tags).toContainEqual(['e', hex('2'), '', 'reply']);
    expect(status.tags).toContainEqual(['q', hex('3')]);
    expect(status.tags).toContainEqual(['merge-commit', commit]);
    expect(status.tags).toContainEqual(['applied-as-commits', commit2]);
    expect(status.tags).toContainEqual(['p', pubkey2]);
    expect(status.tags).toContainEqual(['p', pubkey3]);
    const parsedStatus = parseStatus({ ...status, pubkey: pubkey, id: hex('4') });
    expect(parsedStatus).toMatchObject({
      kind: STATUS_APPLIED_KIND, status: 'applied', rootEventId: eventId, revisionEventId: hex('2'),
      qEventIds: [hex('3')], mergeCommit: commit, appliedCommits: [commit2],
    });

    const root = { id: eventId, kind: 1621, pubkey: pubkey2 };
    const repoInfo = { pubkey, maintainers: [pubkey3] };
    expect(resolveStatus({ root, repo: repoInfo, events: [] })).toMatchObject({ kind: STATUS_OPEN_KIND, source: 'default' });

    const buildRaw = (kind: 1630 | 1631 | 1632 | 1633, author: string, createdAt: number, revision?: string) => ({
      ...buildStatusTemplate({
        kind, rootEventId: eventId, rootAuthor: pubkey2, repo: addr, revisionEventId: revision, createdAt,
      }),
      pubkey: author,
      id: hex(String(createdAt % 10)),
    });

    const stranger = buildRaw(STATUS_CLOSED_KIND, hex('f'), 100);
    expect(resolveStatus({ root, repo: repoInfo, events: [stranger] }).kind).toBe(STATUS_OPEN_KIND);

    const authorClosed = buildRaw(STATUS_CLOSED_KIND, pubkey2, 50);
    const maintainerReopened = buildRaw(STATUS_OPEN_KIND, pubkey3, 60);
    expect(resolveStatus({ root, repo: repoInfo, events: [authorClosed, maintainerReopened] }).kind).toBe(STATUS_OPEN_KIND);
    expect(resolveStatus({ root, repo: repoInfo, events: [authorClosed, buildRaw(STATUS_CLOSED_KIND, hex('f'), 1000)] }).kind).toBe(STATUS_CLOSED_KIND);

    const applied = buildRaw(STATUS_APPLIED_KIND, pubkey2, 70, hex('2'));
    expect(resolveStatus({ root, repo: repoInfo, events: [applied], revision: { id: hex('2') } }).kind).toBe(STATUS_APPLIED_KIND);
    expect(resolveStatus({ root, repo: repoInfo, events: [applied], revision: { id: hex('5') } })).toMatchObject({
      kind: STATUS_CLOSED_KIND, source: 'revision',
    });
    expect(statusLabel(STATUS_APPLIED_KIND, ISSUE_KIND)).toBe('Resolved');
    expect(statusLabel(STATUS_APPLIED_KIND, PR_KIND)).toBe('Merged');
  });

  it('builds/parses grasp lists and nostr:// clone URLs', () => {
    const grasp = buildGraspListTemplate({ relays: ['wss://grasp.example', 'wss://grasp.example'], createdAt: 5 });
    expect(grasp.tags).toEqual([['g', 'wss://grasp.example']]);
    expect(parseGraspList({ ...grasp, tags: [...grasp.tags, ['g', 'not-a-url']] })).toEqual(['wss://grasp.example']);
    expect(() => buildGraspListTemplate({ relays: ['ftp://bad'] })).toThrow();

    const npub = nip19.npubEncode(pubkey);
    const url = buildNostrCloneUrl({ authority: 'danconwaydev.com', relayHint: 'ws://localhost:7334', identifier: 'my 🚀 repo' });
    expect(url).toBe('nostr://danconwaydev.com/ws%3A%2F%2Flocalhost%3A7334/my%20%F0%9F%9A%80%20repo');
    expect(parseNostrCloneUrl(url)).toEqual({
      type: 'parts', authority: 'danconwaydev.com', relayHint: 'ws://localhost:7334', identifier: 'my 🚀 repo',
    });
    const npubUrl = buildNostrCloneUrl({ authority: npub, relayHint: 'relay.ngit.dev', identifier: 'ngit' });
    expect(npubUrl).toBe(`nostr://${npub}/relay.ngit.dev/ngit`);
    expect(parseNostrCloneUrl(`nostr://${npub}/ngit`)).toMatchObject({ authority: npub, identifier: 'ngit' });
    expect(isValidCloneUrl(url)).toBe(true);
    expect(() => buildNostrCloneUrl({ authority: 'bad authority', identifier: 'x' })).toThrow();

    const naddrUrl = buildNostrNaddrCloneUrl({ pubkey, d: 'my-repo', relays: ['wss://relay.example'] });
    const parsed = parseNostrCloneUrl(naddrUrl);
    expect(parsed?.type).toBe('naddr');
    if (parsed?.type === 'naddr') {
      const decoded = nip19.decode(parsed.naddr);
      expect(decoded.type === 'naddr' && decoded.data.kind).toBe(30617);
      expect(decoded.type === 'naddr' && decoded.data.identifier).toBe('my-repo');
    }
  });
});

describe('NIP-CD slash commands', () => {
  const destPubkey = pubkey2;
  const npubDest = nip19.npubEncode(destPubkey);
  const noteEventId = eventId;
  const noteBech = nip19.noteEncode(noteEventId);
  const naddrBech = nip19.naddrEncode({ kind: 30818, pubkey: destPubkey, identifier: 'bitcoin' });

  function makeDef(overrides: Partial<SlashCommandDef> = {}): SlashCommandDef {
    const template = buildSlashCommandTemplate({
      d: 'ban-1',
      command: 'ban',
      title: 'Ban a user',
      description: 'Removes a user.',
      args: [
        { name: 'target', type: 'pubkey', required: true, label: 'Who to ban' },
        { name: 'reason', type: 'text', required: false, label: 'Why' },
      ],
      scopes: ['kind:9', 'kind:11', 'tag:h:62af9b0', 'relay:wss://relay.example', `author:${pubkey}`],
      createdAt: 1,
    });
    return {
      ...parseSlashCommand({ ...template, pubkey, id: eventId })!,
      ...overrides,
    };
  }

  it('validates definitions, argument ordering, scopes and installed lists', () => {
    const template = buildSlashCommandTemplate({
      d: '8f2c1a',
      command: 'ban',
      title: 'Ban a user',
      description: 'Removes a user.',
      args: [
        { name: 'target', type: 'pubkey', required: true, label: 'Who' },
        { name: 'mode', type: 'enum', required: true, label: 'Mode', choices: ['soft', 'hard'] },
        { name: 'reason', type: 'text', required: false, label: 'Why' },
      ],
      scopes: ['kind:9', 'kind:11', 'tag:h:62af9b0', 'relay:wss://relay.example', `author:${pubkey}`],
      createdAt: 1,
    });
    expect(template.kind).toBe(SLASH_COMMAND_KIND);
    expect(template.tags[0]).toEqual(['d', '8f2c1a']);
    expect(template.tags).toContainEqual(['arg', 'target', 'pubkey', 'required', 'Who']);
    expect(template.tags).toContainEqual(['arg', 'mode', 'enum', 'required', 'Mode', 'soft', 'hard']);
    expect(template.tags).toContainEqual(['s', `author:${pubkey}`]);
    const parsed = parseSlashCommand({ ...template, pubkey, id: eventId });
    expect(parsed).toMatchObject({ command: 'ban', d: '8f2c1a', pubkey, address: `31992:${pubkey}:8f2c1a` });
    expect(parsed?.args).toHaveLength(3);

    expect(() => buildSlashCommandTemplate({
      d: 'x', command: '/ban', title: 't', description: 'd',
    })).toThrow();
    expect(() => buildSlashCommandTemplate({ d: 'x', command: 'ban', title: '', description: 'd' })).toThrow();
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd',
      args: [
        { name: 'a', type: 'word', required: false, label: 'A' },
        { name: 'b', type: 'word', required: true, label: 'B' },
      ],
    })).toThrow(/Optional arguments/);
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd',
      args: [
        { name: 'a', type: 'word', required: false, label: 'A' },
        { name: 'b', type: 'word', required: false, label: 'B' },
      ],
    })).toThrow(/At most one optional/);
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd',
      args: [
        { name: 'a', type: 'text', required: true, label: 'A' },
        { name: 'b', type: 'word', required: true, label: 'B' },
      ],
    })).toThrow(/Text argument must be last/);
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd',
      args: [{ name: 'a', type: 'enum', required: true, label: 'A' }],
    })).toThrow(/choice/);
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd',
      args: [{ name: 'a', type: 'word', required: true, label: 'A', choices: ['x'] }],
    })).toThrow(/enum/);
    expect(() => buildSlashCommandTemplate({
      d: 'x', command: 'ban', title: 't', description: 'd', scopes: ['kind:abc'],
    })).toThrow(/Invalid scope/);

    const badOrderEvent = {
      kind: 31992,
      pubkey,
      tags: [
        ['d', 'x'], ['command', 'ban'], ['title', 'T'], ['description', 'D'],
        ['arg', 'a', 'word', 'optional', 'A'], ['arg', 'b', 'word', 'required', 'B'],
      ],
    };
    expect(parseSlashCommand(badOrderEvent)).toBeNull();

    const installedTemplate = buildInstalledCommandsTemplate([
      { pubkey, d: '8f2c1a', address: `31992:${pubkey}:8f2c1a`, relay: 'wss://relay.example' },
      { pubkey, d: '8f2c1a', address: `31992:${pubkey}:8f2c1a` },
    ]);
    expect(installedTemplate.kind).toBe(INSTALLED_COMMANDS_KIND);
    expect(installedTemplate.tags).toEqual([['a', `31992:${pubkey}:8f2c1a`, 'wss://relay.example']]);
    expect(parseInstalledCommands(installedTemplate)).toEqual([
      { pubkey, d: '8f2c1a', address: `31992:${pubkey}:8f2c1a`, relay: 'wss://relay.example' },
    ]);
    expect(parseInstalledCommands({ kind: 10992, tags: [['a', 'bad'], ['a', `31992:${pubkey}:good`]] })).toEqual([
      { pubkey, d: 'good', address: `31992:${pubkey}:good` },
    ]);
    expect(parseSlashScope('tag:h')?.type).toBe('tag');
    expect(parseSlashScope('tag:h:')).toBeNull();
  });

  it('matches scopes like a filter', () => {
    const scopes = ['kind:9', 'kind:11', 'tag:h:abc', 'tag:h:def', 'tag:t', 'author:' + pubkey];
    expect(matchesSlashScopes(scopes, { kind: 9, pubkey, tags: [['h', 'abc'], ['t', 'x']] })).toBe(true);
    expect(matchesSlashScopes(scopes, { kind: 11, pubkey, tags: [['h', 'def'], ['t', 'x']] })).toBe(true);
    expect(matchesSlashScopes(scopes, { kind: 10, pubkey, tags: [['h', 'abc'], ['t', 'x']] })).toBe(false);
    expect(matchesSlashScopes(scopes, { kind: 9, pubkey: pubkey2, tags: [['h', 'abc'], ['t', 'x']] })).toBe(false);
    expect(matchesSlashScopes(scopes, { kind: 9, pubkey, tags: [['h', 'abc']] })).toBe(false);
    expect(matchesSlashScopes(scopes, { kind: 9, pubkey, tags: [['h', 'abc'], ['t', '']] })).toBe(false);
    expect(matchesSlashScopes(['relay:wss://relay.example/'], { kind: 1 }, { relay: 'wss://relay.example' })).toBe(true);
    expect(matchesSlashScopes(['relay:wss://relay.example'], { kind: 1 }, { relay: 'wss://other.example' })).toBe(false);
    expect(matchesSlashScopes([], { kind: 1 })).toBe(true);
  });

  it('parses typed arguments in bare and nostr: forms', () => {
    expect(parseSlashArgumentValue('pubkey', destPubkey)).toEqual({ ok: true, value: destPubkey });
    expect(parseSlashArgumentValue('pubkey', `nostr:${npubDest}`)).toEqual({ ok: true, value: destPubkey });
    expect(parseSlashArgumentValue('pubkey', npubDest)).toEqual({ ok: true, value: destPubkey });
    const nprofile = nip19.nprofileEncode({ pubkey: destPubkey, relays: [] });
    expect(parseSlashArgumentValue('pubkey', `nostr:${nprofile}`)).toEqual({ ok: true, value: destPubkey });
    expect(parseSlashArgumentValue('event', noteEventId)).toEqual({ ok: true, value: noteEventId });
    expect(parseSlashArgumentValue('event', `nostr:${noteBech}`)).toEqual({ ok: true, value: noteEventId });
    expect(parseSlashArgumentValue('event', noteBech)).toEqual({ ok: true, value: noteEventId });
    const nevent = nip19.neventEncode({ id: noteEventId });
    expect(parseSlashArgumentValue('event', `nostr:${nevent}`)).toEqual({ ok: true, value: noteEventId });
    expect(parseSlashArgumentValue('address', `nostr:${naddrBech}`)).toEqual({ ok: true, value: `30818:${destPubkey}:bitcoin` });
    expect(parseSlashArgumentValue('address', naddrBech)).toEqual({ ok: true, value: `30818:${destPubkey}:bitcoin` });
    expect(parseSlashArgumentValue('relay', 'wss://relay.example')).toEqual({ ok: true, value: 'wss://relay.example' });
    expect(parseSlashArgumentValue('relay', 'https://relay.example').ok).toBe(false);
    expect(parseSlashArgumentValue('number', '42')).toEqual({ ok: true, value: 42 });
    expect(parseSlashArgumentValue('number', '-1').ok).toBe(false);
    expect(parseSlashArgumentValue('number', '12a').ok).toBe(false);
    for (const truthy of ['true', 'yes', '1', 't', 'y', 'TRUE']) {
      expect(parseSlashArgumentValue('bool', truthy)).toEqual({ ok: true, value: true });
    }
    for (const falsy of ['false', 'no', '0', 'f', 'n']) {
      expect(parseSlashArgumentValue('bool', falsy)).toEqual({ ok: true, value: false });
    }
    expect(parseSlashArgumentValue('bool', 'maybe').ok).toBe(false);
    expect(parseSlashArgumentValue('enum', 'hard', ['soft', 'hard'])).toEqual({ ok: true, value: 'hard' });
    expect(parseSlashArgumentValue('enum', 'other', ['soft', 'hard']).ok).toBe(false);
    expect(parseSlashArgumentValue('word', 'hello')).toEqual({ ok: true, value: 'hello' });
    expect(parseSlashArgumentValue('text', ' hello\nworld ')).toEqual({ ok: true, value: ' hello\nworld ' });
    expect(parseSlashArgumentValue('pubkey', 'not-a-key').ok).toBe(false);
  });

  it('parses invocations only at index 0 with qualifiers, typed args and text remainder', () => {
    const def = makeDef();
    expect(parseSlashInvocationHead('/ban@nostr:' + npubDest + ' rest')).toMatchObject({
      command: 'ban', qualifierPubkey: destPubkey, rest: 'rest',
    });
    expect(parseSlashInvocationHead('/ban@' + npubDest)).toMatchObject({ qualifierPubkey: destPubkey, rest: '' });
    expect(parseSlashInvocationHead(' /ban')).toBeNull();
    expect(parseSlashInvocationHead('hello /ban')).toBeNull();

    const npubDef = nip19.npubEncode(pubkey);
    const content = `/ban@nostr:${npubDef} nostr:${npubDest} line one  with  spaces\nline two`;
    const results = parseSlashInvocations(content, [def], {
      context: { kind: 9, pubkey, tags: [['h', '62af9b0']] },
    });
    expect(results).toHaveLength(1);
    expect(results[0].qualifierPubkey).toBe(pubkey);
    expect(results[0].args).toEqual({
      target: destPubkey,
      reason: 'line one  with  spaces\nline two',
    });

    // Bare qualifier and bare pubkey argument
    const bare = parseSlashInvocations(`/ban@${npubDef} ${npubDest}`, [def], {
      context: { kind: 11, pubkey, tags: [['h', '62af9b0']] },
    });
    expect(bare).toHaveLength(1);
    expect(bare[0].args.target).toBe(destPubkey);

    // Context scope mismatch
    expect(parseSlashInvocations('/ban ' + npubDest, [def], {
      context: { kind: 7, pubkey, tags: [['h', '62af9b0']] },
    })).toEqual([]);

    // Only index 0 counts; failed parse stays ordinary text
    expect(parseSlashInvocations(' /ban ' + npubDest, [def], { context: { kind: 9, pubkey } })).toEqual([]);
    expect(parseSlashInvocations('please /ban ' + npubDest, [def], { context: { kind: 9, pubkey } })).toEqual([]);
    expect(parseSlashInvocations('/ban', [def], { context: { kind: 9, pubkey } })).toEqual([]);
    expect(parseSlashInvocations('/ban not-a-key', [def], { context: { kind: 9, pubkey } })).toEqual([]);

    // Trailing whitespace and optional text omitted
    const noText = parseSlashInvocations('/ban ' + npubDest + '   ', [def], {
      context: { kind: 9, pubkey, tags: [['h', '62af9b0']] },
    });
    expect(noText).toHaveLength(1);
    expect(noText[0].args.reason).toBeUndefined();

    // Extra words without a text argument fail
    const wordDef = makeDef({
      args: [{ name: 'target', type: 'word', required: true, label: 'Word' }],
      scopes: ['kind:1'],
    });
    expect(parseSlashInvocations('/ban hello extra', [wordDef], { context: { kind: 1 } })).toEqual([]);

    // Installed filter
    const installed = [{ pubkey: pubkey3, d: 'other', address: `31992:${pubkey3}:other` }];
    expect(parseSlashInvocations(`/ban ${npubDest}`, [def], {
      context: { kind: 9, pubkey }, installed,
    })).toEqual([]);
    expect(parseSlashInvocations(`/ban ${npubDest}`, [def], {
      context: { kind: 9, pubkey, tags: [['h', '62af9b0']] },
      installed: [{ pubkey, d: def.d, address: def.address }],
    })).toHaveLength(1);
    // Wrong qualifier target
    expect(parseSlashInvocations(`/ban@nostr:${nip19.npubEncode(pubkey3)} ${npubDest}`, [def], {
      context: { kind: 9, pubkey, tags: [['h', '62af9b0']] },
    })).toEqual([]);
  });
});
