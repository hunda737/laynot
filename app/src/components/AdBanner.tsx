import { useEffect, useState, type ReactNode } from 'react';
import { Animated, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useToday } from '@/hooks/useNow';
import { useT } from '@/i18n';
import { bannerSponsor, type AdPlacement } from '@/lib/ads';
import { useGame } from '@/store/useGameStore';
import { useSections } from '@/store/useSectionsStore';
import { duration, NATIVE_DRIVER } from '@/theme/motion';
import { space } from '@/theme/tokens';
import { PromoMedia } from './PromoMedia';
import { Badge } from './ui';

/** The demo switch on this phone, and the admin's switch for everyone. */
function useBannersOn(): boolean {
  const here = useGame((s) => s.showBanners);
  return useSections().ads && here;
}

/**
 * A banner ad that shows only the sponsor's creative, edge to edge: no border, no rounded
 * corners, and it bleeds out of the screen's side padding to touch both sides of the screen.
 * A video autoplays (muted, looping); a photo is just placed. The creative carries the full
 * message, so the banner adds no title or subtitle. It keeps the creative's own aspect ratio.
 *
 * The frame (size, "Ad" label, fade-in) is separate from the creative inside it,
 * so a real ad network's banner view can replace the video without touching any screen.
 * Its height comes from the video's fixed aspect ratio, so it is known from the first
 * frame, and it never takes touches, so it cannot shift an answer button under someone's finger.
 */
export function AdBanner({
  placement,
  seed,
  exclude,
  style,
}: {
  placement: AdPlacement;
  seed?: string | number;
  /** A sponsor already shown on this screen. */
  exclude?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useT();
  const enabled = useBannersOn();
  const today = useToday();
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.timing(opacity, { toValue: 1, duration: duration.slow, useNativeDriver: NATIVE_DRIVER }).start();
  }, [opacity]);

  if (!enabled) return null;
  const sponsor = bannerSponsor(placement, today, seed, exclude);

  return (
    <Animated.View
      accessible
      accessibilityLabel={t('ad.bannerLabel', { name: sponsor.name })}
      style={[
        styles.frame,
        { opacity, pointerEvents: 'none' },
        style,
      ]}
    >
      <PromoMedia sponsorId={sponsor.id} />
      <View style={styles.badge}>
        <Badge label={t('ad.badge')} bg="rgba(0,0,0,0.45)" fg="#FFFFFF" />
      </View>
    </Animated.View>
  );
}

/**
 * The banner for a quiz screen, or null when banners are off or the screen opts out.
 * Screens place it inside `AnswerReveal`, so it shows up once an answer is picked.
 */
export function useQuizAd(placement: AdPlacement, { exclude, disabled }: { exclude?: string; disabled?: boolean } = {}): ReactNode {
  const enabled = useBannersOn();
  if (!enabled || disabled) return null;
  return <AdBanner placement={placement} exclude={exclude} />;
}

const styles = StyleSheet.create({
  // Cancels the screen's side padding (Screen uses space.lg), so the banner spans the full width.
  frame: { marginHorizontal: -space.lg, overflow: 'hidden' },
  badge: { position: 'absolute', top: 6, right: 6 },
});
