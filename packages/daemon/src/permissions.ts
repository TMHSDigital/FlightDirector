// Permission cards (docs/SPEC.md, Hook wiring, and Flight Director, step 4): a flight's
// PermissionRequest hook is held open while the user answers on a card in the app, under its
// mission for a mission's flight and on its own row for any other. Claude Code shows its own
// prompt in the flight's tile at the same time; whichever answer comes first wins.
// Only the user answers: nothing here is reachable from an MCP tool.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  cutText,
  type FlightInfo,
  type HookPayload,
  MAX_CARD_CHANGE,
  MAX_FLIGHT_CARDS,
  memberLabel,
  PERMISSION_HOLD_MS,
  type PermissionAnswer,
  type PermissionCard,
  type PermissionChange,
} from '@fd/shared';
import { z } from 'zod';
import { type CardSpeech, cardSpeech } from './card-speech.js';
import type { PermissionOutcome } from './flight-record.js';
import { flightRoot } from './flights.js';
import { guarded } from './listeners.js';
import { isClaudeConfigPath, isGitPath } from './path-list.js';
import { rememberText } from './remember.js';
import { EDIT_TOOLS, insideRoot, insideRootWithin, RealPathTimeout, readings } from './touched.js';
import { trace } from './trace.js';

/** How long a request is held: just under its hook's timeout of a day (#681). */
export const HOLD_MS = PERMISSION_HOLD_MS;

/** What a hook answer is: Claude Code's JSON, or {} for no decision (its own prompt decides). */
export type HookAnswer = Record<string, unknown>;

/** The tools that run a shell command, for which a rule names the program, not the whole tool. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);

/**
 * "Allow like this": the same tool. For Bash and PowerShell, the same program (with its
 * subcommand for programs such as git), in a simple command only. For the edit tools, only a file
 * inside the worktree of the flight that asks.
 *
 * Kept in the mission's record (missions.json), so this schema is also what a saved rule must
 * pass when it is read back: only a rule that `ruleFor` itself could have made (see
 * `canonicalRule`), so a rule from disk never covers more than one made here.
 */
export const PermissionRule = z
  .strictObject({
    tool: z.string().min(1).max(200),
    /** Bash and PowerShell: the words a command must start with. */
    words: z.array(z.string().min(1).max(200)).min(1).max(2).optional(),
    /** The edit tools: only files inside the asking flight's own worktree. */
    scope: z.literal('worktree').optional(),
  })
  .refine((rule) => canonicalRule(rule));
export type PermissionRule = z.infer<typeof PermissionRule>;

/** "Allow like this" rules kept per mission; once full, a call is allowed one at a time. */
export const MAX_RULES = 100;

/**
 * Whether a rule has the one shape its tool allows: a shell rule names its program exactly as
 * `ruleWords` would (so never a bare Bash rule, and never one for `env`, `bash`, or a bare `git`),
 * an edit rule is scoped to the worktree, and any other tool's rule has neither.
 */
export function canonicalRule(rule: { tool: string; words?: string[]; scope?: string }): boolean {
  if (SHELL_TOOLS.has(rule.tool)) {
    if (!rule.words || rule.scope !== undefined) return false;
    return ruleWords(rule.words.join(' '))?.join(' ') === rule.words.join(' ');
  }
  if (rule.words !== undefined) return false;
  return EDIT_TOOLS.has(rule.tool) ? rule.scope === 'worktree' : rule.scope === undefined;
}

export const sameRule = (a: PermissionRule, b: PermissionRule) =>
  a.tool === b.tool && a.scope === b.scope && a.words?.join(' ') === b.words?.join(' ');

/** `rules` with `rule` added, or `rules` itself when it is already there or the list is full. */
export function addRule(rules: readonly PermissionRule[], rule: PermissionRule): PermissionRule[] {
  if (rules.length >= MAX_RULES || rules.some((r) => sameRule(r, rule))) return [...rules];
  return [...rules, rule];
}

/**
 * The saved rules that can be kept from a list that did not pass as a whole: each one that passes
 * by itself, once, up to MAX_RULES. Anything else (not a list, a rule of another shape) is dropped.
 */
export function salvageRules(json: unknown): PermissionRule[] {
  if (!Array.isArray(json)) return [];
  let kept: PermissionRule[] = [];
  for (const entry of json) {
    const parsed = PermissionRule.safeParse(entry);
    if (parsed.success) kept = addRule(kept, parsed.data);
  }
  return kept;
}

/** How many characters of a call a card carries (PermissionCard.summary). */
const MAX_SUMMARY = 1000;

