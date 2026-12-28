import { Image, StyleSheet, View } from 'react-native';

import { FLAG_IMAGES } from '@/data/flagImages';
import { useT } from '@/i18n';
import { API_URL } from '@/services/api/http';
import { radius } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** Where a question's picture comes from: bundled with the app (the built-in flags), otherwise the server. */
export function pictureSource(key: string) {
  return FLAG_IMAGES[key] ?? (API_URL ? { uri: new URL(`/v1/pictures/${key}`, API_URL).toString() } : null);
}

/**
 * The picture a question is about. Renders nothing for a question without one. The label is the same for every
 * picture, so it never gives the answer away. `small` is for review lists.
 */
export function QuestionPicture({ picture, small = false }: { picture?: string; small?: boolean }) {
  const { colors } = useTheme();
  const { t } = useT();
  const source = picture ? pictureSource(picture) : null;
  if (!source) return null;
  return (
    <View style={[styles.frame, small && styles.small, { backgroundColor: colors.surfaceAlt, borderColor: colors.border }]}>
      <Image source={source} accessibilityLabel={t('picture.alt')} alt={t('picture.alt')} resizeMode="contain" style={styles.image} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', maxWidth: 260, aspectRatio: 4 / 3, alignSelf: 'center', borderRadius: radius.md, borderWidth: 1, overflow: 'hidden' },
  small: { maxWidth: 112, alignSelf: 'flex-start', borderRadius: radius.sm },
  image: { width: '100%', height: '100%' },
});
