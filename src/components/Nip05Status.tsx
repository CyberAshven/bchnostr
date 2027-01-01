import React from 'react';
import { BadgeCheck } from 'lucide-react';
import { useNip05Status } from '../hooks/useNip05Verified';

const NIP05_DOMAIN = 'bchnostr.com';

export default function Nip05StatusSection({ currentNip05, pubkey }: {
  currentNip05: string;
  pubkey: string;
}) {
  const status = useNip05Status(currentNip05, pubkey);
  const alreadyHasBchnostrNip05 = currentNip05?.endsWith('@' + NIP05_DOMAIN);
  if (!alreadyHasBchnostrNip05) return null;
  const verified = status === 'verified';
  return (
    <div className={`flex items-center gap-2 rounded-xl border p-3 ${
      verified
        ? 'bg-emerald-500/10 border-emerald-500/20'
        : 'bg-amber-500/10 border-amber-500/20'
    }`}>
      <BadgeCheck className={`w-4 h-4 ${verified ? 'text-emerald-500' : 'text-amber-500'}`} />
      <span className={`text-xs font-medium ${
        verified ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
      }`}>
        {verified
          ? <>You're verified as <strong>{currentNip05}</strong></>
          : <><strong>{currentNip05}</strong> claimed, not confirmed yet</>}
      </span>
    </div>
  );
}
