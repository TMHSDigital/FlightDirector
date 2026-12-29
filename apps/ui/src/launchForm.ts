// The Launch dialog's form logic, kept pure so it can be tested (docs/SPEC.md, Launches): rows
// in the dialog, the options shared by every flight, and how they turn into flight templates and
// back from a saved launch or from flights already on the board (Save as launch..., #443).
import {
  branchSlug,
  claudeFlags,
  FLIGHT_COLORS,
  type FlightInfo,
  FlightTemplate,
  flagValue,
  flagValues,
  leavesOutMcp,
  type PastConversation,
  PERMISSION_MODES,
  type SavedLaunch,
  usesChrome,
} from '@fd/shared';
import type { FlightStart } from './daemon';
import { flightLabel } from './layout';

/**
 * Whether two Windows folder paths are the same folder: any case, either slash, no trailing one,
 * and "." and ".." parts folded, as the daemon compares them.
 */
export function samePath(a: string, b: string): boolean {
  return normPath(a) === normPath(b);
}

function normPath(p: string): string {
  const lead = (p.match(/^[\\/]+/)?.[0] ?? '').replace(/\//g, '\\');
  const parts: string[] = [];
  for (const part of p.slice(lead.length).split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    // Never above the drive: "C:\.." is "C:\".
    if (part === '..') {
      if (parts.length > 1) parts.pop();
    } else parts.push(part);
  }
  return (lead + parts.join('\\')).toLowerCase();
}

/** Whether `child` is `folder` or inside it, compared as samePath compares. */
export function insidePath(child: string, folder: string): boolean {
  const c = normPath(child);
  const f = normPath(folder).replace(/\\$/, '');
  return c === f || c.startsWith(`${f}\\`);
}

/**
 * Whether the user keeps this flight to themselves (#538): marked Hands off, or in (or worktree
 * of a repo in) a hands-off folder from Settings, Assistant, as the daemon decides it.
 */
export function handsOffFlight(
  flight: Pick<FlightInfo, 'handsOff' | 'cwd' | 'worktree'>,
  folders: readonly string[] | undefined,
): boolean {
  if (flight.handsOff === true) return true;
  const where = [flight.cwd, ...(flight.worktree?.repo ? [flight.worktree.repo] : [])];
  return (folders ?? []).some((folder) => where.some((p) => insidePath(p, folder)));
}

export interface Row {
  key: number;
  include: boolean;
  name: string;
  repoPath: string;
  color: string;
  /** Run in its own git worktree on `branch`, created from `base` (empty means HEAD). */
  worktree: boolean;
  branch: string;
  base: string;
  /** This flight's own first prompt, or null to use the prompt shared by every flight. */
  prompt: string | null;
  /** The own prompt's text while it is switched off, so switching it back on restores it. */
  draft?: string;
  /** Continue a past conversation in the folder instead of starting a new one (#645). */
  conversation?: PastConversation | undefined;
}

/**
 * A row set to work on one GitHub issue (#332): its own first prompt names the issue, and its
 * worktree branch (used once Worktree is ticked) is `issue-<n>`.
 */
export function fromIssue(issue: {
  number: number;
  title: string;
}): Pick<Row, 'prompt' | 'branch' | 'draft'> {
  return {
    prompt: `Work on GitHub issue #${issue.number}: ${issue.title}\nRead it first with gh issue view ${issue.number} --comments.`,
    branch: `issue-${issue.number}`,
    draft: undefined,
  };
}

/**
 * The rows with a repo's default base branch (Settings, Repos, #511) as From in the rows of that
 * folder whose From is still empty. The same rows when nothing changes.
 */
export function withRepoBase(rows: Row[], repoPath: string, base: string | undefined): Row[] {
  if (!base) return rows;
  const fill = (r: Row) => samePath(r.repoPath, repoPath) && r.base === '';
  return rows.some(fill) ? rows.map((r) => (fill(r) ? { ...r, base } : r)) : rows;
}

/** Switch a row's own prompt on or off, keeping its text either way. */
export function toggleOwnPrompt(row: Row): Pick<Row, 'prompt' | 'draft'> {
  return row.prompt === null
    ? { prompt: row.draft ?? '', draft: undefined }
    : { prompt: null, draft: row.prompt };
}

/** The text in a form's free-text boxes (a prompt, a goal): trimmed, with the empty ones left out. */
export function typedText(boxes: readonly (string | null | undefined)[]): string[] {
  return boxes.map((box) => box?.trim() ?? '').filter((text) => text !== '');
}

/**
 * Whether closing a form would lose something the user typed: text in `now` that is not in `kept`,
 * which is what the form was loaded with, what was saved from it, and what a template filled in.
 */
export function losesTypedText(now: readonly string[], kept: readonly string[]): boolean {
  return now.some((text) => !kept.includes(text));
}

/** What applies to every flight in the launch, unless a row has its own prompt. */
export interface Shared {
  prompt: string;
  mode: string;
  model: string;
  /** Extra folders Claude may use (--add-dir), absolute paths. */
  addDirs?: readonly string[];
  /** Every flight may use Claude in Chrome (--chrome). */
  chrome?: boolean;
  /** Every flight starts without the user's MCP servers (--strict-mcp-config, #777). */
  noMcp?: boolean;
}

/** A default branch for a flight's worktree: flight/<name as a branch-safe slug>. */
export function branchFor(name: string): string {
  return `flight/${branchSlug(name, 'work')}`;
}

/** A name not already used in `taken` (case-insensitive): `base`, then "base 2", "base 3", ... */
export function uniqueName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
}

