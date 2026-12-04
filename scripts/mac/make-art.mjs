// The macOS-only pictures in desktop/build, drawn from the logo in desktop/src/opening.ts (SQ + the three strokes and
// the dot). Run on a Mac after the logo changes (it needs tiffutil and the system's fonts), then commit the files:
//   node scripts/mac/make-art.mjs
// · icon-mac.png — the Dock / Finder icon: the squircle on Apple's 1024 grid (an 824 body, 100 around it, a soft
//   shadow). icon.png fills its whole square, which Windows wants, but in the Dock it stood a size bigger than every
//   other app's icon.
// · trayTemplate.png / @2x — the menu bar icon: the strokes alone in black, a template image macOS tints for a light or
//   dark menu bar (the coloured app icon squeezed to 18 px was a black blob there).
// · dmg-background.tiff — the window the dmg opens in: drag to Applications, and what to do when macOS will not open
//   an app from outside the App Store the first time (both resolutions in one tiff, tiffutil -cathidpicheck).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const out = (f) => path.join(root, 'desktop', 'build', f);
const src = fs.readFileSync(path.join(root, 'desktop', 'src', 'opening.ts'), 'utf8');
const SQ = /const SQ = '([^']+)'/.exec(src)?.[1];
if (!SQ) throw new Error('no SQ path in desktop/src/opening.ts');

// the strokes and the dot, in the logo's 1024 box (opening.ts LOGO: translate(92 452))
const strokes = (fill, dot) => `<g transform="translate(92 452)"><g fill="${fill}"><path d="M0 260 V0 H250 V110 H120 V260 Z"/><path d="M300 0 H420 L360 260 H240 Z"/><rect x="460" y="-140" width="120" height="400"/></g><circle cx="710" cy="130" r="130" fill="${dot}"/></g>`;
const png = (svg, file) => sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(file);

// --- the app icon on Apple's grid
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur in="SourceAlpha" stdDeviation="14"/><feOffset dy="12"/><feComponentTransfer><feFuncA type="linear" slope="0.32"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<g transform="translate(100 100) scale(0.8046875)" filter="url(#s)"><path fill="#0B0B0C" d="${SQ}"/>${strokes('#FFFFFF', '#FF5A1F')}</g></svg>`;
await png(icon, out('icon-mac.png'));

// --- the menu bar template: the strokes (x 0–840, y −140–260 in logo units) fitted into 22 × 16 pt
const tray = (scale) => {
  const w = 22 * scale, h = 16 * scale;
  const s = (20 * scale) / 840;
  const x = (w - 840 * s) / 2, y = (h - 400 * s) / 2 + 140 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><g transform="translate(${x} ${y}) scale(${s}) translate(-92 -452)">${strokes('#000', '#000')}</g></svg>`;
};
await png(tray(1), out('trayTemplate.png'));
await png(tray(2), out('trayTemplate@2x.png'));

// --- the dmg window (electron-builder.yml dmg.window / contents: the icons sit at y 180, x 170 and 450)
const W = 620, H = 420;
const ZH = 'PingFang SC, Hiragino Sans GB, sans-serif';
const EN = '-apple-system, Helvetica Neue, Helvetica, sans-serif';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const line = (y, text, size, color, family, weight = 400) => `<text x="${W / 2}" y="${y}" text-anchor="middle" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${color}">${esc(text)}</text>`;
const background = (scale) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W * scale}" height="${H * scale}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#F7F6F3"/>
<path d="M248 180 H362" stroke="#C9C4BA" stroke-width="3" stroke-linecap="round"/><path d="M350 168 L366 180 L350 192" fill="none" stroke="#C9C4BA" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M60 286 H560" stroke="#E4E1DA" stroke-width="1"/>
${line(318, '第一次打开时，如果 macOS 说无法验证 Claude Web：', 14, '#2B2A27', ZH, 500)}
${line(342, '打开「系统设置 → 隐私与安全性」，在下面点「仍要打开」', 14, '#2B2A27', ZH, 500)}
${line(372, 'If macOS says it cannot verify Claude Web the first time you open it:', 11.5, '#6B6860', EN)}
${line(390, 'System Settings → Privacy & Security, then Open Anyway', 11.5, '#6B6860', EN)}
</svg>`;
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'cw-dmg-'));
await png(background(1), path.join(tmp, 'bg.png'));
await png(background(2), path.join(tmp, 'bg@2x.png'));
execFileSync('/usr/bin/tiffutil', ['-cathidpicheck', path.join(tmp, 'bg.png'), path.join(tmp, 'bg@2x.png'), '-out', out('dmg-background.tiff')], { stdio: 'inherit' });
fs.rmSync(tmp, { recursive: true, force: true });
console.log('wrote icon-mac.png, trayTemplate.png, trayTemplate@2x.png, dmg-background.tiff in desktop/build');
