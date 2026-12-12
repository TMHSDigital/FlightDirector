import { PERMISSION_MODES, type SavedLaunch } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  argsFor,
  branchFor,
  flagValue,
  fromIssue,
  launchTip,
  losesTypedText,
  MODES,
  notStartedNote,
  type Row,
  rowsFromLaunch,
  samePath,
  templatesFrom,
  toggleOwnPrompt,
  typedText,
  uniqueName,
} from './launchForm';

describe('typedText', () => {
  it('keeps the boxes with text, trimmed', () => {
    expect(typedText(['  Fix the tests \n', '', '   ', null, undefined, 'docs'])).toEqual([
      'Fix the tests',
      'docs',
    ]);
  });
});

describe('losesTypedText', () => {
  it('is false for an empty form', () => {
    expect(losesTypedText([], [])).toBe(false);
  });

  it('is true once a prompt or goal is typed', () => {
    expect(losesTypedText(['Add refunds'], [])).toBe(true);
  });

  it('is false for text that was loaded, saved, or filled in by a template', () => {
    expect(losesTypedText(['Run the tests'], ['Run the tests', 'Audit the repo'])).toBe(false);
  });

  it('is true when loaded text was changed, or more was typed beside it', () => {
    expect(losesTypedText(['Run the tests and fix them'], ['Run the tests'])).toBe(true);
    expect(losesTypedText(['Run the tests', 'api only'], ['Run the tests'])).toBe(true);
  });

  it('is false when loaded text was only cleared', () => {
    expect(losesTypedText([], ['Run the tests'])).toBe(false);
  });
});

describe('samePath', () => {
  it('ignores case, slash direction, and a trailing slash', () => {
    expect(samePath('D:\\Work\\My Repo', 'd:/work/my repo/')).toBe(true);
    expect(samePath('D:\\work\\api', 'D:\\work\\api2')).toBe(false);
  });

  it('folds "." and ".." parts, as the daemon does (#360)', () => {
    expect(samePath('C:\\repo\\.', 'C:\\repo')).toBe(true);
    expect(samePath('C:\\a\\..\\repo', 'c:/repo')).toBe(true);
    expect(samePath('C:\\..', 'C:\\')).toBe(true);
    expect(samePath('\\\\server\\share\\x', '//server/share/x/')).toBe(true);
    expect(samePath('C:\\a\\..\\repo', 'C:\\a\\repo')).toBe(false);
  });
});

const row = (over: Partial<Row>): Row => ({
  key: 1,
  include: true,
  name: 'api',
  repoPath: 'D:\\work\\api',
  color: '#4e94ce',
  worktree: false,
  branch: '',
  base: '',
  prompt: null,
  ...over,
});
const shared = { prompt: '', mode: '', model: '' };
let key = 0;
const nextKey = () => ++key;

describe('launch form helpers', () => {
  it('makes branch names safe and unique names unique', () => {
    expect(branchFor('Billing API (v2)')).toBe('flight/billing-api-v2');
    expect(branchFor('...')).toBe('flight/work');
    expect(uniqueName('api', ['API', 'api 2'])).toBe('api 3');
    expect(uniqueName('web', ['api'])).toBe('web');
  });

  it('sets a row to work on a GitHub issue: its own prompt and an issue branch (#332)', () => {
    expect(fromIssue({ number: 332, title: 'Start a flight from a GitHub issue' })).toEqual({
      prompt:
        'Work on GitHub issue #332: Start a flight from a GitHub issue\nRead it first with gh issue view 332 --comments.',
      branch: 'issue-332',
      draft: undefined,
    });
  });

  it('turns the shared options into allowlisted flags and back', () => {
    const args = argsFor('plan', ' opus ');
    expect(args).toEqual(['--permission-mode', 'plan', '--model', 'opus']);
    expect(argsFor('', '  ')).toEqual([]);
    // Claude in Chrome goes last, since it takes no value, and a saved launch gives it back.
    const chrome = argsFor('plan', '', ['C:\\x'], true);
    expect(chrome).toEqual(['--permission-mode', 'plan', '--add-dir', 'C:\\x', '--chrome']);
    const saved: SavedLaunch = {
      name: 'web',
      flights: [{ name: 'a', repoPath: 'C:\\a', claudeArgs: chrome }],
    };
    expect(rowsFromLaunch(saved, () => 1).shared.chrome).toBe(true);
    expect(flagValue(args, '--model')).toBe('opus');
    expect(flagValue(undefined, '--model')).toBe('');
  });
});

