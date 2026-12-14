import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COPY_PREFIX,
  compareVersions,
  installerPath,
  installRefusal,
  installSteps,
  installUpdate,
  lastUpdateLine,
  oneAtATime,
  parseManifest,
  type Release,
  readLastUpdate,
  removeOldInstallerCopies,
  updateChecker,
  updateFrom,
  verifyDownloaded,
  verifyInstaller,
} from './update.js';

describe('the record an update leaves (#467)', () => {
  const at = Date.parse('2026-12-13T18:00:00Z');

  it('reads only a whole record', () => {
    expect(readLastUpdate(JSON.stringify({ from: '1.15.4', to: '1.15.5', at }))).toEqual({
      from: '1.15.4',
      to: '1.15.5',
      at,
    });
    expect(readLastUpdate('not json')).toBeNull();
    expect(readLastUpdate(JSON.stringify({ from: '1.15.4', to: 'unknown', at }))).toBeNull();
    expect(readLastUpdate(JSON.stringify({ from: '1.15.4', to: '1.15.5' }))).toBeNull();
  });

  it('says at the next start whether the update took', () => {
    const record = { from: '1.15.4', to: '1.15.5', at };
    expect(lastUpdateLine(record, '1.15.5')).toBe(
      'main: updated from 1.15.4 to 1.15.5 (installer started 2026-12-13T18:00:00.000Z)\n',
    );
    expect(lastUpdateLine(record, '1.15.4')).toBe(
      'main: an update to 1.15.5 was started at 2026-12-13T18:00:00.000Z, but this is still 1.15.4: the installer did not finish\n',
    );
  });
});

describe('the install trust gate', () => {
  it('refuses a copy run from the repo before anything is read', () => {
    expect(installRefusal(false)).toMatch(/installed app/);
    expect(installRefusal(true)).toBeNull();
  });
});

const manifest = {
  version: '0.1.2',
  file: 'FlightDirector Setup 0.1.2.exe',
  sha512: 'a'.repeat(128),
  size: 1234,
  builtAt: '2026-11-29T20:00:00.000Z',
};

