import { lstat, readdir } from 'node:fs/promises';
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
 * segment leads out. The one containment check. Also right for a drive root such as D:\.
 */
export function isInside(child: string, folder: string): boolean {
  return relativeBelow(folder, child) !== null;
}

/** `p` relative to `folder`: '' for `folder` itself, null when it is not inside (see isInside). */
export function relativeBelow(folder: string, p: string): string | null {
  const rel = path.relative(folder, p);
  const out = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return out ? null : rel;
}

const alnum = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/** The entry of `folder` among `names` with file id `id`, or null. */
async function sameEntry(folder: string, names: string[], id: bigint): Promise<string | null> {
  for (const entry of names) {
    const other = await lstat(path.join(folder, entry), { bigint: true }).catch(() => null);
    if (other?.ino === id) return entry;
  }
  return null;
}

/**
 * A folder with its 8.3 short names (`JANEDO~1`) written out long, as git reports it, so the two
 * compare equal (#337). Only a segment with `~<digit>` is looked up: its real entry is the one in
 * the parent folder with the same file id (lstat, so a junction is matched as itself and never
 * followed). Everything else, junctions included, stays as written. A path that cannot be read is
 * returned as it came. Windows only.
 */
export async function longPath(
  p: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (platform !== 'win32' || !/~\d/.test(p)) return p;
  const full = path.resolve(p);
  const { root } = path.parse(full);
  let out = root;
  for (const part of full.slice(root.length).split(path.sep).filter(Boolean)) {
    let name = part;
    if (/~\d/.test(part)) {
      try {
        const id = (await lstat(path.join(out, part), { bigint: true })).ino;
        const entries = (await readdir(out)).filter((e) => e !== part);
        // A short name starts like its long one (FDLONG~1 for "fd long temp"), so those are tried
        // first; a hashed one (FD0A12~1) only matches when every entry is tried.
        const stem = alnum(part.slice(0, part.indexOf('~')));
        const likely = entries.filter((e) => alnum(e).startsWith(stem));
        for (const group of [likely, entries.filter((e) => !likely.includes(e))]) {
          const found = await sameEntry(out, group, id);
          if (found) {
            name = found;
            break;
          }
        }
      } catch {
        // Not there (yet), or not readable: kept as written.
      }
    }
    out = path.join(out, name);
  }
  return out;
}

/**
 * Whether a path goes through a `.git` folder at any depth (a nested repo's or a submodule's
 * too). Windows opens `.git.`, `.git ` and the short name `GIT~1` as `.git`, so those count. The
 * one rule for "never in .git": the Files view's saves and the mission edit rules both use it
 * (#360).
 */
export function isGitPath(p: string): boolean {
  return p.split(/[\\/]/).some((part) => {
    const name = partName(part);
    return name === '.git' || /^git~\d/.test(name);
  });
}

/**
 * One path part as Windows opens it, lower case: an NTFS stream suffix (`.git::$INDEX_ALLOCATION`,
 * `.mcp.json::$DATA`) names the part itself, and trailing dots and spaces are dropped.
 */
export function partName(part: string): string {
  return part
    .replace(/:.*$/, '')
    .replace(/[. ]+$/, '')
    .toLowerCase();
}

/**
 * Whether a path is one of Claude Code's own files, at any depth: a `.claude` folder (its
 * settings, with permission rules and hooks; commands; agents), `.claude.json`, `.mcp.json`, `CLAUDE.md`, or
 * `CLAUDE.local.md`. Writing one changes what Claude may run, so like `.git` no standing rule
 * covers it. Trailing dots and spaces, stream suffixes, and short names (`CLAUDE~1`, `MCP~1.JSO`),
 * count too.
 */
export function isClaudeConfigPath(p: string): boolean {
  return p.split(/[\\/]/).some((part) => {
    const name = partName(part);
    return (
      name === '.claude' ||
      name === '.claude.json' ||
      name === '.mcp.json' ||
      name === 'claude.md' ||
      name === 'claude.local.md' ||
      /^(claude|mcp)~\d/.test(name)
    );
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
