/**
 * Chat content checks (FR-CHAT-03, 05; docs/05 §8.10): what the API does to a message before it is
 * stored.
 *
 *   * Until both members have written 5 messages each, phone numbers, UPI IDs, email addresses,
 *     links and social handles are masked (numbers stay hidden until both share them, FR-CHAT-03;
 *     scammers move people off the app early). The sender is told that something was hidden.
 *   * Scam and broker phrases ("advance token", "pay to reserve", "brokerage", "visit charges"…, in
 *     English, Hindi and Hinglish) and a UPI ID in those first messages flag the message: the
 *     recipient sees a warning and a broker signal is recorded. Flagging never blocks the message
 *     and never tells the sender.
 *
 * Plain functions with no I/O, so the API, the apps and the tests share one rule.
 */

/** Contact details stay masked until both members have written this many messages (FR-CHAT-05). */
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

// Separators people put between the digits of a number. A comma counts only straight between
// digits ("98765,43210"), so a list of amounts ("9000, 12000") is not a number.
const SEP = String.raw`(?:[\s.()\/_-]|,(?=\d))*`;
// Phone numbers, however they are written: a mobile (6–9 and 9 more digits), with or without +91,
// 91 or 0 in front, and any landline written with its 0 or +91 (STD code and number, 10 digits).
// The leading lookbehind sits before the prefix, so "+919876543210" and "098765 43210" match too.
const PHONE = new RegExp(
  String.raw`(?<!\d)(?:(?:\+\s*)?9\s*1${SEP}0?|0)${SEP}[1-9](?:${SEP}\d){9}(?!\d)|(?<!\d)[6-9](?:${SEP}\d){9}(?!\d)`,
  'g',
);
// A number spelled out, word by word or mixed with digits: English ("nine eight seven…", "double
// five"), Hinglish ("nau aath saat…") and Hindi ("नौ आठ सात…"). Eight tokens or more, at least two
// of them words (all digits is PHONE's job). Lookarounds instead of \b: \b knows no Devanagari.
const NUMBER_WORDS = [
  'zero',
  'oh',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'double',
  'triple',
  'shunya',
  'ek',
  'do',
  'teen',
  'tin',
  'char',
  'chaar',
  'paanch',
  'panch',
  'chhe',
  'chhah',
  'che',
  'saat',
  'sat',
  'aath',
  'ath',
  'nau',
  'शून्य',
  'एक',
  'दो',
  'तीन',
  'चार',
  'पांच',
  'पाँच',
  'छह',
  'छः',
  'सात',
  'आठ',
  'नौ',
];
const NUMBER_TOKEN = String.raw`(?<![\p{L}\p{M}\p{N}])(?:\d{1,5}|${NUMBER_WORDS.join('|')})(?![\p{L}\p{M}\p{N}])`;
const SPELLED_NUMBER = new RegExp(
  String.raw`${NUMBER_TOKEN}(?:[\s,.-]*${NUMBER_TOKEN}){7,}`,
  'giu',
);
const fewNumberWords = (match: string) =>
  match.split(/[\s,.-]+/u).filter((t) => t && !/^\d+$/.test(t)).length < 2;