describe('compareVersions', () => {
  it('compares numerically, part by part', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});

describe('parseManifest', () => {
  it('accepts a manifest from pnpm package and rejects anything else', () => {
    expect(parseManifest(JSON.stringify(manifest))).toEqual(manifest);
    expect(parseManifest('{ nope')).toBeNull();
    expect(parseManifest(JSON.stringify({ ...manifest, version: 'latest' }))).toBeNull();
    expect(parseManifest(JSON.stringify({ ...manifest, sha512: 'short' }))).toBeNull();
  });
});

describe('updateFrom', () => {
  it('offers only a newer version', () => {
    expect(updateFrom('0.1.1', manifest)).toEqual(manifest);
    expect(updateFrom('0.1.2', manifest)).toBeNull();
    expect(updateFrom('0.2.0', manifest)).toBeNull();
    expect(updateFrom('0.1.1', null)).toBeNull();
  });
});

describe('installerPath', () => {
  const dir = path.join('C:\\', 'Users', 'Jane Doe', 'FlightDirector', 'release', 'dist');

  it('resolves the installer inside the update folder', () => {
    expect(installerPath(dir, manifest.file)).toBe(path.join(dir, manifest.file));
  });

  it('refuses a file outside the folder or one that is not an .exe', () => {
    expect(installerPath(dir, '..\\evil.exe')).toBeNull();
    expect(installerPath(dir, 'C:\\Windows\\evil.exe')).toBeNull();
    expect(installerPath(dir, 'notes.txt')).toBeNull();
  });

  it('refuses a name with a drive or stream colon, or a wildcard', () => {
    // Not absolute, and on the folder's own drive it resolves to a file inside the folder.
    expect(installerPath(dir, 'C:Setup.exe')).toBeNull();
    expect(installerPath(dir, 'Setup.exe:other.exe')).toBeNull();
    expect(installerPath(dir, '*.exe')).toBeNull();
  });
});

describe('verifyInstaller', () => {
  let dir: string;
  const bytes = Buffer.from('MZ installer bytes');
  const good = () => ({
    ...manifest,
    file: 'FlightDirector Setup 0.1.2.exe',
    size: bytes.length,
    sha512: createHash('sha512').update(bytes).digest('hex'),
  });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd update '));
    await writeFile(path.join(dir, 'FlightDirector Setup 0.1.2.exe'), bytes);
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns the installer when its size and SHA-512 match', async () => {
    expect(await verifyInstaller(dir, good())).toEqual({
      exe: path.join(dir, 'FlightDirector Setup 0.1.2.exe'),
    });
  });

  it('refuses a size one byte off, then a changed byte of the same size', async () => {
    expect(await verifyInstaller(dir, { ...good(), size: bytes.length + 1 })).toEqual({
      error: 'The installer is not the size its update.json says.',
    });
    const changed = Buffer.from(bytes);
    changed[0] = 0x4e;
    await writeFile(path.join(dir, 'FlightDirector Setup 0.1.2.exe'), changed);
    expect(await verifyInstaller(dir, good())).toEqual({
      error: 'The installer does not match its checksum.',
    });
  });

  it('removes the copies earlier updates left in temp, and nothing else there', async () => {
    const temp = path.join(dir, 'temp');
    await mkdir(temp);
    for (let i = 0; i < 2; i++) await mkdtemp(path.join(temp, COPY_PREFIX));
    await mkdir(path.join(temp, 'FlightDirector acl x'));
    await mkdir(path.join(temp, 'Other update'));
    // A file with the copy's name is not a copy folder.
    await writeFile(path.join(temp, 'FlightDirector update notes.txt'), 'keep');
    expect(await removeOldInstallerCopies(temp)).toBe(2);
    expect((await readdir(temp)).sort()).toEqual([
      'FlightDirector acl x',
      'FlightDirector update notes.txt',
      'Other update',
    ]);
    // A temp folder that is missing is not an error.
    expect(await removeOldInstallerCopies(path.join(temp, 'missing'))).toBe(0);
  });

  it('finds the one installer a release download left, whatever GitHub named it', async () => {
    // GitHub turns the spaces in an asset's name into dots.
    const dl = path.join(dir, 'download');
    await mkdir(dl);
    await writeFile(path.join(dl, 'FlightDirector.Setup.0.1.2.exe'), bytes);
    expect(await verifyDownloaded(dl, good())).toEqual({
      exe: path.join(dl, 'FlightDirector.Setup.0.1.2.exe'),
    });
    await writeFile(path.join(dl, 'Other.exe'), bytes);
    expect(await verifyDownloaded(dl, good())).toEqual({
      error: 'The release does not have exactly one installer.',
    });
    expect(await verifyDownloaded(path.join(dir, 'missing'), good())).toEqual({
      error: 'The release does not have exactly one installer.',
    });
  });

  it('refuses a missing installer, and one outside the folder before reading it', async () => {
    const missing = await verifyInstaller(dir, { ...good(), file: 'Other.exe' });
    expect('error' in missing && missing.error).toMatch(/^Could not read the installer/);
    // A matching installer one folder up is still refused by its name, before it is read.
    const builds = path.join(dir, 'builds');
    await mkdir(builds);
    await writeFile(path.join(dir, 'x.exe'), bytes);
    expect(await verifyInstaller(builds, { ...good(), file: '..\\x.exe' })).toEqual({
      error: 'The update names an installer outside its folder.',
    });
  });
});

describe('installUpdate', () => {
  const steps = (over: Partial<Parameters<typeof installUpdate>[0]> = {}) => {
    const order: string[] = [];
    const all = {
      check: async () => {
        order.push('check');
        return null;
      },
      confirm: async () => {
        order.push('confirm');
        return true;
      },
      download: async () => {
        order.push('download');
        return { exe: 'setup.exe' };
      },
      run: vi.fn(async (exe: string) => void order.push(`run ${exe}`)),
      quit: vi.fn(() => void order.push('quit')),
      ...over,
    };
    return { all, order };
  };

  it('checks, asks, downloads, then runs the download and quits once it has started', async () => {
    const { all, order } = steps();
    expect(await installUpdate(all)).toBeNull();
    expect(order).toEqual(['check', 'confirm', 'download', 'run setup.exe', 'quit']);
  });

  it('lets the quit finish what goes first, the closes on Undo (#350)', async () => {
    const { all, order } = steps({
      quit: vi.fn(async () => {
        order.push('flush closes');
        await new Promise((r) => setTimeout(r, 10));
        order.push('quit');
      }),
    });
    expect(await installUpdate(all)).toBeNull();
    expect(order.slice(-2)).toEqual(['flush closes', 'quit']);
  });

  it('stays open and says why when the installer cannot be started', async () => {
    const blocked = steps({
      run: vi.fn(async () => {
        throw new Error('spawn EACCES');
      }),
    });
    expect(await installUpdate(blocked.all)).toMatch(/^Could not start the installer: .*EACCES/);
    expect(blocked.all.quit).not.toHaveBeenCalled();
  });

  it('never quits when the check fails, the user cancels, or the download fails or throws', async () => {
    const bad = steps({ check: async () => 'bad' });
    expect(await installUpdate(bad.all)).toBe('bad');
    const cancel = steps({ confirm: async () => false });
    expect(await installUpdate(cancel.all)).toBe('cancelled');
    const failed = steps({ download: async () => ({ error: 'download failed' }) });
    expect(await installUpdate(failed.all)).toBe('download failed');
    const threw = steps({
      download: async () => {
        throw new Error('disk full');
      },
    });
    expect(await installUpdate(threw.all)).toMatch(
      /^Could not download the installer: .*disk full/,
    );
    for (const s of [bad, cancel, failed, threw]) {
      expect(s.all.run).not.toHaveBeenCalled();
      expect(s.all.quit).not.toHaveBeenCalled();
    }
  });
});

