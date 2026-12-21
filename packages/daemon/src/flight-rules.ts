// The user's standing rules, checked on every flight's PreToolUse hook (docs/SPEC.md, Rules for
// every flight; #519). A rule only ever refuses a call or sends it to the user: none makes a call
// allowed, and a call no rule matches is answered as if there were no rules. A command is matched
// as "Allow like this" matches one (ruleWords), with the same limits.
import path from 'node:path';
import { type FlightInfo, type FlightRule, type HookPayload, ownsPath } from '@fd/shared';
import { flightRoot } from './flights.js';
import { partName, relativeBelow } from './path-list.js';
import { ruleWords, SHELL_TOOLS } from './permissions.js';
import { EDIT_TOOLS, RealPathTimeout, readings, realPathWithin } from './touched.js';

/** What the rules say of a call: refuse it, or send it to the user. */
export interface RuleVerdict {
  action: FlightRule['action'];
  rule: FlightRule;
  /** No rule is known to match, but where the file really is could not be read in time. */
  unsure?: true;
}

/** A command or match as the shell splits it, its program and subcommand as ruleWords names them. */
function commandWords(command: string): string[] | null {
  const named = ruleWords(command);
  if (!named) return null;
  return [
    ...named,
    ...command
      .trim()
      .split(/[ \t]+/)
      .slice(named.length),
  ];
}

/**
 * Whether a shell command starts with `match`, word by word: `git push` covers `git push origin`,
 * never `git pushy`. A command "Allow like this" makes no rule of (a chain, a pipe, a redirect,
 * sudo, a quoted subcommand) is matched by nothing.
 */
export function startsCommand(match: string, command: string): boolean {
  const words = commandWords(command);
  return words !== null && startsWith(match, words);
}

function startsWith(match: string, words: readonly string[]): boolean {
  return commandWords(match)?.every((word, i) => words[i] === word) ?? false;
}

/** A path as Windows opens it: no stream suffix, no trailing dots or spaces in a part. */
function opened(p: string): string {
  if (process.platform !== 'win32') return p.split(path.sep).join('/');
  const { root } = path.parse(p);
  const parts = p.slice(root.length).split(/[\\/]/).filter(Boolean).map(partName);
  return `${root.replace(/\\/g, '/')}${parts.join('/')}`;
}

/**
 * Whether a path rule covers a file: `paths` is the file relative to the flight's folder when it
 * is in it, and in full. A match with no slash is a name at any depth, as in .gitignore, and what
 * is in a folder of that name.
 */
function coversPath(match: string, paths: readonly string[]): boolean {
  const name = match.trim();
  const patterns = /[\\/]/.test(name.replace(/[\\/]+$/, ''))
    ? [name]
    : [`**/${name}`, `**/${name.replace(/[\\/]+$/, '')}/**`];
  return paths.some((p) => patterns.some((pattern) => ownsPath(pattern, p)));
}

/** `file` as path rules see it: relative to `root` when it is inside, and in full. */
function spellings(root: string, file: string): string[] {
  const rel = relativeBelow(root, file);
  return [...(rel ? [opened(rel)] : []), opened(file)];
}

/** Whether a rule looks at the file this tool names. `Edit` is any change to a file. */
function looksAtFile(rule: FlightRule, tool: string): boolean {
  if (rule.tool === 'any') return !SHELL_TOOLS.has(tool);
  if (rule.tool === 'Edit') return EDIT_TOOLS.has(tool);
  return rule.tool === 'Write' && tool === 'Write';
}

/**
 * What the user's rules say of a call, or null when none matches. A deny comes before an ask,
 * whatever their order. A file is matched as the tool names it and where it really is, links
 * followed; when that cannot be read in time and a rule might have matched, the user is asked.
 */
