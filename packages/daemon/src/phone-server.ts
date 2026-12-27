// The phone listener (docs/SPEC.md, Device access): a second server on 127.0.0.1, up only while
// device access is on, that Tailscale Serve sends a paired phone's https to. It serves the phone
// page, pairs phones, and passes a paired phone's requests to the app's API, for the routes in
// PHONE_ALLOWED only. No flight's token, hook, or MCP request is answered here.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PhonePairRequest, TAILSCALE_LOGIN_HEADER, TailnetLogin } from '@fd/shared';
import { requestToken } from './auth.js';
import { readJson, sendJson, withoutCors } from './http-body.js';
import { loginTag, type PhoneService } from './phone.js';
import { listenLocal } from './port.js';
import type { Call, Services } from './routes/types.js';
import { answerFailure, routeApi, traceRequest } from './server.js';
import { trace } from './trace.js';
import { attachWebSocket } from './ws-server.js';

/**
 * What a paired phone may ask of the app's API: an explicit list, so a route added to the app
 * later is not reachable from a phone until it is added here. Left out on purpose: saving
 * settings, layouts, or launches; the Assistant's level; cloning; removing worktrees; signing in;
 * diagnostics; and everything about device access itself (pairing and removing phones is done at
 * the PC).
 */
export const PHONE_ALLOWED: readonly { method: string; path: RegExp }[] = [
  // Reading the board.
  { method: 'GET', path: /^\/flights$/ },
  { method: 'GET', path: /^\/missions$/ },
  // What happened across the board (#506): names and times only, all of it from /flights.
  { method: 'GET', path: /^\/activity$/ },
  { method: 'GET', path: /^\/missions\/[^/]+\/(?:log|request)$/ },
  { method: 'GET', path: /^\/missions\/repo-defaults$/ },
  { method: 'GET', path: /^\/permissions$/ },
  { method: 'GET', path: /^\/settings$/ },
  { method: 'GET', path: /^\/layouts$/ },
  { method: 'GET', path: /^\/launches$/ },
  { method: 'GET', path: /^\/recent$/ },
  { method: 'GET', path: /^\/resumable$/ },
  { method: 'GET', path: /^\/preflight$/ },
  { method: 'GET', path: /^\/sign-in$/ },
  { method: 'GET', path: /^\/search$/ },
  { method: 'GET', path: /^\/worktrees$/ },
  { method: 'GET', path: /^\/git\/(?:branches|issues)$/ },
  // Flights: start, prompt, stop, resume, close.
  { method: 'POST', path: /^\/flights$/ },
  { method: 'POST', path: /^\/prompt$/ },
  { method: 'POST', path: /^\/flights\/[^/]+\/(?:stop|sleep|resume|restart)$/ },
  // Continue after a usage limit, and a follow-up queued for the end of a turn (#427).
  { method: 'POST', path: /^\/flights\/[^/]+\/continue$/ },
  { method: 'DELETE', path: /^\/flights\/[^/]+\/(?:continue|queued)$/ },
  { method: 'DELETE', path: /^\/flights\/[^/]+$/ },
  { method: 'POST', path: /^\/resumable\/[^/]+\/resume$/ },
  { method: 'DELETE', path: /^\/resumable(?:\/[^/]+)?$/ },
  // Forgetting a recent folder, as Remove on the phone page does.
  { method: 'DELETE', path: /^\/recent$/ },
  // Permission cards and missions.
  { method: 'POST', path: /^\/permissions\/[^/]+$/ },
  // Question cards (#637): a flight's question menu, answered as at the PC.
  { method: 'GET', path: /^\/questions$/ },
  { method: 'POST', path: /^\/questions\/[^/]+$/ },
  { method: 'POST', path: /^\/missions$/ },
  { method: 'POST', path: /^\/missions\/[^/]+\/(?:approve|change|abandon)$/ },
  { method: 'POST', path: /^\/missions\/[^/]+\/permissions\/[^/]+$/ },
  // Files and Git.
  { method: 'GET', path: /^\/flights\/[^/]+\/git(?:\/pr|\/commits\/[^/]+\/files)?$/ },
  // A diff is asked for with its spec in the body: a read, though it is a POST.
  { method: 'POST', path: /^\/flights\/[^/]+\/git\/diff$/ },
  // A picture in the Files view (#644) is read like a file.
  { method: 'GET', path: /^\/flights\/[^/]+\/(?:files|file|filenames|find|image)$/ },
  { method: 'PUT', path: /^\/flights\/[^/]+\/file$/ },
  // The Assistant: its level (read only), what it asks, its log, and starting it again.
  { method: 'GET', path: /^\/assistant\/(?:level|asks|log)$/ },
  { method: 'POST', path: /^\/assistant\/asks\/[^/]+$/ },
  { method: 'POST', path: /^\/assistant\/start$/ },
  // Stopping what it does now (#694): less than the stop of a flight, which a phone has.
  { method: 'POST', path: /^\/assistant\/interrupt$/ },
  // The repeating quick action: the user's own to set, keep, resume, and stop, also from a phone.
  { method: 'GET', path: /^\/assistant\/repeat$/ },
  { method: 'POST', path: /^\/assistant\/repeat(?:\/confirm|\/resume)?$/ },
  { method: 'DELETE', path: /^\/assistant\/repeat$/ },
];

