// Recent folders (docs/SPEC.md, Launches): where flights were started, newest first, so the
// sidebar can start one there again in one click.
import path from 'node:path';
import { type FlightInfo, MAX_RECENT_FOLDERS, type RecentFolder, RecentFolders } from '@fd/shared';
import { isDirectoryWithin } from './folder-check.js';
import { isInside, PathListStore, samePath } from './path-list.js';

/**
 * The folder a started flight puts in Recent: its own, or for a worktree flight the same folder
 * in the repo, so Recent never fills up with worktree folders. Pure.
 */
export function recentFolder(flight: Pick<FlightInfo, 'cwd' | 'worktree'>): string {
  const wt = flight.worktree;
  if (!wt) return flight.cwd;
  return isInside(flight.cwd, wt.path)
    ? path.join(wt.repo, path.relative(wt.path, flight.cwd))
    : wt.repo;
}

/** recent.json: folders flights were started in, newest first. */
export class RecentStore extends PathListStore {
  constructor(file: string | null) {
    super(file, RecentFolders, MAX_RECENT_FOLDERS);
  }

  /** Put a folder at the top, once. */
  add(folder: string): Promise<void> {
    return this.update((list) =>
      [folder, ...list.filter((p) => !samePath(p, folder))].slice(0, MAX_RECENT_FOLDERS),
    );
  }

  remove(folder: string): Promise<void> {
    return this.update((list) => list.filter((p) => !samePath(p, folder)));
  }

  /**
   * The list with whether each folder is still there, all checked at once, each for at most
   * FOLDER_CHECK_MS: a folder on a share that has gone counts as not there instead of holding up
   * Recent, as for a resume offer (#452).
   */
  async list(
    isDirectory: (p: string) => Promise<boolean> = (p) => isDirectoryWithin(p),
  ): Promise<RecentFolder[]> {
    return Promise.all(
      (await this.get()).map(async (p) => ({ path: p, exists: await isDirectory(p) })),
    );
  }
}
