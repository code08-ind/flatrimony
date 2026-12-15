/**
 * The shareable Flat Biodata card (FR-BIO-10, P2): a 1080 × 1350 PNG (Instagram's portrait size)
 * a member can post on WhatsApp or Instagram. It shows only what other members already see on a
 * profile (PublicProfile, docs/05 §12): the first name, age unless hidden, verification badges, what
 * they are looking for, budget, move-in date, preferred localities and a few habits, and the main
 * photo. Never a phone number, a surname (only the first name is stored), a date of birth or an
 * exact location.
 *
 * Drawn with sharp without decoding anything but the member's own photo (the server allows only the
 * JPEG and WebP decoders, lib/image.ts): shapes are raw pixels, and text comes from libvips' text
 * source (Pango) with fonts shipped with the API (assets/fonts, SIL Open Font License), so no
 * system fonts are needed in the runtime image.
 */
import { fileURLToPath } from 'node:url';
import sharp, { type OverlayOptions } from 'sharp';
import { formatDate, formatINR, t, type Locale, type MessageKey } from '@flatrimony/i18n';
import type { Me } from '@flatrimony/shared';
import { valueLabel } from '../modules/discovery/labels.js';

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

const COLOR = {
  bg: '#F5F2EA',
  surface: '#FFFFFF',
  brand: '#4A2FBD',
  brandSubtle: '#ECE6FF',
  text: '#17141F',
  muted: '#5E584A',
  white: '#FFFFFF',
} as const;

const font = (file: string) =>
  fileURLToPath(new URL(`../../assets/fonts/${file}`, import.meta.url));
// Fontconfig reads only the card's fonts (set before sharp first draws text): without this it scans
// every system font on first use, which takes seconds.
process.env.FONTCONFIG_FILE ??= font('fonts.conf');
const FONTS: Record<Locale, { bold: [string, string]; regular: [string, string] }> = {
  en: {
    bold: ['Plus Jakarta Sans Bold', font('PlusJakartaSans_700Bold.ttf')],
    regular: ['Plus Jakarta Sans Medium', font('PlusJakartaSans_500Medium.ttf')],
  },
  hi: {
    bold: ['Noto Sans Devanagari SemiBold', font('NotoSansDevanagari_600SemiBold.ttf')],
    regular: ['Noto Sans Devanagari', font('NotoSansDevanagari_400Regular.ttf')],
  },
};

export interface BiodataCardContent {
  name: string;
  /** "Asha, 26", or the name alone when the age is hidden. */
  heading: string;
  badges: string[];
  rows: { label: string; value: string }[];
  title: string;
  footer: string;
}

const INTENT_KEY: Record<Me['intent'], MessageKey> = {
  need_room: 'onboarding.intent.needRoom',
  have_room: 'onboarding.intent.haveRoom',
  pair_up: 'onboarding.intent.pairUp',
};
const CATEGORY_KEY: Record<Me['category'], MessageKey> = {
  professional: 'onboarding.category.professional',
  student: 'onboarding.category.student',
  women_only: 'onboarding.category.womenOnly',
  relocating: 'onboarding.category.relocating',
};
/** The habits a flatmate asks about first, in this order. */
const CARD_HABITS = ['food', 'smoking', 'cleaning', 'pets'] as const;

