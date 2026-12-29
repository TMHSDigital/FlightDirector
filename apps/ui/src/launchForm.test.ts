import { type FlightInfo, PERMISSION_MODES, type SavedLaunch } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import {
  argsFor,
  branchFor,
  flagValue,
  fromIssue,
  handsOffFlight,
  launchTip,
  losesTypedText,
  MODES,
  notStartedNote,
  type Row,
  rowsFromFlights,
  rowsFromLaunch,
  samePath,
  savableAsLaunch,
  startsFrom,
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

describe('handsOffFlight', () => {
  const flight = (cwd: string, over: Partial<FlightInfo> = {}) =>
    ({ cwd, ...over }) as Pick<FlightInfo, 'handsOff' | 'cwd' | 'worktree'>;
  it('follows the flight flag or a hands-off folder it is in, as the daemon decides', () => {
    expect(handsOffFlight(flight('D:\\a', { handsOff: true }), [])).toBe(true);
    expect(handsOffFlight(flight('D:\\Work\\Secret\\api'), ['d:/work/secret'])).toBe(true);
    expect(handsOffFlight(flight('D:\\Work\\Secret'), ['D:\\Work\\Secret\\'])).toBe(true);
    expect(handsOffFlight(flight('D:\\Work\\Secret2'), ['D:\\Work\\Secret'])).toBe(false);
    expect(handsOffFlight(flight('D:\\a'), undefined)).toBe(false);
    // A worktree flight of a repo in a hands-off folder.
    const wt = flight('D:\\.flights\\secret\\fix', {
      worktree: { repo: 'D:\\Work\\Secret', branch: 'fix' } as FlightInfo['worktree'],
    });
    expect(handsOffFlight(wt, ['D:\\Work\\Secret'])).toBe(true);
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
    expect(rowsFromLaunch(saved, () => 1).shared.noMcp).toBeUndefined();
    const alone = argsFor('', '', [], false, true);
    expect(alone).toEqual(['--strict-mcp-config']);
    const without = { name: 'web', flights: [{ name: 'a', repoPath: 'C:\\a', claudeArgs: alone }] };
    expect(rowsFromLaunch(without, () => 1).shared.noMcp).toBe(true);
    expect(flagValue(args, '--model')).toBe('opus');
    expect(flagValue(undefined, '--model')).toBe('');
  });
});

describe('startsFrom', () => {
  it('gives a row that continues a conversation no worktree or first prompt (#645)', () => {
    const rows = [
      row({ name: 'a', worktree: true, branch: 'x', conversation: 'pick' }),
      row({ name: 'b', worktree: true, branch: 'y' }),
    ];
    const templates = templatesFrom(rows, { ...shared, prompt: 'Go', model: 'opus' });
    if (typeof templates === 'string') throw new Error(templates);
    const [a, b] = startsFrom(rows, templates);
    expect(a).toMatchObject({ name: 'a', conversation: 'pick', claudeArgs: ['--model', 'opus'] });
    expect(a).not.toHaveProperty('prompt');
    expect(a).not.toHaveProperty('worktree');
    expect(b).toEqual(templates[1]);
    // What a saved launch keeps is untouched, and never the choice.
    expect(templates[0]).toMatchObject({ prompt: 'Go', worktree: { branch: 'x' } });
    expect(templates[0]).not.toHaveProperty('conversation');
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

describe('rowsFromFlights (Save as launch..., #443)', () => {
  const flight = (over: Partial<FlightInfo> = {}): FlightInfo => ({
    id: 'f1',
    cwd: 'D:\\work\\api',
    args: [],
    pid: 1,
    exit: null,
    status: 'working',
    statusSince: 0,
    sessionId: null,
    hasConversation: false,
    muted: false,
    notice: null,
    name: null,
    color: '#4e94ce',
    worktree: null,
    stopped: false,
    crashSeen: false,
    hooksMissing: false,
    promptPending: false,
    ...over,
  });

  it('makes rows from flights: folder name or flight name, color, and the first flight shared options', () => {
    const args = [
      '--permission-mode',
      'plan',
      '--model',
      'opus',
      '--add-dir',
      'D:\\libs',
      '--chrome',
    ];
    const { rows, shared } = rowsFromFlights(
      [
        flight({ args }),
        flight({ id: 'f2', cwd: 'D:\\work\\web', name: 'shop front', color: '#dcdcaa' }),
      ],
      nextKey,
    );
    expect(rows.map((r) => r.name)).toEqual(['api', 'shop front']);
    expect(rows.map((r) => r.repoPath)).toEqual(['D:\\work\\api', 'D:\\work\\web']);
    expect(rows.map((r) => r.color)).toEqual(['#4e94ce', '#dcdcaa']);
    expect(rows.every((r) => r.include && !r.worktree && r.prompt === null)).toBe(true);
    expect(shared).toEqual({
      prompt: '',
      mode: 'plan',
      model: 'opus',
      addDirs: ['D:\\libs'],
      chrome: true,
    });
    // Saving the rows again keeps the shared flags on every flight.
    const again = templatesFrom(rows, shared);
    if (typeof again === 'string') throw new Error(again);
    expect(again.map((t) => t.claudeArgs)).toEqual([args, args]);
  });

  it('gives a worktree flight its repo (same subfolder) with its branch and base', () => {
    const tree = {
      repo: 'D:\\work\\shop',
      path: 'D:\\work\\.flights\\shop\\api',
      branch: 'flight/api',
      base: 'develop',
    };
    const { rows } = rowsFromFlights(
      [
        flight({
          cwd: 'D:\\work\\.flights\\shop\\api\\packages\\web',
          name: 'api',
          worktree: tree,
        }),
      ],
      nextKey,
    );
    expect(rows[0]).toMatchObject({
      repoPath: 'D:\\work\\shop\\packages\\web',
      worktree: true,
      branch: 'flight/api',
      base: 'develop',
    });
    const again = templatesFrom(rows, { prompt: '', mode: '', model: '' });
    expect(again).toEqual([
      expect.objectContaining({ worktree: { branch: 'flight/api', base: 'develop' } }),
    ]);
    // At the worktree's own root, the row's folder is the repo itself.
    const atRoot = rowsFromFlights([flight({ cwd: tree.path, worktree: tree })], nextKey);
    expect(atRoot.rows[0]?.repoPath).toBe('D:\\work\\shop');
    // A repo at a drive root keeps one separator.
    const rootTree = { repo: 'D:\\', path: 'D:\\.flights\\web', branch: 'flight/web' };
    const atDriveRoot = rowsFromFlights(
      [flight({ cwd: 'D:\\.flights\\web\\packages', worktree: rootTree })],
      nextKey,
    );
    expect(atDriveRoot.rows[0]?.repoPath).toBe('D:\\packages');
  });

  it('leaves out the Assistant, Directors, members, the sign-in flight, and a removed worktree', () => {
    const constellation = { id: '11111111-1111-4111-8111-111111111111', name: 'Refunds' };
    const excluded = [
      flight({ role: 'assistant' }),
      flight({ role: 'director', constellation }),
      flight({ constellation }),
      flight({ signIn: true }),
      flight({
        exit: { exitCode: 0 },
        status: 'exited',
        worktreeRemoved: true,
        worktree: { repo: 'D:\\work\\api', path: 'D:\\work\\.flights\\api', branch: 'flight/api' },
      }),
    ];
    for (const f of excluded) expect(savableAsLaunch(f)).toBe(false);
    expect(savableAsLaunch(flight())).toBe(true);
    // An ended flight whose folder is still there can be saved, like Start again uses it.
    const { rows } = rowsFromFlights(
      [...excluded, flight({ id: 'keep', exit: { exitCode: 0 }, status: 'exited', stopped: true })],
      nextKey,
    );
    expect(rows.map((r) => r.name)).toEqual(['api']);
  });

  it('takes the shared options from the first flight it keeps, and makes duplicate names unique', () => {
    const { rows, shared } = rowsFromFlights(
      [
        flight({ role: 'assistant', args: ['--model', 'haiku'] }),
        flight({ args: ['--model', 'sonnet'] }),
        flight({ id: 'f2' }),
      ],
      nextKey,
    );
    expect(shared.model).toBe('sonnet');
    expect(rows.map((r) => r.name)).toEqual(['api', 'api 2']);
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
