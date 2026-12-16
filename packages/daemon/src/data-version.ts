// Which version of FlightDirector last used the app's data (#621). A store reads its file with
// the schema this build knows and saves it back whole, so an older build, run after a newer one,
// drops every field it does not know (a mission's pause, a setting) at its first save. Before any
// store reads its file, the daemon compares the version written here with its own: when the data
// is from a newer version, each JSON document in the folder is copied once into a folder of its
// own, so going back to the newer version can bring them back, and the user is told.
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The file, in the app's data folder, that names the version that used it last. */
export const DATA_VERSION_FILE = 'data-version.json';

/** A version as numbers (1.19.0 is [1, 19, 0]), or null for anything that is not one. */
export function parseVersion(text: unknown): [number, number, number] | null {
  const m = typeof text === 'string' ? /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(text) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Whether version `a` is newer than `b`. */
export function newerThan(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if ((a[i] as number) !== (b[i] as number)) return (a[i] as number) > (b[i] as number);
  }
  return false;
}

/**
 * Check the data folder against this build's version, before any store reads it. When a newer
 * version used it last, copy every JSON document at its top level into `newer-<version>` (once:
 * a copy already there is kept) and say so in daemon.log and on the board's errors. Then record
 * this version. Returns the folder the copies went to, or null when none were made. Never
 * throws: the app starts whatever happens here.
 */
export async function checkDataVersion(
  dataDir: string,
  appVersion: string | undefined,
): Promise<string | null> {
  const own = parseVersion(appVersion);
  if (!own) return null;
  const file = path.join(dataDir, DATA_VERSION_FILE);
  let last: [number, number, number] | null = null;
  let lastText = '';
  try {
    const json = JSON.parse(await readFile(file, 'utf8')) as { version?: unknown };
    last = parseVersion(json.version);
    lastText = String(json.version);
  } catch {
    // No file yet (a new folder, or a version before 1.20): nothing to compare with.
  }
  let kept: string | null = null;
  if (last && newerThan(last, own)) {
    kept = path.join(dataDir, `newer-${lastText}`);
    try {
      await mkdir(kept, { recursive: true });
      for (const name of await readdir(dataDir)) {
        if (!name.endsWith('.json') || name === DATA_VERSION_FILE) continue;
        const from = path.join(dataDir, name);
        const to = path.join(kept, name);
        if (!(await stat(from).catch(() => null))?.isFile()) continue;
        if (await stat(to).catch(() => null)) continue;
        await copyFile(from, to);
      }
      console.error(
        `daemon: this data was last used by FlightDirector ${lastText}, newer than this ${appVersion}. What this version does not know is dropped when it saves, so a copy of the data was kept in ${kept}.`,
      );
    } catch (err) {
      console.error(
        `daemon: this data is from FlightDirector ${lastText}, and could not be copied aside:`,
        err,
      );
      kept = null;
    }
  }
  // This version used it last now, so the copy is made once per step back.
  if (!last || newerThan(own, last) || kept) {
    await writeFile(file, `${JSON.stringify({ version: appVersion })}\n`).catch((err: unknown) =>
      console.error(`daemon: ${DATA_VERSION_FILE} could not be written:`, err),
    );
  }
  return kept;
}