/** Whether a paired phone may make this request. */
export function phoneMay(method: string | undefined, pathname: string): boolean {
  return PHONE_ALLOWED.some((r) => r.method === method && r.path.test(pathname));
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

/** Sent with everything the phone listener answers. */
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

/**
 * The app's page as a phone gets it: the same build and the same policy, except that it may
 * connect to where it came from (the tailnet name) in place of 127.0.0.1, and it fits a phone's
 * screen. Null if the page is not the one this was written for.
 */
export function phoneIndex(html: string): string | null {
  const local = 'connect-src http://127.0.0.1:* ws://127.0.0.1:*';
  if (!html.includes(local) || !html.includes('<head>')) return null;
  return html.replace(local, "connect-src 'self'").replace(
    '<head>',
    // The mark tells the page it is the phone page (apps/ui/src/phone.ts).
    '<head><meta name="fd-phone" content="1" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
  );
}

/**
 * The file of the built UI a path names, or null: only a plain file directly in the UI folder or
 * its assets folder, of a type the page uses.
 */
export function phoneAsset(uiDir: string, pathname: string): string | null {
  const m = /^\/(assets\/)?([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(pathname);
  if (!m) return null;
  const name = m[2] as string;
  if (name.includes('..') || !Object.hasOwn(TYPES, path.extname(name))) return null;
  return path.join(uiDir, m[1] ? 'assets' : '', name);
}

/**
 * One line in daemon.log for what a phone did that changes something. Never what it typed. No
 * time of its own: daemon.log puts one before every line (#460).
 */
/**
 * One line in daemon.log for what a phone changed, by the start of its device id: never its tailnet
 * login (an email address) nor the name the user gave it, which can carry a person's name (#560).
 */
function logAction(device: { id: string }, action: string): void {
  process.stderr.write(`phone ${device.id.slice(0, 8)}: ${action}\n`);
}

/** When each login's refused token was last written to daemon.log. */
const refusedLogged = new Map<string, number>();

/** One daemon.log line for a phone token that opened nothing, at most once a minute per login. */
function refusedToken(login: string, now = Date.now()): void {
  const tag = loginTag(login);
  if (now - (refusedLogged.get(tag) ?? Number.NEGATIVE_INFINITY) < 60_000) return;
  if (refusedLogged.size > 100) refusedLogged.clear();
  refusedLogged.set(tag, now);
  process.stderr.write(
    `phone: refused a token that is not a paired phone's (a removed one, or from another login), from login ${tag}\n`,
  );
}

/**
 * Whether a request comes from this listener's own page, or from no page at all. Serve says which
 * host it was asked for; a page of another site has its own name in Origin, and one that made its
 * name lead to 127.0.0.1 has it in Host (#689).
 */
export function fromOwnPage(headers: http.IncomingHttpHeaders): boolean {
  const forwarded = headers['x-forwarded-host'];
  const host = (typeof forwarded === 'string' ? forwarded : (headers.host ?? '')).toLowerCase();
  if (!/^(?:[a-z0-9-]+\.)+ts\.net(?::\d+)?$|^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)) {
    return false;
  }
  const { origin } = headers;
  if (origin === undefined) return true;
  if (!URL.canParse(origin)) return false;
  // A URL drops the port its scheme has anyway; the host header may still name it.
  const at = new URL(origin);
  return at.host === host || `${at.hostname}:${at.port || 443}` === host;
}

function loginOf(req: http.IncomingMessage): string | null {
  const parsed = TailnetLogin.safeParse(req.headers[TAILSCALE_LOGIN_HEADER]);
  return parsed.success ? parsed.data : null;
}

/** The phone page as the built UI has it now, or none. */
async function readPage(page: { index: string | null; dir: string | null }): Promise<void> {
  if (!page.dir) return;
  const html = await readFile(path.join(page.dir, 'index.html'), 'utf8').catch(() => null);
  page.index = html === null ? null : phoneIndex(html);
}

async function handle(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  phone: PhoneService,
  services: Services,
  page: { index: string | null; dir: string | null },
): Promise<void> {
  for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
  withoutCors(res);
  // Tailscale Serve names who is asking; Funnel (the public internet) and anything else do not.
  const login = loginOf(req);
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://127.0.0.1');
  traceRequest(req, res, pathname, 'phone');
  if (!phone.enabled() || !login) {
    sendJson(res, 403, { error: 'Device access works over your own tailnet only.' });
    return;
  }
  if (!fromOwnPage(req.headers)) {
    sendJson(res, 403, { error: 'Only the page of this FlightDirector may ask that.' });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/' || pathname === '/index.html') {
      // Read each time, so the page always names the asset files that are there now (a build or
      // an update replaces them while the listener is up).
      await readPage(page);
      if (page.index === null) {
        res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('The page for devices was not found in this FlightDirector. Run pnpm build first.');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : page.index);
      return;
    }
    // A browser asks for one unasked; the page has none.
    if (pathname === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = page.dir ? phoneAsset(page.dir, pathname) : null;
    if (file) {
      const body = await readFile(file).catch(() => null);
      if (body) {
        res.writeHead(200, {
          'Content-Type': TYPES[path.extname(file)] as string,
          // Built assets carry a hash of their content in their name.
          'Cache-Control': 'public, max-age=31536000, immutable',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
    }
  }
  if (pathname === '/phone/pair' && req.method === 'POST') {
    const body = await readJson(req, res, PhonePairRequest);
    if (!body) return;
    // If the phone goes away while the user has yet to answer, the pairing ends there.
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });
    const paired = await phone.pair(body.code, body.name, login, gone.signal);
    logAction(phone.authenticate(paired.token, login) ?? { id: 'unknown' }, 'paired');
    sendJson(res, 200, paired);
    return;
  }
  const presented = requestToken(req.headers, undefined);
  const device = phone.authenticate(presented, login);
  if (!device) {
    // Not its login (#476): the trace is for the app's own workings, not who asked.
    trace.info('phone', 'refused', {}, { why: 'not paired', path: pathname });
    // A token that opens nothing (a removed phone's, a stolen one, one from another tailnet
    // login) is in daemon.log, once a minute per login (#591): never the token, nor the login.
    if (presented) refusedToken(login);
    sendJson(res, 401, { error: 'This device is not paired.' });
    return;
  }
  if (!phone.mayRequest(device.id)) {
    trace.info('phone', 'too many requests', { deviceId: device.id });
    res.setHeader('Retry-After', '1');
    sendJson(res, 429, { error: 'Too many requests. Wait a moment.' });
    return;
  }
  if (!phoneMay(req.method, pathname)) {
    trace.info(
      'phone',
      'refused',
      { deviceId: device.id },
      { why: 'not allowed', method: req.method, path: pathname },
    );
    sendJson(res, 403, { error: 'That is done at the PC, not from a paired device.' });
    return;
  }
  if (req.method !== 'GET') logAction(device, `${req.method} ${pathname}`);
  // Removed while its request is still arriving or being answered: that ends too.
  const done = phone.hold(device.id, () => req.socket.destroy());
  res.on('close', done);
  const call: Call = { req, res, services, searchParams, viaPhone: true };
  await routeApi(call, pathname);
}

/**
 * Keep the phone listener up while device access is on, and down while it is off. It listens on
 * 127.0.0.1 only, on the port it had last time when that is free, so Tailscale Serve keeps
 * pointing at it. Returns what stops it for good.
 */
export function servePhone(
  phone: PhoneService,
  services: Services,
  uiDir: string | null,
): { dispose: () => Promise<void> } {
  const page: { index: string | null; dir: string | null } = { index: null, dir: uiDir };
  let server: http.Server | null = null;
  let disposed = false;
  // One change at a time: turning it on and off quickly must end in the last state asked for.
  let queue: Promise<void> = Promise.resolve();

  const start = async () => {
    await readPage(page);
    phone.setPage(page.index !== null);
    const next = http.createServer((req, res) => {
      handle(req, res, phone, services, page).catch((err: unknown) => answerFailure(res, err, req));
    });
    attachWebSocket(
      next,
      (req, pathname) => {
        const login = loginOf(req);
        if (pathname !== '/ws' || !login || !fromOwnPage(req.headers)) return null;
        const device = phone.authenticate(requestToken(req.headers, req.url), login);
        if (!device) return null;
        return {
          viewer: true,
          opened: (close) => phone.track(device.id, close),
          acted: (type) => logAction(device, type),
        };
      },
      services,
    );
    const saved = phone.savedPort();
    let port: number | null = null;
    if (saved !== null) {
      port = await new Promise<number | null>((resolve) => {
        next.once('error', () => resolve(null));
        next.listen(saved, '127.0.0.1', () => resolve((next.address() as AddressInfo).port));
      });
      next.removeAllListeners('error');
    }
    try {
      // Its old port is taken (or it never had one): another, which Serve must then be pointed at.
      port ??= await listenLocal(next);
      // Held as the listener only once its port is kept: one that could not be saved is closed
      // again, never left listening with nothing to close it (#582).
      await phone.setListening(port);
      server = next;
    } catch (err) {
      next.closeAllConnections();
      next.close();
      throw err;
    }
  };

  const stop = async () => {
    const old = server;
    server = null;
    if (old) {
      old.closeAllConnections();
      await new Promise<void>((resolve) => old.close(() => resolve()));
    }
    await phone.setListening(null);
  };

  const sync = () => {
    queue = queue
      .then(async () => {
        const wanted = phone.enabled() && !disposed;
        if (wanted && !server) await start();
        else if (!wanted && server) await stop();
      })
      .catch(async (err: unknown) => {
        console.error('daemon: the phone listener could not start:', err);
        server = null;
        // Not tried again until device access is turned off and on: the failure's own change
        // notice would otherwise start the next try at once, without end (#582).
        failed = true;
        await phone
          .setListening(null, err instanceof Error ? err.message : String(err))
          .catch(() => {});
      });
    return queue;
  };
  let failed = false;
  phone.onChange(() => {
    if (!phone.enabled()) failed = false;
    if (failed) return;
    if (phone.enabled() !== (server !== null)) void sync();
  });
  void sync();
  return {
    dispose: async () => {
      disposed = true;
      await sync();
    },
  };
}
