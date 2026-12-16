// In-app updates from GitHub Releases (docs/SPEC.md, Updates). `pnpm package` writes the installer and
// update.json (version, file, sha512, size); both are attached to each release.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { UpdateManifest, type UpdateStatus } from '@fd/shared';

/** Negative, zero, or positive as `a` is older than, the same as, or newer than `b`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** update.json's contents, or null if it is not a valid manifest. */
export function parseManifest(json: string): UpdateManifest | null {
  try {
    return UpdateManifest.parse(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The update to offer: the manifest if it is newer than the running version. */
export function updateFrom(
  current: string,
  manifest: UpdateManifest | null,
): UpdateManifest | null {
  return manifest && compareVersions(manifest.version, current) > 0 ? manifest : null;
}

/**
 * The installer to run: an .exe directly inside the update folder, or null. The name must be a
 * plain file name: no separator, and none of the characters Windows refuses in one. A colon
 * would name a drive ("C:Setup.exe" is not absolute, and resolves into the folder only when the
 * folder is on that drive) or another stream of a file.
 */
export function installerPath(dir: string, file: string): string | null {
  if (!file.toLowerCase().endsWith('.exe')) return null;
  if (path.isAbsolute(file) || /[\\/:*?"<>|]/.test(file)) return null;
  const full = path.resolve(dir, file);
  return path.dirname(full) === path.resolve(dir) ? full : null;
}

/**
 * The installer to run for `update` from folder `dir`, once it is checked: directly inside the
 * folder (checked before anything is read), then its size, then its SHA-512, all as update.json
 * says. Otherwise the reason it must not run.
 */
export async function verifyInstaller(
  dir: string,
  update: UpdateManifest,
): Promise<{ exe: string } | { error: string }> {
  const exe = installerPath(dir, update.file);
  if (!exe) return { error: 'The update names an installer outside its folder.' };
  try {
    if ((await stat(exe)).size !== update.size)
      return { error: 'The installer is not the size its update.json says.' };
    const hash = createHash('sha512');
    await new Promise<void>((resolve, reject) => {
      createReadStream(exe)
        .on('data', (d) => hash.update(d))
        .on('end', resolve)
        .on('error', reject);
    });
    if (hash.digest('hex') !== update.sha512)
      return { error: 'The installer does not match its checksum.' };
  } catch (err) {
    return { error: `Could not read the installer: ${String(err)}` };
  }
  return { exe };
}

/** What the folder a release's installer is downloaded into is named, before mkdtemp's six. */
export const COPY_PREFIX = 'FlightDirector update ';

/**
 * The installer a release download left in `dir`, once checked against its update.json: the one
 * .exe there (GitHub turns spaces in an asset's name into dots, so it is found, not named), with
 * the size and SHA-512 the manifest says. Otherwise the reason it must not run.
 */
export async function verifyDownloaded(
  dir: string,
  update: UpdateManifest,
): Promise<{ exe: string } | { error: string }> {
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
    n.toLowerCase().endsWith('.exe'),
  );
  const [only] = names;
  if (names.length !== 1 || !only) {
    return { error: 'The release does not have exactly one installer.' };
  }
  return verifyInstaller(dir, { ...update, file: only });
}

/**
 * Remove the installer copies earlier updates left under `tempRoot` (about 100 MB each: the copy
 * has to outlive the app that started it). Only real folders with the copy's name, never a link.
 * One that cannot be removed, such as an installer still running, is left for the next start.
 * Returns how many were removed.
 */
export async function removeOldInstallerCopies(tempRoot: string): Promise<number> {
  const entries = await readdir(tempRoot, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(COPY_PREFIX)) continue;
    await rm(path.join(tempRoot, entry.name), { recursive: true }).then(
      () => removed++,
      () => {},
    );
  }
  return removed;
}

/**
 * Why Restart to update must refuse before reading anything, or null: only the installed app
 * installs updates, never a copy run from the repo.
 */
export function installRefusal(canInstall: boolean): string | null {
  return canInstall
    ? null
    : 'Updates install into the installed app, not a copy run from the repo.';
}

/**
 * `run`, but never twice at once: a call while one is under way gets `busy` at once. Main keeps
 * this, not the Settings dialog, so closing and reopening the dialog during a download cannot start
 * a second install (#383).
 */
export function oneAtATime<T>(run: () => Promise<T>, busy: T): () => Promise<T> {
  let running = false;
  return async () => {
    if (running) return busy;
    running = true;
    try {
      return await run();
    } finally {
      running = false;
    }
  };
}

/**
 * The order of an install: check there is an update, ask, download the installer into a private
 * folder and check it, run it, then quit once it has started. A cancel, a failed (or throwing)
 * download, or an installer that cannot start leaves the app running as before. Returns the error
 * to show, 'cancelled', or null once it quits.
 */
export async function installUpdate(steps: {
  /** Null when there is an update to install, else why not. */
  check: () => Promise<string | null>;
  confirm: () => Promise<boolean>;
  download: () => Promise<{ exe: string } | { error: string }>;
  /** Start the installer; resolves once its process has started, rejects if it cannot start. */
  run: (exe: string) => Promise<void>;
  /** Commit to quitting; resolves once what must go before (closes on Undo) has gone. */
  quit: () => void | Promise<void>;
}): Promise<string | null> {
  // Check before asking, so a missing update is reported without stopping anything.
  const problem = await steps.check();
  if (problem) return problem;
  if (!(await steps.confirm())) return 'cancelled';
  // Then run the verified download, with no wait between its check and its start.
  let verified: { exe: string } | { error: string };
  try {
    verified = await steps.download();
  } catch (err) {
    return `Could not download the installer: ${String(err)}`;
  }
  if ('error' in verified) return verified.error;
  // Quit only once the installer is running: if it cannot start (blocked or quarantined), the
  // app stays open with its flights and says why.
  try {
    await steps.run(verified.exe);
  } catch (err) {
    return `Could not start the installer: ${String(err)}`;
  }
  await steps.quit();
  return null;
}

/**
 * What an update leaves in the app's data (`last-update.json`) just before its installer runs,
 * so the next start can say whether it took (#467): the version it ran from, the one it
 * installs, and when.
 */
export interface LastUpdate {
  from: string;
  to: string;
  at: number;
}

/** The record in `text`, or null when it is not one. */
export function readLastUpdate(text: string): LastUpdate | null {
  try {
    const r = JSON.parse(text) as Partial<LastUpdate>;
    const version = (v: unknown) => typeof v === 'string' && /^\d+(\.\d+){0,3}$/.test(v);
    if (!version(r.from) || !version(r.to) || typeof r.at !== 'number') return null;
    return { from: r.from as string, to: r.to as string, at: r.at };
  } catch {
    return null;
  }
}

/** What the start after an update says about it, running `current`. */
export function lastUpdateLine(record: LastUpdate, current: string): string {
  const when = new Date(record.at).toISOString();
  return current === record.to
    ? `main: updated from ${record.from} to ${record.to} (installer started ${when})\n`
    : `main: an update to ${record.to} was started at ${when}, but this is still ${current}: the installer did not finish\n`;
}

/** A release as `latestRelease` finds it: its tag and its update.json. */
export interface Release {
  tag: string;
  manifest: UpdateManifest;
}

/**
 * The app's look at the newest release (#298). Each check gives back the release it found with
 * the status it made of it, so an install acts on its own check: a check that ends meanwhile (the
 * hourly one) cannot change which release it downloads.
 */
export function updateChecker(deps: {
  /** The newest release, or null when there is none. */
  latest: () => Promise<Release | null>;
  /** What to say when looking failed (offline, GitHub limiting requests). */
  problem: (err: unknown) => string;
  /** Told every status a check makes, for the board. */
  publish: (status: UpdateStatus) => void;
  initial: UpdateStatus;
}): {
  status: () => UpdateStatus;
  check: () => Promise<{ status: UpdateStatus; release: Release | null }>;
} {
  let status = deps.initial;
  return {
    status: () => status,
    check: async () => {
      let release: Release | null = null;
      let error: string | null = null;
      try {
        release = await deps.latest();
      } catch (err) {
        error = deps.problem(err);
      }
      const available = release ? updateFrom(status.current, release.manifest) : null;
      status = { ...status, available, error };
      deps.publish(status);
      return { status, release: available ? release : null };
    },
  };
}

/**
 * The check and download steps of an install (installUpdate), from one checker: the download is
 * of the release this install's own check found, or nothing.
 */
export function installSteps(
  checker: ReturnType<typeof updateChecker>,
  download: (release: Release) => Promise<{ exe: string } | { error: string }>,
): {
  check: () => Promise<string | null>;
  download: () => Promise<{ exe: string } | { error: string }>;
  /** The version this install's own check chose, the one it downloads and runs (#484). */
  version: () => string | null;
} {
  let chosen: Release | null = null;
  return {
    version: () => chosen?.manifest.version ?? null,
    check: async () => {
      const { status, release } = await checker.check();
      chosen = release;
      if (status.error) return status.error;
      return chosen ? null : 'No update is available.';
    },
    download: async () => (chosen ? download(chosen) : { error: 'No update is available.' }),
  };
}
