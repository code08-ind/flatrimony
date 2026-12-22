/**
 * The chat header's "More options" (T5.8; FR-CHAT-06, 07; docs/06 §8.9, §14): Report, Block and
 * Unmatch. A report picks a reason (safety reasons also show 112), adds optional details and can
 * block too; blocking and unmatching ask first and say what the other member learns.
 */
import { useState, type ReactNode } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { randomUUID } from 'expo-crypto';
import { ENUMS, SAFETY_REASONS } from '@flatrimony/shared';
import { textStyle, theme } from '../theme';
import { useT } from '../useT';
import { PrimaryButton } from '../ui/buttons';
import { confirmAction } from '../ui/confirm';
import { DotsThreeVertical, Flag, Prohibit, UserMinus } from '../ui/icons';
import { KeyboardSpace } from '../ui/KeyboardSpace';
import { Notice } from '../ui/Notice';
import { blockMember, sendReport, unmatch } from './api';

/** How long "Thanks for telling us" stays before the sheet closes: long enough to read it. */
const SENT_SHOWN_MS = 3000;

type Reason = (typeof ENUMS.report_reason)[number];

/** What a report is about: the member, one of their rooms or one of their messages. */
export type ReportTarget = { type: 'user' | 'listing' | 'message'; id: string };
const REPORT_TITLE = {
  user: 'moderation.reportTitle',
  listing: 'moderation.reportRoomTitle',
  message: 'moderation.reportMessageTitle',
} as const;

export function ChatActions({
  matchId,
  otherId,
  name,
  open,
  listingId,
  onEnded,
}: {
  /** Absent on a profile that is not a match. */
  matchId?: string | undefined;
  otherId: string;
  name: string;
  /** Their room on this screen, which can be reported by itself. */
  listingId?: string | undefined;
  /** The chat is open (unmatch is offered only then). */
  open: boolean;
  /** The chat ended (blocked or unmatched): leave the screen. */
  onEnded: () => void;
}) {
  const { t, locale } = useT();
  const [menu, setMenu] = useState(false);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [error, setError] = useState(false);

  const block = async () => {
    setMenu(false);
    const yes = await confirmAction({
      title: t('moderation.blockTitle', { name }),
      message: t('moderation.blockBody', { name }),
      confirmLabel: t('moderation.blockConfirm'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    if (await blockMember(otherId)) onEnded();
    else setError(true);
  };

  const end = async () => {
    setMenu(false);
    const yes = await confirmAction({
      title: t('moderation.unmatchTitle', { name }),
      message: t('moderation.unmatchBody', { name }),
      confirmLabel: t('moderation.unmatchConfirm'),
      cancelLabel: t('common.cancel'),
    });
    if (!yes) return;
    if (matchId && (await unmatch(matchId))) onEnded();
    else setError(true);
  };

  return (
    <>
      <Pressable
        testID="chat-more"
        accessibilityRole="button"
        accessibilityLabel={t('moderation.menu', { name })}
        onPress={() => {
          setError(false);
          setMenu(true);
        }}
        style={styles.more}
        hitSlop={4}
      >
        <DotsThreeVertical size={24} color={theme.color.text.primary} weight="bold" />
      </Pressable>

      {error && (
        <View style={styles.errorFloat}>
          <Notice tone="error" message={t('moderation.error')} locale={locale} />
        </View>
      )}

      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(false)} accessible={false}>
          <View style={styles.sheet} testID="chat-actions" accessibilityViewIsModal>
            <View style={styles.sheetContent}>
              <Action
                testID="chat-report"
                icon={<Flag size={22} color={theme.semantic.status.error.fg} />}
                label={t('moderation.report', { name })}
                onPress={() => {
                  setMenu(false);
                  setReporting({ type: 'user', id: otherId });
                }}
              />
              {listingId && (
                <Action
                  testID="report-room"
                  icon={<Flag size={22} color={theme.semantic.status.error.fg} />}
                  label={t('moderation.reportRoom')}
                  onPress={() => {
                    setMenu(false);
                    setReporting({ type: 'listing', id: listingId });
                  }}
                />
              )}
              <Action
                testID="chat-block"
                icon={<Prohibit size={22} color={theme.semantic.status.error.fg} />}
                label={t('moderation.block', { name })}
                onPress={() => void block()}
              />
              {open && (
                <Action
                  testID="chat-unmatch"
                  icon={<UserMinus size={22} color={theme.color.text.primary} />}
                  label={t('moderation.unmatch')}
                  onPress={() => void end()}
                />
              )}
              <Action
                testID="chat-actions-close"
                label={t('moderation.close')}
                onPress={() => setMenu(false)}
              />
            </View>
          </View>
        </Pressable>
      </Modal>

      <ReportSheet
        open={reporting !== null}
        {...(reporting ? { target: reporting } : {})}
        name={name}
        matchId={matchId}
        otherId={otherId}
        onClose={() => setReporting(null)}
        onBlocked={() => {
          setReporting(null);
          onEnded();
        }}
      />
    </>
  );
}

function Action({
  label,
  icon,
  onPress,
  testID,
}: {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  testID: string;
}) {
  const { locale } = useT();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}
    >
      {icon}
      <Text style={[textStyle('body', locale), styles.primary]}>{label}</Text>
    </Pressable>
  );
}

