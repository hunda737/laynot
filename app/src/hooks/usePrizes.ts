import { PRIZE_AMOUNTS, weeklySponsor } from '@/data/prizes';
import { dayKey, HOUR_MS, parseDayKey, weekStart } from '@/lib/clock';
import { lastWeekWinners, prizeEligibility, type Eligibility } from '@/lib/leaderboard';
import { useIsLive } from '@/services/api';
import type { MyPrize } from '@/services/api/contracts';
import { fetchPrizes, fetchPrizesLastWeek } from '@/services/api/core';
import type { IconName } from '@/components/ui';
import { useSession } from '@/store/useSessionStore';
import { useYouInput } from './useBoard';
import { useApiData } from './useApiData';
import { useNow } from './useNow';
import { useProfile } from './useProfile';

export interface PrizeWinnerRow {
  key: string;
  name: string;
  score: number;
  amount: number;
  isYou: boolean;
  /** Money has been paid. Until then it shows as "in review". */
  paid: boolean;
}

export interface PrizePage {
  loading: boolean;
  sponsor: { name: string; color: string; icon: IconName };
  amounts: readonly number[];
  eligibility: Eligibility;
  minDays: number | null;
  winners: PrizeWinnerRow[];
  /** Live only: prizes the player won and still has to give a payout number for. */
  claimable: MyPrize[];
  reload: () => void;
}

/** Everything the Prizes screen shows. Demo: made-up sponsor and winners. Live: the server's. */
export function usePrizes(): PrizePage {
  const live = useIsLive();
  const now = useNow(30_000);
  const today = dayKey(now);
  const you = useYouInput();
  const profile = useProfile();
  // Eligibility depends on the account: read it again when 18+ changes or a merge switches accounts.
  const account = useSession((s) => `${s.user?.id}:${s.user?.adult}`);
  const current = useApiData('prizes', fetchPrizes, { enabled: live, tick: account });
  const last = useApiData('prizes:last', fetchPrizesLastWeek, { enabled: live });

  if (!live) {
    const sponsor = weeklySponsor(today);
    // In the demo, last week stays "in review" for its first two days, then shows paid.
    const inReview = now - parseDayKey(weekStart(today)).getTime() < 48 * HOUR_MS;
    return {
      loading: false,
      sponsor: { name: sponsor.name, color: sponsor.color, icon: sponsor.icon },
      amounts: PRIZE_AMOUNTS,
      eligibility: prizeEligibility(profile, you.scores, today),
      minDays: null,
      winners: lastWeekWinners(today, you).map((w, i) => ({
        key: w.id,
        name: w.name,
        score: w.score,
        amount: PRIZE_AMOUNTS[i],
        isYou: w.isYou,
        paid: !inReview,
      })),
      claimable: [],
      reload: () => {},
    };
  }

  const c = current.data;
  const s = c?.sponsor;
  return {
    loading: current.loading,
    sponsor: { name: s?.name ?? 'Laynot', color: s?.color ?? '#444444', icon: 'gift' },
    amounts: c?.amounts ?? PRIZE_AMOUNTS,
    eligibility: c?.eligibility ?? { signedUp: false, adult: false, enoughDays: false, daysPlayed: 0, eligible: false },
    minDays: c?.minDays ?? null,
    winners: (last.data?.winners ?? []).map((w) => ({
      key: `${w.place}:${w.name}`,
      name: w.name,
      score: w.score,
      amount: w.amount,
      isYou: !!w.me,
      paid: w.status === 'paid',
    })),
    claimable: c?.claimable ?? [],
    reload: () => {
      current.refresh();
      last.refresh();
    },
  };
}
