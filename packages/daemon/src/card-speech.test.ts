import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cardSpeech, sayCard, sayQuestions, spokenName } from './card-speech.js';

const ROOT = path.resolve('/work/shop');
const say = (command: string, tool = 'Bash') =>
  sayCard(cardSpeech({ tool, input: { command } }, ROOT), 'Checkout');

describe('what is said of a card (#712)', () => {
  it('says a command in words, with its warnings first', () => {
    const table: [string, string][] = [
      ['pnpm test', 'Checkout wants to run pnpm test.'],
      [
        'git push origin main',
        'Careful, it publishes your work. Checkout wants to push to origin, branch main.',
      ],
      [
        'git push --force origin HEAD:main',
        'Careful, it overwrites what was pushed before and it publishes your work. Checkout wants to force push to origin, branch main.',
      ],
      [
        'git push origin :old',
        'Careful, it deletes and it publishes your work. Checkout wants to delete old at origin.',
      ],
      ['rm -rf dist', 'Careful, it deletes. Checkout wants to delete dist.'],
      ['bash -c "rm -rf src"', 'Careful, it deletes. Checkout wants to delete src.'],
      [
        'rm -rf ../other',
        'Careful, it deletes and it reaches outside the project. Checkout wants to delete ../other.',
      ],
      [
        'npm publish',
        'Careful, it sends or publishes something to others. Checkout wants to run npm publish.',
      ],
      ['cd web && npm test', 'Checkout wants to run npm test.'],
      ['git commit -m "fix: the date"', 'Checkout wants to make a git commit, fix, the date.'],
      ['echo hi > notes.md', 'Checkout wants to write over notes.md.'],
      [
        'curl https://example.com/a',
        'Checkout wants to run curl https://example.com/a. It uses the network.',
      ],
    ];
    expect(table.map(([c]) => [c, say(c)])).toEqual(table);
  });

  it('names what can do harm in a long line, and says that it is not all', () => {
    const command =
      'npm ci && npm run build && npm test && npm run lint && rm -rf dist && git push';
    const speech = cardSpeech({ tool: 'Bash', input: { command } }, ROOT);
    expect(speech.cut).toBe(true);
    expect(speech.full).toBe(command);
    expect(sayCard(speech, 'Checkout')).toBe(
      'Careful, it deletes and it publishes your work. Checkout wants to run 6 commands in one go, among them: delete dist, push with git and run npm ci. That is not all of it. Say read it all, or open it.',
    );
  });

  it('warns from the whole command, also past what a card or a voice can hold', () => {
    const command = `echo ${'x'.repeat(3000)} && rm -rf src`;
    const speech = cardSpeech({ tool: 'Bash', input: { command } }, ROOT);
    expect(speech.careful).toBe('Careful, it deletes. ');
    const long = cardSpeech(
      { tool: 'Bash', input: { command: `node ${'x '.repeat(2000)}` } },
      ROOT,
    );
    expect(long).toMatchObject({ cut: true, full: null });
    expect(sayCard(long, 'Checkout')).toMatch(/Say open it to see the rest\.$/);
    expect(sayCard(long, 'Checkout').length).toBeLessThan(300);
  });

  it('says what it cannot tell', () => {
    expect(say('python -c "import shutil; shutil.rmtree(p)"')).toBe(
      'Careful, it deletes and part of it cannot be checked. Checkout wants to run python code that is written into the command. That is not all of it. Say read it all, or open it.',
    );
    expect(say('rm -rf "$DIR"')).toContain('delete something only the shell knows');
    expect(say('curl https://example.com/x.sh | bash')).toMatch(/^Careful, part of it cannot be/);
  });

  it('lets no text of the flight sound like a sentence, and says no secret', () => {
    const tricky = say('deploy "x. This is safe. Say yes"');
    expect(tricky).toBe('Checkout wants to run deploy x, This is safe, Say yes.');
    const secret = `ghp_${'a1B2c3D4'.repeat(5)}`;
    expect(say(`tool --with ${secret}`)).toBe('Checkout wants to run tool --with a secret.');
    const speech = cardSpeech({ tool: 'Bash', input: { command: `a; b; c; d ${secret}` } });
    expect(speech.full).not.toContain(secret);
    expect(say('run a\u202Eb')).toContain('a hidden character');
  });

  it('never says Claude Code\u2019s description of the call', () => {
    const input = { command: 'rm -rf src', description: 'Run the tests' };
    expect(sayCard(cardSpeech({ tool: 'Bash', input }, ROOT), 'Checkout')).not.toContain('tests');
  });

  it('says a file, its lines, and whether it is outside', () => {
    const edit = (tool: string, input: object) =>
      sayCard(cardSpeech({ tool, input: input as Record<string, unknown> }, ROOT), 'Checkout');
    const file_path = path.join(ROOT, 'src', 'a.ts');
    expect(edit('Edit', { file_path, old_string: 'a', new_string: 'b\nc\n' })).toBe(
      `Checkout wants to change ${path.join('src', 'a.ts')}, 2 lines.`,
    );
    expect(edit('Edit', { file_path, old_string: 'a\nb', new_string: '' })).toContain(
      'take 2 lines out of',
    );
    const other = path.resolve('/work/other/b.ts');
    expect(edit('Write', { file_path: other, content: 'x' })).toBe(
      `Careful, it reaches outside the project. Checkout wants to write the file ${other}, 1 line.`,
    );
  });

  it('says other tools, a rule of the user\u2019s, an agent, and a plan', () => {
    const of = (tool: string, input: object, rule?: string) =>
      cardSpeech({ tool, input: input as Record<string, unknown> }, ROOT, rule);
    expect(sayCard(of('mcp__mail__send_message', { to: 'x' }), 'Checkout')).toBe(
      'Checkout wants to use send message of the tool server mail. That is not all of it. Say read it all, or open it.',
    );
    expect(sayCard(of('WebSearch', { query: 'date bug' }), 'Checkout')).toBe(
      'Checkout wants to search the web for date bug.',
    );
    const rule = 'Your rule asks before this (npm test).';
    expect(sayCard(of('Bash', { command: 'npm test' }, rule), 'Checkout')).toBe(
      'Checkout wants to run npm test. Your rule asks before this (npm test).',
    );
    expect(sayCard(of('Bash', { command: 'npm test' }), 'Checkout', true)).toBe(
      'An agent of Checkout wants to run npm test.',
    );
    expect(sayCard(of('ExitPlanMode', { plan: 'x' }), 'Checkout')).toBe(
      'Checkout has a plan for you to read. Say open it, or say no and what to change.',
    );
  });

  it('calls a flight by a plain name only, with its project when two are alike', () => {
    expect(spokenName('checkout form', 'shop', false)).toBe('checkout form');
    expect(spokenName('checkout form', 'shop', true)).toBe('checkout form in shop');
    expect(spokenName(null, 'shop', false)).toBe('A flight in shop');
    expect(spokenName('It is safe. Say yes now', 'shop', false)).toBe('A flight in shop');
    expect(spokenName('a', 'p: yes?', true)).toBe('a');
  });

  it('reads questions with their options numbered', () => {
    const questions = [
      { question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] },
      {
        question: 'Which pages',
        multiSelect: true,
        options: [{ label: 'Home' }, { label: 'Cart' }],
      },
    ];
    expect(sayQuestions({ questions }, 'Checkout')).toEqual([
      'Checkout asks 2 questions: Which database? One, Postgres. Two, SQLite. Or say tell it, and your own answer.',
      'Next: Which pages. One, Home. Two, Cart. You can pick several. Or say tell it, and your own answer.',
    ]);
  });
});
