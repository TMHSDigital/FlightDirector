// pnpm site: preview the website (#216) at http://127.0.0.1:4321, as scripts/site-build.mjs built it
// into _site (run pnpm site again after a change). /FlightDirector/ works too, as on GitHub Pages.
// Loopback only; read-only; paths cannot leave that folder.
import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUT } from './site-build.mjs';

const MOUNTS = [
  ['/FlightDirector/', OUT],
  ['/', OUT],
];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/** The file a URL path names, or null when it is outside the mounted folders. */
export function resolveSitePath(urlPath, mounts = MOUNTS) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }
  if (decoded.endsWith('/')) decoded += 'index.html';
  for (const [prefix, folder] of mounts) {
    if (!decoded.startsWith(prefix)) continue;
    const file = path.resolve(folder, `.${decoded.slice(prefix.length - 1)}`);
    return file.startsWith(folder + path.sep) ? file : null;
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  http
    .createServer((req, res) => {
      const file = resolveSitePath(req.url ?? '/');
      const type = file && TYPES[path.extname(file)];
      if (!file || !type || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
        res.writeHead(404, { 'Content-Type': TYPES['.html'] });
        createReadStream(path.join(OUT, '404.html')).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': type });
      createReadStream(file).pipe(res);
    })
    .listen(4321, '127.0.0.1', () => console.log('Site preview: http://127.0.0.1:4321/'));
}
