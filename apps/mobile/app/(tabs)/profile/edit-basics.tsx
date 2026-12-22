import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { parseCourseEnd, todayIst, type CourseEndProblem } from '@flatrimony/client';
import type { MessageKey } from '@flatrimony/i18n';
import { humanText, LIMITS, MePatch } from '@flatrimony/shared';
import { useMe } from '../../../src/me';
import { EditScreen } from '../../../src/profile/EditScreen';
import { LANGUAGE_CODES, languageName, sameSet, toggleLanguage } from '../../../src/profile/logic';
import { useProfileSave } from '../../../src/profile/save';
import { textStyle, theme } from '../../../src/theme';
import { useT } from '../../../src/useT';
import { Notice } from '../../../src/ui/Notice';
import { ChoiceChip, onboardingStyles } from '../../../src/ui/onboarding';

const NAME = humanText(LIMITS.displayNameMaxChars);
const BIO = MePatch.shape.bio;
const COLLEGE = humanText(LIMITS.collegeNameMaxChars);
const COURSE_END_ERROR: Record<CourseEndProblem, MessageKey> = {
  incomplete: 'profile.basics.courseEndIncomplete',
  invalid: 'profile.basics.courseEndInvalid',
  out_of_range: 'profile.basics.courseEndRange',
};

/**
 * Basics: first name, bio and languages (FR-BIO-01; PATCH /me); for students, the college and the
 * course end (FR-BIO-09). Date of birth is not editable.
 */
