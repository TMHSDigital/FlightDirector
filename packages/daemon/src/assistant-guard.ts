// A guard on the Assistant's own flight (docs/SPEC.md, Assistant). The Assistant is a Claude Code
// session with a shell, running as the user, so it could reach the app's own files: its settings
// (which hold its level), its log, the missions. Its PreToolUse hook refuses the calls that would,
// whatever its level and whatever its own permission mode allows. This is defense in depth, not a
// wall: a shell has more spellings than a check can know. The level itself is held in the
// daemon's memory (assistant.ts), so a write that got through still changes nothing while the
// app runs.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { HookPayload } from '@fd/shared';
import { plainPath } from './assistant-limits.js';
import { checkOnDisk, flat, judgeShell, SHELL_REFUSALS, shortName } from './assistant-shell.js';
import { isInside, relativeBelow } from './path-list.js';
import type { Shell } from './shell-parts.js';
import { REAL_PATH_MS, RealPathTimeout, realPathWithin } from './touched.js';

/** The tools that write a file, by the input field that names it. */
const FILE_TOOLS: Readonly<Record<string, string>> = {
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);
/** The tools that read, by the input field that names where. */
const READ_TOOLS: Readonly<Record<string, string>> = {
  Read: 'file_path',
  Grep: 'path',
  Glob: 'path',
};

/** A command whose paths did not answer in time (a slow or unreachable drive). */
const TOO_SLOW =
  'The paths in this command could not be checked in time, so the Assistant may not use them. Try again, or use a local path.';
/** A command the check itself failed on: refused, since the hook lets a call go ahead on an error. */
const NOT_CHECKED = 'This command could not be checked, so it was refused. Try a simpler one.';

/** What the Assistant's log says of a refusal: what is known of it, never the command. */
export function refusalLog(reason: string): string {
  if (reason === SHELL_REFUSALS.appdata) {
    return 'A command that names AppData in a way that could not be checked';
  }
  if (reason === SHELL_REFUSALS.up) return 'A command with .. that could not be followed';
  if (reason === TOO_SLOW) return 'A command whose paths could not be checked in time';
  if (reason === NOT_CHECKED) return 'A command that could not be checked';
  return "Tried to reach FlightDirector's own files from its own session";
}

/** A path as the tool would read it, from its own folder, without a `\\?\` or `\\.\` prefix. */
const fullPath = (own: string, p: string) => path.resolve(own, plainPath(p));

