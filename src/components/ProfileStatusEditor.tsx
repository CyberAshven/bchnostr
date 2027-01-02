import { useMemo, useState } from 'react';
import { Activity, AlertTriangle, Check, Loader2, Save, Trash2 } from 'lucide-react';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useUserStatus, notifyUserStatusPublished } from '../hooks/useNostrQuery';
import {
  STATUS_TYPES,
  buildClearStatusTemplate,
  buildUserStatusTemplate,
  type StatusTemplate,
} from '../lib/nip38';
import UserStatusPill from './UserStatusPill';

const EXPIRY_OPTIONS = [
  { value: 'none', label: 'No expiry' },
  { value: '1800', label: '30 minutes' },
  { value: '3600', label: '1 hour' },
  { value: '14400', label: '4 hours' },
  { value: '86400', label: '1 day' },
] as const;

export default function ProfileStatusEditor({ pubkey }: { pubkey: string }) {
  const { publish } = useNostrPublish();
  const { status } = useUserStatus(pubkey);
  const [type, setType] = useState('general');
  const [content, setContent] = useState('');
  const [url, setUrl] = useState('');
  const [expiry, setExpiry] = useState<string>('none');
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const typeOptions = useMemo(() => {
    const options: string[] = [...STATUS_TYPES];
    if (status && !options.includes(status.type)) options.push(status.type);
    return options;
  }, [status]);

  const handleSave = async () => {
    setError('');
    setSaved(false);
    const trimmed = content.trim();
    if (!trimmed) {
      setError('Enter a status message first, or use Clear status to remove your current status.');
      return;
    }
    setSaving(true);
    try {
      const expirySeconds = expiry === 'none' ? 0 : Number(expiry);
      const expiration = expirySeconds > 0
        ? Math.floor(Date.now() / 1000) + expirySeconds
        : undefined;
      const emojiTags = status && status.type === type ? status.emojiTags : undefined;
      const template: StatusTemplate = buildUserStatusTemplate({
        type,
        content: trimmed,
        url: url.trim() || undefined,
        expiration,
        emojiTags,
      });
      const event = await publish({ ...template });
      notifyUserStatusPublished(pubkey, event);
      setContent('');
      setUrl('');
      setExpiry('none');
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to publish status');
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setError('');
    setSaved(false);
    setClearing(true);
    try {
      const clearType = status?.type || type;
      const template = buildClearStatusTemplate(clearType);
      const event = await publish({ ...template });
      notifyUserStatusPublished(pubkey, event);
      setContent('');
      setUrl('');
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to clear status');
    } finally {
      setClearing(false);
    }
  };

  return (
    <section className="rounded-xl border border-border bg-card p-3 space-y-3">
      <div className="flex items-center gap-2">
        <Activity className="w-4 h-4 text-primary shrink-0" />
        <h3 className="text-sm font-semibold">Status</h3>
        <span className="text-[10px] text-muted-foreground">NIP-38 live status</span>
      </div>

      {status ? (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-muted-foreground">Current:</span>
          <UserStatusPill status={status} />
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">No active status.</p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="text-[11px] font-medium text-muted-foreground">Type</label>
          <select
            value={type}
            onChange={(e) => { setType(e.target.value); setError(''); }}
            className="w-full bg-background rounded-lg px-3 py-2 text-sm mt-1 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
          >
            {typeOptions.map((option) => (
              <option key={option} value={option}>
                {option === 'general' ? 'General' : option === 'music' ? 'Music' : option === 'other' ? 'Other' : option}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-[11px] font-medium text-muted-foreground">Expires</label>
          <select
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            className="w-full bg-background rounded-lg px-3 py-2 text-sm mt-1 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="text-[11px] font-medium text-muted-foreground">What are you up to?</label>
        <input
          value={content}
          onChange={(e) => { setContent(e.target.value); setError(''); }}
          placeholder="Working on a BCH project..."
          maxLength={280}
          className="w-full bg-background rounded-lg px-3 py-2 text-sm mt-1 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>

      <div>
        <label className="text-[11px] font-medium text-muted-foreground">Link (optional)</label>
        <input
          value={url}
          onChange={(e) => { setUrl(e.target.value); setError(''); }}
          placeholder="https://... or spotify:search:..."
          maxLength={512}
          className="w-full bg-background rounded-lg px-3 py-2 text-sm mt-1 border border-border focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 text-red-500 shrink-0 mt-0.5" />
          <p className="text-[11px] text-red-500">{error}</p>
        </div>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving || clearing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 disabled:opacity-50"
        >
          {saved ? <Check className="w-3.5 h-3.5" /> : saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
          {saved ? 'Saved!' : saving ? 'Publishing...' : 'Set status'}
        </button>
        <button
          type="button"
          onClick={handleClear}
          disabled={saving || clearing || !status}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-muted disabled:opacity-50"
          title={status ? 'Clear the active status' : 'No active status to clear'}
        >
          {clearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
          Clear status
        </button>
      </div>
    </section>
  );
}
