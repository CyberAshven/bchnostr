import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getCachedLinkedAccountVerification,
  normalizeLinkedAccount,
  verifyLinkedAccount,
  type LinkedAccountInput,
  type LinkedAccountVerification,
} from '../lib/nip39';

/**
 * Verify one NIP-39 claim. Unsupported platforms resolve immediately as
 * `unsupported`; supported claims are checked once (cached across views) and
 * can be retried explicitly after an error.
 */
export function useLinkedAccountVerification(
  account: LinkedAccountInput,
  npub: string | null,
  autoVerify = true,
) {
  const platform = account.platform;
  const identity = account.identity;
  const proof = account.proof;
  const npubValue = npub ?? '';
  const normalized = useMemo(
    () => normalizeLinkedAccount({ platform, identity, proof }),
    [platform, identity, proof],
  );
  const key = normalized && npubValue
    ? `${normalized.platform}:${normalized.identity}:${normalized.proof}:${npubValue}`
    : '';

  const [outcome, setOutcome] = useState<{ key: string; result: LinkedAccountVerification } | null>(null);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);

  useEffect(() => {
    if (!autoVerify || !normalized || !npubValue) return;
    if (normalized.verification === 'unsupported') return;
    if (getCachedLinkedAccountVerification(normalized, npubValue)) return;
    if (outcome && outcome.key === key) return;
    let cancelled = false;
    verifyLinkedAccount(normalized, npubValue)
      .then((next) => {
        if (!cancelled) setOutcome({ key, result: next });
      })
      .catch(() => {
        if (!cancelled) setOutcome({ key, result: { status: 'error', reason: 'Verification failed' } });
      });
    return () => {
      cancelled = true;
    };
  }, [autoVerify, normalized, npubValue, key, outcome]);

  const retry = useCallback(() => {
    if (!normalized || !npubValue) return;
    if (normalized.verification === 'unsupported') return;
    setRetryingKey(key);
    verifyLinkedAccount(normalized, npubValue, { bypassCache: true })
      .then((next) => {
        setOutcome({ key, result: next });
        setRetryingKey((prev) => (prev === key ? null : prev));
      })
      .catch(() => {
        setOutcome({ key, result: { status: 'error', reason: 'Verification failed' } });
        setRetryingKey((prev) => (prev === key ? null : prev));
      });
  }, [normalized, npubValue, key]);

  const immediate: LinkedAccountVerification | null = (() => {
    if (!normalized) return { status: 'unverified', reason: 'Invalid linked account claim' };
    if (!npubValue) return { status: 'unverified', reason: 'Missing Nostr public key' };
    if (normalized.verification === 'unsupported') {
      return {
        status: 'unsupported',
        reason: `Automatic verification is not available for ${normalized.platform}`,
      };
    }
    return getCachedLinkedAccountVerification(normalized, npubValue);
  })();

  const currentOutcome = outcome && outcome.key === key ? outcome.result : null;
  const retrying = retryingKey !== null && retryingKey === key;
  const result = retrying ? null : (immediate ?? currentOutcome);
  const loading = retrying || (
    !immediate
    && !!autoVerify
    && !!normalized
    && !!npubValue
    && normalized.verification !== 'unsupported'
    && !currentOutcome
  );

  return { result, loading, retry };
}
