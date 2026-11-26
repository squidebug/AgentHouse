#!/usr/bin/env node
// Makes the desktop app's icon from the page's own (apps/web/public/favicon.svg):
// the same house, white on a plate of its blue, since a taskbar may be light or
// dark. The installed Chrome draws it at each size Windows asks for
// (playwright-core, nothing downloaded), and the pictures are packed into one
// .ico. Run again after the favicon changes; what it writes is committed.
//   node scripts/desktop-icon.mjs [--out <folder>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = process.argv.indexOf('--out');
if (at !== -1 && !process.argv[at + 1]) {
  console.error('--out needs a folder: the one the icons are written to');
  process.exit(2);
}
const out = at === -1 ? path.join(root, 'apps/desktop/assets') : path.resolve(process.argv[at + 1]);
mkdirSync(out, { recursive: true });

// The favicon's own drawing and color: what it draws is kept, and how it is shown is the icon's.
const favicon = readFileSync(path.join(root, 'apps/web/public/favicon.svg'), 'utf8');
const color = favicon.match(/stroke="(#[0-9a-fA-F]{6})"/)?.[1];
const paths = [...favicon.matchAll(/<path d="([^"]+)"\/>/g)].map((m) => m[1]);
if (!color || paths.length === 0) throw new Error('favicon.svg is not what this script reads: a stroke color and its paths');

// The page's color for what waits for the user, as its dark theme has it (the mark the taskbar gets is drawn with the same).
const WAITING = '#ffb77c';

/**
 * The icon as SVG: a plate with rounded corners in the favicon's color, its house in white.
 * `waiting` adds a dot in a corner: the tray's icon while a session waits for the user.
 */
function icon(size, waiting = false) {
  // Small sizes get a heavier line, or the house thins out to nothing at 16 px.
  const stroke = size <= 20 ? 2.6 : size <= 32 ? 2.3 : 2;
  const drawn = paths.map((d) => `<path d="${d}"/>`).join('');
  const dot = waiting ? `<circle cx="17.4" cy="17.4" r="5.6" fill="${WAITING}" stroke="#ffffff" stroke-width="1.2"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><rect x="0.5" y="0.5" width="23" height="23" rx="5.2" fill="${color}"/><g transform="translate(12 12.4) scale(0.72) translate(-12 -12)" fill="none" stroke="#ffffff" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${drawn}</g>${dot}</svg>`;
}

/** PNG pictures as one .ico (an entry may hold a PNG as it is, since Windows Vista). */
function ico(pictures) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pictures.length, 4);
  let offset = 6 + 16 * pictures.length;
  const entries = pictures.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size === 256 ? 0 : size, 0);
    entry.writeUInt8(size === 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pictures.map((picture) => picture.png)]);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const drawn = async (sizes, waiting) => {
    const pictures = [];
    for (const size of sizes) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<body style="margin:0;background:transparent">${icon(size, waiting)}</body>`);
      pictures.push({ size, png: await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }) });
    }
    return pictures;
  };
  const pictures = await drawn([16, 20, 24, 32, 40, 48, 64, 128, 256], false);
  writeFileSync(path.join(out, 'icon.ico'), ico(pictures));
  // The tray shows it small, at the sizes of a scaled screen at most.
  writeFileSync(path.join(out, 'tray-waiting.ico'), ico(await drawn([16, 20, 24, 32, 40, 48], true)));
  console.log(`icon.ico (${pictures.map((picture) => picture.size).join(', ')} px) and tray-waiting.ico in ${out}`);
} finally {
  await browser.close();
}