export async function ruleVerdict(
  rules: readonly FlightRule[],
  flight: Pick<FlightInfo, 'cwd' | 'worktree' | 'worktreeRemoved'>,
  payload: HookPayload,
  real: (p: string) => Promise<string | null> = (p) => realPathWithin(p),
): Promise<RuleVerdict | null> {
  if (rules.length === 0) return null;
  const tool = payload.tool_name ?? '';
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const worst = (matched: readonly FlightRule[]): RuleVerdict | null => {
    const rule = matched.find((r) => r.action === 'deny') ?? matched[0];
    return rule ? { action: rule.action, rule } : null;
  };
  if (SHELL_TOOLS.has(tool)) {
    const command = input.command;
    // Split once: a command can be long, and there can be 50 rules.
    const words = typeof command === 'string' ? commandWords(command) : null;
    if (!words) return null;
    return worst(
      rules.filter((r) => (r.tool === 'Bash' || r.tool === 'any') && startsWith(r.match, words)),
    );
  }
  const looking = rules.filter((r) => looksAtFile(r, tool));
  // A search names the file or folder it looks in as `path`.
  const searched = tool === 'Grep' || tool === 'Glob' ? input.path : undefined;
  const files = [input.file_path, input.notebook_path, searched].filter(
    (p): p is string => typeof p === 'string' && p.length > 0,
  );
  if (looking.length === 0 || files.length === 0) return null;
  const root = flightRoot(flight);
  const written = files.flatMap(readings).map((p) => path.resolve(root, p));
  const paths = written.flatMap((p) => spellings(root, p));
  let slow = false;
  try {
    const [realRoot, ...targets] = await Promise.all([real(root), ...written.map((p) => real(p))]);
    for (const target of targets) {
      if (target) paths.push(...spellings(realRoot ?? root, target));
    }
  } catch (err) {
    if (!(err instanceof RealPathTimeout)) throw err;
    slow = true;
  }
  // The written and real paths are most often the same.
  const seen = [...new Set(paths)];
  const found = worst(looking.filter((r) => coversPath(r.match, seen)));
  if (found?.action === 'deny' || !slow) return found;
  return found ?? { action: 'ask', rule: looking[0] as FlightRule, unsure: true };
}

/** Why a rule cannot be kept, for Settings, or null: one that would match nothing says so. */
export function flightRuleError(rule: FlightRule): string | null {
  const isCommand = ruleWords(rule.match) !== null;
  const isPath = /[^\s/\\.]/.test(rule.match);
  if (rule.tool === 'Bash' || rule.tool === 'any') {
    // `any` may name a file as well: it has to look like one when it is no command.
    const mayBePath =
      rule.tool === 'any' && isPath && /[\\/.*?]/.test(rule.match) && !/\s/.test(rule.match);
    if (isCommand || mayBePath) return null;
    return `No rule can match the command "${rule.match}": write the start of one plain command, with its subcommand for programs such as git (git push). A chain, a pipe, or a program that runs or writes from its arguments (sudo, curl, cp) cannot be matched.`;
  }
  return isPath ? null : `"${rule.match}" names no file. Write a path or a pattern, such as .env.`;
}

const because = ({ reason }: FlightRule) =>
  reason ? `: ${reason}${/[.!?]$/.test(reason) ? '' : '.'}` : '.';

/** What Claude reads when a rule refuses its call. */
export function ruleRefusal(rule: FlightRule): string {
  return `The user has a rule in FlightDirector that refuses this (${rule.match})${because(rule)} Do not try to get around it: if you need it, ask the user.`;
}

/** Why a card was raised, for the card and Claude Code's own prompt. */
export function ruleAsk({ rule, unsure }: RuleVerdict): string {
  return unsure
    ? 'Your rules could not be checked: where this file really is did not answer in time.'
    : `Your rule asks before this (${rule.match})${because(rule)}`;
}

/** The PreToolUse answer that makes Claude Code ask, whatever the permission mode. */
export function askAnswer(reason: string) {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: reason,
    },
  };
}
