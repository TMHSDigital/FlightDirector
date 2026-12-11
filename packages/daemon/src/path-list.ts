import path from 'node:path';
import type { z } from 'zod';
import { JsonStore } from './layouts.js';

/** A path compared the way Windows does: resolved, no trailing separator, any case. */
export function pathKey(p: string): string {
  const norm = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/**
 * Whether `child` is `folder` or inside it. A name like "..notes.md" is inside; only a ".."
 * segment leads out. The one containment check: git.ts's inside and worktrees.ts's insidePath
 * call it.
 */
export function isInside(child: string, folder: string): boolean {
  const rel = path.relative(folder, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Whether a path goes through a `.git` folder at any depth (a nested repo's or a submodule's
 * too). Windows opens `.git.`, `.git ` and the short name `GIT~1` as `.git`, so those count. The
 * one rule for "never in .git": the Files view's saves and the mission edit rules both use it
 * (#360).
 */
export function isGitPath(p: string): boolean {
  return p.split(/[\\/]/).some((part) => {
    const name = part.replace(/[. ]+$/, '').toLowerCase();
    return name === '.git' || /^git~\d/.test(name);
  });
}

/**
 * A JSON list of folders the daemon keeps for itself. Changes are serialized, since each one
 * reads the file and writes it back.
 */
export class PathListStore extends JsonStore<string[]> {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(file: string | null, schema: z.ZodType<string[]>, max: number) {
    super(file, schema, [], (json) =>
      Array.isArray(json)
        ? json.filter((p): p is string => typeof p === 'string' && p !== '').slice(0, max)
        : [],
    );
  }

  protected update(change: (list: string[]) => string[]): Promise<void> {
    const next = this.#queue.then(async () => {
      const list = await this.get();
      const changed = change(list);
      if (changed.length !== list.length || changed.some((p, i) => p !== list[i])) {
        await this.put(changed);
      }
    });
    this.#queue = next.catch(() => {});
    return next;
  }
}
