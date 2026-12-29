import { useMemo } from 'react';

import { translate, type Language } from '@/i18n';
import { duelQuestions, outcome, type Outcome } from '@/lib/duel';
import { getApi, useIsLive, type ApiDuel } from '@/services/api';
import { useGame } from '@/store/useGameStore';
import { useSocial } from '@/store/useSocialStore';
import { useApiData } from './useApiData';
import { useNow } from './useNow';

export function opponentName(duel: ApiDuel, lang: Language): string {
  return duel.opponent.kind === 'open' ? translate(lang, 'duel.anyone') : duel.opponent.name;
}

/** Win, loss or draw for a duel that has both players' answers, else null. */
export function duelOutcome(duel: ApiDuel): Outcome | null {
  return duel.mine && duel.theirs ? outcome(duel.mine, duel.theirs) : null;
}

/**
 * The player's duels, reloaded every `tickMs`. A real server is asked no more often than every 15
 * seconds; the on-phone fake can be asked often because it answers from memory. The fake's own
 * changes (a duel played, a friend added) reload at once.
 */
export function useDuels(tickMs = 5000) {
  const live = useIsLive();
  const every = live ? Math.max(tickMs, 15_000) : tickMs;
  const now = useNow(every);
  const stored = useGame((s) => s.duels);
  const friends = useSocial((s) => s.friends);
  const tick = useMemo(() => ({ now, stored, friends }), [now, stored, friends]);
  const api = useApiData('duels', () => getApi().duels.list(), { tick });
  const duels = api.data;
  const yourTurn = duels ? duels.filter((d) => d.status === 'yourTurn').length : 0;
  return { duels, now, yourTurn, loading: api.loading, failed: api.failed, refresh: api.refresh };
}

/**
 * A duel's questions, ready to play or look back on. Live: their content comes from the server, since staff may have
 * written them after this app was built. It is asked for once, not with every reload of the list. Null until known.
 */
export function useDuelQuestions(duel: ApiDuel) {
  const { id, questions } = duel;
  const api = useApiData(`duel-questions:${id}`, () => getApi().duels.questions(id));
  // The ids never change during a duel, but each reload of the list makes a new array of them.
  const ids = questions.join(' ');
  const list = useMemo(() => {
    const all = api.data ? duelQuestions({ id, questions: ids.split(' ') }, api.data) : null;
    return all && all.length === ids.split(' ').length ? all : null;
  }, [api.data, id, ids]);
  return { list, failed: api.failed || (api.data !== null && list === null), refresh: api.refresh };
}
