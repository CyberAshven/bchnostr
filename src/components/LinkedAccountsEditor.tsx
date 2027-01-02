import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, Copy, ExternalLink, Globe, Loader2, Plus, Save, Trash2, AlertTriangle,
} from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useNostrQuery } from '../hooks/useNostrQuery';
import {
  LINKED_ACCOUNTS_KIND,
  SUPPORTED_LINK_PLATFORMS,
  buildLinkedAccountsTemplate,
  linkedAccountProofUrl,
  parseLinkedAccounts,
  parseLinkedAccountsEvent,
  verificationTextForPubkey,
} from '../lib/nip39';
import LinkedAccountVerificationBadge from './LinkedAccountVerificationBadge';

interface AccountDraft {
  id: string;
  platform: string;
  identity: string;
  proof: string;
  extraCells: string[];
}

const PLATFORM_LABELS: Record<string, string> = {
  github: 'GitHub',
  twitter: 'X / Twitter',
  mastodon: 'Mastodon',
  telegram: 'Telegram',
  bluesky: 'Bluesky',
  discord: 'Discord',
};

const IDENTITY_PLACEHOLDERS: Record<string, string> = {
  github: 'GitHub username',
  twitter: 'Twitter username',
  mastodon: 'instance/@username',
  telegram: 'Telegram user ID',
  bluesky: 'handle.bsky.social',
  discord: 'Discord username',
};

const PROOF_PLACEHOLDERS: Record<string, string> = {
  github: 'Gist ID',
  twitter: 'Tweet ID',
  mastodon: 'Post ID',
  telegram: 'channel/123',
  bluesky: 'Post record key',
  discord: 'guild/channel/message',
};