export default function EditBasics() {
  const { t, locale } = useT();
  const { me } = useMe();
  const saving = useProfileSave();
  const [name, setName] = useState(me?.displayName ?? '');
  const [bio, setBio] = useState(me?.bio ?? '');
  const [languages, setLanguages] = useState<string[]>(me?.languages ?? []);
  const [atMax, setAtMax] = useState(false);
  const [college, setCollege] = useState(me?.collegeName ?? '');
  const [endYear0, endMonth0] = (me?.courseEndDate ?? '').split('-');
  const [endMonth, setEndMonth] = useState(endMonth0 ? String(Number(endMonth0)) : '');
  const [endYear, setEndYear] = useState(endYear0 ?? '');
  if (!me) return null;

  const isStudent = me.category === 'student';
  const collegeValue = college.trim() === '' ? null : college.trim();
  const collegeOk = collegeValue === null || COLLEGE.safeParse(collegeValue).success;
  const today = todayIst(Date.now());
  const courseEnd =
    endMonth.trim() === '' && endYear.trim() === ''
      ? null
      : parseCourseEnd(endMonth.trim(), endYear.trim(), today);
  const courseEndOk = courseEnd === null || courseEnd.ok;
  const courseEndValue = courseEnd?.ok ? courseEnd.iso : null;
  const studiesDirty =
    isStudent &&
    (collegeValue !== (me.collegeName ?? null) ||
      (courseEndOk && courseEndValue !== (me.courseEndDate ?? null)));

  const nameOk = NAME.safeParse(name).success;
  const bioValue = bio.trim() === '' ? null : bio;
  const bioOk = BIO.safeParse(bioValue).success;
  const dirty =
    name !== me.displayName ||
    bioValue !== (me.bio ?? null) ||
    !sameSet(languages, me.languages) ||
    studiesDirty;
  // Saved languages the editor does not list stay visible, so they can be removed.
  const shown = [
    ...LANGUAGE_CODES,
    ...me.languages.filter((c) => !LANGUAGE_CODES.includes(c as never)),
  ];
  const toggle = (code: string) => {
    const next = toggleLanguage(languages, code);
    setAtMax(next === null);
    if (next) setLanguages(next);
  };

  return (
    <EditScreen
      title={t('profile.basics.title')}
      busy={saving.busy}
      error={saving.error}
      dirty={dirty}
      saved={saving.saved}
      canSave={
        nameOk &&
        bioOk &&
        languages.length <= LIMITS.languagesMax &&
        (!isStudent || (collegeOk && courseEndOk))
      }
      onSave={() =>
        void saving.save('/me', 'PATCH', {
          displayName: NAME.parse(name),
          bio: bioValue,
          languages,
          ...(isStudent ? { collegeName: collegeValue, courseEndDate: courseEndValue } : {}),
        })
      }
    >
      <View style={onboardingStyles.card}>
        <Text style={[textStyle('label', locale), styles.label]}>
          {t('profile.basics.nameLabel')}
        </Text>
        <TextInput
          value={name}
          onChangeText={setName}
          accessibilityLabel={t('profile.basics.nameLabel')}
          autoComplete="given-name"
          maxLength={LIMITS.displayNameMaxChars}
          style={[textStyle('bodyLg', locale), styles.input]}
        />
        {!nameOk && (
          <Notice
            tone="error"
            locale={locale}
            message={t(
              name.trim() === '' ? 'profile.basics.nameRequired' : 'onboarding.about.nameInvalid',
            )}
          />
        )}
        <Text style={[textStyle('caption', locale), styles.label]}>
          {t(me.isIdentityVerified ? 'profile.basics.dobVerified' : 'profile.basics.dobNote')}
        </Text>
      </View>

      <View style={onboardingStyles.card}>
        <Text style={[textStyle('label', locale), styles.label]}>
          {t('profile.basics.bioLabel')}
        </Text>
        <TextInput
          value={bio}
          onChangeText={setBio}
          accessibilityLabel={t('profile.basics.bioLabel')}
          placeholder={t('profile.basics.bioPlaceholder')}
          placeholderTextColor={theme.color.text.disabled}
          multiline
          maxLength={LIMITS.bioMaxChars + 100}
          style={[textStyle('body', locale), styles.input, styles.bio]}
        />
        <Text
          style={[
            textStyle('caption', locale),
            { color: bioOk ? theme.color.text.secondary : theme.color.danger, textAlign: 'right' },
          ]}
          accessibilityLiveRegion="polite"
        >
          {t('profile.basics.bioCount', {
            count: [...bio.trim()].length,
            max: LIMITS.bioMaxChars,
          })}
        </Text>
      </View>

      <View style={onboardingStyles.card}>
        <Text style={[textStyle('label', locale), styles.label]}>
          {t('profile.basics.languages')}
        </Text>
        <View style={onboardingStyles.chipWrap}>
          {shown.map((code) => (
            <ChoiceChip
              key={code}
              multiple
              label={languageName(t, code)}
              selected={languages.includes(code)}
              onPress={() => toggle(code)}
              locale={locale}
            />
          ))}
        </View>
        {atMax && (
          <Notice
            tone="info"
            locale={locale}
            message={t('profile.basics.languagesMax', { max: LIMITS.languagesMax })}
          />
        )}
      </View>

      {isStudent && (
        <View style={onboardingStyles.card} testID="studies">
          <Text style={[textStyle('h3', locale), styles.title]} accessibilityRole="header">
            {t('profile.basics.studies')}
          </Text>
          <Text style={[textStyle('caption', locale), styles.label]}>
            {t('profile.basics.studiesNote')}
          </Text>
          <Text style={[textStyle('label', locale), styles.label]}>
            {t('profile.basics.college')}
          </Text>
          <TextInput
            value={college}
            onChangeText={setCollege}
            accessibilityLabel={t('profile.basics.college')}
            placeholder={t('profile.basics.collegePlaceholder')}
            placeholderTextColor={theme.color.text.disabled}
            maxLength={LIMITS.collegeNameMaxChars + 20}
            testID="college-name"
            style={[textStyle('bodyLg', locale), styles.input]}
          />
          {!collegeOk && (
            <Notice
              tone="error"
              locale={locale}
              message={t('profile.basics.collegeInvalid', { max: LIMITS.collegeNameMaxChars })}
            />
          )}
          <Text style={[textStyle('label', locale), styles.label]}>
            {t('profile.basics.courseEnd')}
          </Text>
          <View style={styles.dateRow}>
            <TextInput
              value={endMonth}
              onChangeText={(v) => setEndMonth(v.replace(/\D/g, '').slice(0, 2))}
              placeholder={t('profile.basics.month')}
              placeholderTextColor={theme.color.text.disabled}
              accessibilityLabel={t('profile.basics.monthLabel')}
              keyboardType="number-pad"
              testID="course-end-month"
              style={[textStyle('bodyLg', locale), styles.input, styles.datePart]}
            />
            <TextInput
              value={endYear}
              onChangeText={(v) => setEndYear(v.replace(/\D/g, '').slice(0, 4))}
              placeholder={t('profile.basics.year')}
              placeholderTextColor={theme.color.text.disabled}
              accessibilityLabel={t('profile.basics.yearLabel')}
              keyboardType="number-pad"
              testID="course-end-year"
              style={[textStyle('bodyLg', locale), styles.input, styles.dateYear]}
            />
          </View>
          {courseEnd && !courseEnd.ok && (
            <Notice
              tone="error"
              locale={locale}
              message={t(COURSE_END_ERROR[courseEnd.problem], {
                from: Number(today.slice(0, 4)) - 1,
                to: Number(today.slice(0, 4)) + 8,
              })}
            />
          )}
        </View>
      )}
    </EditScreen>
  );
}

const styles = StyleSheet.create({
  label: { color: theme.color.text.secondary },
  input: {
    minHeight: 52,
    borderRadius: theme.radius.md,
    borderWidth: 1,
    borderColor: theme.color.border.strong,
    paddingHorizontal: theme.space['4'],
    color: theme.color.text.primary,
    backgroundColor: theme.color.bg.app,
  },
  bio: { minHeight: 120, paddingTop: theme.space['3'], textAlignVertical: 'top' },
  title: { color: theme.color.text.primary },
  dateRow: { flexDirection: 'row', gap: theme.space['3'] },
  // minWidth 0: text inputs otherwise keep their intrinsic width and overflow the row (web).
  datePart: { flex: 1, minWidth: 0, textAlign: 'center' },
  dateYear: { flex: 1.6, minWidth: 0, textAlign: 'center' },
});
