// "Allow like this" for a flight in no mission (docs/SPEC.md, Hook wiring; #609): whether a call
// may be remembered for its flight, and what the answer would cover. One function decides both
// what the card offers and what an earlier answer covers, so a call that is never remembered is
// never allowed by itself either. In any doubt it is neither: the user is asked.
// The answers themselves are kept by the flight registry, in memory, until the flight ends.
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { flightRoot } from './flights.js';
import { isClaudeConfigPath, isGitPath, relativeBelow } from './path-list.js';
import { type PermissionRule, ruleFor, ruleWords, SHELL_TOOLS, showHidden } from './permissions.js';
import { ANY, MANY, programBase, shellParts } from './shell-parts.js';
import { EDIT_TOOLS, RealPathTimeout, readings, realPathWithin } from './touched.js';

type RealPath = (p: string) => Promise<string | null>;

/**
 * Tools no answer is remembered for: questions and plans are the user's each time, the reading
 * tools ask only for files outside the folder, Monitor runs a shell command, and Config changes
 * Claude Code's settings.
 */
const NEVER_TOOLS = new Set([
  'AskUserQuestion',
  'ExitPlanMode',
  'EnterPlanMode',
  'Read',
  'NotebookRead',
  'Glob',
  'Grep',
  'LS',
  'Monitor',
  'Config',
]);

/**
 * Programs that delete, or change who may open, whole folders (a `.git` or `.claude` inside one
 * is not named by the command), that write wherever a patch says, or that are Claude Code itself.
 */
const NEVER_PROGRAMS = new Set([
  'rm',
  'rmdir',
  'rd',
  'del',
  'erase',
  'unlink',
  'shred',
  'rimraf',
  'remove-item',
  'ri',
  'robocopy',
  'xcopy',
  'chmod',
  'chown',
  'icacls',
  'cacls',
  'attrib',
  'takeown',
  'patch',
  'claude',
]);
/** Programs whose arguments name a package or a script of the repo's to run. */
const PACKAGE_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'npx', 'pnpx', 'bunx']);
const NEVER_GIT = new Set(['clean', 'rm', 'mv', 'apply', 'am']);

/** Parts of an input's field name that say it holds a command or a place. */
const PLACE_FIELDS = new Set(
  'command commands cmd script code path paths file files filename filepath dir dirs directory directories folder folders cwd root source src destination dest'.split(
    ' ',
  ),
);
/** Text that is a path, whatever its field is called. */
const PATH_TEXT = /^\s*(?:[a-z]:[\\/]|[\\/]|~|\.\.?(?:[\\/]|$)|file:)/i;

/** Whether any other tool's input names a command, a file, or a folder, at any depth. */
function namesPlace(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return PATH_TEXT.test(value);
  if (typeof value !== 'object' || value === null) return false;
  if (depth > 6) return true;
  if (Array.isArray(value)) return value.some((v) => namesPlace(v, depth + 1));
  return Object.entries(value).some(
    ([key, v]) =>
      key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .some((part) => PLACE_FIELDS.has(part)) || namesPlace(v, depth + 1),
  );
}

const offLimits = (p: string) => isGitPath(p) || isClaudeConfigPath(p);

/** Where a flight works: its folder and the call's own, as written and with links followed. */
interface Where {
  root: string;
  realRoot: string;
  cwd: string;
  real: RealPath;
}

/**
 * Whether a path the call names is inside the flight's folder, as written and where it really is,
 * and neither in `.git` nor one of Claude Code's own files. Nothing outside the folder is read:
 * the text decides first.
 */
async function inside(named: string, at: Where): Promise<boolean> {
  // `link/..` is beside the link for Windows and beside its target for a POSIX program.
  if (/[^\\/.][\\/]+\.\.(?:[\\/]|$)/.test(named)) return false;
  for (const reading of readings(named)) {
    const full = path.resolve(at.cwd, reading);
    const written = relativeBelow(at.root, full);
    if (written === null || offLimits(written)) return false;
    const target = await at.real(full);
    const rel = target === null ? null : relativeBelow(at.realRoot, target);
    if (rel === null || offLimits(rel)) return false;
  }
  return true;
}

async function whereOf(
  flight: FlightInfo,
  payload: HookPayload,
  real: RealPath,
): Promise<Where | null> {
  const root = path.resolve(flightRoot(flight));
  const realRoot = await real(root);
  if (realRoot === null) return null;
  // A flight that works in a .git or .claude folder, other than a worktree Claude Code made there.
  if ([root, realRoot].some((r) => offLimits(r.replace(OWN_WORKTREE, '')))) return null;
  const at = { root, realRoot, cwd: root, real };
  const cwd = payload.cwd;
  if (cwd === undefined) return at;
  // A shell that has moved out of the folder: every relative path would be somewhere else.
  if (typeof cwd !== 'string' || !(await inside(cwd, at))) return null;
  return { ...at, cwd: path.resolve(root, readings(cwd).at(-1) ?? cwd) };
}
const OWN_WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+/i;

/** The most words, and places in them, one command is checked for; past it, the user is asked. */
const MAX_PLACES = 60;

/**
 * Every place a word of a command may name: the word, what follows a `=`, `,`, `@`, `;`, or `:`
 * in it (not a drive's), and what is glued to a short option (`-C../x`). Null when only the shell
 * knows (a wildcard, a `~`).
 */
