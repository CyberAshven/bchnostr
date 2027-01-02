import { Loader2, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useLinkedAccountVerification } from '../hooks/useLinkedAccountVerification';
import { normalizeLinkedAccount, type LinkedAccountInput } from '../lib/nip39';

/**
 * Shows the live verification state of a claim. Only an actual successful
 * proof check renders the green "Verified" badge.
 */
export default function LinkedAccountVerificationBadge({
  account,
  npub,
  className = '',
}: {
  account: LinkedAccountInput;
  npub: string | null;
  className?: string;
}) {
  const { result, loading, retry } = useLinkedAccountVerification(account, npub);
  const normalized = normalizeLinkedAccount(account);
  if (!normalized) return null;

  let label = 'Unverified';
  let classes = 'border-border bg-muted text-muted-foreground';
  let Icon = ShieldAlert;
  let title = result?.reason ?? 'Not checked yet';
  let showRetry = false;
  let spin = false;

  if (loading) {
    label = 'Checking…';
    Icon = Loader2;
    spin = true;
    title = 'Checking the proof';
  } else if (result?.status === 'verified') {
    label = 'Verified';
    classes = 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    Icon = ShieldCheck;
    title = 'Proof verified';
  } else if (result?.status === 'unverified') {
    label = 'Not verified';
    classes = 'border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400';
    title = result.reason ?? 'Proof check failed';
    showRetry = normalized.verification !== 'unsupported';
  } else if (result?.status === 'unsupported') {
    label = 'Unverified';
    title = result.reason ?? 'Automatic verification is not available for this platform';
  } else if (result?.status === 'error') {
    label = 'Could not verify';
    showRetry = true;
    title = result.reason ?? 'Verification request failed';
  } else if (normalized.verification !== 'unsupported') {
    title = 'Not checked yet';
    showRetry = true;
  }

  const actionTitle = result?.status === 'unverified' || result?.status === 'error'
    ? 'Retry verification'
    : 'Verify proof';

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${classes} ${className}`}
      title={title}
    >
      <Icon className={`w-2.5 h-2.5 ${spin ? 'animate-spin' : ''}`} />
      {label}
      {showRetry && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            retry();
          }}
          className="no-navigate ml-0.5 hover:underline"
          title={actionTitle}
          aria-label={actionTitle}
        >
          <RefreshCw className="w-2.5 h-2.5" />
        </button>
      )}
    </span>
  );
}
