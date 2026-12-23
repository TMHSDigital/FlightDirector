// The folders a connected app is shown (docs/SPEC.md, Connected apps; #691): the recent ones, and
// why no flight can be started in each, by the checks a start by the Assistant goes through.
import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_APP_FOLDERS } from './app-board.js';
import { handsOffFolder, launchNeedsUser } from './assistant-limits.js';
import type { Services } from './routes/types.js';

/** Looking at thirty folders on the disk is not done for every change on the board. */
const KEEP_MS = 10_000;
/** A folder on a share that has gone answers late or never. */
const LOOK_MS = 3_000;

export interface AppFolder {
  path: string;
  noStart: string | null;
}

/** Why an app may start no flight in a folder, or null. Asked again by the start itself. */
export async function startRefusal(
  assistant: Pick<Services['assistant'], 'folder'>,
  folder: string,
  handsOff: readonly string[],
): Promise<string | null> {
  const real = (p: string) => realpath(p).catch(() => p);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), LOOK_MS);
  });
  const looked = await Promise.race([
    Promise.all([folder, os.homedir(), path.dirname(assistant.folder)].map(real)),
    late,
  ]);
  clearTimeout(timer);
  if (!looked) return 'that folder cannot be reached';
  const [at, home, appData] = looked as [string, string, string];
  if (handsOffFolder(folder, handsOff) ?? handsOffFolder(at, handsOff)) {
    return 'the user keeps that folder to themselves';
  }
  // Without a mode: the check objects to any it is given. The paths in its reasons stay here.
  const reasons = launchNeedsUser({ folder: at }, home, appData);
  return reasons.length > 0
    ? 'a flight there would reach too much, so only the user starts one'
    : null;
}

/**
 * The folders as last looked at: none at first. It looks again in the background, so a slow disk
 * never holds up the board, and calls `changed` when it has.
 */
export class AppFolders {
  readonly #services: Pick<Services, 'recent' | 'assistant'>;
  readonly #changed: () => void;
  #list: readonly AppFolder[] = [];
  #key = '';
  #lookedAt = Number.NEGATIVE_INFINITY;
  #looking = false;

  constructor(services: Pick<Services, 'recent' | 'assistant'>, changed: () => void) {
    this.#services = services;
    this.#changed = changed;
  }

  async now(handsOff: readonly string[]): Promise<readonly AppFolder[]> {
    const key = JSON.stringify([await this.#services.recent.get(), handsOff]);
    if (!this.#looking && (key !== this.#key || performance.now() - this.#lookedAt > KEEP_MS)) {
      this.#looking = true;
      void this.#look(handsOff)
        .catch((err: unknown) => console.error('daemon: recent folders for an app:', err))
        .finally(() => {
          this.#key = key;
          this.#lookedAt = performance.now();
          this.#looking = false;
          this.#changed();
        });
    }
    return this.#list;
  }

  async #look(handsOff: readonly string[]): Promise<void> {
    const recent = (await this.#services.recent.list()).slice(0, MAX_APP_FOLDERS);
    this.#list = await Promise.all(
      recent.map(async (f) => ({
        path: f.path,
        noStart: f.exists
          ? await startRefusal(this.#services.assistant, f.path, handsOff)
          : 'that folder cannot be found',
      })),
    );
  }
}
