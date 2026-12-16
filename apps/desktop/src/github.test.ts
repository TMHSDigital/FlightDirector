import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  downloadInstaller,
  type Fetch,
  getFromGitHub,
  latestRelease,
  ReleaseError,
  releaseCause,
  releaseProblem,
  UPDATE_REPO,
} from './github.js';

const bytes = Buffer.from('MZ installer bytes');
const manifest = {
  version: '1.7.1',
  file: 'FlightDirector Setup 1.7.1.exe',
  sha512: createHash('sha512').update(bytes).digest('hex'),
  size: bytes.length,
  builtAt: '2026-12-06T20:00:00.000Z',
};

const API = `https://api.github.com/repos/${UPDATE_REPO}/releases`;
const DOWNLOAD = `https://github.com/${UPDATE_REPO}/releases/download`;
const ASSETS = 'https://release-assets.githubusercontent.com/x';

/**
 * A stand-in GitHub: the API answers with `release`, and a release download redirects to the
 * asset host, which serves `files` by name. Records every URL asked for.
 */
function fakeGitHub(
  release: { tag_name: string; assets?: { name: string }[] },
  files: Record<string, string | Buffer>,
) {
  const urls: string[] = [];
  const fetch: Fetch = async (url, init) => {
    urls.push(url);
    expect(init.redirect).toBe('manual');
    if (url === `${API}/latest` || url === `${API}/tags/${release.tag_name}`) {
      return Response.json(release);
    }
    if (url.startsWith(`${DOWNLOAD}/`)) {
      const name = decodeURIComponent(url.split('/').pop() as string);
      return new Response(null, { status: 302, headers: { location: `${ASSETS}/${name}` } });
    }
    if (url.startsWith(`${ASSETS}/`)) {
      const body = files[decodeURIComponent(url.split('/').pop() as string)];
      return body === undefined ? new Response('no', { status: 404 }) : new Response(body);
    }
    return new Response('unexpected', { status: 500 });
  };
  return { fetch, urls };
}

describe('getFromGitHub', () => {
  it('refuses another host, plain http, and a redirect off GitHub', async () => {
    const fetch: Fetch = async () =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example.com/a.exe' } });
    await expect(getFromGitHub(fetch, 'https://example.com/x', '*/*', 1000)).rejects.toThrow(
      /example\.com/,
    );
    await expect(getFromGitHub(fetch, 'http://github.com/x', '*/*', 1000)).rejects.toThrow();
    await expect(getFromGitHub(fetch, `${DOWNLOAD}/v1.0.0/a.exe`, '*/*', 1000)).rejects.toThrow(
      /evil\.example\.com/,
    );
  });

  it('refuses a redirect with no address (#358)', async () => {
    const fetch: Fetch = async () => new Response(null, { status: 302 });
    await expect(getFromGitHub(fetch, 'https://github.com/a', '*/*', 1000)).rejects.toThrow(
      /redirect with no address/,
    );
  });

  it('stops after five redirects', async () => {
    const fetch: Fetch = async () =>
      new Response(null, { status: 302, headers: { location: 'https://github.com/again' } });
    await expect(getFromGitHub(fetch, 'https://github.com/a', '*/*', 1000)).rejects.toThrow(
      /Too many redirects/,
    );
  });
});

describe('latestRelease', () => {
  it("reads the newest release's tag and its update.json, from this repo only", async () => {
    const gh = fakeGitHub({ tag_name: 'v1.7.1' }, { 'update.json': JSON.stringify(manifest) });
    expect(await latestRelease(gh.fetch)).toEqual({ tag: 'v1.7.1', manifest });
    expect(gh.urls).toEqual([
      `${API}/latest`,
      `${DOWNLOAD}/v1.7.1/update.json`,
      `${ASSETS}/update.json`,
    ]);
  });

  it('refuses an update.json larger than any real one (#358, #594)', async () => {
    const big = { 'update.json': JSON.stringify(manifest).padEnd(64 * 1024 + 1, ' ') };
    await expect(latestRelease(fakeGitHub({ tag_name: 'v1.7.1' }, big).fetch)).rejects.toThrow(
      /too large/,
    );
  });

  it('says GitHub is limiting requests when it answers 403 (#358)', async () => {
    const limited: Fetch = async () => new Response('slow down', { status: 403 });
    const err = await latestRelease(limited).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseError);
    expect((err as ReleaseError).status).toBe(403);
    expect(releaseProblem(err)).toMatch(/limiting requests/);
  });

  it('says what is wrong with a release no app can update from, never "up to date" (#594)', async () => {
    const odd = fakeGitHub({ tag_name: 'nightly' }, {});
    const tag = await latestRelease(odd.fetch).catch((e: unknown) => e);
    expect(tag).toBeInstanceOf(ReleaseError);
    expect(releaseProblem(tag)).toMatch(/tag is not a version/);
    expect(odd.urls).toHaveLength(1);
    const other = { 'update.json': JSON.stringify(manifest) };
    await expect(latestRelease(fakeGitHub({ tag_name: 'v1.7.2' }, other).fetch)).rejects.toThrow(
      /names 1\.7\.1, not v1\.7\.2/,
    );
    const partial = { 'update.json': JSON.stringify({ version: '1.7.1' }) };
    await expect(latestRelease(fakeGitHub({ tag_name: 'v1.7.1' }, partial).fetch)).rejects.toThrow(
      /not valid/,
    );
  });

  it('gives the real reason a request failed, for daemon.log (#594)', () => {
    const failed = new TypeError('fetch failed', {
      cause: Object.assign(new Error('unable to verify the first certificate'), {
        code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      }),
    });
    expect(releaseCause(failed)).toBe('fetch failed (UNABLE_TO_VERIFY_LEAF_SIGNATURE)');
    expect(releaseCause(new Error('plain'))).toBe('plain');
    expect(releaseProblem(failed)).toMatch(/Could not reach GitHub/);
  });
});