describe('updateChecker and installSteps (#298)', () => {
  const release = (version: string): Release => ({
    tag: `v${version}`,
    manifest: {
      version,
      file: `FlightDirector Setup ${version}.exe`,
      sha512: 'x',
      size: 1,
      builtAt: '2026-12-07T12:00:00.000Z',
    },
  });
  const initial = {
    current: '1.7.8',
    source: 'GitHub Releases',
    available: null,
    canInstall: true,
    error: null,
  };

  it('says what each check found, and publishes it', async () => {
    const published: unknown[] = [];
    const answers: (Release | null | Error)[] = [release('1.7.9'), null, new Error('gh missing')];
    const checker = updateChecker({
      latest: async () => {
        const next = answers.shift() ?? null;
        if (next instanceof Error) throw next;
        return next;
      },
      problem: (err) => `problem: ${(err as Error).message}`,
      publish: (status) => published.push(status),
      initial,
    });
    expect((await checker.check()).release?.tag).toBe('v1.7.9');
    expect(checker.status().available).toMatchObject({ version: '1.7.9' });
    expect(await checker.check()).toMatchObject({ release: null, status: { available: null } });
    expect((await checker.check()).status.error).toBe('problem: gh missing');
    expect(published).toHaveLength(3);
  });

  it('gives no release that is not newer than the app', async () => {
    const checker = updateChecker({
      latest: async () => release('1.7.8'),
      problem: String,
      publish: () => {},
      initial,
    });
    expect((await checker.check()).release).toBeNull();
  });

  it('downloads the release its own check found, whatever a later check found', async () => {
    const answers = [release('1.7.9'), release('1.8.0')];
    const checker = updateChecker({
      latest: async () => answers.shift() ?? null,
      problem: String,
      publish: () => {},
      initial,
    });
    const downloaded: string[] = [];
    const steps = installSteps(checker, async (r) => {
      downloaded.push(r.tag);
      return { exe: r.manifest.file };
    });
    expect(await steps.check()).toBeNull();
    // The hourly check runs between the install's check and its download.
    await checker.check();
    expect(await steps.download()).toEqual({ exe: 'FlightDirector Setup 1.7.9.exe' });
    expect(downloaded).toEqual(['v1.7.9']);
    // And says so for last-update.json, whatever the board's status now says (#484).
    expect(checker.status().available).toMatchObject({ version: '1.8.0' });
    expect(steps.version()).toBe('1.7.9');
  });

  it('downloads nothing when its check found no update', async () => {
    const checker = updateChecker({
      latest: async () => null,
      problem: String,
      publish: () => {},
      initial,
    });
    const download = vi.fn();
    const steps = installSteps(checker, download);
    expect(await steps.check()).toBe('No update is available.');
    expect(await steps.download()).toEqual({ error: 'No update is available.' });
    expect(download).not.toHaveBeenCalled();
  });
});

describe('oneAtATime (#383)', () => {
  it('refuses a second install while the first is under way, and allows one after', async () => {
    let finish: (v: string | null) => void = () => {};
    const run = vi.fn(() => new Promise<string | null>((r) => (finish = r)));
    const install = oneAtATime(run, 'An update is already being installed.');
    const first = install();
    expect(await install()).toBe('An update is already being installed.');
    expect(run).toHaveBeenCalledTimes(1);
    finish('cancelled');
    expect(await first).toBe('cancelled');
    const again = install();
    expect(run).toHaveBeenCalledTimes(2);
    finish(null);
    expect(await again).toBeNull();
  });

  it('allows another once the first has failed', async () => {
    const install = oneAtATime(async () => {
      throw new Error('no');
    }, 'busy');
    await expect(install()).rejects.toThrow('no');
    await expect(install()).rejects.toThrow('no');
  });
});
