import { useCallback, useEffect, useState } from 'react';

import { getApi, useIsLive, type ReferralConfig, type ReferralSummary } from '@/services/api';
import { useSocial } from '@/store/useSocialStore';
import { useApiReady } from './useApiData';

interface Referrals {
  summary: ReferralSummary | null;
  config: ReferralConfig | null;
  /** True until the first answer (or failure) arrives. Later refreshes keep the old data on screen. */
  loading: boolean;
  failed: boolean;
  refresh: () => void;
}

/** The player's referral summary and the program's current rules, loaded from the API. */
export function useReferrals(): Referrals {
  const [data, setData] = useState<{ summary: ReferralSummary; config: ReferralConfig; live: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const isLive = useIsLive();
  const ready = useApiReady();
  // The fake changes when these do; a real server is re-read on refresh().
  const invitees = useSocial((s) => s.invitees);
  const referredBy = useSocial((s) => s.referredBy);

  useEffect(() => {
    if (!ready) return;
    let live = true;
    const api = getApi().referrals;
    Promise.all([api.getConfig(), api.getSummary()])
      .then(([config, summary]) => {
        if (!live) return;
        setData({ config, summary, live: isLive });
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [tick, invitees, referredBy, isLive, ready]);

  const refresh = useCallback(() => {
    setFailed(false);
    setTick((n) => n + 1);
  }, []);

  // Data from the other mode (just switched in Settings) is not shown.
  const shown = data?.live === isLive ? data : null;
  return { summary: shown?.summary ?? null, config: shown?.config ?? null, loading: !shown && !failed, failed, refresh };
}
