import { useMemo } from 'react';
import { AtSign, ExternalLink, Globe, MessageSquare, Send } from 'lucide-react';
import { nip19 } from 'nostr-tools';
import { useNostrQuery } from '../hooks/useNostrQuery';
import {
  LINKED_ACCOUNTS_KIND,
  parseLinkedAccountsEvent,
  type LinkedAccount,
} from '../lib/nip39';
import LinkedAccountVerificationBadge from './LinkedAccountVerificationBadge';

const PLATFORM_LABELS: Record<string, string> = {
  github: 'GitHub',
  twitter: 'X / Twitter',
  mastodon: 'Mastodon',
  telegram: 'Telegram',
  bluesky: 'Bluesky',
  discord: 'Discord',
};

function PlatformIcon({ platform }: { platform: string }) {
  const className = 'w-3.5 h-3.5 shrink-0';
  if (platform === 'twitter') return <AtSign className={className} />;
  if (platform === 'telegram') return <Send className={className} />;
  if (platform === 'discord') return <MessageSquare className={className} />;
  return <Globe className={className} />;
}

export default function LinkedAccountsCard({ pubkey }: { pubkey: string }) {
  const { events } = useNostrQuery({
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
  const npub = useMemo(() => {
    try {
      return nip19.npubEncode(pubkey);
    } catch {
      return null;
    }
  }, [pubkey]);

  const allAccounts = parsed?.accounts ?? [];
  if (allAccounts.length === 0) return null;
  const accounts = allAccounts.slice(0, 20);

  return (
    <div className="mt-3 rounded-xl border border-border bg-card p-3">
      <div className="flex items-center gap-1.5 mb-2">
        <Globe className="w-3.5 h-3.5 text-primary" />
        <h3 className="text-xs font-semibold">Linked accounts</h3>
        <span className="text-[10px] text-muted-foreground">NIP-39</span>
      </div>
      <div className="space-y-1.5">
        {accounts.map((account: LinkedAccount, index: number) => (
          <div
            key={`${account.platform}:${account.identity}:${account.proof}`}
            className="flex items-center gap-2 min-w-0 rounded-lg border border-border/60 bg-background/50 px-2 py-1.5"
          >
            <span className="text-muted-foreground"><PlatformIcon platform={account.platform} /></span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium truncate">
                <span className="text-muted-foreground">{PLATFORM_LABELS[account.platform] ?? account.platform}</span>
                {' · '}
                {account.identity}
              </p>
            </div>
            <LinkedAccountVerificationBadge account={account} npub={npub} autoVerify={index < 6} />
            {account.proofUrl && (
              <a
                href={account.proofUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="no-navigate inline-flex items-center gap-0.5 text-[10px] text-primary hover:underline shrink-0"
                title="Open proof"
              >
                Proof <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        ))}
        {allAccounts.length > accounts.length && (
          <p className="text-[10px] text-muted-foreground">
            +{allAccounts.length - accounts.length} more claim{allAccounts.length - accounts.length === 1 ? '' : 's'} on this profile
          </p>
        )}
      </div>
    </div>
  );
}
