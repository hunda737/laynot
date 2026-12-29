import { StyleSheet, View } from 'react-native';

import { Icon, Txt } from '@/components/ui';
import { useT } from '@/i18n';
import type { Quality } from '@/lib/connection';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** Good or weak, with what to do about weak. Nothing until it has been measured. */
export function ConnectionSign({ quality }: { quality: Quality | null }) {
  const { colors } = useTheme();
  const { t } = useT();
  if (!quality) return null;
  const weak = quality === 'weak';
  const color = weak ? colors.danger : colors.success;
  return (
    <View accessibilityRole="text" style={[styles.box, { backgroundColor: weak ? colors.dangerSoft : colors.successSoft, borderColor: color }]}>
      <Icon name={weak ? 'warning' : 'wifi'} size={18} color={color} />
      <View style={{ flex: 1 }}>
        <Txt variant="small" tone={weak ? 'danger' : 'success'} style={{ fontWeight: '700' }}>
          {t(weak ? 'live.weak' : 'live.good')}
        </Txt>
        {weak && <Txt variant="small">{t('live.weakTip')}</Txt>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, borderWidth: 1 },
});
