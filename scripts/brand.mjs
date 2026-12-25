// pnpm brand: draw the brand artwork into docs/brand (docs/BRAND.md).
//
// Writes the SVG sources, then renders PNGs with the repo's own Electron (Chromium), because the
// wordmark needs real font rendering: it is set in Bahnschrift, which ships with Windows 10 and
// 11. Run it on Windows and commit the results. The app and tray icons are not made here; they
// come from `pnpm icons` (scripts/make-icons.mjs), drawn without any font.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs', 'brand');
mkdirSync(out, { recursive: true });

// Ops Black (docs/BRAND.md). Keep in step with scripts/make-icons.mjs.
const C = {
  ground: '#0A0B0D',
  screen: '#1B1E22',
  bezel: '#2C3138',
  live: '#E9ECEF',
  flag: '#FF3B30',
  text: '#F1F3F5',
};
const FONT = "Bahnschrift, 'Segoe UI', sans-serif";
// Screen states, row by row: the flagged screen is top right, the dark one bottom middle.
const STATES = ['live', 'live', 'flag', 'live', 'off', 'live'];

/** One display: a dark screen in a bezel (red for the flagged one) with lit terminal lines. */
function screen(x, y, w, h, state) {
  const r = w * 0.06;
  const flag = state === 'flag';
  const sw = w * (flag ? 0.045 : 0.03);
  let s = `<rect x="${x + sw / 2}" y="${y + sw / 2}" width="${w - sw}" height="${h - sw}" rx="${r}" fill="${C.screen}" stroke="${flag ? C.flag : C.bezel}" stroke-width="${sw}"/>`;
  if (state === 'off') return s;
  const lens = flag ? [0.24, 0.6, 0.42] : [0.6, 0.42, 0.68];
  const lh = h * 0.1;
  lens.forEach((len, i) => {
    s += `<rect x="${x + w * 0.14}" y="${y + h * (0.24 + i * 0.22)}" width="${w * len}" height="${lh}" rx="${lh / 2}" fill="${flag ? C.flag : C.live}"/>`;
  });
  return s;
}

/** The wall: 3x2 screens, `W` wide, top left at (x0, y0). Returns its SVG and height. */
function wall(x0, y0, W) {
  const gap = W * 0.06;
  const w = (W - gap * 2) / 3;
  const h = w * 0.72;
  const svg = STATES.map((state, i) =>
    screen(x0 + (i % 3) * (w + gap), y0 + Math.floor(i / 3) * (h + gap), w, h, state),
  ).join('');
  return { svg, height: h * 2 + gap };
}

const wordmark = (x, y, size, fill = C.text) =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-stretch="semi-condensed" font-size="${size}" font-weight="600" letter-spacing="${size * 0.13}" fill="${fill}">FLIGHT DIRECTOR</text>`;

/**
 * The lockup at scale `s`: the wall 260 wide, a 52 gap, and the wordmark at 72, its baseline a
 * third of the way below the wall's middle, as in lockup.svg. About 930 by 126 at s = 1, from
 * (x, y) at its top left.
 */
function lockup(x, y, s, fill) {
  const W = 260 * s;
  const { height } = wall(0, 0, W);
  return `${wall(x, y, W).svg}${wordmark(x + W + 52 * s, y + height / 2 + 24.5 * s, 72 * s, fill)}`;
}

const svgDoc = (w, h, body, ground = true) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img"><title>FlightDirector</title>${ground ? `<rect width="${w}" height="${h}" fill="${C.ground}"/>` : ''}${body}</svg>\n`;

function centeredWall(cx, cy, W) {
  const { height } = wall(0, 0, W);
  return wall(cx - W / 2, cy - height / 2, W).svg;
}

// The social card's board, as the app draws it: four flights in tiles, one flagged. [name, its
// color, status, lines], each line [color, text].
const DIM = '#8D959F';
const CARD = [
  [
    'deploy-cli',
    '#4EC9B0',
    'working',
    [
      [C.text, '> Add a --dry-run flag to release'],
      [DIM, 'Read(src/commands/release.ts)'],
      [DIM, 'Update(src/commands/release.ts)'],
    ],
  ],
  [
    'docs-site',
    '#DCDCAA',
    'working',
    [
      [C.text, '> Fix the links that still point at /guide'],
      [DIM, 'Grep(/guide/)'],
      [DIM, 'Update(docs/getting-started.md)'],
    ],
  ],
  [
    'mobile-app',
    '#C586C0',
    'working',
    [
      [C.text, '> Add dark mode to the settings screen'],
      [DIM, 'Read(src/theme.ts)'],
      [DIM, 'Update(src/theme.ts)'],
    ],
  ],
  [
    'billing-service',
    '#CE9178',
    'needs you',
    [
      [C.text, '> Fix the rounding drift on invoices'],
      [C.text, 'Run npm run migrate?'],
      [C.text, '1. Yes   2. No'],
    ],
  ],
];