export default function LinkedAccountsEditor({ pubkey }: { pubkey: string }) {
  const { publish } = useNostrPublish();
  const { events, refetch } = useNostrQuery({
    filters: pubkey ? [{ kinds: [LINKED_ACCOUNTS_KIND], authors: [pubkey], limit: 1 }] : [],
    enabled: !!pubkey,
    allRelays: true,
  });

  const latest = useMemo(
    () => events.find((event) => event.kind === LINKED_ACCOUNTS_KIND && event.pubkey === pubkey),
    [events, pubkey],
  );
  const parsed = useMemo(
    () => (latest ? parseLinkedAccountsEvent(latest) : null),
    [latest],
  );

  const [drafts, setDrafts] = useState<AccountDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const unknownTagsRef = useRef<string[][]>([]);
  const touchedRef = useRef(false);
  const hydratedRef = useRef(false);
  const nextIdRef = useRef(1);

  const proofText = useMemo(() => verificationTextForPubkey(pubkey), [pubkey]);
  const npub = useMemo(() => {
    try {
      return nip19.npubEncode(pubkey);
    } catch {
      return null;
    }
  }, [pubkey]);

  useEffect(() => {
    if (!parsed) return;
    unknownTagsRef.current = parsed.unknownTags;
    if (touchedRef.current || hydratedRef.current) return;
    hydratedRef.current = true;
    setDrafts(parsed.accounts.map((account, index) => ({
      id: `existing-${index}-${account.platform}-${account.identity}`,
      platform: account.platform,
      identity: account.identity,
      proof: account.proof,
      extraCells: account.extraCells,
    })));
  }, [parsed]);

  const addDraft = () => {
    touchedRef.current = true;
    setError('');
    setDrafts((prev) => [...prev, {
      id: `new-${nextIdRef.current++}`,
      platform: 'github',
      identity: '',
      proof: '',
      extraCells: [],
    }]);
  };

  const removeDraft = (id: string) => {
    touchedRef.current = true;
    setError('');
    setDrafts((prev) => prev.filter((draft) => draft.id !== id));
  };

  const updateDraft = (id: string, field: 'platform' | 'identity' | 'proof', value: string) => {
    touchedRef.current = true;
    setError('');
    setDrafts((prev) => prev.map((draft) => (
      draft.id === id ? { ...draft, [field]: value } : draft
    )));
  };

  const handleSave = async () => {
    setError('');
    setSaved(false);
    if (drafts.some((draft) => !draft.identity.trim() || !draft.proof.trim())) {
      setError('Each linked account needs an identity and a proof (or remove the empty row).');
      return;
    }
    setSaving(true);
    try {
      const accounts = drafts.map((draft) => ({
        platform: draft.platform,
        identity: draft.identity.trim(),
        proof: draft.proof.trim(),
        extraCells: draft.extraCells,
      }));
      const template = buildLinkedAccountsTemplate({
        accounts,
        unknownTags: unknownTagsRef.current,
      });
      await publish({ ...template });
      const normalizedAccounts = parseLinkedAccounts(template.tags).accounts;
      setDrafts((prev) => prev.map((draft, index) => {
        const normalized = normalizedAccounts[index];
        if (!normalized) return draft;
        return {
          ...draft,
          platform: normalized.platform,
          identity: normalized.identity,
          proof: normalized.proof,
          extraCells: normalized.extraCells,
        };
      }));
      refetch();
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save linked accounts');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyProofText = async () => {
    if (!proofText) return;
    try {
      await navigator.clipboard.writeText(proofText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <section className="rounded-xl border border-border bg-card p-3 space-y-3">
      <div className="flex items-center gap-2">
        <Globe className="w-4 h-4 text-primary shrink-0" />
        <h3 className="text-sm font-semibold">Linked accounts</h3>
        <span className="text-[10px] text-muted-foreground">NIP-39</span>
      </div>
      <p className="text-[11px] text-muted-foreground leading-relaxed">
        Claim other platform identities with a public proof. Claims stay unverified until
        the proof check succeeds.
      </p>

      {proofText && (
        <div className="rounded-lg border border-border bg-background/60 p-2.5 space-y-1.5">
          <p className="text-[10px] font-medium text-muted-foreground">Verification text for your proof</p>
          <div className="flex items-start gap-2">
            <code className="text-[10px] break-all flex-1 text-foreground">{proofText}</code>
            <button
              type="button"
              onClick={handleCopyProofText}
              className="flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[10px] hover:bg-muted shrink-0"
              title="Copy verification text"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        {drafts.length === 0 && (
          <p className="text-[11px] text-muted-foreground">No linked accounts yet.</p>
        )}
        {drafts.map((draft) => {
          const proofUrl = linkedAccountProofUrl(draft.platform, draft.identity, draft.proof);
          return (
            <div key={draft.id} className="rounded-lg border border-border bg-background/50 p-2.5 space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground">Platform</label>
                  <select
                    value={draft.platform}
                    onChange={(e) => updateDraft(draft.id, 'platform', e.target.value)}
                    className="w-full bg-background rounded-lg px-2.5 py-1.5 text-xs mt-0.5 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    {SUPPORTED_LINK_PLATFORMS.map((platform) => (
                      <option key={platform} value={platform}>{PLATFORM_LABELS[platform] ?? platform}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground">Identity</label>
                  <input
                    value={draft.identity}
                    onChange={(e) => updateDraft(draft.id, 'identity', e.target.value)}
                    placeholder={IDENTITY_PLACEHOLDERS[draft.platform] ?? 'Identity'}
                    maxLength={253}
                    className="w-full bg-background rounded-lg px-2.5 py-1.5 text-xs mt-0.5 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground">Proof</label>
                  <input
                    value={draft.proof}
                    onChange={(e) => updateDraft(draft.id, 'proof', e.target.value)}
                    placeholder={PROOF_PLACEHOLDERS[draft.platform] ?? 'Proof'}
                    maxLength={256}
                    className="w-full bg-background rounded-lg px-2.5 py-1.5 text-xs mt-0.5 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <LinkedAccountVerificationBadge
                  account={{ platform: draft.platform, identity: draft.identity, proof: draft.proof }}
                  npub={npub}
                  autoVerify={false}
                />
                {proofUrl && (
                  <a
                    href={proofUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-[10px] text-primary hover:underline"
                  >
                    Open proof <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {draft.extraCells.length > 0 && (
                  <span className="text-[10px] text-muted-foreground">
                    Preserves {draft.extraCells.length} extra tag cell{draft.extraCells.length === 1 ? '' : 's'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => removeDraft(draft.id)}
                  className="ml-auto flex items-center gap-1 px-2 py-1 rounded-md border border-border text-[10px] text-red-500 hover:bg-red-500/10"
                  title="Remove linked account"
                >
                  <Trash2 className="w-3 h-3" /> Remove
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={addDraft}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-muted"
        >
          <Plus className="w-3.5 h-3.5" /> Add account
        </button>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 disabled:opacity-50"
        >
          {saved ? <Check className="w-3.5 h-3.5" /> : saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          {saved ? 'Saved!' : saving ? 'Publishing...' : 'Save linked accounts'}
        </button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" />
          <p className="text-[11px] text-red-500">{error}</p>
        </div>
      )}
    </section>
  );
}
