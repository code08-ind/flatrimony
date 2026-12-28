/** The email that carries a one-time code (sign-in, a change of address, a ban appeal). */
import { t, type Locale } from '@flatrimony/i18n';

export type CodeEmailKind = 'sign_in' | 'change' | 'appeal';

const SUBJECT = {
  sign_in: 'email.code.signIn.subject',
  change: 'email.code.change.subject',
  appeal: 'email.code.appeal.subject',
} as const;
const LEAD = {
  sign_in: 'email.code.signIn.lead',
  change: 'email.code.change.lead',
  appeal: 'email.code.appeal.lead',
} as const;

/** `code` is always six digits (checked by the callers), so the HTML needs no escaping. */
export function codeEmail(locale: Locale, kind: CodeEmailKind, code: string) {
  const lead = t(locale, LEAD[kind]);
  const expiry = t(locale, 'email.code.expiry');
  const ignore = t(locale, 'email.code.ignore');
  return {
    subject: t(locale, SUBJECT[kind], { code }),
    text: `${lead}\n\n${code}\n\n${expiry}\n${ignore}\n\nFlatrimony`,
    html:
      `<div lang="${locale}" style="font-family:sans-serif;font-size:16px;line-height:1.5">` +
      `<p>${lead}</p><p style="font-size:32px;font-weight:700;letter-spacing:6px">${code}</p>` +
      `<p>${expiry}<br>${ignore}</p><p>Flatrimony</p></div>`,
  };
}
