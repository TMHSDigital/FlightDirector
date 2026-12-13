// The files each flight edits (docs/SPEC.md, Constellation, step 2), read from its PostToolUse
// hooks. No git runs and no file reads: only the path the edit tool reports, with the links and
// junctions in its folders followed.
import { realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { type HookPayload, MAX_TOUCHED } from '@fd/shared';
import { relativeBelow } from './path-list.js';

/** The tools that write a file, and where each puts its path. */
export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/**
 * The ways a reported path can be read. On Windows one file has several spellings that
 * path.resolve does not bring together: the long form (`\\?\C:\x`, `\\?\UNC\server\share\x`), the
 * device form (`\\.\C:\x`, `\\.\UNC\server\share\x`, #473), and Git Bash's `/c/x` for `C:\x`.
 * Each is offered beside the path as written, so a file in the flight's root is known as that
 * file however the tool spelled it.
 */
export function readings(reported: string): string[] {
  if (process.platform !== 'win32') return [reported];
  const plain = reported
    .replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, '\\\\')
    .replace(/^[\\/]{2}[?.][\\/]/, '');
  const bash = /^\/([a-zA-Z])(\/.*)?$/.exec(plain);
  return bash ? [plain, `${bash[1]}:${bash[2] ?? '/'}`] : [plain];
}

/**
 * `target` with every link and junction followed: the real path of the nearest folder of it that
 * exists, with the rest (the parts not made yet) joined on. Null when that cannot be read.
 */
export function realPath(target: string): string | null {
  const rest: string[] = [];
  let existing = path.resolve(target);
  for (;;) {
    try {
      return path.join(realpathSync.native(existing), ...rest);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const parent = path.dirname(existing);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === existing) return null;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

/**
 * How long a hook waits for a real path: well inside Claude Code's 2 second timeout for a
 * PreToolUse hook, past which the hook counts as answered and the edit goes ahead.
 */
export const REAL_PATH_MS = 1000;

/** A real path that could not be read in time (a slow or unreachable share, #432). */
export class RealPathTimeout extends Error {}

/**
 * realPath without blocking the event loop (#432): through the thread pool, and given up after
 * `ms`, with a RealPathTimeout. The same walk up to the nearest folder that exists.
 */
export async function realPathWithin(
  target: string,
  ms: number = REAL_PATH_MS,
  realOf: (p: string) => Promise<string> = (p) => realpath(p),
): Promise<string | null> {
  const walk = async (): Promise<string | null> => {
    const rest: string[] = [];
    let existing = path.resolve(target);
    for (;;) {
      try {
        return path.join(await realOf(existing), ...rest);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const parent = path.dirname(existing);
        if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === existing) return null;
        rest.unshift(path.basename(existing));
        existing = parent;
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RealPathTimeout(`${target} did not answer in time`)), ms);
  });
  try {
    return await Promise.race([walk(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** `p` relative to `root` if it is below it (not `root` itself, nor anything outside). */
const below = (root: string, p: string) => relativeBelow(root, p) || null;

/**
 * Where `reading` (a path as an edit tool reported it) is inside `root`, relative to it: null
 * when it is outside, as written or once links and junctions are followed (a junction in the
 * worktree that leads elsewhere is outside), or when that cannot be told. Only the folders that
 * exist are read; no file is. A root that cannot be read at all has no links to follow, so the
 * path as written decides.
 */
export function insideRoot(root: string, reading: string): string | null {
  const written = below(root, path.resolve(root, reading));
  if (!written) return null;
  const realRoot = realPath(root);
  if (!realRoot) return written;
  const realTarget = realPath(path.resolve(root, reading));
  return realTarget ? below(realRoot, realTarget) : null;
}

/** insideRoot without blocking the event loop (#432); a RealPathTimeout when a path is too slow. */
export async function insideRootWithin(
  root: string,
  reading: string,
  real: (p: string) => Promise<string | null> = (p) => realPathWithin(p),
): Promise<string | null> {
  const written = below(root, path.resolve(root, reading));
  if (!written) return null;
  const [realRoot, realTarget] = await Promise.all([real(root), real(path.resolve(root, reading))]);
  if (!realRoot) return written;
  return realTarget ? below(realRoot, realTarget) : null;
}

/** The path an edit tool call names, or null when the call is not an edit. */
export function editPath(payload: HookPayload): string | null {
  if (!EDIT_TOOLS.has(payload.tool_name ?? '')) return null;
  return payload.tool_input?.file_path ?? payload.tool_input?.notebook_path ?? null;
}

/**
 * The file an edit tool call writes (any hook event that carries the call: PreToolUse before it,
 * PostToolUse after), relative to `root` (the flight's worktree, or its folder) where it really
 * is (see insideRoot) and '/'-separated, or null when the call is not an edit or the file is
 * outside `root`. Real paths are read off the event loop (#432): a RealPathTimeout when one is
 * too slow.
 */
export async function editTargetWithin(
  root: string,
  payload: HookPayload,
  real?: (p: string) => Promise<string | null>,
): Promise<string | null> {
  const reported = editPath(payload);
  if (!reported) return null;
  for (const reading of readings(reported)) {
    const rel = await insideRootWithin(root, reading, real);
    if (rel) return rel.split(path.sep).join('/');
  }
  return null;
}

/**
 * The file an edit tool wrote, from its PostToolUse hook (see editTargetWithin). Null too when a
 * path does not answer in time (#432): the touched list is a record, not a guard.
 */
export async function touchedFileWithin(
  root: string,
  payload: HookPayload,
  real?: (p: string) => Promise<string | null>,
): Promise<string | null> {
  if (payload.hook_event_name !== 'PostToolUse') return null;
  return editTargetWithin(root, payload, real).catch((err: unknown) => {
    if (err instanceof RealPathTimeout) return null;
    throw err;
  });
}

/**
 * `list` with `file` added at the end, or null when it is already there (ignoring case, as
 * Windows does) or the list is full.
 */
export function addTouched(list: readonly string[], file: string): string[] | null {
  const key = file.toLowerCase();
  if (list.some((f) => f.toLowerCase() === key) || list.length >= MAX_TOUCHED) return null;
  return [...list, file];
}
