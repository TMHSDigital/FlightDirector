import { describe, expect, it } from 'vitest';
import {
  countdownShown,
  lookAtPrompt,
  modeShown,
  promptOpen,
  startupQuestion,
} from './prompt-box.js';

const RULE = '─'.repeat(44);
const FOOT = '  ⏸ manual mode on · ? for shortcuts';
/** The box after `above`, as Claude Code 2.1.355 draws it, the cursor `x` into its line `row`. */
const box = (input: string[], x: number, foot = FOOT, above: string[] = ['● ok', '']) =>
  lookAtPrompt([...above, RULE, ...input, RULE, foot, ''], {
    x,
    y: above.length + input.length,
  });

describe('what Claude Code asks before a session starts (#706)', () => {
  it('knows the folder question, however it is wrapped, from another choice and from none', () => {
    const trust = [
      ' Is this a project you created or one you trust?',
      ' ❯ 1. Yes, I trust this',
      '      folder',
      '   2. No, exit',
    ];
    expect(startupQuestion(trust)).toBe('trust');
    expect(startupQuestion(['Do you trust the files in this folder?', '❯ 1. Yes, proceed'])).toBe(
      'trust',
    );
    expect(startupQuestion(['New MCP server found', '❯ 1. Use it', 'Enter to confirm'])).toBe(
      'choice',
    );
    expect(startupQuestion(['Resuming the conversation in I trust this folder...'])).toBeNull();
    expect(startupQuestion(['', ''])).toBeNull();
  });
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

describe('the countdown on a permission prompt (#718, Claude Code 2.1.358)', () => {
  const says = (left: string) =>
    ` ⚠ Claude Code will automatically block this request in ${left}, to avoid holding up an unattended session`;
  const prompt = (...top: string[]) => [
    '● Bash(rm -rf logs/*/*)',
    '  ⎿  Waiting…',
    '',
    RULE,
    ' Bash command',
    '╌'.repeat(44),
    ' rm -rf logs/*/*',
    '╌'.repeat(44),
    ' │ Dangerous rm operation on statically-unresolvable target:',
    ...top,
    '',
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. No',
    '',
    ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel',
  ];

  it('is read as the time left, also below a minute and with the highlight moved', () => {
    expect(countdownShown(prompt(says('1:57')))).toBe(117_000);
    expect(countdownShown(prompt(says('0:09')))).toBe(9_000);
    const moved = prompt(says('1:00')).map((l) =>
      l.includes('1. Yes') ? '   1. Yes' : l.replace('   2. No', ' ❯ 2. No'),
    );
    expect(countdownShown(moved)).toBe(60_000);
  });

  it('is read from a narrow, short tile, and known to be cut off there', () => {
    const small = [
      ' ⚠ Claude Code will automatically block',
      ' this request in 1:56, to avoid holding up',
      ' an unattended session',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No',
      ' ↑ 8 more lines',
      ' tab to amend · esc to cancel',
    ];
    expect(countdownShown(small)).toBe(116_000);
    // Just resized: the terminal has wrapped it, within a word.
    const resized = [' ⚠ Claude Code will automatically b', 'lock this request in 1:5', '6, to'];
    expect(countdownShown([...resized, ...small.slice(3)])).toBe(116_000);
    expect(countdownShown(small.slice(4))).toBe('cut');
  });

  it('is not there on a prompt without one, or when only the conversation says it', () => {
    expect(countdownShown(prompt())).toBeNull();
    expect(promptOpen(prompt())).toBe(true);
    expect(countdownShown([says('1:57'), ...prompt()])).toBeNull();
    const talk = [says('1:57'), '', RULE, '❯ ', RULE, FOOT];
    expect(countdownShown(talk)).toBeNull();
    expect(promptOpen(talk)).toBe(false);
  });
});

describe('the permission mode below the prompt box (#641)', () => {
  const rule = '─'.repeat(60);
  const at = (foot: string) => ['● plan mode on, it said', '', rule, '❯ ', rule, foot, ''];

  it('is read as Claude Code shows it, and only from there', () => {
    expect(modeShown(at('  ⏸ manual mode on · ? for shortcuts'))).toBe('manual');
    expect(modeShown(at('  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'))).toBe('auto');
    expect(modeShown(at('  ⏸ plan mode on (shift+tab to cycle)'))).toBe('plan');
    expect(modeShown(at('  ⏵⏵ accept edits on (shift+tab to cycle)'))).toBe('acceptEdits');
    expect(modeShown(at('  ⏵⏵ bypass permissions on (shift+tab to cycle)'))).toBeUndefined();
    expect(modeShown(at('  ? for shortcuts'))).toBeUndefined();
    expect(modeShown(['  ⏸ plan mode on'])).toBeUndefined();
  });
});
