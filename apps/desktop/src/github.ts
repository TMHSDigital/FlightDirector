// Updates come from this repo's GitHub Releases (docs/SPEC.md, Updates), read over plain HTTPS
// from GitHub's public API and release downloads (#13): no account, no token, no gh. Requests go
// only to GitHub's own hosts, and a redirect anywhere else is refused.
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Writable } from 'node:stream';
import type { UpdateManifest } from '@fd/shared';
import { COPY_PREFIX, parseManifest, verifyDownloaded } from './update.js';

/** The repo whose releases update the app. Fixed: the page can never name another. */
export const UPDATE_REPO = 'TMHSDigital/FlightDirector';

/** A release tag the app takes updates from: v and a version, as `pnpm update-app` tags it. */
const TAG = /^v\d+\.\d+\.\d+$/;

/** An installer's asset name as GitHub keeps it (spaces become dots): plain characters only. */
const ASSET = /^[\w.-]+\.exe$/i;

/** The hosts a request or a redirect may go to: the API, release pages, and their asset storage. */
const HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

/** update.json is a few hundred bytes; anything far larger is not one. */
const MAX_MANIFEST_BYTES = 64 * 1024;

/** The fetch the app uses; tests pass their own. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A failed request, with the status GitHub answered (none when it was never reached). */
export class ReleaseError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * GET `url`, following redirects (at most 5) only to GitHub's hosts over https, and resolve to
 * the final successful response. Throws a ReleaseError for any other host or a failed answer.
 */
