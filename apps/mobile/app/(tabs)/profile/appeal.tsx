import { useState } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { MessageKey } from '@flatrimony/i18n';
import { sendAppeal } from '../../../src/notifications/api';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { BackButton, PrimaryButton } from '../../../src/ui/buttons';
import { Notice } from '../../../src/ui/Notice';
import { Screen } from '../../../src/ui/Screen';

const MAX_CHARS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Appeal a moderation decision on the member's own account (PRD §9.4: once per action, reviewed
 * by a different moderator). Opened from the decision's notification, which carries the action's
 * id; the API checks the action is the member's.
 */
export default function AppealScreen() {
  const { t, locale } = useT();
  const { actionId } = useLocalSearchParams<{ actionId?: string }>();
  const valid = typeof actionId === 'string' && UUID.test(actionId);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ tone: 'error' | 'info'; key: MessageKey } | null>(
    valid ? null : { tone: 'error', key: 'appeal.gone' },
  );
  const [done, setDone] = useState(false);

  const send = async () => {
    if (!valid || busy) return;
    if (message.trim().length === 0) return setOutcome({ tone: 'error', key: 'appeal.tooShort' });
    setBusy(true);
    const r = await sendAppeal(actionId, message.trim());
    setBusy(false);
    if (r.ok) {
      setDone(true);
      return setOutcome({ tone: 'info', key: 'appeal.sent' });
    }
    if (r.status === 409) {
      setDone(true);
      return setOutcome({ tone: 'info', key: 'appeal.already' });
    }
    if (r.status === 404) {
      setDone(true);
      return setOutcome({ tone: 'error', key: 'appeal.gone' });
    }
    setOutcome({ tone: 'error', key: 'appeal.error' });
  };

  return (
    <Screen>
      <BackButton
        label={t('common.back')}
        onPress={() =>
          router.canGoBack() ? router.back() : router.replace('/profile/notifications')
        }
      />
      <Text style={textStyle('display', locale)} accessibilityRole="header">
        {t('appeal.title')}
      </Text>
      <Text style={[textStyle('body', locale), styles.secondary]}>{t('appeal.intro')}</Text>
      {!done && valid && (
        <>
          <Text style={[textStyle('label', locale), styles.primary]}>{t('appeal.message')}</Text>
          <TextInput
            style={[textStyle('body', locale), styles.input]}
            value={message}
            onChangeText={(v) => {
              setMessage(v);
              if (outcome?.key === 'appeal.tooShort') setOutcome(null);
            }}
            multiline
            maxLength={MAX_CHARS}
            accessibilityLabel={t('appeal.message')}
            testID="appeal-message"
          />
          <PrimaryButton
            label={t('appeal.send')}
            onPress={() => void send()}
            locale={locale}
            busy={busy}
            trailingArrow={false}
            testID="appeal-send"
          />
        </>
      )}
      {outcome && <Notice tone={outcome.tone} message={t(outcome.key)} locale={locale} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  secondary: { color: theme.color.text.secondary },
  input: {
    minHeight: 120,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.color.border.default,
    padding: theme.space['3'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.surface,
    textAlignVertical: 'top',
  },
});
