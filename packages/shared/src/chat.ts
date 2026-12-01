/**
 * Chat content checks (FR-CHAT-03, 05; docs/05 §8.10): what the API does to a message before it is
 * stored.
 *
 *   * In a chat's first 5 messages, phone numbers, UPI IDs, email addresses and links are masked
 *     (numbers stay hidden until both share them, FR-CHAT-03; scammers move people off the app
 *     early). The sender is told that something was hidden.
 *   * Scam and broker phrases ("advance token", "pay to reserve", "brokerage", "visit charges"…, in
 *     English, Hindi and Hinglish) and a UPI ID in those first messages flag the message: the
 *     recipient sees a warning and a broker signal is recorded. Flagging never blocks the message
 *     and never tells the sender.
 *
 * Plain functions with no I/O, so the API, the apps and the tests share one rule.
 */

/** Messages at the start of a chat whose contact details are masked (FR-CHAT-05). */
export const EARLY_MESSAGES = 5;
export const MASK = '•••';

export type ContentReason = 'phone' | 'upi' | 'email' | 'link' | 'scam_phrase';

export interface ContentCheck {
  /** The body to store: masked when contact details appeared early. */
  body: string;
  /** Something was hidden (the sender's app says so). */
  masked: boolean;
  /** The recipient sees a warning (FR-CHAT-05). */
  flagged: boolean;
  /** What fired, for the broker signal (never the text itself). */
  reasons: ContentReason[];
}

// Indian mobile numbers, however they are written: +91 / 91 / 0 prefixes, spaces, dots, dashes and
// brackets between digits ("98765 43210", "+91-98765-43210", "9 8 7 6 5 4 3 2 1 0").
const PHONE = /(?:\+?\s*9\s*1[\s.()-]*|\b0[\s.()-]*)?(?<!\d)[6-9](?:[\s.()-]*\d){9}(?!\d)/g;
// UPI IDs: name@handle with a known payments handle (okaxis, ybl, paytm, upi…) or any short handle
// without a dot (emails have a domain with a dot).
const UPI = /\b[a-z0-9][a-z0-9._-]{1,63}@(?:[a-z]{2,20})\b(?!\.[a-z])/gi;
const EMAIL = /\b[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi;
// Links: a scheme, www., or a domain on a common top-level domain (wa.me, bit.ly, t.me…).
const LINK =
  /\b(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|in|me|ly|co|link|app|io|net|org|xyz|site|online|gl)(?:\/\S*)?\b/gi;

// Scam and broker phrases. Matched on a normalised copy (lower case, separators collapsed), so
// "Advance-Token", "advance  token" and "ADVANCE TOKEN" all count.
const SCAM_PHRASES: RegExp[] = [
  /\badvance\s*(?:token|payment|amount|money|rent|bhejo|de\s*do|dena)\b/,
  /\btoken\s*(?:amount|money|advance|de\s*do|dena|bhejo|pay)\b/,
  /\bpay\s*(?:to|for|before)\s*(?:reserve|book|block|hold|visit|confirm)/,
  /\b(?:booking|blocking|reservation|registration|visit(?:ing)?)\s*(?:fee|fees|charge|charges|amount)\b/,
  /\bbrok(?:er|erage|rage)\b|\bdala+l(?:i)?\b|\bcommis+ion\b/,
  /\b(?:send|transfer)\s*(?:the\s*)?(?:money|amount|payment|deposit)\b/,
  /\b(?:pay|send|transfer)\s*(?:on|via|by|through)?\s*(?:upi|gpay|google\s*pay|phonepe|paytm)\b/,
  /\bdeposit\s*(?:first|before|pehle)\b|\bpehle\s*(?:payment|paise|deposit)\b/,
  // Hindi (Devanagari)
  /टोकन|एडवांस|ब्रोकर|ब्रोकरेज|दलाल|दलाली|कमीशन|कमिशन|पहले\s*पैसे|बुकिंग\s*(?:फीस|चार्ज)/,
];

const normalise = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_\-–—.,:;!?'"`*~]+/g, ' ')
    .replace(/\s+/g, ' ');

/** True when the text uses a scam or broker phrase. */
export const hasScamPhrase = (text: string): boolean => {
  const n = normalise(text);
  return SCAM_PHRASES.some((re) => re.test(n));
};

/**
 * Checks one message. `early` is true while the chat has fewer than EARLY_MESSAGES messages before
 * this one (system messages do not count).
 */
export function checkMessage(text: string, { early }: { early: boolean }): ContentCheck {
  const reasons = new Set<ContentReason>();
  let body = text;
  const hide = (re: RegExp, reason: ContentReason) => {
    body = body.replace(re, () => {
      reasons.add(reason);
      return MASK;
    });
  };
  if (early) {
    // Emails before UPI (an email is not a UPI ID), links last (an email's domain is not a link).
    hide(EMAIL, 'email');
    hide(UPI, 'upi');
    hide(LINK, 'link');
    hide(PHONE, 'phone');
  }
  if (hasScamPhrase(text)) reasons.add('scam_phrase');
  return {
    body,
    masked: body !== text,
    flagged: reasons.has('scam_phrase') || reasons.has('upi'),
    reasons: [...reasons],
  };
}
