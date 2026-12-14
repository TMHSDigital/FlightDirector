// Rasterize SVGs to PNG in Electron's Chromium, so the Windows font in the wordmark renders
// exactly. Run by scripts/brand.mjs: electron brand-render.cjs <out-dir> <file.svg>:<sizes> ...
// where sizes are comma separated, each N (square) or WxH. Writes <name>.png at the SVG's own
// size, and <name>-<size>.png for any other size.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.disableHardwareAcceleration();
// Each render destroys its window; keep the app alive until every job is done.
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  try {
    const [outDir, ...jobs] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
    const tmp = path.join(outDir, '.render.html');
    for (const job of jobs) {
      const [file, sizes] = job.split(/:(?=[\dx,]+$)/);
      const svg = fs.readFileSync(file, 'utf8');
      const own = /width="(\d+)" height="(\d+)"/.exec(svg);
      for (const size of sizes.split(',')) {
        const [w, h] = size.includes('x')
          ? size.split('x').map(Number)
          : [Number(size), Number(size)];
        const win = new BrowserWindow({
          width: w,
          height: h,
          show: false,
          frame: false,
          transparent: true,
          useContentSize: true,
          // A hidden window that still paints: Electron 45's offscreen windows fail capturePage
          // with UnknownVizError once hardware acceleration is off.
          paintWhenInitiallyHidden: true,
        });
        fs.writeFileSync(
          tmp,
          `<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${w}px;height:${h}px}</style></head><body>${svg}</body></html>`,
        );
        await win.loadFile(tmp);
        await win.webContents.executeJavaScript(
          'document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 150)))',
        );
        const image = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
        const base = path.basename(file, '.svg');
        const isOwn = own && Number(own[1]) === w && Number(own[2]) === h;
        fs.writeFileSync(
          path.join(outDir, isOwn ? `${base}.png` : `${base}-${size}.png`),
          image.toPNG(),
        );
        win.destroy();
      }
    }
    fs.rmSync(tmp, { force: true });
    app.quit();
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
