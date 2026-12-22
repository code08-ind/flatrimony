#!/usr/bin/env node
/* global document, Image -- the functions run in the page */
/**
 * Draws every icon and store image from one logo, docs/assets/logo/flatrimony-mark.svg (docs/06
 * §2.2), so they cannot drift apart: node scripts/brand-images.mjs
 *   apps/mobile/assets/brand/   the Android icon (plain, adaptive, themed) and the launch screen
 *   apps/{web,admin}/app/       the browser tab icons
 *   docs/launch/play/           the Google Play icon and feature graphics (docs/launch/play-store.md)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire(join(root, 'apps/web/package.json'))('@playwright/test');

const PURPLE = '#4A2FBD';
const LIME = '#D7F26B';
const INK = '#17141F';

const file = (path) => readFileSync(join(root, path));
const fromMobile = createRequire(join(root, 'apps/mobile/package.json'));
const font = (family, weight, path) =>
  `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/ttf;base64,${readFileSync(
    fromMobile.resolve(`@expo-google-fonts/${path}.ttf`),
  ).toString('base64')})}`;
const fonts = [
  font('Latin', 700, 'plus-jakarta-sans/700Bold/PlusJakartaSans_700Bold'),
  font('Latin', 800, 'plus-jakarta-sans/800ExtraBold/PlusJakartaSans_800ExtraBold'),
  font('Hindi', '700 800', 'noto-sans-devanagari/700Bold/NotoSansDevanagari_700Bold'),
].join('');

const logo = file('docs/assets/logo/flatrimony-mark.svg').toString('utf8');
const svg = (viewBox, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`;
const parts = logo.replace(/^[^>]*>/, '').replace('</svg>', '');
/** The house, rings and sparkle, without the purple square. */
const shapes = parts.replace(/<rect[^>]*\/>/, '');
/** The same, cropped, for a purple background. */
const house = svg('16 11 68 69', shapes);
/** Without rounded corners: Android and Play cut their own. */
const squareLogo = logo.replace(' rx="28"', '');
/** Browser tabs show it at 16-32 px, where docs/06 §2.2 drops the sparkle. */
const tabLogo = logo.replace(/<path[^>]*fill="#FFFFFF"\/>/, '');
/**
 * Android's adaptive layers are 108 units wide, and only a circle of 66 in the middle is safe from
 * every launcher's shape: this centres the house and sparkle in it.
 */
const ADAPTIVE = '-20.1 -24.6 139.2 139.2';
const adaptive = svg(ADAPTIVE, shapes);
/** Themed icons use one colour, so the rings are holes in the house. */
const themed = svg(
  ADAPTIVE,
  `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="96" height="96">${shapes
    .replaceAll(PURPLE, '#000')
    .replaceAll(LIME, '#fff')}</mask><rect width="96" height="96" fill="#fff" mask="url(#m)"/>`,
);

const ICONS = [
  ['apps/mobile/assets/brand/icon.png', squareLogo, 1024],
  ['apps/mobile/assets/brand/adaptive-icon.png', adaptive, 1024],
  ['apps/mobile/assets/brand/monochrome-icon.png', themed, 1024],
  ['apps/mobile/assets/brand/splash-icon.png', logo, 512],
  ['apps/web/app/icon.png', tabLogo, 512],
  ['apps/admin/app/icon.png', tabLogo, 512],
  ['docs/launch/play/icon-512.png', squareLogo, 512],
];

/** Play may crop this one's edges: what matters stays away from them. */
const feature = (lang) => {
  const m = JSON.parse(file(`packages/i18n/src/messages/${lang}.json`).toString('utf8')).landing;
  const hi = lang === 'hi';
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${fonts}
    *{box-sizing:border-box;margin:0}
    body{width:1024px;height:500px;overflow:hidden;background:${PURPLE};color:#fff;font-family:Latin,Hindi;
      display:flex;align-items:center;justify-content:space-between;padding:0 104px 0 72px}
    .brand{font-weight:800;font-size:40px;letter-spacing:-1.2px;margin-bottom:26px}
    h1{font-weight:800;font-size:${hi ? 46 : 48}px;line-height:${hi ? 1.38 : 1.18};
      letter-spacing:${hi ? 0 : '-1.4px'};width:450px;text-wrap:balance}
    h1 b{font-weight:inherit;color:${LIME};display:${hi ? 'inline' : 'block'}}
    .home{position:relative;width:330px;height:340px;flex:none}
    .home svg{width:330px;height:340px}
    .tag{position:absolute;padding:9px 16px;border-radius:999px;font-weight:700;font-size:19px;line-height:1.3;
      background:#fff;color:${INK};white-space:nowrap;box-shadow:0 0 0 7px ${PURPLE}}
  </style><body><div>
    <div class="brand">Flatrimony</div>
    <h1>${hi ? `<b>${m.titleStart}</b> ${m.titleEnd}` : `${m.titleStart} <b>${m.titleEnd}</b>`}</h1>
  </div><div class="home">${house}
    <span class="tag" style="left:-58px;top:282px">${m.vs.sleep.aTag}</span>
    <span class="tag" style="right:-62px;top:92px">${m.vs.sleep.bTag}</span>
  </div></body></html>`;
};

/** A canvas keeps the alpha channel (Play asks for a 32-bit icon); a page's screenshot does not. */
const drawIcon = async ([source, size]) => {
  const image = new Image(size, size);
  image.src = `data:image/svg+xml;base64,${source}`;
  await image.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  canvas.getContext('2d').drawImage(image, 0, 0, size, size);
  return canvas.toDataURL('image/png').split(',')[1];
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 500 } });
  for (const [path, source, size] of ICONS) {
    const png = await page.evaluate(drawIcon, [Buffer.from(source).toString('base64'), size]);
    writeFileSync(join(root, path), Buffer.from(png, 'base64'));
  }
  for (const lang of ['en', 'hi']) {
    await page.setContent(feature(lang));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(root, `docs/launch/play/feature-graphic-${lang}.png`) });
  }
} finally {
  await browser.close();
}
