import React, { useMemo, useState } from 'react';
import {
  Terminal, Plus, Trash2, Send, Loader2, Download, Check, Search, Play,
} from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrPublish } from '../hooks/useNostrPublish';
import {
  useSlashCommands,
  setInstalledCommandsCache,
  refreshSlashCommands,
} from '../hooks/useSlashCommands';
import SlashInvocation from '../components/SlashInvocation';
import {
  SLASH_ARG_TYPES,
  SLASH_MAX_DESCRIPTION,
  SLASH_MAX_TITLE,
  buildSlashCommandTemplate,
  buildInstalledCommandsTemplate,
  parseSlashInvocations,
  type InstalledCommandRef,
  type ParsedSlashInvocation,
  type SlashArgType,
  type SlashCommandDef,
} from '../lib/nipCD';

interface ArgFormRow {
  id: number;
  name: string;
  type: SlashArgType;
  required: boolean;
  label: string;
  choices: string;
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey);
    return npub.length > 18 ? `${npub.slice(0, 10)}…${npub.slice(-6)}` : npub;
  } catch {
    return pubkey.slice(0, 10) + '…';
  }
}

function CommandCard({
  command,
  installed,
  installing,
  onToggle,
}: {
  command: SlashCommandDef;
  installed: boolean;
  installing: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-start gap-2 flex-wrap">
        <span className="font-mono font-bold text-primary">/{command.command}</span>
        <h2 className="font-semibold text-sm break-words">{command.title}</h2>
        <button
          type="button"
          disabled={installing}
          onClick={onToggle}
          className={`ml-auto inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors disabled:opacity-50 ${
            installed
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
              : 'bg-primary text-primary-foreground hover:bg-primary/90'
          }`}
        >
          {installing ? <Loader2 className="w-3 h-3 animate-spin" /> : installed ? <Check className="w-3 h-3" /> : <Download className="w-3 h-3" />}
          {installed ? 'Installed' : 'Install'}
        </button>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground whitespace-pre-wrap break-words">{command.description}</p>
      {command.args.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {command.args.map((arg, i) => (
            <span key={`${arg.name}-${i}`} className="inline-flex items-center gap-1 text-[10px] rounded-lg bg-muted/60 px-2 py-0.5">
              <span className="font-mono font-semibold">{arg.name}</span>
              <span className="text-muted-foreground">{arg.type}</span>
              <span className="text-muted-foreground">· {arg.required ? 'required' : 'optional'}</span>
              {arg.choices && arg.choices.length > 0 && (
                <span className="text-muted-foreground">· {arg.choices.join('|')}</span>
              )}
            </span>
          ))}
        </div>
      )}
      {command.scopes.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {command.scopes.map((scope) => (
            <span key={scope} className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-primary/5 text-primary/80 border border-primary/20">{scope}</span>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2 text-[10px] text-muted-foreground flex-wrap">
        <span className="font-mono">{shortNpub(command.pubkey)}</span>
        <span>·</span>
        <code className="font-mono break-all">{command.address}</code>
      </div>
    </div>
  );
}

export default function CommandsPage() {
  const { user, setShowLoginDialog } = useAppContext();
  const { publish } = useNostrPublish();
  const { definitions, installed, installedSet, loading } = useSlashCommands(user?.pubkey);

  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [installingAddress, setInstallingAddress] = useState<string | null>(null);

  // Publish form state
  const [showPublish, setShowPublish] = useState(false);
  const [d, setD] = useState('');
  const [command, setCommand] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [scopesText, setScopesText] = useState('');
  const [args, setArgs] = useState<ArgFormRow[]>([
    { id: 1, name: '', type: 'word', required: true, label: '', choices: '' },
  ]);
  const [nextArgId, setNextArgId] = useState(2);
  const [publishing, setPublishing] = useState(false);
  const [publishSuccess, setPublishSuccess] = useState<string | null>(null);

  // Tester state
  const [testerContent, setTesterContent] = useState('');
  const [testerKind, setTesterKind] = useState('1');
  const [testerAuthor, setTesterAuthor] = useState('');
  const [testerRelay, setTesterRelay] = useState('');
  const [testerTags, setTesterTags] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return definitions;
    return definitions.filter((def) =>
      def.command.toLowerCase().includes(q)
      || def.title.toLowerCase().includes(q)
      || def.description.toLowerCase().includes(q)
      || def.pubkey.includes(q));
  }, [definitions, search]);

  const parsedTester = useMemo<ParsedSlashInvocation[]>(() => {
    if (!testerContent) return [];
    const tags: string[][] = [];
    for (const line of testerTags.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const name = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (name && value) tags.push([name, value]);
    }
    const kindNum = /^\d+$/.test(testerKind.trim()) ? Number(testerKind.trim()) : undefined;
    const author = /^[0-9a-f]{64}$/i.test(testerAuthor.trim()) ? testerAuthor.trim().toLowerCase() : undefined;
    return parseSlashInvocations(testerContent, definitions, {
      context: { kind: kindNum, pubkey: author, tags },
      relay: testerRelay.trim() || undefined,
    });
  }, [testerContent, definitions, testerKind, testerAuthor, testerRelay, testerTags]);

  const toggleInstall = async (def: SlashCommandDef) => {
    if (!user) { setShowLoginDialog(true); return; }
    if (installingAddress) return;
    setError(null);
    const has = installedSet.has(def.address);
    const next: InstalledCommandRef[] = has
      ? installed.filter((entry) => entry.address !== def.address)
      : [...installed, { pubkey: def.pubkey, d: def.d, address: def.address }];
    setInstallingAddress(def.address);
    try {
      const template = buildInstalledCommandsTemplate(next);
      await publish(template);
      setInstalledCommandsCache(user.pubkey, next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update installed commands');
    } finally {
      setInstallingAddress(null);
    }
  };

  const addArgRow = () => {
    setArgs((prev) => [...prev, {
      id: nextArgId,
      name: '',
      type: 'word',
      required: true,
      label: '',
      choices: '',
    }]);
    setNextArgId((n) => n + 1);
  };

  const removeArgRow = (id: number) => {
    setArgs((prev) => prev.filter((row) => row.id !== id));
  };

  const updateArgRow = (id: number, patch: Partial<ArgFormRow>) => {
    setArgs((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) { setShowLoginDialog(true); return; }
    setError(null);
    setPublishSuccess(null);
    setPublishing(true);
    try {
      const template = buildSlashCommandTemplate({
        d: d.trim(),
        command: command.trim(),
        title,
        description,
        scopes: scopesText.split(/\n+/).map((s) => s.trim()).filter(Boolean),
        args: args.map((row) => ({
          name: row.name.trim(),
          type: row.type,
          required: row.required,
          label: row.label.trim() || row.name.trim(),
          ...(row.type === 'enum'
            ? { choices: row.choices.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean) }
            : {}),
        })),
      });
      await publish(template);
      setPublishSuccess(`Published /${command.trim()}`);
      setD('');
      setCommand('');
      setTitle('');
      setDescription('');
      setScopesText('');
      setArgs([{ id: nextArgId, name: '', type: 'word', required: true, label: '', choices: '' }]);
      setNextArgId((n) => n + 1);
      setShowPublish(false);
      void refreshSlashCommands(user.pubkey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish command');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto">
      <div className="sticky top-0 z-10 bg-background/90 backdrop-blur-md border-b border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <Terminal className="w-5 h-5 text-primary" />
          <h1 className="text-base font-bold">Slash Commands</h1>
          <span className="text-[11px] text-muted-foreground hidden sm:inline">NIP-CD · {definitions.length} definitions</span>
          <button
            type="button"
            onClick={() => {
              if (!user) { setShowLoginDialog(true); return; }
              setShowPublish(v => !v);
              setError(null);
            }}
            className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
          >
            <Plus className="w-3.5 h-3.5" /> Publish
          </button>
        </div>
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search commands by trigger, title or executor…"
            className="w-full rounded-xl border border-border bg-muted/40 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        {user && installed.length > 0 && (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Installed list (kind 10992): {installed.length} {installed.length === 1 ? 'command' : 'commands'}
          </p>
        )}
      </div>

      {error && (
        <div className="mx-4 mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}
      {publishSuccess && (
        <div className="mx-4 mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-400">
          {publishSuccess}
        </div>
      )}

      {showPublish && (
        <form onSubmit={handlePublish} className="border-b border-border px-4 py-4 space-y-3">
          <h2 className="text-sm font-bold">Publish a slash command definition (kind 31992)</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="cmd-d">d tag</label>
              <input
                id="cmd-d"
                value={d}
                onChange={(e) => setD(e.target.value)}
                placeholder="8f2c1a"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1" htmlFor="cmd-trigger">Command trigger (without /)</label>
              <input
                id="cmd-trigger"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="ban"
                className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="cmd-title">Title</label>
            <input
              id="cmd-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={SLASH_MAX_TITLE}
              placeholder="Ban a user"
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="cmd-desc">Description / usage</label>
            <textarea
              id="cmd-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={SLASH_MAX_DESCRIPTION}
              rows={3}
              placeholder="Removes a user. Reply to a message to ban its author."
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40 resize-y"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold">Arguments (positional)</p>
              <button type="button" onClick={addArgRow} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                <Plus className="w-3.5 h-3.5" /> Add argument
              </button>
            </div>
            {args.map((row) => (
              <div key={row.id} className="rounded-xl border border-border bg-muted/20 p-2 grid gap-2 sm:grid-cols-12">
                <input
                  value={row.name}
                  onChange={(e) => updateArgRow(row.id, { name: e.target.value })}
                  placeholder="name"
                  aria-label="Argument name"
                  className="sm:col-span-3 rounded-lg border border-border bg-background px-2 py-1.5 text-xs font-mono"
                />
                <select
                  value={row.type}
                  onChange={(e) => updateArgRow(row.id, { type: e.target.value as SlashArgType })}
                  aria-label="Argument type"
                  className="sm:col-span-3 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                >
                  {SLASH_ARG_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
                <select
                  value={row.required ? 'required' : 'optional'}
                  onChange={(e) => updateArgRow(row.id, { required: e.target.value === 'required' })}
                  aria-label="Argument requirement"
                  className="sm:col-span-2 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                >
                  <option value="required">required</option>
                  <option value="optional">optional</option>
                </select>
                <input
                  value={row.label}
                  onChange={(e) => updateArgRow(row.id, { label: e.target.value })}
                  placeholder="label"
                  aria-label="Argument label"
                  className="sm:col-span-3 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => removeArgRow(row.id)}
                  className="sm:col-span-1 p-1.5 rounded-lg text-muted-foreground hover:text-red-500"
                  title="Remove argument"
                >
                  <Trash2 className="w-4 h-4 mx-auto" />
                </button>
                {row.type === 'enum' && (
                  <input
                    value={row.choices}
                    onChange={(e) => updateArgRow(row.id, { choices: e.target.value })}
                    placeholder="Choices (comma separated)"
                    aria-label="Enum choices"
                    className="sm:col-span-12 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                  />
                )}
              </div>
            ))}
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1" htmlFor="cmd-scopes">Scopes (one per line)</label>
            <textarea
              id="cmd-scopes"
              value={scopesText}
              onChange={(e) => setScopesText(e.target.value)}
              rows={3}
              placeholder={'kind:9\nkind:11\ntag:h:62af9b0\nrelay:wss://relay.example'}
              className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowPublish(false)} className="px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground">Cancel</button>
            <button
              type="submit"
              disabled={publishing || !d.trim() || !command.trim() || !title.trim() || !description.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40"
            >
              {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              Publish definition
            </button>
          </div>
        </form>
      )}

      <div className="p-4 space-y-4">
        <section className="rounded-2xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Play className="w-4 h-4 text-primary" /> Invocation tester
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Parses only — commands are never executed, and an invocation that fails to parse stays ordinary text.
          </p>
          <textarea
            value={testerContent}
            onChange={(e) => setTesterContent(e.target.value)}
            rows={2}
            placeholder="/ban@nostr:npub1... nostr:npub1... repeatedly spamming links"
            className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              value={testerKind}
              onChange={(e) => setTesterKind(e.target.value)}
              placeholder="event kind (1)"
              aria-label="Tester event kind"
              className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono"
            />
            <input
              value={testerAuthor}
              onChange={(e) => setTesterAuthor(e.target.value)}
              placeholder="author pubkey hex (optional)"
              aria-label="Tester author pubkey"
              className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono"
            />
            <input
              value={testerRelay}
              onChange={(e) => setTesterRelay(e.target.value)}
              placeholder="relay wss://… (optional)"
              aria-label="Tester relay"
              className="rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-mono"
            />
          </div>
          <textarea
            value={testerTags}
            onChange={(e) => setTesterTags(e.target.value)}
            rows={2}
            placeholder="event tags, one per line: h=62af9b0"
            aria-label="Tester tags"
            className="w-full rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-mono"
          />
          {testerContent.trim() ? (
            parsedTester.length > 0 ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {parsedTester.map((invocation, i) => (
                    <SlashInvocation key={`${invocation.definition.address}-${i}`} invocation={invocation} />
                  ))}
                </div>
                <pre className="rounded-xl bg-muted/40 p-2 text-[10px] overflow-x-auto">
                  {JSON.stringify(parsedTester.map((inv) => ({
                    command: inv.command,
                    definition: inv.definition.address,
                    qualifier: inv.qualifierPubkey || null,
                    args: inv.args,
                  })), null, 2)}
                </pre>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground rounded-xl border border-dashed border-border px-3 py-2">
                No matching command definition — this content stays ordinary text.
              </p>
            )
          ) : null}
        </section>

        {loading && definitions.length === 0 ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="text-center py-12">
            <Terminal className="w-10 h-10 mx-auto text-muted-foreground/30 mb-3" />
            <p className="text-sm text-muted-foreground">{search ? 'No matching commands.' : 'No slash commands published yet.'}</p>
          </div>
        ) : (
          <section className="space-y-3">
            {filtered.map((def) => (
              <CommandCard
                key={def.address}
                command={def}
                installed={user ? installedSet.has(def.address) : false}
                installing={installingAddress === def.address}
                onToggle={() => { void toggleInstall(def); }}
              />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
