// A guard on the Assistant's own flight (docs/SPEC.md, Assistant). The Assistant is a Claude Code
// session with a shell, running as the user, so it could reach the app's own files: its settings
// (which hold its level), its log, the missions. Its PreToolUse hook refuses the calls that would,
// whatever its level and whatever its own permission mode allows. This is defense in depth, not a
// wall: a shell has more spellings than a check can know. The level itself is held in the
// daemon's memory (assistant.ts), so a write that got through still changes nothing while the
// app runs.
import path from 'node:path';
import type { HookPayload } from '@fd/shared';
import { plainPath } from './assistant-limits.js';
import { isInside } from './path-list.js';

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

/** A path or a command with one kind of slash and in one case, for looking a folder up in it. */
const flat = (text: string) => text.replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();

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
    // Glob's pattern is a path too, from `path` or its own folder: its words before the first
    // wildcard say where it starts, and a `..` after a wildcard could go anywhere.
    const given = tool === 'Glob' ? input.pattern : undefined;
    if (typeof given === 'string' && given) {
      const pattern = plainPath(given);
      const magic = pattern.search(GLOB_MAGIC);
      const literal = magic < 0 ? pattern : pattern.slice(0, magic).replace(/[^\\/]*$/, '');
      const rest = magic < 0 ? '' : pattern.slice(literal.length);
      refused ||= reaches(path.resolve(where, literal)) || UP.test(rest);
    }
    return refused
      ? "FlightDirector's logs are not the Assistant's to read. Ask the user if something in them matters."
      : null;
  }
  if (SHELL_TOOLS.has(tool)) {
    const raw = typeof input.command === 'string' ? flat(input.command) : '';
    // Its own folder, by its full name, is its own: taken out before anything else is looked for.
    // Only the folder itself: assistant.json and assistant-log.jsonl beside it start the same way
    // and are the app's.
    const own = flat(at.own).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const command = raw.replace(new RegExp(`${own}(?=$|[\\\\\\s"'\`;|&)<>,])`, 'g'), '<own>');
    const names =
      command.includes(flat(at.dataDir)) ||
      // Nothing else of the Assistant's is under AppData, by any spelling of the way there.
      command.includes('appdata') ||
      // From its own folder, the folder above is the app's data.
      /(^|[\s"'=;|&(])\.\.(\\|$|[\s"';|&)])/.test(command) ||
      command.includes('<own>\\..');
    return names
      ? "A shell command that reaches FlightDirector's own files is not the Assistant's to run. Use your tools for the app, or tell the user what to change in Settings."
      : null;
  }
  return null;
}