/** Where a glob pattern starts: its words before the first wildcard. */
const GLOB_MAGIC = /[*?[{]/;
const UP = /(^|[\\/])\.\.([\\/]|$)/;

/**
 * Why this call of the Assistant's is refused, or null. `dataDir` is the app's data folder and
 * `own` the Assistant's own folder inside it, which is all of the data it may write to.
 */
export function guardedCall(
  payload: Pick<HookPayload, 'tool_name' | 'tool_input'>,
  at: { dataDir: string; own: string },
): string | null {
  const tool = payload.tool_name ?? '';
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const field = Object.hasOwn(FILE_TOOLS, tool) ? FILE_TOOLS[tool] : undefined;
  if (field) {
    const file = input[field];
    if (typeof file !== 'string' || !file) return null;
    // A relative path is from its own folder, which is where it runs.
    const full = fullPath(at.own, file);
    return isInside(full, at.dataDir) && !isInside(full, at.own)
      ? "FlightDirector's own files are not the Assistant's to change. Use your tools for the app, or tell the user what to change in Settings."
      : null;
  }
  const reads = Object.hasOwn(READ_TOOLS, tool) ? READ_TOOLS[tool] : undefined;
  if (reads) {
    const named = input[reads];
    const where = typeof named === 'string' && named ? fullPath(at.own, named) : at.own;
    const logs = path.join(at.dataDir, 'logs');
    // The logs hold what every flight did, and the trace is the user's to read (#406): never the
    // logs folder, nor a search of the app's data that would take it in.
    const reaches = (full: string) =>
      isInside(full, logs) || (isInside(logs, full) && isInside(full, at.dataDir));
    let refused = typeof named === 'string' && named !== '' && reaches(where);
    // A search from just above the data folder (AppData, Roaming) takes the logs in; one from the
    // home folder or a drive is left to the rest of these checks.
    const toData = relativeBelow(where, at.dataDir);
    refused ||= toData !== null && toData !== '' && toData.split(path.sep).length <= 2;
    // Grep's glob is a path pattern too: one naming the data folder, by its name or its short
    // name, reaches it from anywhere.
    const short = shortName(at.dataDir);
    const glob = tool === 'Grep' ? input.glob : undefined;
    refused ||=
      typeof glob === 'string' &&
      (flat(glob).includes(path.basename(at.dataDir).toLowerCase()) || flat(glob).includes(short));
    // Glob's pattern is a path too, from `path` or its own folder: its words before the first
    // wildcard say where it starts, and a `..` after a wildcard could go anywhere.
    const given = tool === 'Glob' ? input.pattern : undefined;
    if (typeof given === 'string' && given) {
      const { literal, rest } = globStart(given);
      refused ||=
        reaches(path.resolve(where, literal)) || UP.test(rest) || flat(given).includes(short);
    }
    return refused
      ? "FlightDirector's logs are not the Assistant's to read. Ask the user if something in them matters."
      : null;
  }
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof input.command === 'string' ? input.command : '';
    try {
      const { refused } = judgeShell(command, tool === 'Bash' ? 'bash' : 'powershell', at);
      return refused ? SHELL_REFUSALS[refused] : null;
    } catch (err) {
      console.error('daemon: the Assistant guard could not judge a command (refused):', err);
      return NOT_CHECKED;
    }
  }
  return null;
}

/** A Glob pattern's words before its first wildcard (where it starts), and the rest. */
function globStart(given: string): { literal: string; rest: string } {
  const pattern = plainPath(given);
  const magic = pattern.search(GLOB_MAGIC);
  const literal = magic < 0 ? pattern : pattern.slice(0, magic).replace(/[^\\/]*$/, '');
  return { literal, rest: magic < 0 ? '' : pattern.slice(literal.length) };
}

/**
 * guardedCall, then the same check on the real path of what a file tool names: Windows opens the
 * data folder by its 8.3 short name (FLIGHT~1) too, which no check of the text can see. A path
 * whose real form cannot be read in time is refused: only the Assistant waits on this, never a
 * flight of the user's.
 */
export async function guardedCallReal(
  payload: Pick<HookPayload, 'tool_name' | 'tool_input'>,
  at: { dataDir: string; own: string },
  real: (p: string) => Promise<string | null> = (p) => realPathWithin(p),
  isFolder: (p: string) => Promise<boolean> = (p) =>
    stat(p).then(
      (s) => s.isDirectory(),
      () => false,
    ),
): Promise<string | null> {
  const said = guardedCall(payload, at);
  if (said) return said;
  const tool = payload.tool_name ?? '';
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  if (SHELL_TOOLS.has(tool) && typeof input.command === 'string') {
    return shellOnDisk(input.command, tool === 'Bash' ? 'bash' : 'powershell', at, real, isFolder);
  }
  const field = Object.hasOwn(FILE_TOOLS, tool)
    ? FILE_TOOLS[tool]
    : Object.hasOwn(READ_TOOLS, tool)
      ? READ_TOOLS[tool]
      : undefined;
  const named = field ? input[field] : undefined;
  // A Glob pattern that starts with a path names a folder as `path` does: its real form too.
  if (tool === 'Glob' && typeof input.pattern === 'string' && input.pattern) {
    const { literal, rest } = globStart(input.pattern);
    if (literal) {
      const base = typeof named === 'string' && named ? fullPath(at.own, named) : at.own;
      try {
        const [start, dataDir, own] = await Promise.all([
          real(path.resolve(base, literal)),
          real(at.dataDir),
          real(at.own),
        ]);
        if (start && dataDir && own) {
          const said = guardedCall(
            { tool_name: tool, tool_input: { ...input, pattern: path.join(start, rest) } },
            { dataDir, own },
          );
          if (said) return said;
        }
      } catch (err) {
        if (!(err instanceof RealPathTimeout)) throw err;
        return `${input.pattern} could not be checked in time, so the Assistant may not use it. Try a local path.`;
      }
    }
  }
  if (typeof named !== 'string' || !named) return null;
  try {
    const [target, dataDir, own] = await Promise.all([
      real(fullPath(at.own, named)),
      real(at.dataDir),
      real(at.own),
    ]);
    if (!target || !dataDir || !own) return null;
    // Checked again as if the real path had been written.
    return guardedCall(
      { tool_name: tool, tool_input: { ...input, [field as string]: target } },
      { dataDir, own },
    );
  } catch (err) {
    if (!(err instanceof RealPathTimeout)) throw err;
    return `${named} could not be checked in time, so the Assistant may not use it. Try a local path.`;
  }
}

/** What the disk says of a command that leads elsewhere as written: links, and missing folders. */
async function shellOnDisk(
  command: string,
  shell: Shell,
  at: { dataDir: string; own: string },
  real: (p: string) => Promise<string | null>,
  isFolder: (p: string) => Promise<boolean>,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // One limit for all of it: a path through several links is read step by step.
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RealPathTimeout('too slow')), REAL_PATH_MS);
  });
  try {
    const judged = judgeShell(command, shell, at);
    const refused = await Promise.race([checkOnDisk(judged, shell, at, real, isFolder), late]);
    return refused ? SHELL_REFUSALS[refused] : null;
  } catch (err) {
    if (err instanceof RealPathTimeout) return TOO_SLOW;
    console.error('daemon: the Assistant guard could not check a command (refused):', err);
    return NOT_CHECKED;
  } finally {
    clearTimeout(timer);
  }
}
