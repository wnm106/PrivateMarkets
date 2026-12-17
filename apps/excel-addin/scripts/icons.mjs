#!/usr/bin/env node
/**
 * Draws the add-in's ribbon and store icons as PNGs in assets/.
 * Run it again only when the artwork changes: `npm run icons -w @tapestrai/excel-addin`.
 * Uses the Chromium that Playwright provides.
 *
 * The logo comes from artwork/tapestry-logo.png: the website's woven blue T, cut from the mark in
 * apps/web/public/tapestrai.jpg with its white background made transparent, 512 px square.
 * Replace that file to change the logo, so the add-in keeps matching the website.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'assets');
mkdirSync(out, { recursive: true });

const logo = `data:image/png;base64,${readFileSync(join(here, '..', 'artwork', 'tapestry-logo.png')).toString('base64')}`;

// A circular arrow for Refresh TAP.
const refresh = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <path d="M50 32a18 18 0 1 1-5.3-12.7" fill="none" stroke="#1f6fd1" stroke-width="7" stroke-linecap="round"/>
  <path d="M49 8v15H34" fill="none" stroke="#1f6fd1" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

// The logo, reduced by halves and then to size, so small icons stay smooth rather than jagged.
for (const size of [16, 32, 64, 80, 128]) {
  const dataUrl = await page.evaluate(async ({ src, size }) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    let canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').drawImage(image, 0, 0);
    const draw = (from, to) => {
      const next = document.createElement('canvas');
      next.width = to;
      next.height = to;
      const context = next.getContext('2d');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(from, 0, 0, to, to);
      return next;
    };
    while (canvas.width / 2 >= size * 2) canvas = draw(canvas, canvas.width / 2);
    return draw(canvas, size).toDataURL('image/png');
  }, { src: logo, size });
  writeFileSync(join(out, `icon-${size}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
}

for (const size of [16, 32, 80]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${refresh.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
  writeFileSync(join(out, `refresh-${size}.png`), png);
}

await browser.close();
console.log(`Icons written to ${out}`);
