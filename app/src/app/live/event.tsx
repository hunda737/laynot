import { router } from 'expo-router';

import { NextGame } from '@/components/lobby/NextGame';
import { HowToPlay, PracticeQuestion } from '@/components/lobby/Waiting';
import { requireSignIn } from '@/components/RequireSignIn';
import { Screen, TopBar } from '@/components/ui';
import { useT } from '@/i18n';

/** Where the event link leads: into the current event room, or waiting here until it can be joined. */
function EventScreen() {
  const { t } = useT();
  return (
    <Screen>
      <TopBar left="close" onLeft={() => router.replace('/home')} title={t('live.title')} />
      <NextGame always onJoin={(code) => router.replace({ pathname: '/live/[code]', params: { code } })} />
      <PracticeQuestion />
      <HowToPlay />
    </Screen>
  );
}

export default requireSignIn(EventScreen, 'event');