/** What the card says, in the member's language. Pure: unit-tested for what it leaves out. */
export function biodataCardContent(
  me: Pick<
    Me,
    | 'displayName'
    | 'age'
    | 'hideAge'
    | 'intent'
    | 'category'
    | 'badges'
    | 'preferences'
    | 'lifestyle'
  >,
  areaNames: string[],
  locale: Locale,
): BiodataCardContent {
  const name = me.displayName.trim();
  const age = me.hideAge ? null : me.age;
  const badges = [
    ...(me.badges.some((b) => b.type === 'identity_verified')
      ? [t(locale, 'discover.detail.passport.identityVerified')]
      : []),
    ...(me.badges.some((b) => b.type === 'work_verified')
      ? [t(locale, 'verification.email.verified.work')]
      : []),
    ...(me.badges.some((b) => b.type === 'student_verified')
      ? [t(locale, 'verification.email.verified.college')]
      : []),
  ];
  const rows: { label: string; value: string }[] = [
    { label: t(locale, 'biodataCard.lookingFor'), value: t(locale, INTENT_KEY[me.intent]) },
    { label: t(locale, 'biodataCard.aboutMe'), value: t(locale, CATEGORY_KEY[me.category]) },
  ];
  const p = me.preferences;
  if (p) {
    rows.push({
      label: t(locale, 'biodataCard.budget'),
      value:
        p.budgetMinInr === p.budgetMaxInr
          ? t(locale, 'biodataCard.perMonth', { amount: formatINR(p.budgetMaxInr, locale) })
          : t(locale, 'biodataCard.budgetRange', {
              min: formatINR(p.budgetMinInr, locale),
              max: formatINR(p.budgetMaxInr, locale),
            }),
    });
    rows.push({
      label: t(locale, 'biodataCard.moveIn'),
      value: t(locale, 'biodataCard.moveInFrom', { date: formatDate(p.moveInFrom, locale) }),
    });
  }
  if (areaNames.length)
    rows.push({ label: t(locale, 'biodataCard.areas'), value: areaNames.slice(0, 3).join(', ') });
  const l = me.lifestyle as Record<string, string> | undefined;
  if (l) {
    // Each with its name: "Smoking: No" (a bare "No" says nothing).
    const habits = CARD_HABITS.filter((a) => typeof l[a] === 'string').map(
      (a) =>
        `${t(locale, `profile.attributes.${a}` as MessageKey)}: ${valueLabel(a, l[a]!, locale)}`,
    );
    if (habits.length)
      rows.push({ label: t(locale, 'biodataCard.habits'), value: habits.join(' · ') });
  }
  return {
    name,
    heading: age === null || age === undefined ? name : `${name}, ${age}`,
    badges,
    rows,
    title: t(locale, 'biodataCard.title'),
    footer: t(locale, 'biodataCard.footer'),
  };
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Layer = { input: Buffer; raw: { width: number; height: number; channels: 4 } };

const rgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** A filled rectangle as raw RGBA. */
function rect(width: number, height: number, color: string): Layer {
  const [r, g, b] = rgb(color);
  const px = Buffer.alloc(width * height * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = 255;
  }
  return { input: px, raw: { width, height, channels: 4 } };
}

/** Alpha (0–255) of a disc of `size` at pixel (x, y), smoothed over one pixel at the edge. */
const discAlpha = (size: number, x: number, y: number) => {
  const r = size / 2;
  const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
  return Math.round(255 * Math.min(1, Math.max(0, r - d + 0.5)));
};

/** A filled disc as raw RGBA. */
function disc(size: number, color: string): Layer {
  const [r, g, b] = rgb(color);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = discAlpha(size, x, y);
    }
  return { input: px, raw: { width: size, height: size, channels: 4 } };
}

/** The member's photo cut to a disc (only the JPEG or WebP decoder reads it). */
async function photoDisc(photo: Buffer, size: number): Promise<Layer> {
  const { data } = await sharp(photo)
    .resize(size, size, { fit: 'cover' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) data[(y * size + x) * 4 + 3] = discAlpha(size, x, y);
  return { input: data, raw: { width: size, height: size, channels: 4 } };
}

/** One block of text as raw RGBA, at most `width` wide (it wraps). */
async function text(
  s: string,
  o: { size: number; color: string; bold?: boolean; width: number; locale: Locale },
): Promise<Layer & { width: number; height: number }> {
  const [family, file] = FONTS[o.locale][o.bold ? 'bold' : 'regular'];
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${o.color}">${escape(s)}</span>`,
      font: `${family} ${o.size}`,
      fontfile: file,
      width: o.width,
      dpi: 72,
      rgba: true,
      wrap: 'word',
    },
  })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    input: data,
    raw: { width: info.width, height: info.height, channels: 4 },
    width: info.width,
    height: info.height,
  };
}

