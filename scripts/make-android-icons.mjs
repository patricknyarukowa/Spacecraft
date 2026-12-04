#!/usr/bin/env node
// Generates the Android launcher icons and splash screens from the Spacecraft house mark (apps/web/public/favicon.svg,
// original work for this project; ASSETS.md). Renders with the Playwright Chromium the E2E suite already installs, so
// no image tooling is added. Re-run after changing the mark, then rebuild the app:
//
//   node scripts/make-android-icons.mjs
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const res = join(import.meta.dirname, '..', 'apps', 'mobile', 'android', 'app', 'src', 'main', 'res');

// Brand tokens (libs/shared/ui/src/styles/_tokens.scss): accent-strong and the off-white background.
const SAGE = '#4f6250';
const PAPER = '#faf8f5';
// The mark in favicon.svg's 32-unit space: a house outline centred on (16, 16.5).
const HOUSE = `
  <path d="M8 14.5 16 9l8 5.5V24H8z" fill="none" stroke="${PAPER}" stroke-width="1.75" stroke-linejoin="round"/>
  <path d="M13.5 24v-5.5h5V24" fill="none" stroke="${PAPER}" stroke-width="1.75" stroke-linejoin="round"/>`;

const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`;

/** Adaptive foreground (108 dp canvas, 66 dp safe zone): the house alone, 40 dp wide, on transparency. */
const foreground = svg('-5.6 -5.1 43.2 43.2', HOUSE);
/** Legacy square icon (pre-Android 8): the favicon tile with a little margin. */
const legacy = svg('-2 -2 36 36', `<rect width="32" height="32" rx="8" fill="${SAGE}"/>${HOUSE}`);
/** Legacy round icon. */
const round = svg('-1 -1 34 34', `<circle cx="16" cy="16" r="16" fill="${SAGE}"/>${HOUSE}`);

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
// Splash sizes as in Capacitor's Android template (portrait; landscape swaps them).
const SPLASH = {
  mdpi: [320, 480],
  hdpi: [480, 800],
  xhdpi: [720, 1280],
  xxhdpi: [960, 1600],
  xxxhdpi: [1280, 1920],
};

const browser = await chromium.launch();
const page = await browser.newPage();

async function render(file, markup, width, height, background = 'transparent') {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:${background}">` +
      `<div style="width:${width}px;height:${height}px;display:grid;place-items:center">${markup}</div></body></html>`,
  );
  mkdirSync(join(file, '..'), { recursive: true });
  await page.screenshot({ path: file, omitBackground: background === 'transparent' });
}

const sized = (markup, px) => markup.replace('<svg ', `<svg width="${px}" height="${px}" `);

for (const [density, scale] of Object.entries(DENSITIES)) {
  const dir = join(res, `mipmap-${density}`);
  const fg = Math.round(108 * scale);
  const icon = Math.round(48 * scale);
  await render(join(dir, 'ic_launcher_foreground.png'), sized(foreground, fg), fg, fg);
  await render(join(dir, 'ic_launcher.png'), sized(legacy, icon), icon, icon);
  await render(join(dir, 'ic_launcher_round.png'), sized(round, icon), icon, icon);

  const [w, h] = SPLASH[density];
  const tile = sized(legacy, Math.round(Math.min(w, h) * 0.3));
  await render(join(res, `drawable-port-${density}`, 'splash.png'), tile, w, h, PAPER);
  await render(join(res, `drawable-land-${density}`, 'splash.png'), tile, h, w, PAPER);
}
await render(join(res, 'drawable', 'splash.png'), sized(legacy, 96), 480, 320, PAPER);

await browser.close();
console.log(`Android icons and splash screens written under ${res}`);
