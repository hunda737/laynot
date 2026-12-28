import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect } from 'react';
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { DEFAULT_RATIO, PROMO_MEDIA, type PromoMediaDef } from '@/data/promoMedia';

/** Width / height of a sponsor's banner creative. */
export function promoRatio(sponsorId: string): number {
  return PROMO_MEDIA[sponsorId]?.ratio ?? DEFAULT_RATIO;
}

/**
 * A sponsor's banner creative at its own aspect ratio. A video autoplays (muted, looping,
 * no controls); a photo is simply placed. Never takes touches.
 */
export function PromoMedia({ sponsorId, style }: { sponsorId: string; style?: StyleProp<ViewStyle> }) {
  const media = PROMO_MEDIA[sponsorId];
  if (!media) return null;
  return (
    <View style={[styles.frame, { aspectRatio: media.ratio }, style]}>
      <Image source={media.kind === 'video' ? media.poster : media.source} style={styles.fill} resizeMode="cover" />
      {media.kind === 'video' && <Video source={media.source} />}
    </View>
  );
}

function Video({ source }: { source: Extract<PromoMediaDef, { kind: 'video' }>['source'] }) {
  const player = useVideoPlayer(source, (p) => {
    p.muted = true;
    p.loop = true;
  });
  // Not in the setup above: on the web, play() only reaches a <video> that is already on the page, and one that
  // mounts later starts paused.
  useEffect(() => {
    player.play();
  }, [player]);
  return <VideoView player={player} style={[styles.fill, styles.over]} contentFit="cover" nativeControls={false} playsInline allowsPictureInPicture={false} />;
}

const styles = StyleSheet.create({
  frame: { width: '100%', overflow: 'hidden', backgroundColor: '#DC93A9', pointerEvents: 'none' },
  // Explicit size, not absoluteFill: a web <video> doesn't stretch to its insets.
  fill: { width: '100%', height: '100%' },
  over: { position: 'absolute', top: 0, left: 0 },
});
