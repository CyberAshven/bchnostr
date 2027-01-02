// NIP-67 EOSE Completeness Hint.
//
// EOSE may include a third array element with hints: finish, more, auth.
// Unknown hints are ignored. Absence of a hint keeps the legacy heuristic.

export interface EoseInfo {
  subId: string;
  hints: {
    finish: boolean;
    more: boolean;
    auth: boolean;
  };
  rawHints: string[];
}

export function parseEoseMessage(message: unknown): EoseInfo | null {
  if (!Array.isArray(message) || message.length < 2 || message[0] !== 'EOSE') return null;
  if (typeof message[1] !== 'string') return null;
  const rawHints = Array.isArray(message[2])
    ? message[2].filter((hint): hint is string => typeof hint === 'string')
    : [];
  return {
    subId: message[1],
    hints: {
      finish: rawHints.includes('finish'),
      more: rawHints.includes('more'),
      auth: rawHints.includes('auth'),
    },
    rawHints,
  };
}

/** True when the relay says this subscription is complete (finish, and not more/auth). */
export function isEoseComplete(info: EoseInfo | null): boolean {
  return !!info && info.hints.finish && !info.hints.more && !info.hints.auth;
}

/** True when the client should keep paginating according to the hint. */
export function shouldPaginate(info: EoseInfo | null): boolean {
  return !!info && info.hints.more;
}
