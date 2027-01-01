import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useApiReady } from '@/hooks/useApiData';
import { useT } from '@/i18n';
import { NOTE_MAX, REPORT_REASONS, reportable, reportOutcome } from '@/lib/report';
import { useWantsLive } from '@/services/api';
import type { ReportReason } from '@/services/api/contracts';
import { reportQuestion } from '@/services/api/core';
import { useReports } from '@/store/useReportsStore';
import { useSession } from '@/store/useSessionStore';
import { radius, space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { Field } from './Field';
import { PopIn } from './motion';
import { Button, Icon, Txt } from './ui';

/** "Report this question" and its form. Only for a signed-in Live player: Demo has nowhere to send it. */
export function ReportQuestion({ questionId }: { questionId: string }) {
  const live = useWantsLive();
  const ready = useApiReady();
  if (!live || !ready || !reportable(questionId)) return null;
  return <Report questionId={questionId} />;
}

function Report({ questionId }: { questionId: string }) {
  const { colors } = useTheme();
  const { t } = useT();
  const key = `${useSession((s) => s.user?.id)}:${questionId}`;
  const sent = useReports((s) => !!s.sent[key]);
  const markSent = useReports((s) => s.markSent);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<'gone' | 'failed' | null>(null);

  const done = () => {
    markSent(key);
    setOpen(false);
  };

  const send = async () => {
    if (!reason || sending) return;
    setSending(true);
    setProblem(null);
    try {
      await reportQuestion(questionId, reason, note.trim());
      done();
    } catch (e) {
      const outcome = reportOutcome(e);
      if (outcome === 'done') done();
      else setProblem(outcome);
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <View style={styles.sent}>
        <Icon name="checkmark-circle" size={16} color={colors.textMuted} />
        <Txt variant="small" tone="muted">
          {t('report.done')}
        </Txt>
      </View>
    );
  }

  const close = () => setOpen(false);
  return (
    <>
      <Button small kind="ghost" icon="flag-outline" label={t('report.button')} onPress={() => setOpen(true)} />
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <Pressable style={[styles.backdrop, { backgroundColor: colors.overlay }]} onPress={close}>
          <PopIn style={styles.sheetWrap}>
            <Pressable style={[styles.sheet, { backgroundColor: colors.surface }]} onPress={() => {}}>
              <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                <Txt variant="heading">{t('report.title')}</Txt>
                <View accessibilityRole="radiogroup" style={{ gap: space.xs }}>
                  {REPORT_REASONS.map((r) => (
                    <Pressable
                      key={r}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: reason === r }}
                      onPress={() => setReason(r)}
                      style={[
                        styles.reason,
                        { borderColor: reason === r ? colors.primary : colors.border },
                        reason === r && { backgroundColor: colors.primarySoft },
                      ]}
                    >
                      <Icon
                        name={reason === r ? 'radio-button-on' : 'radio-button-off'}
                        color={reason === r ? colors.primary : colors.textMuted}
                      />
                      <Txt style={{ flex: 1 }}>{t(`report.${r}`)}</Txt>
                    </Pressable>
                  ))}
                </View>
                <Field label={t('report.note')} value={note} onChangeText={setNote} multiline maxLength={NOTE_MAX} />
                {problem && (
                  <Txt variant="small" tone="danger">
                    {t(problem === 'gone' ? 'report.gone' : 'report.failed')}
                  </Txt>
                )}
                <View style={styles.actions}>
                  <Button label={t('common.cancel')} kind="secondary" onPress={close} style={{ flex: 1 }} />
                  <Button label={t('report.send')} onPress={() => void send()} disabled={!reason} loading={sending} style={{ flex: 1 }} />
                </View>
              </ScrollView>
            </Pressable>
          </PopIn>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  sent: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: space.sm },
  backdrop: { flex: 1, justifyContent: 'center', padding: space.xl },
  sheetWrap: { maxWidth: 440, width: '100%', maxHeight: '100%', alignSelf: 'center' },
  sheet: { borderRadius: radius.lg, overflow: 'hidden', flexShrink: 1 },
  content: { padding: space.xl, gap: space.md },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    minHeight: 44,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  actions: { flexDirection: 'row', gap: space.md },
});