function tile(x, y, w, h, [name, color, status, lines]) {
  const flag = status === 'needs you';
  const sans = (tx, size, fill, text, more = '') =>
    `<text x="${tx}" y="${y + 34}" font-family="'Segoe UI', sans-serif" font-size="${size}" fill="${fill}" ${more}>${text}</text>`;
  const text = lines
    .map(
      ([fill, line], i) =>
        `<text x="${x + 22}" y="${y + 92 + i * 34}" font-family="'Cascadia Mono', Consolas, monospace" font-size="21" fill="${fill}" xml:space="preserve">${line.replaceAll('>', '&gt;')}</text>`,
    )
    .join('');
  const frame = flag ? 4 : 2;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="#0F1114"/><path d="M${x} ${y + 52}V${y + 10}a10 10 0 0 1 10-10H${x + w - 10}a10 10 0 0 1 10 10V${y + 52}Z" fill="${C.screen}"/><rect x="${x + 2}" y="${y + 8}" width="5" height="44" fill="${color}"/><circle cx="${x + 28}" cy="${y + 27}" r="7" fill="${flag ? C.flag : '#4E94CE'}"/>${sans(x + 46, 23, C.text, name)}${sans(x + w - 18, 21, flag ? '#FF7B72' : DIM, status, 'text-anchor="end"')}${text}<rect x="${x + frame / 2}" y="${y + frame / 2}" width="${w - frame}" height="${h - frame}" rx="${10 - frame / 2}" fill="none" stroke="${flag ? C.flag : C.bezel}" stroke-width="${frame}"/>`;
}

/** The card: the lockup over the board. */
function socialCard() {
  const [w, h, gap] = [588, 212, 14];
  const tiles = CARD.map((t, i) =>
    tile(45 + (i % 2) * (w + gap), 148 + (i >> 1) * (h + gap), w, h, t),
  );
  return `${lockup(47, 38, 0.6)}${tiles.join('')}`;
}

const MARK_H = Math.round(wall(0, 0, 480).height + 32);
const BANNER_W = 1830;
const BANNER_H = 304;

const files = {
  // The mark alone on a transparent ground, for docs and anywhere the icon tile is too heavy.
  // Cropped to the wall (plus a small margin) so it sits snugly above or beside text.
  'mark.svg': svgDoc(512, MARK_H, centeredWall(256, MARK_H / 2, 480), false),
  // Mark and wordmark side by side.
  'lockup.svg': svgDoc(1200, 260, `${centeredWall(242, 130, 260)}${wordmark(432, 157, 76)}`),
  // The README banner, on a transparent ground at twice its shown size: light text for GitHub's
  // dark theme, Ops Black text for its light theme. The README picks one with <picture>.
  'banner-dark.svg': svgDoc(BANNER_W, BANNER_H, lockup(32, 32, 1.9), false),
  'banner-light.svg': svgDoc(BANNER_W, BANNER_H, lockup(32, 32, 1.9, C.ground), false),
  // The website's and GitHub's social preview card (1280x640): the lockup over the board, one
  // flight red.
  'social-preview.svg': svgDoc(1280, 640, socialCard()),
};
for (const [name, svg] of Object.entries(files)) writeFileSync(path.join(out, name), svg);

// Render each SVG to PNG at its own size (the mark also at 1024 for sharp scaling).
const electron = createRequire(path.join(root, 'apps', 'desktop', 'package.json'))('electron');
const jobs = [
  `${path.join(out, 'mark.svg')}:512x${MARK_H},1024x${MARK_H * 2}`,
  `${path.join(out, 'lockup.svg')}:1200x260`,
  `${path.join(out, 'banner-dark.svg')}:${BANNER_W}x${BANNER_H}`,
  `${path.join(out, 'banner-light.svg')}:${BANNER_W}x${BANNER_H}`,
  `${path.join(out, 'social-preview.svg')}:1280x640`,
];
const run = spawnSync(electron, [path.join(root, 'scripts', 'brand-render.cjs'), out, ...jobs], {
  stdio: 'inherit',
});
if (run.status !== 0) process.exit(run.status ?? 1);
console.log(`wrote ${Object.keys(files).join(', ')} and their PNGs to ${out}`);