export function ReportSheet({
  open,
  name,
  matchId,
  otherId,
  target = { type: 'user', id: otherId },
  blockByDefault = true,
  onClose,
  onBlocked,
}: {
  open: boolean;
  name: string;
  matchId?: string | undefined;
  otherId: string;
  target?: ReportTarget;
  /** Off between housemates: they still share a home, its bills and its chat. */
  blockByDefault?: boolean;
  onClose: () => void;
  onBlocked: () => void;
}) {
  const { t, locale } = useT();
  const [reason, setReason] = useState<Reason | null>(null);
  const [details, setDetails] = useState('');
  const [alsoBlock, setAlsoBlock] = useState(blockByDefault);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'form' | 'sent' | 'error' | 'pick' | 'blockFailed'>('form');
  // One key per report: a retry after a dropped answer never files it twice.
  const [key, setKey] = useState(() => randomUUID());

  const reset = () => {
    setReason(null);
    setDetails('');
    setAlsoBlock(blockByDefault);
    setState('form');
    setKey(randomUUID());
  };
  const close = (blocked: boolean) => {
    reset();
    if (blocked) onBlocked();
    else onClose();
  };

  const send = async () => {
    if (!reason) return setState('pick');
    if (busy) return;
    setBusy(true);
    const sent = await sendReport(
      {
        targetType: target.type,
        targetId: target.id,
        reason,
        ...(details.trim() ? { details: details.trim() } : {}),
        ...(matchId ? { matchId } : {}),
      },
      key,
    );
    const blocked = sent && alsoBlock ? await blockMember(otherId) : false;
    setBusy(false);
    if (!sent) return setState('error');
    // Reported, but the block asked for did not go through: say so and offer it again (never
    // let the member believe they are blocked when they are not).
    if (alsoBlock && !blocked) return setState('blockFailed');
    setState('sent');
    // Shown briefly, then the sheet closes (and the chat, if blocked).
    setTimeout(() => close(blocked), SENT_SHOWN_MS);
  };

  const retryBlock = async () => {
    if (busy) return;
    setBusy(true);
    const blocked = await blockMember(otherId);
    setBusy(false);
    if (blocked) {
      setState('sent');
      setTimeout(() => close(true), SENT_SHOWN_MS);
    }
  };

  /** A change after a failed send is a new report: a new key (the old one is spent). */
  const edited = () => {
    if (state === 'error') setKey(randomUUID());
  };

  const safety = reason !== null && (SAFETY_REASONS as readonly string[]).includes(reason);

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={() => close(false)}>
      <KeyboardSpace>
        <View style={styles.backdrop}>
          <View style={styles.sheet} testID="report-sheet" accessibilityViewIsModal>
            <ScrollView
              contentContainerStyle={styles.sheetContent}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[textStyle('h2', locale), styles.primary]} accessibilityRole="header">
                {t(REPORT_TITLE[target.type], { name })}
              </Text>
              {state === 'sent' ? (
                <Notice tone="info" message={t('moderation.sent')} locale={locale} />
              ) : state === 'blockFailed' ? (
                <>
                  <Notice tone="info" message={t('moderation.sent')} locale={locale} />
                  <Notice
                    tone="error"
                    message={t('moderation.blockFailed', { name })}
                    locale={locale}
                  />
                  <PrimaryButton
                    testID="report-retry-block"
                    label={t('moderation.block', { name })}
                    onPress={() => void retryBlock()}
                    busy={busy}
                    locale={locale}
                    trailingArrow={false}
                  />
                  <Pressable
                    testID="report-done"
                    accessibilityRole="button"
                    onPress={() => close(false)}
                    style={styles.cancel}
                  >
                    <Text style={[textStyle('label', locale), styles.link]}>
                      {t('moderation.close')}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Text style={[textStyle('body', locale), styles.muted]}>
                    {t('moderation.reportIntro', { name })}
                  </Text>
                  <View accessibilityRole="radiogroup" style={styles.reasons}>
                    {ENUMS.report_reason.map((r) => (
                      <Pressable
                        key={r}
                        testID={`reason-${r}`}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: reason === r }}
                        onPress={() => {
                          edited();
                          setReason(r);
                          setState('form');
                        }}
                        style={[styles.reason, reason === r && styles.reasonOn]}
                      >
                        <View style={[styles.radio, reason === r && styles.radioOn]} />
                        <Text style={[textStyle('body', locale), styles.primary]}>
                          {t(`moderation.reasons.${r}`)}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  {safety && (
                    <Notice tone="error" message={t('moderation.danger')} locale={locale} />
                  )}
                  <Text style={[textStyle('label', locale), styles.primary]}>
                    {t('moderation.details')}
                  </Text>
                  <TextInput
                    testID="report-details"
                    value={details}
                    onChangeText={(v) => {
                      edited();
                      setDetails(v);
                    }}
                    maxLength={1000}
                    multiline
                    accessibilityLabel={t('moderation.details')}
                    style={[textStyle('body', locale), styles.input]}
                  />
                  <View style={styles.switchRow}>
                    <Text style={[textStyle('body', locale), styles.primary, styles.flex]}>
                      {t('moderation.alsoBlock', { name })}
                    </Text>
                    <Switch
                      testID="report-also-block"
                      accessibilityLabel={t('moderation.alsoBlock', { name })}
                      value={alsoBlock}
                      onValueChange={setAlsoBlock}
                      trackColor={{
                        true: theme.color.brand.primary,
                        false: theme.color.border.strong,
                      }}
                      thumbColor={theme.color.white}
                    />
                  </View>
                  {state === 'pick' && (
                    <Notice tone="error" message={t('moderation.pickReason')} locale={locale} />
                  )}
                  {state === 'error' && (
                    <Notice tone="error" message={t('moderation.error')} locale={locale} />
                  )}
                  <PrimaryButton
                    testID="report-send"
                    label={t('moderation.send')}
                    onPress={() => void send()}
                    busy={busy}
                    locale={locale}
                    trailingArrow={false}
                  />
                  <Pressable
                    testID="report-cancel"
                    accessibilityRole="button"
                    onPress={() => close(false)}
                    style={styles.cancel}
                  >
                    <Text style={[textStyle('label', locale), styles.link]}>
                      {t('common.cancel')}
                    </Text>
                  </Pressable>
                </>
              )}
            </ScrollView>
          </View>
        </View>
      </KeyboardSpace>
    </Modal>
  );
}