// UPI IDs: name@handle, where the handle is a known UPI app or bank handle (an "@" between words,
// like "me@night", is not one; an email has a domain with a dot and is matched first).
const UPI_HANDLES = [
  'upi',
  'ybl',
  'ibl',
  'axl',
  'apl',
  'yapl',
  'rapl',
  'paytm',
  'pthdfc',
  'ptsbi',
  'ptaxis',
  'ptyes',
  'okaxis',
  'okhdfcbank',
  'okicici',
  'oksbi',
  'axisbank',
  'axisb',
  'hdfcbank',
  'icici',
  'sbi',
  'kotak',
  'kmbl',
  'pnb',
  'boi',
  'barodampay',
  'idfcbank',
  'idfcfirst',
  'idbi',
  'yesbank',
  'yesg',
  'ikwik',
  'freecharge',
  'jupiteraxis',
  'fbl',
  'federal',
  'indus',
  'unionbank',
  'cnrb',
  'dbs',
  'rbl',
  'waaxis',
  'wahdfcbank',
  'wasbi',
  'waicici',
  'superyes',
  'naviaxis',
  'abfspay',
  'timecosmos',
  'airtel',
  'jio',
  'allbank',
  'aubank',
  'kbl',
  'kvb',
  'cub',
  'sib',
  'equitas',
  'fino',
  'mahb',
  'uco',
  'centralbank',
  'psb',
  'dcb',
  'hsbc',
  'scb',
  'citi',
  'slice',
  'postbank',
  'indianbank',
  'iob',
];
const UPI = new RegExp(
  String.raw`\b[a-z0-9][a-z0-9._-]{1,63}@(?:${UPI_HANDLES.join('|')})\b(?!\.[a-z])`,
  'gi',
);
const EMAIL = /\b[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi;
// An email written to dodge filters: "rahul [at] gmail [dot] com".
const SPELLED_EMAIL =
  /\b[a-z0-9._-]+\s*[[(]\s*at\s*[\])]\s*[a-z0-9-]+\s*[[(]\s*dot\s*[\])]\s*[a-z]{2,}\b/gi;
// Links: a scheme, www., or a domain on a common top-level domain (wa.me, bit.ly, t.me…). The
// top-level domain must be lower case, so a missing space after a full stop ("good.Me too",
// "Bangalore.In March") is not a link.
const LINK =
  /\b(?:[hH][tT][tT][pP][sS]?:\/\/|[wW]{3}\.)\S+|\b[A-Za-z0-9-]+\.(?:com|in|me|ly|co|link|app|io|net|org|xyz|site|online|gl)(?:\/\S*)?\b/g;
// Social handles: "@flatdealsgurgaon", "insta pe @priya.flats", "ig: priya_flats".
const HANDLE =
  /(?<![\w.@])@[a-z0-9._]{3,30}\b|\b(?:ig|insta(?:gram)?|snap(?:chat)?|telegram|tg)\s*(?::|pe|par|id|handle)\s*@?[a-z0-9._]{3,30}\b/gi;

// Scam and broker phrases. Matched on a normalised copy (lower case, separators collapsed), so
// "Advance-Token", "advance  token" and "ADVANCE TOKEN" all count.
const SCAM_PHRASES: RegExp[] = [
  // ("advance rent" alone is ordinary: owners do ask for a month in advance at move-in.)
  /\badvance\s*(?:token|payment|amount|money|bhejo|bhej\s*do|bhejna|de\s*do|dena|transfer)\b/,
  /\btoken\s*(?:amount|money|advance|de\s*do|dena|bhejo|bhej\s*do|bhejna|pay|transfer)\b/,
  /\b(?:paise|paisa|amount|payment|money)\s*(?:bhejo|bhej\s*do|bhejna|bhej\s*dena|transfer\s*karo|daal\s*do)\b/,
  /\b(?:gpay|google\s*pay|phonepe|phone\s*pe|paytm|upi)\s*(?:kar\s*do|kardo|karo|kar\s*dena|karna|pe\s*bhejo|me\s*bhejo)\b/,
  /\btransfer\s*(?:rs\s*|₹\s*|inr\s*)?\d/,
  /\bqr\s*(?:code)?\b.*\b(?:pay|payment|scan)\b|\bscan\s*(?:kar\w*|and|karke)?\s*(?:pay|payment)\b/,
  /\b(?:booking|block|reserve|hold)\s*(?:karne\s*)?ke\s*liye\s*(?:rs\s*|₹\s*)?\d/,
  /\bpay\s*(?:to|for|before)\s*(?:reserve|book|block|hold|visit|confirm)/,
  /\b(?:booking|blocking|reservation|registration|visit(?:ing)?)\s*(?:fee|fees|charge|charges|amount)\b/,
  /\bbrok(?:er|erage|rage)\b|\bdala+l(?:i)?\b|\bcom+is+ion\b/,
  /\b(?:send|transfer)\s*(?:me\s*)?(?:the\s*)?(?:money|amount|payment|deposit)\b/,
  /\b(?:pay|send|transfer)\s*(?:on|via|by|through)?\s*(?:upi|gpay|google\s*pay|phonepe|paytm)\b/,
  /\bdeposit\s*(?:first|before|pehle)\b|\bpehle\s*(?:payment|paise|deposit)\b/,
  // Hindi (Devanagari)
  /टोकन|एडवांस|ब्रोकर|ब्रोकरेज|दलाल|दलाली|कमीशन|कमिशन|पहले\s*पैसे|बुकिंग\s*(?:फीस|चार्ज)/,
];
// An honest "no brokerage" is not a broker: denied broker words are taken out before matching.
const DENIED_BROKERAGE = [
  /\b(?:no|zero|without|bina|nil|free\s*of|0)\s*(?:brokerage|brokrage|broker|brokers|dalali|dalal|commission)\b/g,
  /\b(?:not|never|na)\s*(?:a\s*|an\s*)?(?:broker|dalal|agent)\b/g,
  /\b(?:brokerage|brokrage|broker|dalali|commission)\s*(?:free|nahi|nahin|nil|not\s*required|nahi\s*hai)\b/g,
  /(?:बिना|नो|ज़ीरो|जीरो|कोई)\s*(?:ब्रोकरेज|ब्रोकर|दलाली|दलाल|कमीशन)(?:\s*नहीं)?/g,
  /(?:ब्रोकरेज|ब्रोकर|दलाली|कमीशन)\s*(?:नहीं|नही|फ्री)/g,
];

// Invisible characters people slip into words and numbers to dodge filters (zero-width spaces and
// joiners, soft hyphens, direction marks and overrides, the BOM).
const INVISIBLE = new Set([
  0x00ad, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
]);
const withoutInvisible = (s: string) =>
  [...s].filter((ch) => !INVISIBLE.has(ch.charCodeAt(0))).join('');

const normalise = (s: string) =>
  withoutInvisible(s)
    .normalize('NFKC')
    .toLowerCase()
    // "br0kerage", "c0mmission": digits standing in for letters inside a word.
    .replace(/(?<=[a-z])0(?=[a-z])/g, 'o')
    .replace(/(?<=[a-z])1(?=[a-z])/g, 'i')
    .replace(/[_\-–—.,:;!?'"`*~]+/g, ' ')
    .replace(/\s+/g, ' ');

/** True when the text uses a scam or broker phrase (an honest "no brokerage" does not count). */
export const hasScamPhrase = (text: string): boolean => {
  let n = normalise(text);
  for (const re of DENIED_BROKERAGE) n = n.replace(re, ' ');
  return SCAM_PHRASES.some((re) => re.test(n));
};

// Devanagari (०–९) and full-width (０–９) digits, as ASCII digits: one character for one, so a
// match's position in the copy is its position in the text.
const DEVANAGARI_ZERO = 0x0966;
const FULLWIDTH_ZERO = 0xff10;
const asciiDigits = (s: string) =>
  [...s]
    .map((ch) => {
      const c = ch.charCodeAt(0);
      if (ch.length === 1 && c >= DEVANAGARI_ZERO && c <= DEVANAGARI_ZERO + 9)
        return String(c - DEVANAGARI_ZERO);
      if (ch.length === 1 && c >= FULLWIDTH_ZERO && c <= FULLWIDTH_ZERO + 9)
        return String(c - FULLWIDTH_ZERO);
      // An invisible character between digits is a separator ("98765<zero-width space>43210").
      if (INVISIBLE.has(c)) return ' ';
      return ch;
    })
    .join('');

/** "75000-80000", "60000 - 90000": two round amounts, not a phone number. */
const isAmountRange = (match: string) => {
  const groups = match.split(/[^0-9]+/).filter(Boolean);
  return groups.length === 2 && groups.every((g) => g.length >= 4 && g.endsWith('000'));
};

/**
 * Checks one message. `early` is true until both members have each written EARLY_MESSAGES messages
 * in the chat (system messages do not count), so one member writing alone cannot end it.
 * `previous` is the sender's last few messages in the chat (oldest first), to catch a number split
 * over messages. The patterns are linear enough for the 2,000-character limit (a few ms at worst);
 * keep that limit if they change.
 */
export function checkMessage(
  text: string,
  { early, previous = [] }: { early: boolean; previous?: readonly string[] },
): ContentCheck {
  const reasons = new Set<ContentReason>();
  let body = text;
  // Matched on a copy with ASCII digits, replaced in the text at the same places.
  let copy = asciiDigits(text);
  const hide = (re: RegExp, reason: ContentReason, keep?: (match: string) => boolean) => {
    let out = '';
    let outCopy = '';
    let last = 0;
    for (const m of copy.matchAll(re)) {
      if (keep?.(m[0])) continue;
      reasons.add(reason);
      out += body.slice(last, m.index) + MASK;
      outCopy += copy.slice(last, m.index) + MASK;
      last = m.index + m[0].length;
    }
    body = out + body.slice(last);
    copy = outCopy + copy.slice(last);
  };
  // A number split over messages ("98765" … "43210"): the digits the sender's recent messages end
  // with, joined with this message's first digits, make a phone number. This message's part is
  // hidden, so the whole number never shows.
  const hideSplitNumber = () => {
    const tail = previous
      .map((p) => /(\d[\d\s.()\/_-]{0,15})\s*$/.exec(asciiDigits(p))?.[1]?.replace(/\D/g, '') ?? '')
      .join('');
    const run = /\d(?:[\s.()\/_-]*\d)*/.exec(copy);
    if (!tail || !run) return;
    const digits = run[0].replace(/\D/g, '');
    if (digits.length >= 10 || (tail.endsWith('000') && digits.endsWith('000'))) return;
    if (!/(?:91|0)?[6-9]\d{9}$/.test(tail + digits) || (tail + digits).length > 13) return;
    reasons.add('phone');
    body = body.slice(0, run.index) + MASK + body.slice(run.index + run[0].length);
    copy = copy.slice(0, run.index) + MASK + copy.slice(run.index + run[0].length);
  };
  if (early) {
    // Emails before UPI (an email is not a UPI ID), links next (an email's domain is not a link).
    hide(EMAIL, 'email');
    hide(SPELLED_EMAIL, 'email');
    hide(UPI, 'upi');
    hide(LINK, 'link');
    hide(HANDLE, 'link');
    hide(PHONE, 'phone', isAmountRange);
    hide(SPELLED_NUMBER, 'phone', fewNumberWords);
    if (previous.length > 0) hideSplitNumber();
  } else if (new RegExp(UPI.source, 'i').test(copy)) {
    // A payment ask later in a chat is still flagged (not hidden: by then it is the members' call).
    reasons.add('upi');
  }
  if (hasScamPhrase(text)) reasons.add('scam_phrase');
  return {
    body,
    masked: body !== text,
    flagged: reasons.has('scam_phrase') || reasons.has('upi'),
    reasons: [...reasons],
  };
}
