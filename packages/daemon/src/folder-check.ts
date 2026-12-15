import { stat } from 'node:fs/promises';
import path from 'node:path';

/** How long a folder may take to answer before it counts as not there. */
export const FOLDER_CHECK_MS = 3000;
/** How long a network share that did not answer is taken as down, without asking it again. */
export const SHARE_DOWN_MS = 30_000;

/**
 * Network shares that did not answer, by root (`\\host\share\`), until when. A stat that waits on
 * a dead share keeps one of the few threads every file operation of the daemon shares busy until
 * Windows gives up (#584), so it is not asked again for a while.
 */
const sharesDown = new Map<string, number>();

/** The share a UNC path is on, `\\host\share\` (any case), or null for a local path. */
function shareOf(p: string): string | null {
  if (!/^[\\/]{2}[^\\/?.]/.test(p)) return null;
  return path.parse(path.resolve(p)).root.toLowerCase();
}

/**
 * Whether `p` is a folder, answered within `ms`. A folder that does not answer in time (a dead
 * network path can hang for a minute) counts as not there, and the event loop is never blocked,
 * so other flights' hooks are still answered while this one waits. A share that timed out counts
 * as down for SHARE_DOWN_MS, until a check of it answers again.
 */
export function isDirectoryWithin(
  p: string,
  ms: number = FOLDER_CHECK_MS,
  statOf: (p: string) => Promise<{ isDirectory(): boolean }> = stat,
  now: () => number = Date.now,
): Promise<boolean> {
  const share = shareOf(p);
  const down = share ? sharesDown.get(share) : undefined;
  if (down !== undefined && now() < down) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (share) sharesDown.set(share, now() + SHARE_DOWN_MS);
      resolve(false);
    }, ms);
    statOf(p)
      .then(
        (s) => s.isDirectory(),
        () => false,
      )
      .then((is) => {
        clearTimeout(timer);
        // It answered, late or not: the share is up.
        if (share) sharesDown.delete(share);
        resolve(is);
      });
  });
}

/** For tests: forget which shares were down. */
export function resetSharesDown(): void {
  sharesDown.clear();
}
