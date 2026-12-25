// What a flight's terminal shows where Claude Code's prompt box belongs (docs/SPEC.md, Status
// model, #682). A slash command's menu, and a local command while it runs, send no hook, so the
// screen is the only place that tells. Read from the daemon's own mirror of the terminal, so that
// nothing is typed, and no Enter pressed, where it could choose an option of a menu.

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

/**
 * What Claude Code asks before a session starts, when it has sent no hook yet (#706): whether the
 * user trusts the folder, or another choice of its own; null when the screen shows none. Only for
 * a screen without the prompt box. Pure.
 */
export function startupQuestion(lines: readonly string[]): 'trust' | 'choice' | null {
  // A narrow tile wraps the question, so it is read as one line.
  const text = lines.join(' ').replace(/[\s│]+/g, ' ');
  if (!/❯ ?\d\. |\benter to confirm\b/i.test(text)) return null;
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
