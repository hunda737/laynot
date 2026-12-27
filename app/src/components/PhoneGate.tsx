import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { pickLanguage } from '@/components/TelegramBridge';
import { Button, Txt } from '@/components/ui';
import { useT, type StringKey } from '@/i18n';
import type { Me } from '@/services/api/contracts';
import { haptic } from '@/services/haptics';
import { botChatLink, openTelegram } from '@/services/telegram';
import { sharePhone, type ShareResult } from '@/services/telegramProfile';
import { refreshUser } from '@/store/useSessionStore';
import { space } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

const NOTES: Record<Exclude<ShareResult, 'saved'>, StringKey> = {
  declined: 'phoneGate.declined',
  unsupported: 'phoneGate.unsupported',
  pending: 'tgProfile.pending',
};

/**
 * Shown instead of the whole app until a Telegram player has shared their phone number. The bot asks first,
 * but an invite link opens the app without passing through the chat. Not inside the navigator, so it uses no
 * router, and the invite is still there when this closes.
 */
export function PhoneGate({ user }: { user: Me }) {
  const { colors } = useTheme();
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<StringKey | null>(null);
  const gone = useRef(false);

  // They may share it in the chat with the bot instead: notice when they come back.
  useEffect(() => {
    gone.current = false;
    pickLanguage();
    const timer = setInterval(() => void refreshUser(), 5000);
    return () => {
      gone.current = true;
      clearInterval(timer);
    };
  }, []);

  const share = async () => {
    setBusy(true);
    setNote(null);
    try {
      const result = await sharePhone(user, {}, { stopped: () => gone.current });
      if (result === 'saved') haptic.success();
      else if (!gone.current) setNote(NOTES[result]);
    } finally {
      if (!gone.current) setBusy(false);
    }
  };

  const chat = botChatLink();
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <Txt variant="title" style={styles.center}>
        {t('phoneGate.title')}
      </Txt>
      <Txt tone="muted" style={styles.center}>
        {t('phoneGate.body')}
      </Txt>
      {busy && (
        <Txt tone="muted" style={styles.center}>
          {t('tgProfile.waiting')}
        </Txt>
      )}
      {note && (
        <Txt tone={note === 'tgProfile.pending' ? 'muted' : 'danger'} style={styles.center}>
          {t(note)}
        </Txt>
      )}
      <View style={styles.buttons}>
        <Button label={t('tgProfile.share')} icon="call" onPress={() => void share()} loading={busy} />
        {note && note !== 'phoneGate.declined' && chat && (
          <Button label={t('phoneGate.openChat')} kind="secondary" onPress={() => openTelegram(chat)} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.md },
  center: { textAlign: 'center' },
  buttons: { alignSelf: 'stretch', gap: space.sm, marginTop: space.md },
});