/** The card as a PNG. `photo` is the member's main photo (JPEG or WebP), if any. */
export async function renderBiodataCard(
  content: BiodataCardContent,
  locale: Locale,
  photo: Buffer | null,
): Promise<Buffer> {
  const PAD = 72;
  const BAND = 300;
  const PHOTO = 280;
  const RING = 8;
  const PHOTO_TOP = BAND - PHOTO / 2;
  const layers: OverlayOptions[] = [
    { ...rect(CARD_WIDTH, BAND, COLOR.brand), top: 0, left: 0 },
    { ...disc(PHOTO + 2 * RING, COLOR.bg), top: PHOTO_TOP - RING, left: PAD - RING },
    { ...disc(PHOTO, COLOR.brandSubtle), top: PHOTO_TOP, left: PAD },
  ];

  const title = await text(content.title, {
    size: 56,
    color: COLOR.white,
    bold: true,
    width: CARD_WIDTH - 2 * PAD,
    locale,
  });
  layers.push({ ...title, top: 72, left: PAD });

  // The main photo in a circle, or the first letter of the name.
  let shownPhoto = false;
  if (photo) {
    try {
      layers.push({ ...(await photoDisc(photo, PHOTO)), top: PHOTO_TOP, left: PAD });
      shownPhoto = true;
    } catch {
      // A photo that will not decode: the initial instead.
    }
  }
  if (!shownPhoto) {
    const initial = await text(content.name.slice(0, 1).toUpperCase(), {
      size: 120,
      color: COLOR.brand,
      bold: true,
      width: PHOTO,
      locale,
    });
    layers.push({
      ...initial,
      top: Math.round(BAND - initial.height / 2),
      left: Math.round(PAD + PHOTO / 2 - initial.width / 2),
    });
  }

  const nameLeft = PAD + PHOTO + 48;
  const heading = await text(content.heading, {
    size: 60,
    color: COLOR.text,
    bold: true,
    width: CARD_WIDTH - nameLeft - PAD,
    locale,
  });
  layers.push({ ...heading, top: BAND + 24, left: nameLeft });
  if (content.badges.length) {
    const badges = await text(content.badges.join(' · '), {
      size: 30,
      color: COLOR.brand,
      bold: true,
      width: CARD_WIDTH - nameLeft - PAD,
      locale,
    });
    layers.push({ ...badges, top: BAND + 24 + heading.height + 12, left: nameLeft });
  }

  // The facts, one row each.
  let y = BAND + PHOTO / 2 + 110;
  const rowWidth = CARD_WIDTH - 2 * PAD;
  for (const row of content.rows) {
    const label = await text(row.label, { size: 28, color: COLOR.muted, width: rowWidth, locale });
    const value = await text(row.value, {
      size: 38,
      color: COLOR.text,
      bold: true,
      width: rowWidth,
      locale,
    });
    if (y + label.height + value.height > CARD_HEIGHT - 150) break;
    layers.push({ ...label, top: y, left: PAD });
    layers.push({ ...value, top: y + label.height + 6, left: PAD });
    y += label.height + value.height + 40;
  }

  const footer = await text(content.footer, {
    size: 28,
    color: COLOR.muted,
    width: CARD_WIDTH - 2 * PAD,
    locale,
  });
  layers.push({ ...footer, top: CARD_HEIGHT - 72 - footer.height, left: PAD });

  // The background is made, not decoded.
  return sharp({
    create: { width: CARD_WIDTH, height: CARD_HEIGHT, channels: 4, background: COLOR.bg },
  })
    .composite(layers)
    .png()
    .toBuffer();
}