type PermissionMode = (typeof PERMISSION_MODES)[number];

/** What each mode is called; a new mode in PERMISSION_MODES is a type error until named here. */
const MODE_LABELS: Record<PermissionMode, string> = {
  manual: 'Manual: ask first',
  acceptEdits: 'Accept edits',
  auto: 'Auto',
  plan: 'Plan',
};

/**
 * Permission modes a launch offers: PERMISSION_MODES, which leaves out the two that skip prompts
 * entirely on purpose.
 */
export const MODES: readonly { value: '' | PermissionMode; label: string }[] = [
  { value: '', label: 'Your usual setting' },
  ...PERMISSION_MODES.map((value) => ({ value, label: MODE_LABELS[value] })),
];

/** The shared options as claude flags (all on the daemon's allowlist). */
export function argsFor(
  mode: string,
  model: string,
  addDirs: readonly string[] = [],
  chrome = false,
  noMcp = false,
): string[] {
  return claudeFlags({ mode, model: model.trim(), addDirs, chrome, noMcp });
}

export { flagValue, flagValues };

/**
 * A saved launch as dialog rows and shared options. When every flight has the same first prompt
 * (or none), it is the shared prompt; otherwise each row keeps its own, so saving again never
 * loses one. The permission mode, model, and extra folders come from the first flight, since the
 * dialog sets them for all. (A saved constellation opens as a mission instead: missionRequest.ts.)
 */
export function rowsFromLaunch(
  launch: SavedLaunch,
  nextKey: () => number,
): { rows: Row[]; shared: Shared } {
  const prompts = launch.flights.map((t) => t.prompt ?? '');
  const same = prompts.every((p) => p === prompts[0]);
  const first = launch.flights[0];
  return {
    rows: launch.flights.map((t, i) => ({
      key: nextKey(),
      include: true,
      name: t.name,
      repoPath: t.repoPath,
      color: t.color ?? (FLIGHT_COLORS[i % FLIGHT_COLORS.length] as string),
      worktree: t.worktree !== undefined,
      branch: t.worktree?.branch ?? '',
      base: t.worktree?.base ?? '',
      prompt: same ? null : (t.prompt ?? ''),
    })),
    shared: {
      prompt: same ? (prompts[0] ?? '') : '',
      mode: flagValue(first?.claudeArgs, '--permission-mode'),
      model: flagValue(first?.claudeArgs, '--model'),
      addDirs: flagValues(first?.claudeArgs, '--add-dir'),
      ...(usesChrome(first?.claudeArgs) ? { chrome: true } : {}),
      ...(leavesOutMcp(first?.claudeArgs) ? { noMcp: true } : {}),
    },
  };
}

/**
 * Whether a flight can become a row of a saved launch (Save as launch..., #443): an ordinary
 * flight, not the Assistant, a mission's Director or one of its members, or the sign-in flight,
 * none of which a launch should start. A flight whose worktree was removed is left out too: its
 * folder is gone, so it can only be closed.
 */
export function savableAsLaunch(
  flight: Pick<FlightInfo, 'role' | 'constellation' | 'signIn' | 'worktreeRemoved'>,
): boolean {
  return !flight.role && !flight.constellation && !flight.signIn && !flight.worktreeRemoved;
}

/**
 * The folder a flight started in, as a launch row's repoPath: its own, or for a worktree flight
 * the same folder in the repo (never the worktree folder, as Recent records it), so saving the
 * flight and starting it again makes its worktree in the repo it came from. Not node:path, since
 * this runs in the renderer; the daemon's paths use either slash and any case.
 */
