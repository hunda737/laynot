import { useState } from 'react';
import { View } from 'react-native';

import { useT } from '@/i18n';
import { useGame } from '@/store/useGameStore';
import { useSession } from '@/store/useSessionStore';
import { space } from '@/theme/tokens';
import { ConfirmDialog } from './ConfirmDialog';
import { Button, Txt } from './ui';

/** "Delete my account", for a signed-in Live player. Also clears what this phone saved for them. */
export function DeleteAccount() {
  const { t } = useT();
  const signedIn = useSession((s) => s.status === 'ready');
  const deleteAccount = useSession((s) => s.deleteAccount);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'deleted' | 'failed' | null>(null);

  if (!signedIn && outcome !== 'deleted') return null;

  const confirm = async () => {
    setAsking(false);
    setBusy(true);
    setOutcome(null);
    try {
      await deleteAccount();
      useGame.getState().resetAll();
      setOutcome('deleted');
    } catch {
      setOutcome('failed');
    } finally {
      setBusy(false);
    }
  };

  if (outcome === 'deleted') {
    return (
      <Txt tone="muted" center>
        {t('account.deleted')}
      </Txt>
    );
  }

  return (
    <View style={{ gap: space.sm, marginTop: space.lg }}>
      <Button kind="ghost" icon="trash-outline" label={t('account.delete')} loading={busy} onPress={() => setAsking(true)} />
      {outcome === 'failed' && (
        <Txt variant="small" tone="danger" center>
          {t('account.deleteFailed')}
        </Txt>
      )}
      <ConfirmDialog
        visible={asking}
        title={t('account.deleteTitle')}
        body={t('account.deleteBody')}
        confirmLabel={t('account.deleteConfirm')}
        cancelLabel={t('common.cancel')}
        destructive
        onConfirm={() => void confirm()}
        onCancel={() => setAsking(false)}
      />
    </View>
  );
}