type Input = Record<string, unknown> | undefined;

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * What an edit call would change (#439): Edit's old and new text, MultiEdit's edits joined, Write's
 * content, NotebookEdit's new cell source. Hidden characters are shown, as in the summary, and each
 * side is cut to MAX_CARD_CHANGE. Undefined for any other tool.
 */
export function permissionChange(tool: string, input: Input): PermissionChange | undefined {
  let before: string;
  let after: string;
  if (tool === 'Edit') {
    before = text(input?.old_string);
    after = text(input?.new_string);
  } else if (tool === 'MultiEdit' && Array.isArray(input?.edits)) {
    const edits = (input.edits as unknown[]).map((e) =>
      e && typeof e === 'object' ? e : {},
    ) as Record<string, unknown>[];
    before = edits.map((e) => text(e.old_string)).join('\n...\n');
    after = edits.map((e) => text(e.new_string)).join('\n...\n');
  } else if (tool === 'Write') {
    before = '';
    after = text(input?.content);
  } else if (tool === 'NotebookEdit') {
    before = '';
    after = text(input?.new_source);
  } else return undefined;
  const side = (s: string) => {
    const shown = showHidden(s);
    return shown.length > MAX_CARD_CHANGE ? shown.slice(0, MAX_CARD_CHANGE) : shown;
  };
  const cut =
    showHidden(before).length > MAX_CARD_CHANGE || showHidden(after).length > MAX_CARD_CHANGE;
  return { before: side(before), after: side(after), ...(cut ? { cut: true as const } : {}) };
}

/** What a permission is for, in short: the command, file, or URL, and Claude's description. */
export function permissionSummary(payload: HookPayload): {
  tool: string;
  summary: string;
  description?: string;
  change?: PermissionChange;
} {
  const tool = payload.tool_name ?? 'a tool';
  const input = payload.tool_input as Input;
  const summary =
    text(input?.command) ||
    text(input?.file_path) ||
    text(input?.notebook_path) ||
    text(input?.url) ||
    text(input?.pattern) ||
    (input ? JSON.stringify(input) : '');
  const description = showHidden(text(input?.description).trim());
  const change = permissionChange(tool, input);
  return {
    tool,
    summary: cutSummary(showHidden(oneLine(summary))),
    ...(description ? { description: description.slice(0, 1000) } : {}),
    ...(change ? { change } : {}),
  };
}

/**
 * Characters that change how text reads without showing: Unicode format characters (bidi
 * overrides and isolates, zero-width spaces and joiners, the byte order mark) and control
 * characters. Tabs and line breaks are left to oneLine.
 */
const HIDDEN = /[\p{Cf}\p{Cc}]/gu;
const LINE_SPACE = /[\t\n\r]/;

/**
 * Text with every hidden character shown as its code (`[U+202E]`), so what the card shows reads in
 * the order and with the characters that will run: a bidi override could otherwise make a
 * command look like a different one (Trojan Source).
 */
export function showHidden(text: string): string {
  return text.replace(HIDDEN, (c) =>
    LINE_SPACE.test(c)
      ? c
      : `[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`,
  );
}

/**
 * A call on one line, with every line break marked: in a shell a new line starts a new command,
 * so "echo hi" followed by "rm -rf src" must never read as one harmless echo.
 */
export function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, (space) => (/[\r\n]/.test(space) ? ' [new line] ' : ' '));
}

/** A summary that fits a card. A cut one says so, since the user decides on what they can read. */
export function cutSummary(summary: string): string {
  if (summary.length <= MAX_SUMMARY) return summary;
  const note = (left: number) =>
    ` ... (${left} more characters, not shown here: read all of it in the flight's tile)`;
  const kept = MAX_SUMMARY - note(summary.length).length;
  const shown = cutText(summary, kept);
  return `${shown}${note(summary.length - shown.length)}`;
}

/** Programs whose first argument says what they do, so a rule names it too. */
export const WITH_SUBCOMMAND = new Set([
  'git',
  'gh',
  'npm',
  'pnpm',
  'yarn',
  'npx',
  'pnpx',
  'bunx',
  'uvx',
  'uv',
  'pipx',
  'docker',
  'cargo',
  'go',
  'dotnet',
  'kubectl',
]);

/**
 * Programs that only run another command (their arguments are the command), in Bash or
 * PowerShell. A rule for one would cover anything at all, so none is made.
 */
const RUNS_ANOTHER = new Set([
  'env',
  'sudo',
  'doas',
  'xargs',
  'time',
  'timeout',
  'nohup',
  'nice',
  'command',
  'builtin',
  'exec',
  'eval',
  'source',
  '.',
  'watch',
  'bash',
  'sh',
  'zsh',
  'dash',
  'wsl',
  'cmd',
  'powershell',
  'pwsh',
  'iex',
  'invoke-expression',
  'icm',
  'invoke-command',
  'start',
  'saps',
  'start-process',
]);

/**
 * Programs that run another program, or write a file anywhere, from their own arguments: sed's
 * `e` command, awk's `system()`, `find -exec`, `tar --to-command`, `rsync -e`, `ssh host cmd`,
 * `zip -TT`, and copying or writing to any path (cp, tee, Set-Content). A rule for one would
 * cover that as well as the harmless call it was made for, so none is made.
 */