function repoPathOf(flight: FlightInfo): string {
  const wt = flight.worktree;
  if (!wt) return flight.cwd;
  const norm = (p: string): string => {
    const slashed = p.replace(/\//g, '\\');
    // No trailing separator, but a drive root ("C:\") keeps its own.
    return /^[A-Za-z]:\\$/.test(slashed) ? slashed : slashed.replace(/\\+$/, '');
  };
  const cwd = norm(flight.cwd);
  const tree = norm(wt.path);
  const repo = norm(wt.repo);
  if (cwd.toLowerCase() === tree.toLowerCase()) return repo;
  if (cwd.toLowerCase().startsWith(`${tree.toLowerCase()}\\`)) {
    const rest = cwd.slice(tree.length);
    return repo.endsWith('\\') ? repo + rest.slice(1) : repo + rest;
  }
  return repo;
}

/**
 * Flights already on the board as dialog rows and shared options (Save as launch..., #443), so
 * the Launch dialog opens filled in with them and saving goes through its own checks. Flights a
 * launch must not start are left out (savableAsLaunch). A flight's first prompt is not kept on
 * it, so rows start with none; the shared options (mode, model, extra folders, Chrome) come
 * from the first flight, as rowsFromLaunch takes them from a saved launch's first flight.
 */
export function rowsFromFlights(
  flights: readonly FlightInfo[],
  nextKey: () => number,
): { rows: Row[]; shared: Shared } {
  const savable = flights.filter(savableAsLaunch);
  const names: string[] = [];
  const rows = savable.map((f) => {
    const name = uniqueName(flightLabel(f), names);
    names.push(name);
    return {
      key: nextKey(),
      include: true,
      name,
      repoPath: repoPathOf(f),
      color: f.color,
      worktree: f.worktree !== null,
      branch: f.worktree?.branch ?? '',
      base: f.worktree?.base ?? '',
      prompt: null,
    };
  });
  const first = savable[0];
  return {
    rows,
    shared: {
      prompt: '',
      mode: flagValue(first?.args, '--permission-mode'),
      model: flagValue(first?.args, '--model'),
      addDirs: flagValues(first?.args, '--add-dir'),
      ...(usesChrome(first?.args) ? { chrome: true } : {}),
      ...(leavesOutMcp(first?.args) ? { noMcp: true } : {}),
    },
  };
}

/** Flight templates for these rows, or a message saying what to fix. */
export function templatesFrom(rows: readonly Row[], shared: Shared): FlightTemplate[] | string {
  const names = rows.map((r) => r.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) return 'Each flight needs its own name.';
  const args = argsFor(shared.mode, shared.model, shared.addDirs, shared.chrome, shared.noMcp);
  const out: FlightTemplate[] = [];
  for (const r of rows) {
    const prompt = r.prompt ?? shared.prompt;
    const parsed = FlightTemplate.safeParse({
      name: r.name,
      repoPath: r.repoPath,
      color: r.color,
      ...(prompt.trim() ? { prompt } : {}),
      ...(args.length ? { claudeArgs: args } : {}),
      ...(r.worktree
        ? {
            worktree: {
              branch: r.branch.trim(),
              ...(r.base.trim() ? { base: r.base.trim() } : {}),
            },
          }
        : {}),
    });
    if (!parsed.success) {
      return `${r.name || r.repoPath}: ${parsed.error.issues[0]?.message ?? 'invalid'}`;
    }
    out.push(parsed.data);
  }
  return out;
}

/**
 * What to start for these rows: their templates, but a row that continues a past conversation has
 * no worktree or first prompt, which only a new conversation takes (#645). Kept out of
 * templatesFrom: a saved launch always starts new conversations, with what the row had.
 */
export function startsFrom(
  rows: readonly Row[],
  templates: readonly FlightTemplate[],
): FlightStart[] {
  return templates.map((t, i) => {
    const conversation = rows[i]?.conversation;
    if (!conversation) return t;
    const { prompt: _p, worktree: _w, ...rest } = t;
    return { ...rest, conversation };
  });
}

/**
 * The Launch dialog's tip for where the user is: what to do next, by mode (Flights or Mission)
 * and how many rows there are so far.
 */
export function launchTip(mission: boolean, rows: number): string {
  if (mission) {
    return 'Choose a repo and say what you want done. A Flight Director plans the crew and shows you the plan; once you approve, it runs it and lands the result on your base branch.';
  }
  if (rows === 0) return 'Add one or more folders. Each one becomes a flight.';
  return 'Untick a row to leave it out. Worktree gives a flight its own branch, and Prompt its own first prompt. Ctrl+Enter launches.';
}

/** What a launch says when some of its flights did not start, naming each with its error. */
export function notStartedNote(
  started: number,
  failed: readonly { name: string; error: string }[],
): string {
  return `${started} started. Not started: ${failed.map((f) => `${f.name} (${f.error})`).join('; ')}`;
}
