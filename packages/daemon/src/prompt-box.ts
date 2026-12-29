// What a flight's terminal shows where Claude Code's prompt box belongs (docs/SPEC.md, Status
// model, #682). A slash command's menu, and a local command while it runs, send no hook, so the
// screen is the only place that tells. Read from the daemon's own mirror of the terminal, so that
// nothing is typed, and no Enter pressed, where it could choose an option of a menu.
import type { PERMISSION_MODES } from '@fd/shared';

export type PromptScreen =
  /** Nothing is drawn yet. */
  | 'blank'
  /** The prompt box, ready for a prompt. */
  | 'prompt'
  /** The prompt box, under something that still runs ("esc to interrupt"). */
  | 'busy'
  /** The prompt box in shell mode (`!`), where a prompt would run as a command. */
  | 'shell'
  /** No prompt box with the cursor in it: a menu, a dialog, the transcript. */
  | 'other';

export interface PromptLook {
  shows: PromptScreen;
  /** What is typed in the box; '' when nothing is (Claude's own suggestion does not count). */
  text: string;
}

/** A numbered choice: what stands before its number, and the number. */
const CHOICE = /^(\s*(?:[^\s\w]\s+)?)(\d+)\.\s/;

/**
 * The line of a menu's highlighted choice, or -1. Claude Code marks it with `❯`, or with `>` where
 * it takes the terminal for one without that sign: on Windows, wherever `TERM` is not set, as in
 * the installed app (#718). So a menu is known by its shape: one choice with a mark before its
 * number, the one before or after it with none, and both numbers in the same column. Either of the
 * two known marks will do where the tile shows a single choice.
 */
function highlighted(lines: readonly string[]): number {
  const rows = lines.flatMap((line, at) => {
    const [, before, number] = CHOICE.exec(line) ?? [];
    if (before === undefined) return [];
    return [{ at, column: before.length, number: Number(number), mark: before.trim() }];
  });
  const row = rows.find(
    (r) =>
      r.mark !== '' &&
      rows.some(
        (o) => o.mark === '' && o.column === r.column && Math.abs(o.number - r.number) === 1,
      ),
  );
  const alone = rows.length === 1 && /[❯>]/.test(rows[0]?.mark ?? '') ? rows[0] : undefined;
  return (row ?? alone)?.at ?? -1;
}

/**
 * What Claude Code asks before a session starts, when it has sent no hook yet (#706): whether the
 * user trusts the folder, or another choice of its own; null when the screen shows none. Only for
 * a screen without the prompt box. Pure.
 */
export function startupQuestion(lines: readonly string[]): 'trust' | 'choice' | null {
  // A narrow tile wraps the question, so it is read as one line.
  const text = lines.join(' ').replace(/[\s│]+/g, ' ');
  if (highlighted(lines) < 0 && !/❯ ?\d\. |\benter to confirm\b/i.test(text)) return null;
  return /\btrust (?:this folder|the files in this folder)\b/i.test(text) ? 'trust' : 'choice';
}

/**
 * A line of the box's frame: a rule across it, which can carry the session's name. What is left of
 * one that wrapped, in a tile just made narrower, counts too.
 */
const isRule = (line: string): boolean => {
  const t = line.trim();
  return /^─+$/.test(t) || (/^[─╭╰].*[─╮╯]$/.test(t) && (t.match(/─/g)?.length ?? 0) >= 8);
};

/** The lines of an open prompt of Claude Code's: below its rule, where the tile shows that. */
function dialog(lines: readonly string[]): readonly string[] {
  let top = lines.length - 1;
  while (top >= 0 && !isRule(lines[top] as string)) top--;
  return lines.slice(top + 1);
}

/** Whether a permission prompt, or another choice of Claude Code's, is open on the screen. Pure. */
export function promptOpen(lines: readonly string[]): boolean {
  const open = dialog(lines);
  const at = highlighted(open);
  // Its last line, which a narrow tile wraps.
  return at >= 0 && /\besc to cancel\b/i.test(open.slice(at).join(' ').replace(/\s+/g, ' '));
}

/**
 * How long an open permission prompt still waits before Claude Code blocks the call by itself, in
 * ms (#718); 'cut' when the tile is too short to show the top of the prompt, where it says so;
 * null when it does not count down. The same words in the conversation above it do not count. Pure.
 */
export function countdownShown(lines: readonly string[]): number | 'cut' | null {
  if (!promptOpen(lines)) return null;
  const open = dialog(lines);
  // A narrow tile wraps the sentence, within a word too when it was just resized.
  const text = open.join('').replace(/\s+/g, '');
  const left = /ClaudeCodewillautomaticallyblockthisrequestin(\d+):(\d\d)/.exec(text);
  if (left) return (Number(left[1]) * 60 + Number(left[2])) * 1000;
  return open.some((l) => /^\s*↑ \d+ more lines?\s*$/.test(l)) ? 'cut' : null;
}

/**
 * The permission mode Claude Code shows below its prompt box, as `--permission-mode` takes it;
 * undefined when it shows none of these. Shift+Tab sends no hook, so until the next turn only the
 * screen tells (#641). Pure.
 */
export function modeShown(lines: readonly string[]): (typeof PERMISSION_MODES)[number] | undefined {
  let rule = lines.length - 1;
  while (rule >= 0 && !isRule(lines[rule] as string)) rule--;
  if (rule < 0) return undefined;
  const said = /^\s*\S+ (?:(manual|plan|auto) mode|(accept edits)) on\b/;
  for (const line of lines.slice(rule + 1)) {
    const m = said.exec(line);
    if (m) return m[2] ? 'acceptEdits' : (m[1] as 'manual' | 'plan' | 'auto');
  }
  return undefined;
}

/** A line inside the box, without the sides older versions of Claude Code draw. */
const inside = (line: string): string => line.replace(/^\s*│ ?/, '').replace(/\s*│\s*$/, '');

/**
 * Reads the screen. The box counts only with the terminal's cursor in it, between two rules, the
 * first line starting with the prompt mark: a menu has a highlighted `❯` row too, but its cursor
 * is elsewhere, or no rule closes it. Anything not recognised is 'other', so an unknown screen is
 * never typed into. Pure.
 */
export function lookAtPrompt(
  lines: readonly string[],
  cursor: { x: number; y: number },
): PromptLook {
  if (lines.every((l) => l.trim() === '')) return { shows: 'blank', text: '' };
  const other: PromptLook = { shows: 'other', text: '' };
  if (isRule(lines[cursor.y] ?? '')) return other;
  let top = cursor.y - 1;
  while (top >= 0 && !isRule(lines[top] as string)) top--;
  let bottom = cursor.y + 1;
  while (bottom < lines.length && !isRule(lines[bottom] as string)) bottom++;
  if (top < 0 || bottom >= lines.length) return other;
  const box = lines.slice(top + 1, bottom).map(inside);
  const mark = /^([❯>!])(?:\s|$)/.exec(box[0] ?? '')?.[1];
  if (!mark) return other;
  // A suggestion ("Try ...") is drawn after the cursor, which stays right behind the mark.
  const start = (lines[top + 1] as string).indexOf(mark) + 2;
  const empty = cursor.y === top + 1 && cursor.x <= start;
  const text = empty ? '' : [(box[0] as string).slice(1), ...box.slice(1)].join('\n').trim();
  if (mark === '!') return { shows: 'shell', text };
  const running = lines.slice(bottom + 1).some((l) => l.includes('to interrupt'));
  return { shows: running ? 'busy' : 'prompt', text };
}