describe('templatesFrom', () => {
  it('uses the shared prompt unless a row has its own', () => {
    const t = templatesFrom(
      [row({ name: 'api' }), row({ key: 2, name: 'web', prompt: 'Fix the lint' })],
      { prompt: 'Run the tests', mode: 'plan', model: '' },
    );
    expect(t).toEqual([
      expect.objectContaining({
        name: 'api',
        prompt: 'Run the tests',
        claudeArgs: ['--permission-mode', 'plan'],
      }),
      expect.objectContaining({ name: 'web', prompt: 'Fix the lint' }),
    ]);
  });

  it('leaves the prompt out when it is blank, even with a blank own prompt', () => {
    const t = templatesFrom([row({ prompt: '   ' })], { ...shared, prompt: 'shared' });
    expect(t).toEqual([expect.not.objectContaining({ prompt: expect.anything() })]);
  });

  it('adds a worktree only when asked, trimming branch and base', () => {
    const t = templatesFrom([row({ worktree: true, branch: ' flight/api ', base: ' ' })], shared);
    expect(t).toEqual([expect.objectContaining({ worktree: { branch: 'flight/api' } })]);
  });

  it('says what to fix: duplicate names, bad branches, relative paths', () => {
    expect(templatesFrom([row({}), row({ key: 2, name: 'API' })], shared)).toBe(
      'Each flight needs its own name.',
    );
    expect(templatesFrom([row({ worktree: true, branch: '--force' })], shared)).toMatch(/^api: /);
    expect(templatesFrom([row({ repoPath: 'relative' })], shared)).toMatch(/absolute path/);
  });
});

describe('rowsFromLaunch', () => {
  const launch = (prompts: (string | undefined)[]): SavedLaunch => ({
    name: 'Morning',
    flights: prompts.map((prompt, i) => ({
      name: `f${i}`,
      repoPath: `D:\\work\\f${i}`,
      ...(prompt === undefined ? {} : { prompt }),
      claudeArgs: ['--permission-mode', 'auto', '--model', 'sonnet'],
      ...(i === 0 ? { worktree: { branch: 'flight/f0', base: 'main' } } : {}),
    })),
  });

  it('makes a prompt every flight shares the shared prompt', () => {
    const { rows, shared } = rowsFromLaunch(launch(['Go', 'Go']), nextKey);
    expect(shared).toEqual({ prompt: 'Go', mode: 'auto', model: 'sonnet', addDirs: [] });
    expect(rows.map((r) => r.prompt)).toEqual([null, null]);
    expect(rows[0]).toMatchObject({ worktree: true, branch: 'flight/f0', base: 'main' });
    expect(rows[1]).toMatchObject({ worktree: false, color: expect.stringMatching(/^#/) });
  });

  it('keeps different prompts per flight, so saving again loses none', () => {
    const saved = launch(['Run the tests', undefined, 'Fix the lint']);
    const { rows, shared } = rowsFromLaunch(saved, nextKey);
    expect(shared.prompt).toBe('');
    expect(rows.map((r) => r.prompt)).toEqual(['Run the tests', '', 'Fix the lint']);
    const again = templatesFrom(rows, shared);
    expect(Array.isArray(again) && again.map((t) => t.prompt)).toEqual([
      'Run the tests',
      undefined,
      'Fix the lint',
    ]);
  });
});

describe('toggleOwnPrompt', () => {
  it('keeps the text when switched off, and brings it back when switched on', () => {
    const on = row({ prompt: 'Fix the lint' });
    const off = { ...on, ...toggleOwnPrompt(on) };
    expect(off.prompt).toBeNull();
    expect(templatesFrom([off], { ...shared, prompt: 'Shared' })).toEqual([
      expect.objectContaining({ prompt: 'Shared' }),
    ]);
    expect({ ...off, ...toggleOwnPrompt(off) }.prompt).toBe('Fix the lint');
    expect(toggleOwnPrompt(row({}))).toEqual({ prompt: '', draft: undefined });
  });
});

describe('extra folders (--add-dir)', () => {
  it('survive loading a saved launch and saving it again', () => {
    const args = ['--model', 'opus', '--add-dir', 'D:\\libs\\shared', '--add-dir', 'E:\\docs'];
    const saved: SavedLaunch = {
      name: 'Morning',
      flights: [{ name: 'api', repoPath: 'D:\\work\\api', claudeArgs: args }],
    };
    const { rows, shared } = rowsFromLaunch(saved, nextKey);
    expect(shared.addDirs).toEqual(['D:\\libs\\shared', 'E:\\docs']);
    const again = templatesFrom(rows, shared);
    if (typeof again === 'string') throw new Error(again);
    expect(again[0]?.claudeArgs).toEqual(args);
    expect(argsFor('', '', ['C:\\x'])).toEqual(['--add-dir', 'C:\\x']);
  });
});

describe('launchTip', () => {
  it('says what to do next for the mode and the rows so far', () => {
    expect(launchTip(false, 0)).toMatch(/^Add one or more folders/);
    expect(launchTip(false, 2)).toMatch(/Ctrl\+Enter launches\.$/);
    expect(launchTip(true, 0)).toMatch(/^Choose a repo and say what you want done/);
  });
});

describe('notStartedNote', () => {
  it('counts what started and names each flight that did not, with its error', () => {
    expect(
      notStartedNote(2, [
        { name: 'api', error: 'cwd is not a directory' },
        { name: 'web', error: 'branch in use' },
      ]),
    ).toBe('2 started. Not started: api (cwd is not a directory); web (branch in use)');
  });
});

describe('MODES', () => {
  it('offers your usual setting and then each permission mode, each with its own label', () => {
    expect(MODES.map((m) => m.value)).toEqual(['', ...PERMISSION_MODES]);
    expect(MODES.map((m) => m.label)).toEqual([
      'Your usual setting',
      'Manual: ask first',
      'Accept edits',
      'Auto',
      'Plan',
    ]);
  });
});
