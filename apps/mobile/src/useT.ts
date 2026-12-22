import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getMessage, t as format, type Locale, type MessageKey } from '@flatrimony/i18n';

/**
 * Translations through the shared ICU formatter (packages/i18n), so mobile and web render the same
 * messages. i18next only tracks the current language and re-renders on change.
 */
export function useT() {
  const { i18n } = useTranslation();
  const locale: Locale = i18n.language === 'hi' ? 'hi' : 'en';
  // The same functions until the language changes, as on the website: effects and callbacks may
  // depend on them without running again on every render.
  const t = useCallback(
    (key: MessageKey, values?: Record<string, string | number>) => format(locale, key, values),
    [locale],
  );
  /** The untouched message, for strings with rich-text tags (rendered by parseRich). */
  const raw = useCallback((key: MessageKey) => getMessage(locale, key), [locale]);
  return { locale, t, raw };
}
