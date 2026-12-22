import { describe, expect, it } from 'vitest';
import { lookAtPrompt } from './prompt-box.js';

const RULE = '─'.repeat(44);
const FOOT = '  ⏸ manual mode on · ? for shortcuts';
/** The box after `above`, as Claude Code 2.1.355 draws it, the cursor `x` into its line `row`. */
const box = (input: string[], x: number, foot = FOOT, above: string[] = ['● ok', '']) =>
  lookAtPrompt([...above, RULE, ...input, RULE, foot, ''], {
    x,
    y: above.length + input.length,
  });

describe("what a flight's terminal shows at its prompt (#682)", () => {
  it('is blank before anything is drawn', () => {
    expect(lookAtPrompt(['', '  ', ''], { x: 0, y: 0 }).shows).toBe('blank');
  });

  it("is the prompt box, and Claude's suggestion is not text", () => {
    expect(box(['❯ Try "how does <filepath> work?"'], 2)).toEqual({ shows: 'prompt', text: '' });
    expect(box(['❯\u00a0'], 2)).toEqual({ shows: 'prompt', text: '' });
    expect(box(['❯ hello there'], 13)).toEqual({ shows: 'prompt', text: 'hello there' });
    expect(box(['❯ [Pasted text #1 +4 lines]'], 27).text).toBe('[Pasted text #1 +4 lines]');
    expect(box(['❯ Please look at the tests in this', '  folder and say so'], 21).text).toContain(
      'folder and say so',
    );
  });

  it('reads the box with a name in its rule, a slash list under it, and the older frame', () => {
    const named = `────── my flight ${RULE}`;
    expect(lookAtPrompt([named, '❯ ', RULE, FOOT], { x: 2, y: 1 }).shows).toBe('prompt');
    expect(
      lookAtPrompt([RULE, '❯ /', RULE, '  ❯ /model   Set the model', '    /mcp'], { x: 3, y: 1 }),
    ).toEqual({ shows: 'prompt', text: '/' });
    // A tile just made narrower wraps the rule until Claude draws it again.
    expect(lookAtPrompt([RULE, '───', '❯ hi', RULE, '───'], { x: 4, y: 2 }).text).toBe('hi');
    const old = [`╭${RULE}╮`, `│ > hi${' '.repeat(39)}│`, `╰${RULE}╯`];
    expect(lookAtPrompt(old, { x: 6, y: 1 })).toEqual({ shows: 'prompt', text: 'hi' });
  });

  it('is busy while something runs, and shell mode is its own', () => {
    expect(box(['❯ '], 2, '  ⏸ manual mode on · esc to interrupt · ←…').shows).toBe('busy');
    expect(box(['❯ '], 2, '  ⏸ manual mode on · 1 shell · ↓ to manage').shows).toBe('prompt');
    expect(box(['! '], 2, '  ! for shell mode').shows).toBe('shell');
  });

  it('is never the prompt with a menu, a search box, or the transcript open', () => {
    const model = [
      '❯ /model',
      '',
      RULE,
      '  Select model',
      '    1.  Default',
      '  ❯ 2.  Haiku 5.5 ✔',
      '  ↑/↓ to navigate · enter to save · esc to cancel',
    ];
    for (const cursor of [
      { x: 43, y: 6 },
      { x: 2, y: 5 },
      { x: 0, y: 0 },
    ])
      expect(lookAtPrompt(model, cursor).shows).toBe('other');
    const config = [RULE, '  Settings  Config', '', '  ⌕ Search settings…', '', '  ❯ Auto-compact'];
    expect(lookAtPrompt(config, { x: 4, y: 3 }).shows).toBe('other');
    // Closed by a rule too, a menu still has no prompt mark on its first line.
    const closed = [RULE, '  Pick one', '❯ 1. Yes', '  2. No', RULE];
    expect(lookAtPrompt(closed, { x: 2, y: 2 }).shows).toBe('other');
    const transcript = ['● ok', RULE, '  Showing detailed transcript · ctrl+o to toggle', ''];
    expect(lookAtPrompt(transcript, { x: 43, y: 3 }).shows).toBe('other');
  });
});