export async function getFromGitHub(
  fetch: Fetch,
  url: string,
  accept: string,
  /** How long it may take in all, or a signal that says when to stop. */
  wait: number | AbortSignal,
): Promise<Response> {
  const signal = typeof wait === 'number' ? AbortSignal.timeout(wait) : wait;
  let next = url;
  for (let hop = 0; hop <= 5; hop++) {
    const target = new URL(next);
    if (target.protocol !== 'https:' || !HOSTS.has(target.hostname)) {
      throw new ReleaseError(`Refused to download from ${target.hostname}.`);
    }
    const res = await fetch(target.href, {
      redirect: 'manual',
      headers: { Accept: accept, 'User-Agent': 'FlightDirector' },
      signal,
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new ReleaseError('GitHub sent a redirect with no address.');
      next = new URL(location, target).href;
      continue;
    }
    if (!res.ok) throw new ReleaseError(`GitHub answered ${res.status}.`, res.status);
    return res;
  }
  throw new ReleaseError('Too many redirects.');
}

/** What to tell the user when looking for or downloading an update failed. */
export function releaseProblem(err: unknown): string {
  if (err instanceof ReleaseError) {
    if (err.status === 403 || err.status === 429) {
      return 'GitHub is limiting requests from this network for now. Try Check now again in an hour.';
    }
    return `Could not read GitHub Releases: ${err.message}`;
  }
  return 'Could not reach GitHub. Check the connection, then Check now.';
}

/**
 * What really went wrong, for daemon.log (#594): Node's fetch throws "fetch failed" with the
 * reason (a name not found, a refused or reset connection, a certificate a proxy re-signed, a
 * timeout) in its cause, which the user's sentence leaves out.
 */
export function releaseCause(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause as
    | { code?: unknown; message?: unknown }
    | undefined;
  const why =
    typeof cause?.code === 'string'
      ? cause.code
      : typeof cause?.message === 'string'
        ? cause.message
        : null;
  return why ? `${err.message} (${why})` : err.message;
}

const API = `https://api.github.com/repos/${UPDATE_REPO}/releases`;
const DOWNLOAD = `https://github.com/${UPDATE_REPO}/releases/download`;
const JSON_TYPE = 'application/vnd.github+json';

/**
 * The newest release and its update.json. A release that is not one an app can update from (its
 * tag is not vX.Y.Z, or its update.json is too large, not one, or names another version than the
 * tag) is a ReleaseError, never "no update" (#594): a bad release would otherwise leave every app
 * saying it is up to date, with nothing in Settings or daemon.log. Throws what the request threw.
 */
export async function latestRelease(
  fetch: Fetch,
): Promise<{ tag: string; manifest: UpdateManifest } | null> {
  const release = (await (
    await getFromGitHub(fetch, `${API}/latest`, JSON_TYPE, 30_000)
  ).json()) as { tag_name?: unknown };
  const tag = release.tag_name;
  if (typeof tag !== 'string' || !TAG.test(tag)) {
    throw new ReleaseError("the newest release's tag is not a version (vX.Y.Z).");
  }
  const res = await getFromGitHub(
    fetch,
    `${DOWNLOAD}/${tag}/update.json`,
    'application/octet-stream',
    30_000,
  );
  const text = await res.text();
  if (text.length > MAX_MANIFEST_BYTES) {
    throw new ReleaseError(`the update.json of ${tag} is too large.`);
  }
  const manifest = parseManifest(text);
  if (!manifest) throw new ReleaseError(`the update.json of ${tag} is not valid.`);
  if (`v${manifest.version}` !== tag) {
    throw new ReleaseError(`the update.json of ${tag} names ${manifest.version}, not ${tag}.`);
  }
  return { tag, manifest };
}

/**
 * Download a release's installer into a new folder of its own under `tempRoot` (named so the next
 * start clears it) and check it against the release's update.json. The release must have exactly
 * one installer, and a download larger than update.json says is stopped. A download that fails or
 * does not match is removed. Never anything but this repo's release `tag`.
 */
export async function downloadInstaller(
  fetch: Fetch,
  tag: string,
  manifest: UpdateManifest,
  tempRoot: string,
  {
    idleMs = STALL_MS,
    open = (file: string) => createWriteStream(file, { flags: 'wx' }),
  }: { idleMs?: number; open?: (file: string) => Writable } = {},
): Promise<{ exe: string } | { error: string }> {
  if (!TAG.test(tag)) return { error: 'Not a release of the app.' };
  const dir = await mkdtemp(path.join(tempRoot, COPY_PREFIX));
  let result: { exe: string } | { error: string };
  // No deadline on the whole download, which a slow link needs more than ten minutes for: it
  // stops only when nothing has arrived for `idleMs` (#378).
  const stall = new AbortController();
  let idle: NodeJS.Timeout | undefined;
  const alive = () => {
    clearTimeout(idle);
    idle = setTimeout(() => stall.abort(), idleMs);
  };
  try {
    const release = (await (
      await getFromGitHub(fetch, `${API}/tags/${tag}`, JSON_TYPE, 30_000)
    ).json()) as { assets?: { name?: unknown }[] };
    const installers = (release.assets ?? [])
      .map((a) => a.name)
      .filter((n): n is string => typeof n === 'string' && n.toLowerCase().endsWith('.exe'));
    const [name] = installers;
    if (installers.length !== 1 || !name || !ASSET.test(name)) {
      result = { error: 'The release does not have exactly one installer.' };
    } else {
      alive();
      const res = await getFromGitHub(
        fetch,
        `${DOWNLOAD}/${tag}/${encodeURIComponent(name)}`,
        'application/octet-stream',
        stall.signal,
      );
      const written = await saveAtMost(
        res,
        open(path.join(dir, name)),
        manifest.size,
        alive,
        stall.signal,
      );
      result = written
        ? await verifyDownloaded(dir, manifest)
        : { error: 'The installer is larger than its update.json says.' };
    }
  } catch (err) {
    result = {
      error: stall.signal.aborted
        ? 'The download stalled: nothing arrived for a minute. Check the connection, then try again.'
        : err instanceof SaveError
          ? `Could not save the installer: ${err.message}`
          : `Could not download the installer. ${releaseProblem(err)}`,
    };
  } finally {
    clearTimeout(idle);
  }
  if ('error' in result) await rm(dir, { recursive: true, force: true }).catch(() => {});
  return result;
}

/** How long a download may go with nothing arriving before it is stopped. */
const STALL_MS = 60_000;

/** Writing the installer to disk failed (a full drive, say), not the download. */
class SaveError extends Error {}

/**
 * Write a response body to `out`, stopping (false) once it passes `limit` bytes. `onChunk` is
 * called as each part arrives; `stop` ends the read wherever it is waiting. A write that fails
 * ends it with a SaveError, never a wait for a `drain` that will not come (#378).
 */
async function saveAtMost(
  res: Response,
  out: Writable,
  limit: number,
  onChunk: () => void,
  stop: AbortSignal,
): Promise<boolean> {
  const closed = new Promise<void>((resolve, reject) => {
    out.once('close', resolve);
    out.once('error', (err: Error) => reject(new SaveError(err.message)));
  });
  // Awaited below; until then a failed write must not count as unhandled.
  closed.catch(() => {});
  let total = 0;
  let within = true;
  const reader = res.body?.getReader();
  const cancel = () => void reader?.cancel().catch(() => {});
  stop.addEventListener('abort', cancel, { once: true });
  try {
    while (reader) {
      const { done, value: chunk } = await reader.read();
      if (stop.aborted) throw new Error('the download stalled');
      if (done) break;
      onChunk();
      total += chunk.byteLength;
      if (total > limit) {
        within = false;
        break;
      }
      if (!out.write(chunk)) {
        await Promise.race([new Promise<void>((r) => out.once('drain', () => r())), closed]);
      }
      if (out.errored) break;
    }
  } finally {
    stop.removeEventListener('abort', cancel);
    // Whatever ended it, the download is let go.
    cancel();
    out.end();
    await closed;
  }
  return within;
}
