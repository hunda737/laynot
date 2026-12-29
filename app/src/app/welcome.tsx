import { router } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Brand } from '@/components/Brand';
import { CategoryTile } from '@/components/CategoryTile';
import { FadeInUp, Float, PopIn } from '@/components/motion';
import { Button, Screen, Segmented, Txt } from '@/components/ui';
import { useCategories } from '@/hooks/useCategories';
import { useT, type Language } from '@/i18n';
import { useGame } from '@/store/useGameStore';
import { useSections } from '@/store/useSectionsStore';
import { space } from '@/theme/tokens';

const TILT = ['-6deg', '4deg', '-3deg', '7deg', '-5deg', '3deg', '-7deg', '5deg'];

export default function Welcome() {
  const { t, lang } = useT();
  const markOnboarded = useGame((s) => s.markOnboarded);
  const setLanguage = useGame((s) => s.setLanguage);

  const daily = useSections().daily;

  // Always Home: the Daily Challenge is timed and played once a day, so it starts only when the player taps it there.
  const start = () => {
    markOnboarded();
    router.replace('/home');
  };

  // The first category tiles, laid out as three short rows.
  const categories = useCategories();
  const rows = [categories.slice(0, 3), categories.slice(3, 5), categories.slice(5, 8)];

  let n = 0;
  return (
    <Screen scroll={false} edges={['top', 'bottom', 'left', 'right']} contentStyle={styles.root}>
      <View style={styles.top}>
        <Brand size={24} />
        <View style={{ width: 150 }}>
          <Segmented<Language>
            value={lang}
            onChange={setLanguage}
            options={[
              { value: 'en', label: 'EN' },
              { value: 'am', label: 'አማ' },
            ]}
          />
        </View>
      </View>

      <View style={styles.middle}>
        <View style={styles.mosaic}>
          {rows.map((row, r) => (
            <View key={r} style={styles.mosaicRow}>
              {row.map((c) => {
                const i = n++;
                return (
                  <PopIn key={c.id} index={i} delay={150}>
                    <Float index={i}>
                      <CategoryTile id={c.id} size="sm" style={{ transform: [{ rotate: TILT[i % TILT.length] }] }} />
                    </Float>
                  </PopIn>
                );
              })}
            </View>
          ))}
        </View>

        <FadeInUp delay={520} style={{ gap: space.md }}>
          <Txt variant="hero" center>
            {t('welcome.title')}
          </Txt>
          {daily && (
            <Txt tone="muted" center>
              {t('welcome.body')}
            </Txt>
          )}
        </FadeInUp>
      </View>

      <FadeInUp delay={680}>
        <Button label={t('welcome.start')} icon="play" onPress={start} />
      </FadeInUp>
    </Screen>
  );
}

const styles = StyleSheet.create({
  root: { justifyContent: 'space-between', paddingTop: space.lg },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  middle: { gap: space.xxl, alignItems: 'center' },
  mosaic: { gap: space.lg, alignItems: 'center' },
  mosaicRow: { flexDirection: 'row', gap: space.lg },
});