const RUNS_OR_WRITES_FROM_ARGUMENTS = new Set([
  'sed',
  'awk',
  'gawk',
  'mawk',
  'nawk',
  'find',
  'tar',
  'zip',
  'unzip',
  'rsync',
  'ssh',
  'scp',
  'sftp',
  'tee',
  'cp',
  'mv',
  'dd',
  'install',
  'ln',
  'curl',
  'wget',
  'copy',
  'copy-item',
  'cpi',
  'move',
  'move-item',
  'mi',
  'rename-item',
  'rni',
  'ren',
  'set-content',
  'sc',
  'add-content',
  'ac',
  'out-file',
  'tee-object',
  'new-item',
  'ni',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
]);

/**
 * git subcommands that do the same (`rebase -x`, `bisect run`, `submodule foreach`, `config`
 * naming a program, `clone` into any folder), so no rule names them.
 */
const GIT_NO_RULE = new Set([
  'rebase',
  'bisect',
  'submodule',
  'difftool',
  'mergetool',
  'config',
  'clone',
  'archive',
  'filter-branch',
]);

/**
 * Options with which any other git subcommand runs a program or writes a file anywhere
 * (`--upload-pack`, `--output`, git grep's `-O`); a command with one is never covered by a rule.
 */
function gitRunsOrWrites(sub: string, words: readonly string[]): boolean {
  return words.some((word) => {
    const bare = word.replace(/["']/g, '');
    return (
      /^--(output|open-files-in-pager|upload-pack|receive-pack|exec|extcmd|tool)/i.test(bare) ||
      (sub === 'grep' && /^-[^-]*O/.test(bare))
    );
  });
}

/** Subcommands that do the same: `pnpm exec <anything>`, `yarn dlx <anything>`. */
const RUNS_ANOTHER_SUBCOMMAND = new Set(['exec', 'dlx', 'x']);

/** Subcommands that do the same for one program only: `npm run` runs the repo's own scripts. */
const RUNS_ANOTHER_PAIR = new Set(['pipx run', 'uv run', 'uv tool', 'go run']);

/** A program's name as rules compare it: any case, without .exe, .cmd, or .bat. */
const programName = (word: string) => word.toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

/** Whether a command's first word is one of RUNS_ANOTHER, however it is quoted or reached. */
function runsAnother(word: string): boolean {
  const bare = word.replace(/["']/g, '');
  return RUNS_ANOTHER.has(programName(bare.split(/[\\/]/).pop() ?? bare));
}

/**
 * Runtimes that take the code to run as an argument, each with the letters of its short flags
 * that do (alone or in a cluster: `-e`, `-pe`), or that load code named in the argument (`-r`,
 * perl's `-M`). Names are compared without a version at the end (python3.12, php8.2, lua5.4).
 */
const INLINE_CODE_FLAGS: Record<string, string> = {
  node: 'epr',
  nodejs: 'epr',
  bun: 'epr',
  deno: 'epr',
  tsx: 'epr',
  'ts-node': 'epr',
  python: 'c',
  py: 'c',
  pypy: 'c',
  ruby: 'er',
  perl: 'eEmM',
  php: 'rBRE',
  lua: 'e',
  luajit: 'e',
  r: 'e',
  rscript: 'e',
  julia: 'eE',
  elixir: 'e',
  groovy: 'e',
  osascript: 'e',
};

/** The long flags that do the same for any of them, as `--eval code` or `--eval=code`. */
const INLINE_CODE_LONG = new Set([
  '--eval',
  '--print',
  '--exec',
  '--run',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
]);

/** A word's runtime name (node, python3.12 as python), or null when it names no runtime. */
export function runtimeName(word: string): string | null {
  const bare = word.replace(/["']/g, '');
  const name = programName(bare.split(/[\\/]/).pop() ?? bare).replace(/[\d.]+$/, '');
  return Object.hasOwn(INLINE_CODE_FLAGS, name) ? name : null;
}

/**
 * Whether a command hands code to a runtime on the command line (`node -e`, `python -c`,
 * `perl -e`, `deno eval`, also behind a runner as in `npx tsx -e`): any word after a runtime's
 * name that is one of its inline-code flags. Such a command is different code every time, so no
 * rule is made for it and no rule covers it. A flag that only looks like one (a script's own
 * `-c`) counts too: asking once more is the safe side.
 */
export function runsInlineCode(words: readonly string[]): boolean {
  let letters = '';
  let after = '';
  for (const word of words) {
    const bare = word.replace(/["']/g, '');
    if (letters) {
      if (after === 'deno' && bare.toLowerCase() === 'eval') return true;
      if (INLINE_CODE_LONG.has((bare.split('=')[0] ?? '').toLowerCase())) return true;
      if (/^-[^-]/.test(bare) && [...bare.slice(1)].some((c) => letters.includes(c))) return true;
    }
    const name = runtimeName(bare);
    const known = name ? INLINE_CODE_FLAGS[name] : undefined;
    if (name && known) {
      letters += known;
      after = name;
    } else {
      after = '';
    }
  }
  return false;
}

/**
 * A word the shell may turn into another before it runs: a glob or a `~` (Git Bash expands
 * `/usr/bin/xarg?.exe` to xargs, `git con?ig` to git config), or a quote PowerShell takes out that
 * is not an ASCII one (`“config”` is config). Compared as written, such a word would slip past the
 * lists of programs no rule is made for.
 */
const AMBIGUOUS_WORD = /[?*[\]~\p{Pi}\p{Pf}‚„]/u;

/**
 * The words a rule for this shell command would hold, or null when no rule can cover it: a
 * command that chains, pipes, redirects, substitutes, sets a variable, or spans lines could run
 * anything after a harmless start, one whose program only runs another command (env, sudo,
 * bash -c, pnpm exec) is a different command every time, and so is one that hands code to a
 * runtime (node -e, python -c), so each of those always gets its own card.
 */
export function ruleWords(command: string): string[] | null {
  const trimmed = command.trim();
  if (!trimmed || /[;&|`$<>(){}\r\n]/.test(trimmed)) return null;
  // Spaces and tabs only, as the shell splits: any other white space is part of a word.
  const words = trimmed.split(/[ \t]+/);
  const [program = '', second] = words;
  if (program.includes('=') || runsAnother(program) || runsInlineCode(words)) return null;
  // A runtime runs whatever script it is given, one the member just wrote included, and bun and
  // deno also run packages: a rule for one would cover any code.
  if (runtimeName(program)) return null;
  // A quoted program may hold spaces the split above cuts through, and a git reached through a
  // folder is still git: a rule for either would name no subcommand and cover every one, so
  // none is made.
  if (/["']/.test(program) || AMBIGUOUS_WORD.test(program)) return null;
  const first = programName(program);
  // The program as it runs: the last part of a path (/usr/bin/sed, C:\...\curl.exe), and the
  // word without the backslashes a POSIX shell drops (s\ed is sed).
  const runs = [program.split(/[\\/]/).pop() ?? '', program.replace(/\\/g, '')].map(programName);
  if (!WITH_SUBCOMMAND.has(first) && runs.some((name) => WITH_SUBCOMMAND.has(name))) return null;
  if ([first, ...runs].some((name) => RUNS_OR_WRITES_FROM_ARGUMENTS.has(name))) return null;
  if (!WITH_SUBCOMMAND.has(first)) return [first];
  // No subcommand to name (git --version, or a bare git): too wide to allow as a kind. Nor one in
  // quotes or with a backslash, which the shell takes out: git "config" runs git config.
  if (!second || /["'\\]/.test(second) || AMBIGUOUS_WORD.test(second) || second.startsWith('-')) {
    return null;
  }
  const sub = second.toLowerCase();
  if (first === 'git' && (GIT_NO_RULE.has(sub) || gitRunsOrWrites(sub, words))) return null;
  return RUNS_ANOTHER_SUBCOMMAND.has(sub) || RUNS_ANOTHER_PAIR.has(`${first} ${sub}`)
    ? null
    : [first, sub];
}

/** A path no standing edit rule covers: in `.git`, or one of Claude Code's own config files. */
const noRuleFor = (rel: string) => isGitPath(rel) || isClaudeConfigPath(rel);

/**
 * Whether an edit call writes a file inside `root` (the worktree of the flight that asks): every
 * path it names, in every way it can be read, is a file under `root` and not in `.git` or Claude
 * Code's own config (`.claude`, `.mcp.json`, `CLAUDE.md`), as written
 * and with links and junctions followed (see insideRoot; no file is read). No root, no path, or
 * any doubt: not inside.
 */
export function editsInside(root: string | undefined, input: Input): boolean {
  const named = [input?.file_path, input?.notebook_path].filter((p) => p !== undefined);
  if (!root || named.length === 0) return false;
  return named.every(
    (reported) =>
      typeof reported === 'string' &&
      reported.length > 0 &&
      readings(reported).every((reading) => {
        // Inside as written and where it really is (a junction out of the worktree is outside).
        const rel = insideRoot(root, reading);
        if (!rel) return false;
        // Never in a .git folder, at any depth: a nested repo's hooks run code (#360). Nor in
        // Claude Code's own config, whose permission rules and hooks decide what it runs.
        return [path.relative(root, path.resolve(root, reading)), rel].every((r) => !noRuleFor(r));
      }),
  );
}

/**
 * editsInside with real paths read off the event loop (#549), for a permission request: a path
 * too slow to read counts as not inside, so no rule covers the call and the user is asked.
 */
export async function editsInsideWithin(
  root: string | undefined,
  input: Input,
  real?: (p: string) => Promise<string | null>,
): Promise<boolean> {
  const named = [input?.file_path, input?.notebook_path].filter((p) => p !== undefined);
  if (!root || named.length === 0) return false;
  try {
    for (const reported of named) {
      if (typeof reported !== 'string' || reported.length === 0) return false;
      for (const reading of readings(reported)) {
        const rel = await insideRootWithin(root, reading, real);
        if (!rel) return false;
        const written = path.relative(root, path.resolve(root, reading));
        if (noRuleFor(written) || noRuleFor(rel)) return false;
      }
    }
    return true;
  } catch (err) {
    if (err instanceof RealPathTimeout) return false;
    throw err;
  }
}

/**
 * The rule an "Allow like this" answer adds for this call, or null when none can cover it.
 * `root` is where the asking flight works: an edit outside it is only ever allowed one at a time.
 */
export function ruleFor(
  tool: string,
  input: Input,
  root?: string,
  /** Whether the call edits only inside `root`, when already worked out (editsInsideWithin). */
  inside?: boolean,
): PermissionRule | null {
  if (EDIT_TOOLS.has(tool)) {
    return (inside ?? editsInside(root, input)) ? { tool, scope: 'worktree' } : null;
  }
  if (!SHELL_TOOLS.has(tool)) return { tool };
  const words = ruleWords(text(input?.command));
  return words ? { tool, words } : null;
}

/**
 * Whether a rule covers this call from a flight that works in `root`. A rule of a shape its tool
 * does not allow (see `canonicalRule`) covers nothing.
 */
export function matchesRule(
  rule: PermissionRule,
  tool: string,
  input: Input,
  root?: string,
  inside?: boolean,
): boolean {
  if (rule.tool !== tool || !canonicalRule(rule)) return false;
  if (rule.scope === 'worktree') return inside ?? editsInside(root, input);
  if (rule.words === undefined) return true;
  const words = ruleWords(text(input?.command));
  return words !== null && words.join(' ') === rule.words.join(' ');
}

/** What a rule covers, in words for the card. */
export function ruleText(rule: PermissionRule): string {
  if (rule.scope === 'worktree') {
    return `every ${rule.tool} call on a file inside the worktree of the flight that asks (a file anywhere else still asks)`;
  }
  return rule.words
    ? `every plain ${rule.words.join(' ')} command (one with a pipe, a chain, or a redirect still asks)`
    : `every ${rule.tool} call`;
}

export const allowAnswer = (): HookAnswer => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
});

export const denyPermission = (message: string): HookAnswer => ({
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: 'deny', message },
  },
});

/**
 * How long Claude Code's own prompt waits in auto and bypassPermissions mode for a removal its
 * built-in check stops, or after three blocked calls in a row (docs/SPEC.md, Hook wiring): then it
 * denies the call and goes on. A key pressed in the terminal stops that countdown (countdown.ts).
 */
export const COUNTDOWN_MS = 120_000;
/** A card this old when its batch of calls ended, with no key pressed since, ran out of time. */
const LAPSED_AFTER_MS = COUNTDOWN_MS - 10_000;
/** How a card ended that nobody answered in time, in the trace and the activity record. */
const LAPSED = 'no answer in time';
/** The most allowed calls remembered until they have run. */
const MAX_ALLOWED = 100;

/** Where the user answers a card, for its flight's activity record: unless it was by voice (#712). */
const IN_APP = 'in the app';

/** A call that asked the user and was not run (#704, #705). */
export interface Lapse {
  /** The card it asked with. */
  card: string;
  flightId: string;
  tool: string;
  summary: string;
  /** The user allowed it on its card, and Claude Code did not take the answer. */
  allowed: boolean;
}

interface Pending {
  card: PermissionCard;
  speech: CardSpeech;
  /** The mission the asking flight is in; null for a flight in no mission. */
  missionId: string | null;
  input: Input;
  /** The rule "Allow like this" would add, worked out when the card was made. */
  rule: PermissionRule | null;
  /** The subagent that asked, or '' for the main agent: its card can outlive the turn (#681). */
  agent: string;
  resolve: (answer: HookAnswer) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Claude Code's countdown was stopped (#718): the prompt does not end by itself. */
  held?: boolean;
}

/** What Claude is told when the time the user chose for an answer is over (#718). */
const timeUpText = (minutes: number) =>
  `Nobody answered the permission prompt for this call within ${minutes} minutes, so it was blocked by a time limit, not by the user. The call was NOT run; do not claim it succeeded. Do not get the same thing done another way. Go on with the rest of the task without it, and tell the user what you wanted to run and why.`;

/**
 * Whether Claude Code's own prompt for this call can count down: the main agent's, in a mode that
 * otherwise asks nothing.
 */
export const countsDown = (payload: HookPayload): boolean =>
  !payload.agent_id &&
  (payload.permission_mode === 'auto' || payload.permission_mode === 'bypassPermissions');

const sameInput = (a: Input, b: Input) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

/**
 * The permission cards of every mission and of every flight in no mission, and the answers
 * waiting on them. It keeps no rules: the caller hands in the mission's, or the flight's own
 * remembered answers (#609), and stores the one an answer adds.
 */
export class PermissionDesk {
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<() => void>();
  readonly #holdMs: number;
  readonly #now: () => number;

  constructor(holdMs = HOLD_MS, now: () => number = Date.now) {
    this.#holdMs = holdMs;
    this.#now = now;
  }

  onChange(listener: () => void): void {
    this.#listeners.add(listener);
  }

  /** A mission's cards, oldest first. */
  cards(missionId: string): PermissionCard[] {
    return this.#cards(missionId);
  }

  /** The cards of flights in no mission, oldest first, as many as one message carries. */
  flightCards(): PermissionCard[] {
    return this.#cards(null).slice(0, MAX_FLIGHT_CARDS);
  }

  /** Every waiting card, in a mission or not. */
  allCards(): PermissionCard[] {
    return [...this.#pending.values()].map((p) => p.card);
  }

  /** The mission whose card it is, or null for a flight's in no mission. */
  missionOf(id: string): string | null {
    return this.#pending.get(id)?.missionId ?? null;
  }

  /** What is said aloud of a waiting card (#712). */
  speech(id: string): CardSpeech | undefined {
    return this.#pending.get(id)?.speech;
  }

  /** Every waiting card's id, in a mission or not. */
  waitingIds(): string[] {
    return [...this.#pending.values()].map((p) => p.card.id);
  }

  #cards(missionId: string | null): PermissionCard[] {
    return [...this.#pending.values()]
      .filter((p) => p.missionId === missionId)
      .map((p) => p.card)
      .sort((a, b) => a.askedAt - b.askedAt);
  }

  /**
   * A flight's permission request; `missionId` is null for a flight in no mission. `rules` are
   * the "Allow like this" rules in force: the mission's (kept in its record), or for a flight in
   * no mission its own (kept by the registry while it runs, #609). Resolves to allow at
   * once when one covers the call (`auto` is true then); otherwise shows a card and resolves when
   * the user answers it, or with no decision once the request ends some other way or HOLD_MS
   * passes.
   */
  ask(
    missionId: string | null,
    flight: FlightInfo,
    payload: HookPayload,
    rules: readonly PermissionRule[] = [],
    /**
     * Whether an edit stays in the flight's root, worked out off the event loop by the caller
     * (editsInsideWithin). Not given for an edit, it counts as not inside: no rule covers it and
     * the user is asked, and the blocking real-path read of editsInside never runs here (#633).
     */
    inside?: boolean,
    /** The user's own rule that sends this call to them (#519): no "Allow like this" covers it. */
    byRule?: string,
    /**
     * For a flight in no mission: the one rule this call may be remembered as (`rememberable`,
     * #609). Null, the default, for a call that is never remembered: no earlier answer covers it
     * and its card offers none.
     */
    own: PermissionRule | null = null,
  ): { id: string | null; auto: boolean; answer: Promise<HookAnswer> } {
    const input = payload.tool_input as Input;
    const { tool, summary, description, change } = permissionSummary(payload);
    const root = flightRoot(flight);
    if (EDIT_TOOLS.has(tool)) inside ??= false;
    const covered =
      missionId === null
        ? own !== null && rules.some((r) => sameRule(r, own))
        : rules.some((r) => matchesRule(r, tool, input, root, inside));
    if (byRule === undefined && covered) {
      trace.info(
        'cards',
        'allowed by a rule',
        { flightId: flight.id, ...(missionId ? { missionId } : {}) },
        { tool },
      );
      this.#outcome({
        flightId: flight.id,
        tool,
        summary,
        decision: 'allow',
        how: missionId === null ? 'by an Allow like this answer' : 'by an Allow like this rule',
      });
      return { id: null, auto: true, answer: Promise.resolve(allowAnswer()) };
    }
    const id = randomUUID();
    const agent = typeof payload.agent_id === 'string' ? payload.agent_id : '';
    // With the rules full, a call is allowed one at a time.
    const rule =
      byRule !== undefined || rules.length >= MAX_RULES
        ? null
        : missionId === null
          ? own
          : ruleFor(tool, input, root, inside);
    const like = rule && (missionId === null ? rememberText(rule) : ruleText(rule));
    // What it may do beyond reading in its own folder, as tags (#505), and in words to be read
    // aloud (#712): both from the whole call, before anything is cut.
    const speech = cardSpeech({ tool, input }, root, byRule);
    const { signals } = speech;
    const card: PermissionCard = {
      id,
      flightId: flight.id,
      member: memberLabel(flight),
      tool,
      summary,
      ...(description ? { description } : {}),
      ...(change ? { change } : {}),
      ...(signals.length ? { signals } : {}),
      ...(like ? { like } : {}),
      ...(byRule !== undefined ? { rule: byRule } : {}),
      // A subagent's call says which agent asked (#681).
      ...(agent ? { agent: payload.agent_type ?? '' } : {}),
      askedAt: this.#now(),
    };
    const answer = new Promise<HookAnswer>((resolve) => {
      const timer = setTimeout(() => this.#settle(id, {}, 'timeout'), this.#holdMs);
      this.#pending.set(id, { card, speech, missionId, input, rule, agent, resolve, timer });
    });
    trace.info(
      'cards',
      'raised',
      { cardId: id, flightId: flight.id, ...(missionId ? { missionId } : {}) },
      () => ({
        tool,
        summary,
        like,
        ...(agent ? { agent: payload.agent_type ?? '' } : {}),
      }),
    );
    this.#changed();
    return { id, auto: false, answer };
  }

  /**
   * The user's answer on a card. Null when the card is gone (answered or ended already).
   * `rule` is what an "Allow like this" answer adds to the mission's rules (or the flight's, #609),
   * for the caller to keep: null for any other answer, and for a mission's call no rule can cover
   * (allowed this once). An `allow-flight` on a card that does not offer it answers nothing.
   */
  answer(
    id: string,
    a: PermissionAnswer,
    how = IN_APP,
  ): { missionId: string | null; card: PermissionCard; rule: PermissionRule | null } | null {
    const p = this.#pending.get(id);
    if (!p) return null;
    if (a.decision === 'allow-flight' && (p.missionId !== null || !p.rule)) return null;
    const rule =
      a.decision === 'allow-flight' || (a.decision === 'allow-mission' && p.missionId !== null)
        ? p.rule
        : null;
    if (a.decision !== 'deny' && SHELL_TOOLS.has(p.card.tool)) {
      const { flightId, tool, summary } = p.card;
      const call = { card: id, flightId, tool, summary, agent: p.agent, at: this.#now() };
      this.#allowed = [...this.#allowed, call].slice(-MAX_ALLOWED);
    }
    trace.info('cards', 'answered', { cardId: id, flightId: p.card.flightId }, () => ({
      decision: a.decision,
      waitedMs: this.#now() - p.card.askedAt,
    }));
    this.#settle(
      id,
      a.decision === 'deny'
        ? denyPermission(a.reason || 'The user denied this. Do not try to get around it.')
        : allowAnswer(),
      how,
      a.decision === 'deny' ? 'deny' : 'allow',
    );
    return { missionId: p.missionId, card: p.card, rule };
  }

  /**
   * A flight's request ended without a card answer: answered in its tile (its tool ran, its turn
   * ended), or the flight stopped. With `call`, only the card for that same call; otherwise all
   * of the flight's cards. Each is resolved with no decision.
   */
  clear(flightId: string, call?: { tool: string; input: Input }): void {
    for (const [id, p] of this.#pending) {
      if (p.card.flightId !== flightId) continue;
      if (call && (p.card.tool !== call.tool || !sameInput(p.input, call.input))) continue;
      this.#settle(id, {}, call ? 'answered in the tile' : 'flight moved on');
    }
  }

  /**
   * The main agent's turn ended, or a new one began: its own cards end with no decision. A
   * subagent's card stays, since a background agent goes on waiting after the turn (#681); its
   * call, its agent's stop, or the session's end ends it.
   */
  clearTurn(flightId: string): void {
    for (const [id, p] of this.#pending) {
      if (p.card.flightId !== flightId) continue;
      if (p.agent !== '') {
        trace.info('cards', 'kept past the turn', { cardId: id, flightId }, { agent: p.agent });
        continue;
      }
      this.#settle(id, {}, 'flight moved on');
    }
  }

  /** Whether the card still waits on the user. */
  waits(id: string): boolean {
    return this.#pending.has(id);
  }

  /** Whether the card's prompt is the one its flight's terminal shows: the first that was asked. */
  isNext(id: string): boolean {
    const flightId = this.#pending.get(id)?.card.flightId;
    for (const [first, p] of this.#pending) if (p.card.flightId === flightId) return first === id;
    return false;
  }

  /** When the call is blocked unless it is answered; null when it waits until then. */
  setWaitsUntil(id: string, at: number | null): void {
    const p = this.#pending.get(id);
    if (!p || (p.card.waitsUntil ?? null) === at) return;
    const { waitsUntil: _old, ...card } = p.card;
    p.card = at === null ? card : { ...card, waitsUntil: at };
    this.#changed();
  }

  /** Whether Claude Code's countdown for it was stopped (#718). */
  setHeld(id: string, held: boolean): void {
    const p = this.#pending.get(id);
    if (p) p.held = held;
  }

  /** Nobody answered in the time Claude Code gives (#705): the card goes, and the user is told. */
  lapse(id: string): void {
    this.#unanswered(id, {});
  }

  /** Nor in the time the user chose (#718): the call is refused, as Claude Code would have done. */
  timeUp(id: string, minutes: number): void {
    this.#unanswered(id, denyPermission(timeUpText(minutes)));
  }

  #unanswered(id: string, answer: HookAnswer): void {
    const p = this.#pending.get(id);
    if (!p) return;
    const { flightId, tool, summary } = p.card;
    this.#settle(id, answer, LAPSED);
    this.#lapsed({ card: id, flightId, tool, summary, allowed: false });
  }

  /** Whether the call of this card, which the user allowed, has not run yet. */
  awaitsRun(id: string): boolean {
    return this.#allowed.some((c) => c.card === id);
  }

  /** A call of this tool has run (or failed): one the user allowed is done with. */
  ran(flightId: string, agent: string, tool: string): void {
    const i = this.#allowed.findIndex(
      (c) => c.flightId === flightId && c.agent === agent && c.tool === tool,
    );
    if (i >= 0) this.#allowed = this.#allowed.toSpliced(i, 1);
  }

  /** Nothing the user allowed for this agent ('' is the main one; none, all) is waited for. */
  forget(flightId: string, agent?: string): void {
    this.#allowed = this.#allowed.filter(
      (c) => c.flightId !== flightId || (agent !== undefined && c.agent !== agent),
    );
  }

  /**
   * An agent's batch of calls is over ('' is the main agent's), so none of its calls waits any
   * longer: a denied one says nothing else (#704). Its cards go, and one that ran out of time, or
   * whose Allow Claude Code did not take, is told. `typed` says whether a key was pressed in the
   * flight's terminal since a time: then the user answered there.
   */
  batchEnded(flightId: string, agent: string, typed: (since: number) => boolean): void {
    for (const [id, p] of this.#pending) {
      if (p.card.flightId !== flightId || p.agent !== agent) continue;
      if (typed(p.card.askedAt)) this.#settle(id, {}, 'answered in the tile');
      else if (!p.held && this.#now() - p.card.askedAt >= LAPSED_AFTER_MS) this.lapse(id);
      else this.#settle(id, {}, 'flight moved on');
    }
    const missed = this.#allowed.filter((c) => c.flightId === flightId && c.agent === agent);
    this.forget(flightId, agent);
    for (const c of missed) {
      if (typed(c.at)) continue;
      const { card, tool, summary } = c;
      this.#lapsed({ card, flightId, tool, summary, allowed: true });
    }
  }

  /** Calls allowed on a card whose tool has not run yet. */
  #allowed: readonly {
    card: string;
    flightId: string;
    agent: string;
    tool: string;
    summary: string;
    at: number;
  }[] = [];
  readonly #lapses: ((l: Lapse) => void)[] = [];

  /** A call that asked the user was not run, though they did not refuse it. */
  onLapse(listener: (l: Lapse) => void): void {
    this.#lapses.push(listener);
  }

  #lapsed(l: Lapse): void {
    trace.info('cards', 'lapsed', { flightId: l.flightId }, { tool: l.tool, allowed: l.allowed });
    for (const listener of this.#lapses) guarded(() => listener(l), 'a permission');
  }

  /** A subagent stopped: its cards end with no decision (#681). */
  clearAgent(flightId: string, agent: string): void {
    for (const [id, p] of this.#pending) {
      if (p.card.flightId === flightId && p.agent === agent) this.#settle(id, {}, 'agent stopped');
    }
  }

  /** The request behind a card went away (Claude Code stopped waiting). */
  drop(id: string): void {
    this.#settle(id, {}, 'request ended');
  }

  /** Answer every held request with no decision (daemon shutdown). */
  dispose(): void {
    for (const id of [...this.#pending.keys()]) this.#settle(id, {}, 'shutdown');
  }

  #settle(
    id: string,
    answer: HookAnswer,
    how: string,
    decision: 'allow' | 'deny' | null = null,
  ): void {
    const p = this.#pending.get(id);
    if (!p) return;
    this.#outcome({
      flightId: p.card.flightId,
      tool: p.card.tool,
      summary: p.card.summary,
      decision,
      how,
    });
    // Every card's end in the trace, so none is seen raised and never finished (#466). The user's
    // answer has its own event, `answered`, with the decision.
    if (decision === null) {
      trace.info('cards', 'ended', { cardId: id, flightId: p.card.flightId }, () => ({
        how,
        waitedMs: this.#now() - p.card.askedAt,
      }));
    }
    clearTimeout(p.timer);
    this.#pending.delete(id);
    p.resolve(answer);
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) guarded(listener, 'a permission');
  }

  readonly #outcomes: ((o: PermissionOutcome) => void)[] = [];

  /** How each permission ended, for the flight's activity record (#517). */
  onOutcome(listener: (o: PermissionOutcome) => void): void {
    this.#outcomes.push(listener);
  }

  #outcome(o: PermissionOutcome): void {
    for (const listener of this.#outcomes) guarded(() => listener(o), 'a permission');
  }
}