describe('downloadInstaller', () => {
  let temp: string;
  beforeEach(async () => {
    temp = await mkdtemp(path.join(os.tmpdir(), 'fd gh '));
  });
  afterEach(async () => {
    await rm(temp, { recursive: true, force: true });
  });

  const release = (exe: Buffer, names = ['FlightDirector.Setup.1.7.1.exe', 'update.json']) =>
    fakeGitHub(
      { tag_name: 'v1.7.1', assets: names.map((name) => ({ name })) },
      { 'FlightDirector.Setup.1.7.1.exe': exe },
    );

  it('downloads into a new folder of its own and returns the checked installer', async () => {
    const got = await downloadInstaller(release(bytes).fetch, 'v1.7.1', manifest, temp);
    if (!('exe' in got)) throw new Error(got.error);
    expect(path.basename(got.exe)).toBe('FlightDirector.Setup.1.7.1.exe');
    expect(path.dirname(path.dirname(got.exe))).toBe(temp);
    expect(path.basename(path.dirname(got.exe))).toMatch(/^FlightDirector update /);
  });

  it('removes a download that does not match, is too large, or failed', async () => {
    const short = Buffer.from('MZ');
    expect(await downloadInstaller(release(short).fetch, 'v1.7.1', manifest, temp)).toEqual({
      error: 'The installer is not the size its update.json says.',
    });
    const big = Buffer.concat([bytes, Buffer.from('more')]);
    expect(await downloadInstaller(release(big).fetch, 'v1.7.1', manifest, temp)).toEqual({
      error: 'The installer is larger than its update.json says.',
    });
    const missing = await downloadInstaller(
      fakeGitHub({ tag_name: 'v1.7.1', assets: [{ name: 'a.exe' }] }, {}).fetch,
      'v1.7.1',
      manifest,
      temp,
    );
    expect('error' in missing && missing.error).toMatch(/GitHub answered 404/);
    expect(await readdir(temp)).toEqual([]);
  });

  it('ends with an error, not a wait, when saving the installer fails (#378)', async () => {
    const big = Buffer.alloc(256 * 1024, 1);
    const full = () =>
      new Writable({
        highWaterMark: 1,
        write(_chunk, _encoding, done) {
          done(new Error('ENOSPC: no space left on device'));
        },
      });
    const got = await downloadInstaller(
      release(big).fetch,
      'v1.7.1',
      { ...manifest, size: big.length },
      temp,
      { open: full },
    );
    expect(got).toEqual({ error: 'Could not save the installer: ENOSPC: no space left on device' });
    expect(await readdir(temp)).toEqual([]);
  });

  it('gives a slow download all the time it needs, and stops one that stalls (#378)', async () => {
    const { fetch } = release(bytes);
    // The installer's body sends one part and then nothing more.
    const stalled: Fetch = async (url, init) => {
      const res = await fetch(url, init);
      if (!url.startsWith(`${ASSETS}/`)) return res;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([77, 90]));
          },
        }),
      );
    };
    const got = await downloadInstaller(stalled, 'v1.7.1', manifest, temp, { idleMs: 50 });
    expect(got).toEqual({
      error:
        'The download stalled: nothing arrived for a minute. Check the connection, then try again.',
    });
    expect(await readdir(temp)).toEqual([]);
  });

  it('refuses a single installer whose name is not a plain file name (#358)', async () => {
    for (const name of ['..\\FlightDirector.exe', 'FlightDirector Setup.exe']) {
      const gh = fakeGitHub(
        { tag_name: 'v1.7.1', assets: [{ name }, { name: 'update.json' }] },
        { [name]: bytes },
      );
      expect(await downloadInstaller(gh.fetch, 'v1.7.1', manifest, temp)).toEqual({
        error: 'The release does not have exactly one installer.',
      });
      expect(gh.urls).toEqual([`${API}/tags/v1.7.1`]);
    }
    expect(await readdir(temp)).toEqual([]);
  });

  it('refuses a release without exactly one installer', async () => {
    const two = release(bytes, ['a.exe', 'b.exe']);
    expect(await downloadInstaller(two.fetch, 'v1.7.1', manifest, temp)).toEqual({
      error: 'The release does not have exactly one installer.',
    });
    expect(two.urls).toEqual([`${API}/tags/v1.7.1`]);
  });

  it('asks for nothing for a tag that is not a version', async () => {
    let asked = false;
    const fetch: Fetch = async () => {
      asked = true;
      return new Response('');
    };
    expect(await downloadInstaller(fetch, '../x', manifest, temp)).toEqual({
      error: 'Not a release of the app.',
    });
    expect(asked).toBe(false);
  });
});

describe('releaseProblem', () => {
  it('says when GitHub limits requests, what it answered, or that it was not reached', () => {
    expect(releaseProblem(new ReleaseError('GitHub answered 403.', 403))).toMatch(/limiting/);
    expect(releaseProblem(new ReleaseError('GitHub answered 500.', 500))).toBe(
      'Could not read GitHub Releases: GitHub answered 500.',
    );
    expect(releaseProblem(new TypeError('fetch failed'))).toMatch(/Could not reach GitHub/);
  });
});