function places(text: string): string[] | null {
  if (/[*?[\]]/.test(text) || text.includes(ANY) || text.includes(MANY)) return null;
  if (/^https?:\/\//i.test(text)) return [];
  const glued = /^-[A-Za-z](.+)$/.exec(text)?.[1];
  const found = [text, ...(glued ? [glued] : [])].flatMap((t) => [
    t,
    ...t.split(/[=,@;]|(?<!(?:^|[^A-Za-z0-9])[A-Za-z]):/),
  ]);
  const named = [...new Set(found)].filter((p) => p !== '');
  return named.some((p) => p.startsWith('~')) ? null : named;
}

/** Whether a plain command (one `ruleWords` names) stays in the flight's folder by its words. */
async function commandStays(
  tool: string,
  command: string,
  rule: readonly string[],
  at: Where,
): Promise<boolean> {
  const [program = '', sub] = rule;
  // A program reached by a path is a file the flight may have just written.
  if (/[\\/]/.test(program)) return false;
  if (rule.some((w) => NEVER_PROGRAMS.has(programBase(w)) || /claude-code/i.test(w))) return false;
  if (program === 'git' && sub !== undefined && NEVER_GIT.has(sub)) return false;
  const { parts, opaque, unsure } = shellParts(command, tool === 'Bash' ? 'bash' : 'powershell');
  const part = parts[0];
  if (unsure || opaque.length > 0 || !part) return false;
  // What a package runner runs (`npm run lint`, `npx eslint .`) is read as a second command, of the
  // same words: only one that could be remembered by itself, so never `npx rimraf` or `npx tsx`.
  for (const inner of parts.slice(1)) {
    if (!PACKAGE_RUNNERS.has(program) || inner.words !== part.words) return false;
    const runs = ruleWords(
      inner.words
        .slice(inner.from)
        .map((w) => w.text)
        .join(' '),
    );
    if (!runs || runs.some((w) => NEVER_PROGRAMS.has(programBase(w)))) return false;
  }
  const named: string[] = [];
  for (const word of part.words.slice(part.from + rule.length)) {
    const found = word.glob ? null : places(word.text);
    if (!found) return false;
    named.push(...found);
    if (named.length > MAX_PLACES) return false;
  }
  for (const p of named) if (!(await inside(p, at))) return false;
  return true;
}

/**
 * What "Allow like this" would cover for this call of a flight in no mission, or null when the
 * call is never remembered: then no earlier answer covers it either. The user's own ask rules
 * (#519) are the caller's to check: they win over this.
 */
export async function rememberable(
  flight: FlightInfo,
  payload: HookPayload,
  real: RealPath = (p) => realPathWithin(p),
): Promise<PermissionRule | null> {
  // The Assistant's own flight, a mission's Director, and the sign-in.
  if (flight.role !== undefined || flight.signIn) return null;
  // One of the flight's agents asks (#681).
  if (payload.agent_id !== undefined || payload.agent_type !== undefined) return null;
  // A request with no suggestion of Claude Code's is one that a project's hook asked for.
  const suggested = payload.permission_suggestions;
  if (!Array.isArray(suggested) || suggested.length === 0) return null;
  const tool = payload.tool_name;
  if (!tool || NEVER_TOOLS.has(tool)) return null;
  const input = payload.tool_input as Record<string, unknown> | undefined;
  try {
    if (EDIT_TOOLS.has(tool)) {
      const named = [input?.file_path, input?.notebook_path].filter((p) => p !== undefined);
      const at = await whereOf(flight, payload, real);
      if (!at || named.length === 0) return null;
      for (const p of named) {
        if (
          typeof p !== 'string' ||
          !path.relative(at.root, path.resolve(at.cwd, p)) ||
          !(await inside(p, at))
        )
          return null;
      }
      return shown(ruleFor(tool, input, at.root, true));
    }
    if (SHELL_TOOLS.has(tool)) {
      const rule = ruleFor(tool, input);
      const command = input?.command;
      if (!rule?.words || typeof command !== 'string') return null;
      const at = await whereOf(flight, payload, real);
      return at && (await commandStays(tool, command, rule.words, at)) ? shown(rule) : null;
    }
    // Only a tool whose input is known not to name a place: one dropped as malformed is not.
    return input === undefined || namesPlace(input) ? null : shown(ruleFor(tool, input));
  } catch (err) {
    // Never the card lost over it: the user is asked, with no answer to remember.
    if (!(err instanceof RealPathTimeout)) {
      console.error(`daemon: could not check what a call of flight ${flight.id} covers:`, err);
    }
    return null;
  }
}

/** The longest text a card and the list of remembered answers carry. */
const MAX_COVERS = 300;

/** A rule whose words the card can show whole and as they are, or null. */
function shown(rule: PermissionRule | null): PermissionRule | null {
  if (!rule) return null;
  const text = rememberText(rule);
  return text.length <= MAX_COVERS && showHidden(text) === text ? rule : null;
}

/** What a remembered answer covers, in words, for the card and the flight's list. */
export function rememberText(rule: PermissionRule): string {
  if (rule.scope === 'worktree') {
    return `every ${rule.tool} of any file in this flight's folder, whatever the change (.git and Claude Code's own files still ask)`;
  }
  return rule.words
    ? `every ${rule.words.join(' ')} command, whatever follows (a chain, a pipe, or a place outside this flight's folder still asks)`
    : `the whole ${rule.tool} tool: every call of it, not only this one`;
}
