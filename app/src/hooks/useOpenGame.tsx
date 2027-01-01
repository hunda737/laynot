import { router } from 'expo-router';
import { useState, type ReactNode } from 'react';

import { OutOfLivesSheet } from '@/components/OutOfLivesSheet';
import { isLive } from '@/services/api';
import { ApiError } from '@/services/api/contracts';
import { useGame } from '@/store/useGameStore';
import { useLives } from './useEconomy';
import { stakePractice } from './useGameActions';
import { practiceKey, type SavedPractice } from './useSavedRound';

export type GameKind = 'blitz' | 'wordle' | 'groups' | 'player';

const PATHS = {
  blitz: '/games/blitz',
  wordle: '/games/wordle',
  groups: '/games/groups',
  player: '/games/player',
} as const;

interface Open {
  kind: GameKind;
  replace?: boolean;
}

function go({ kind, replace }: Open, mode: 'daily' | 'practice') {
  const href = { pathname: PATHS[kind], params: { mode } };
  if (replace) router.replace(href);
  else router.push(href);
}

/**
 * Opens a game. The daily puzzle is free. A practice puzzle stakes one life up front
 * (given back on a win), so with no lives left it shows the out-of-lives sheet instead,
 * and starts by itself once a life comes back. A practice puzzle that was interrupted (a
 * reload, the app closed) is resumed, with no new stake. Render `sheet` once on the screen.
 */
export function useOpenGame(): {
  daily: (kind: GameKind) => void;
  practice: (kind: GameKind, opts?: { replace?: boolean }) => void;
  sheet: ReactNode;
} {
  const { lives } = useLives();
  const loseLife = useGame((s) => s.loseLife);
  const [pending, setPending] = useState<Open | null>(null);

  /** Stake is paid: drop the ended round kept under this game, so the screen deals a new one. */
  const fresh = (open: Open) => {
    useGame.getState().clearRound(practiceKey(isLive(), open.kind));
    go(open, 'practice');
  };

  const start = (open: Open) => {
    if (!isLive()) {
      loseLife();
      fresh(open);
      return;
    }
    // Live: the server takes the staked life, then the puzzle opens. Wordle has one game per language.
    const game = open.kind === 'wordle' ? (useGame.getState().language === 'am' ? 'wordle-am' : 'wordle-en') : open.kind;
    stakePractice(game)
      .then(() => fresh(open))
      .catch((e) => {
        if (e instanceof ApiError && e.code === 'no_lives') setPending(open);
      });
  };

  const practice = (kind: GameKind, opts?: { replace?: boolean }) => {
    const open = { kind, replace: opts?.replace };
    const round = useGame.getState().gameRounds[practiceKey(isLive(), kind)]?.state as SavedPractice | undefined;
    if (round && !round.over) go(open, 'practice');
    else if (lives > 0) start(open);
    else setPending(open);
  };

  const sheet = (
    <OutOfLivesSheet
      visible={pending !== null}
      onClose={() => setPending(null)}
      onLifeGained={() => {
        const open = pending;
        setPending(null);
        if (open) start(open);
      }}
    />
  );

  return { daily: (kind) => go({ kind }, 'daily'), practice, sheet };
}