const styles = StyleSheet.create({
  primary: { color: theme.color.text.primary },
  muted: { color: theme.color.text.secondary },
  link: { color: theme.color.brand.primary },
  flex: { flex: 1 },
  more: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  errorFloat: { position: 'absolute', top: 64, left: 16, right: 16, zIndex: 5 },
  backdrop: { flex: 1, backgroundColor: 'rgba(23,19,31,0.55)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: theme.color.bg.surface,
    borderTopLeftRadius: theme.radius.xl,
    borderTopRightRadius: theme.radius.xl,
    maxHeight: '92%',
  },
  sheetContent: { padding: theme.space['6'], gap: theme.space['3'] },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    minHeight: 52,
    paddingHorizontal: theme.space['2'],
    borderRadius: theme.radius.md,
  },
  pressed: { backgroundColor: theme.color.bg.app },
  reasons: { gap: theme.space['2'] },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space['3'],
    minHeight: 48,
    paddingHorizontal: theme.space['3'],
    borderRadius: theme.radius.md,
    backgroundColor: theme.color.bg.app,
  },
  reasonOn: { backgroundColor: theme.color.brand.primarySubtle },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: theme.color.border.strong,
  },
  radioOn: { borderColor: theme.color.brand.primary, backgroundColor: theme.color.brand.primary },
  input: {
    minHeight: 88,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    padding: theme.space['3'],
    backgroundColor: theme.color.bg.app,
    color: theme.color.text.primary,
    textAlignVertical: 'top',
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space['3'], minHeight: 48 },
  cancel: { minHeight: 48, alignItems: 'center', justifyContent: 'center' },
});
