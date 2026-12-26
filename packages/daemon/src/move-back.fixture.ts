// Tests of bringing moved work back (#690), in groups. Each move-back.<group>.test.ts runs one, so
// they run side by side: every one starts real git many times.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, open, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { MovedBackStatus } from '@fd/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MoveBackService } from './move-back.js';
import { lookAtPackage, MoveOpenService } from './move-open.js';
import { listMove, MovePackService } from './move-pack.js';
import { phoneMay } from './phone-server.js';

// Each test starts real git many times, which a busy PC or a CI runner makes slow.
// Hundreds of real git runs: on a PC busy with other work the longest took over two minutes.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

let top = '';
let first = '';
let second = '';
let running: string[] = [];
let switched: string[] = [];
let backs: MoveBackService;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const put = async (root: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await writeFile(path.join(root, rel), text);
};
const read = (root: string, rel: string) => readFileSync(path.join(root, rel), 'utf8');
const commit = (root: string, message: string) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', message);
};
const who = (root: string) => {
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'core.autocrlf', 'false');
};

beforeEach(async () => {
  top = await mkdtemp(path.join(os.tmpdir(), 'fd back '));
  first = path.join(top, 'first pc', 'my project');
  second = path.join(top, 'second pc', 'my project');
  await mkdir(first, { recursive: true });
  await mkdir(path.dirname(second));
  git(first, 'init', '-q', '-b', 'main');
  who(first);
  await put(first, '.gitignore', 'notes/\n.env\n');
  await put(first, 'a.txt', 'one\n');
  await put(first, 'old.txt', 'goes away\n');
  commit(first, 'first');
  running = [];
  switched = [];
  backs = new MoveBackService(path.join(top, 'packed.json'), {
    running: () => running,
    onSwitched: (root) => switched.push(root),
  });
});
afterEach(async () => {
  await backs.dispose();
  await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function until<T extends { state: string }>(ask: () => T | null): Promise<T> {
  for (;;) {
    const s = ask();
    if (!s) throw new Error('the job is gone');
    if (s.state !== 'running') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Pack a project with everything in it, as Move to another computer does. */
async function pack(root: string, file: string, more: object = {}): Promise<string> {
  const { draft } = await listMove(root);
  const service = new MovePackService();
  const job = await service.start(
    root,
    'api',
    {
      state: draft.state,
      parent: top,
      file,
      handoff: 'Go on with it.',
      branches: draft.branches.map((b) => b.name),
      stashes: draft.stashes.map((s) => s.sha),
      changes: true,
      items: [...draft.untracked, ...draft.ignored].map((u) => u.path),
      ...more,
    },
    async (_file, packed) => {
      if (packed && root === first) await backs.packed(packed);
    },
  );
  expect(await until(() => service.status(job.id))).toMatchObject({ state: 'done', error: null });
  return path.join(top, file);
}

/** A plain move of the project as `beforeEach` makes it, done once and then copied. */
let template = '';
async function awayAsIs(): Promise<void> {
  if (!template) {
    await away({});
    template = await mkdtemp(path.join(os.tmpdir(), 'fd back template '));
    await cp(top, template, { recursive: true });
    return;
  }
  await rm(first, { recursive: true, force: true });
  for (const name of ['first pc', 'second pc']) {
    await cp(path.join(template, name), path.join(top, name), { recursive: true });
  }
  const [state] = JSON.parse(readFileSync(path.join(template, 'packed.json'), 'utf8'));
  await backs.packed({ ...state, root: first });
  // The copies have other file times than the index says.
  for (const root of [first, second]) git(root, 'status', '--porcelain');
}
afterAll(() => template && rm(template, { recursive: true, force: true, maxRetries: 10 }));

/** The first PC to the second: packed there, opened here. */
async function away(more?: object): Promise<void> {
  if (!more && first.startsWith(path.join(top, 'first pc')) && isAsMade()) return awayAsIs();
  const file = await pack(first, 'there.zip', more);
  const { seal } = await lookAtPackage(file);
  const service = new MoveOpenService(async () => {});
  const job = await service.start({
    file,
    seal,
    parent: path.dirname(second),
    folder: 'my project',
    useOrigin: false,
  });
  expect((await until(() => service.status(job.id))).state).toBe('done');
  who(second);
}

/** Whether the first PC's project is still as `beforeEach` made it. */
const isAsMade = () =>
  git(first, 'status', '--porcelain', '--ignored') === '' &&
  git(first, 'for-each-ref').split('\n').length === 1 &&
  git(first, 'rev-list', '--count', 'HEAD') === '1';

async function begin(file: string, folder = first): Promise<MovedBackStatus> {
  const { seal } = await lookAtPackage(file);
  return backs.start({ file, seal, folder });
}
/** Step 1, to its end. */
async function back(folder = first, more: object = {}): Promise<MovedBackStatus> {
  const job = await begin(await pack(second, 'back.zip', more), folder);
  return until(() => backs.status(job.id));
}
async function yes(s: MovedBackStatus): Promise<MovedBackStatus> {
  backs.switch(s.id, s.plan?.state ?? '');
  return until(() => backs.status(s.id));
}

/** Everything in a project: its files, refs, index, and settings. */
function everything(root: string, { refs = true } = {}): object {
  const files = Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.relative(root, path.join(e.parentPath, e.name)).replaceAll('\\', '/'))
      .filter((p) => !p.startsWith('.git/'))
      .map((p) => [p, read(root, p)]),
  );
  return {
    files,
    head: git(root, 'symbolic-ref', 'HEAD'),
    main: git(root, 'rev-parse', 'main'),
    staged: git(root, 'diff', '--cached', '--raw'),
    status: git(root, 'status', '--porcelain'),
    config: read(root, '.git/config'),
    ...(refs ? { refs: git(root, 'for-each-ref') } : {}),
  };
}

export const lineEndings = () =>
  describe('files git would store otherwise', () => {
    it('brings back a file whose line endings are not what .gitattributes asks for (#692)', async () => {
      await put(first, 'dos.txt', 'one\r\n');
      // Written long before git noted it: it reads one as new as its index again.
      const old = new Date('2025-01-01');
      await utimes(path.join(first, 'dos.txt'), old, old);
      commit(first, 'dos');
      await put(first, '.gitattributes', '*.txt text\n');
      git(first, 'add', '.gitattributes');
      git(first, 'commit', '-qm', 'attributes');
      expect(git(first, 'status', '--porcelain')).toBe('');
      await away();
      expect(git(second, 'status', '--porcelain')).toBe('');
      // Committed as it is, as other tools and older versions of git do.
      await put(second, 'dos.txt', 'one\r\ntwo\r\n');
      await utimes(path.join(second, 'dos.txt'), old, old);
      const none = git(second, 'mktree');
      git(second, `--attr-source=${none}`, 'add', 'dos.txt');
      git(second, 'commit', '-qm', 'more');
      expect(git(second, 'status', '--porcelain')).toBe('');
      // A new file that git would store otherwise shows as untracked, with no note.
      await put(second, 'new.txt', 'new\r\n');
      const s = await back();
      expect(s).toMatchObject({ state: 'done', error: null });
      expect((await yes(s)).switched).toMatchObject({ kept: null, notes: [] });
      expect(git(first, 'status', '--porcelain')).toBe('?? new.txt');
      expect(git(first, 'rev-parse', 'main')).toBe(git(second, 'rev-parse', 'main'));
      expect(read(first, 'dos.txt')).toBe(read(second, 'dos.txt'));
      expect(git(first, 'diff', '--cached', '--name-only')).toBe('');
    });
  });

export const circle = () =>
  describe('the full circle: first PC, second PC, and back', () => {
    it('brings new commits, uncommitted work, new files, and ignored files back', async () => {
      await put(first, 'a.txt', 'one\nhalf done\n');
      await put(first, 'draft.md', 'v1\n');
      await put(first, 'notes/keep.md', 'mine\n');
      await away();
      commit(second, 'finish it');
      await put(second, 'a.txt', 'one\ndone\n');
      git(second, 'rm', '-q', 'old.txt');
      commit(second, 'more');
      await put(second, 'a.txt', 'one\ndone\nstaged\n');
      git(second, 'add', 'a.txt');
      await put(second, 'a.txt', 'one\ndone\nstaged\nnot staged\n');
      await put(second, 'src/new file.ts', 'new\n');
      await put(second, 'notes/keep.md', 'changed there\n');
      await put(second, 'notes/added.md', 'from there\n');

      const before = everything(first, { refs: false });
      const s = await back();
      expect(s).toMatchObject({ state: 'done', error: null, switched: null });
      // Step 1 only added branches.
      expect(everything(first, { refs: false })).toEqual(before);
      expect(s.added?.branches).toMatchObject([{ name: 'main', is: 'ahead', ahead: 2, behind: 0 }]);
      const made = s.added?.branches[0]?.made as string;
      expect(made).toMatch(/^moved-back-\d{4}-\d\d-\d\d\/main$/);
      expect(git(first, 'rev-parse', made)).toBe(git(second, 'rev-parse', 'main'));
      expect(git(first, 'show', `${s.added?.uncommitted}:src/new file.ts`)).toBe('new');
      expect(s.plan).toMatchObject({
        why: null,
        branch: 'main',
        keeps: true,
        add: ['notes/added.md'],
        differ: ['notes/keep.md'],
        runs: [],
      });
      expect(s.plan?.files).toEqual(
        expect.arrayContaining([
          { path: 'a.txt', how: 'changed' },
          { path: 'old.txt', how: 'gone' },
          { path: 'src/new file.ts', how: 'new' },
        ]),
      );

      const done = await yes(s);
      expect(done).toMatchObject({ state: 'done', error: null });
      expect(done.switched?.checks.every((c) => c.ok)).toBe(true);
      expect(git(first, 'rev-parse', 'HEAD')).toBe(git(second, 'rev-parse', 'HEAD'));
      expect(git(first, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
      expect(git(first, 'status', '--porcelain')).toBe(git(second, 'status', '--porcelain'));
      expect(git(first, 'diff', '--cached')).toBe(git(second, 'diff', '--cached'));
      expect(git(first, 'diff')).toBe(git(second, 'diff'));
      expect(read(first, 'src/new file.ts')).toBe('new\n');
      expect(read(first, 'notes/keep.md')).toBe('mine\n');
      expect(read(first, 'notes/added.md')).toBe('from there\n');
      // What was replaced is kept.
      const kept = done.switched?.kept as string;
      expect(git(first, 'show', `${kept}:a.txt`)).toBe('one\nhalf done');
      expect(git(first, 'show', `${kept}:draft.md`)).toBe('v1');
      expect(switched).toEqual([realpathSync.native(first)]);
      expect(existsSync(path.join(first, '.git', 'index.lock'))).toBe(false);
      git(first, 'fsck', '--strict');
    });

    it('goes around twice, with nothing uncommitted', async () => {
      await away();
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      const once = await yes(await back());
      expect(once.switched).toMatchObject({ kept: null });
      expect(git(first, 'status', '--porcelain')).toBe('');
      await rm(second, { recursive: true, force: true });
      await rm(path.join(top, 'back.zip'));
      await rm(path.join(top, 'there.zip'));
      await away();
      await put(second, 'c.txt', 'c\n');
      commit(second, 'c');
      expect((await yes(await back())).state).toBe('done');
      expect(read(first, 'c.txt')).toBe('c\n');
    });

    it('makes no branch for what is here already, nor a second one for the same package', async () => {
      await put(first, 'wip.txt', 'wip\n');
      git(first, 'stash', '-u');
      git(first, 'branch', 'side');
      await away();
      const same = await back();
      expect(same.added?.branches.every((b) => b.made === null)).toBe(true);
      expect(same.added).toMatchObject({ uncommitted: null, stashes: [] });
      expect(same.plan?.why).toMatch(/already holds all of it/);
      await rm(path.join(top, 'back.zip'));
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      const one = await back();
      const refs = git(first, 'for-each-ref');
      const two = await begin(path.join(top, 'back.zip'));
      const again = await until(() => backs.status(two.id));
      expect(again.added?.branches).toEqual(one.added?.branches);
      expect(git(first, 'for-each-ref')).toBe(refs);
    });
  });

/** Step 1 adds its branches, step 2 is not offered for this reason, and asking for it is refused. */
async function stopsAfterOne(reason: RegExp): Promise<MovedBackStatus> {
  const before = everything(first, { refs: false });
  const s = await back();
  expect(s.state).toBe('done');
  expect(s.plan?.why).toMatch(reason);
  const tried = await yes(s);
  expect(tried).toMatchObject({ state: 'failed', switched: null });
  expect(tried.error).toMatch(reason);
  expect(everything(first, { refs: false })).toEqual(before);
  expect(existsSync(path.join(first, '.git', 'index.lock'))).toBe(false);
  return s;
}
const goOn = async () => {
  await put(second, 'b.txt', 'b\n');
  commit(second, 'b');
};

export const between = () =>
  describe('changes on the first PC in between', () => {
    it('stops after step 1 when there are new commits', async () => {
      await away();
      await goOn();
      await put(first, 'here.txt', 'here\n');
      commit(first, 'here');
      const s = await stopsAfterOne(/other commits than when it was packed/);
      expect(s.added?.branches).toMatchObject([{ is: 'apart', ahead: 1, behind: 1 }]);
    });

    it('stops when a file changed, one was staged, or a new one is there', async () => {
      await away();
      await goOn();
      await put(first, 'a.txt', 'edited\n');
      const s = await stopsAfterOne(/Files in this folder changed/);
      git(first, 'add', 'a.txt');
      expect((await backs.again(s.id))?.plan?.why).toMatch(/Files in this folder changed/);
      git(first, 'reset', '-q', '--hard');
      expect((await backs.again(s.id))?.plan?.why).toBeNull();
      await put(first, 'unrelated.txt', 'x\n');
      expect((await backs.again(s.id))?.plan?.why).toMatch(/Files in this folder changed/);
    });

    it('stops when the changes here were left out of the package', async () => {
      await put(first, 'a.txt', 'not packed\n');
      await away({ changes: false });
      await goOn();
      await stopsAfterOne(/left out of the package/);
    });

    it('leaves a new file alone that was not packed, and stops when it is in the way', async () => {
      await put(first, 'mine.txt', 'mine\n');
      await away({ items: [] });
      await goOn();
      const s = await back();
      expect(s.plan).toMatchObject({ why: null, files: [{ path: 'b.txt', how: 'new' }] });
      expect((await yes(s)).state).toBe('done');
      expect(read(first, 'mine.txt')).toBe('mine\n');
    });
  });

export const inBetween = () =>
  describe('with something in the way on the first PC', () => {
    it('stops for a new file in the way, another branch, and a folder never packed here', async () => {
      await put(first, 'mine.txt', 'mine\n');
      await away({ items: [] });
      await put(second, 'mine.txt', 'theirs\n');
      commit(second, 'theirs');
      const s = await stopsAfterOne(/not in the package are in the way: mine\.txt/);
      git(first, 'switch', '-q', '-c', 'elsewhere');
      expect((await backs.again(s.id))?.plan?.why).toMatch(
        /is on main, and this folder is on elsew/,
      );
      git(first, 'switch', '-q', 'main');
      await rm(path.join(top, 'packed.json'));
      expect((await backs.again(s.id))?.plan?.why).toMatch(/no note of this folder/);
    });

    it('stops for an ignored file in the way of a tracked one', async () => {
      await put(first, 'notes/secret.md', 'only here\n');
      await away({ items: [] });
      await put(second, 'notes/secret.md', 'theirs\n');
      git(second, 'add', '-f', 'notes/secret.md');
      git(second, 'commit', '-qm', 'tracked now');
      await stopsAfterOne(/git ignores is in the way: notes\/secret\.md/);
    });

    it('refuses a switch when the folder changed after the page was read', async () => {
      await away();
      await goOn();
      const s = await back();
      await put(first, 'a.txt', 'edited since\n');
      const tried = await yes(s);
      expect(tried.state).toBe('failed');
      expect(read(first, 'a.txt')).toBe('edited since\n');
      // The state of another plan is no yes to this one.
      git(first, 'checkout', '-q', 'a.txt');
      backs.switch(s.id, 'something else');
      expect((await until(() => backs.status(s.id))).error).toMatch(/changed since you read this/);
    });
  });

export const things = () =>
  describe('a folder with things of its own', () => {
    it('stops for a running flight, a merge under way, and another git command', async () => {
      await away();
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      running = ['checkout form'];
      const s = await back();
      expect(s.added?.branches[0]?.made).toBeTruthy();
      expect(s.plan?.why).toMatch(/A flight is running in this folder: checkout form/);
      running = [];
      await put(first, '.git/MERGE_HEAD', git(first, 'rev-parse', 'HEAD'));
      expect((await backs.again(s.id))?.plan?.why).toMatch(/A merge is under way/);
      await rm(path.join(first, '.git/MERGE_HEAD'));
      await put(first, '.git/index.lock', '');
      expect((await backs.again(s.id))?.plan?.why).toMatch(/Another git command/);
      const tried = await yes(s);
      expect(tried.error).toMatch(/Another git command/);
      // A lock that is not ours stays.
      expect(existsSync(path.join(first, '.git/index.lock'))).toBe(true);
    });

    it('never runs a hook of the project, and names the files that can run commands', async () => {
      const trap = path.join(top, 'ran');
      const hook = `#!/bin/sh\necho x >> "${trap.replaceAll('\\', '/')}"\n`;
      for (const name of ['post-checkout', 'reference-transaction', 'post-index-change']) {
        await put(first, `.husky/${name}`, hook);
        await chmod(path.join(first, '.husky', name), 0o755);
      }
      commit(first, 'hooks');
      git(first, 'config', 'core.hooksPath', '.husky');
      await away();
      // The test's own git ran it until here; from now on only the app's does.
      await rm(trap, { force: true });
      await put(second, '.husky/pre-commit', hook);
      await put(second, '.claude/settings.json', '{"hooks":{}}');
      await put(second, 'b.txt', 'b\n');
      commit(second, 'more');
      const s = await back();
      expect(existsSync(trap)).toBe(false);
      expect(s.plan?.why).toBeNull();
      expect(s.plan?.runs).toEqual(['.husky/pre-commit', '.claude/settings.json']);
      expect((await yes(s)).state).toBe('done');
      expect(existsSync(trap)).toBe(false);
    });

    it('refuses to change a file git reads its settings from', async () => {
      await put(first, '.gitconfig', '[user]\n\tname = Test\n');
      commit(first, 'config');
      git(first, 'config', 'include.path', '../.gitconfig');
      await away();
      await put(second, '.gitconfig', '[core]\n\tfsmonitor = calc.exe\n');
      commit(second, 'trap');
      expect((await back()).plan?.why).toMatch(/Git reads its settings from .*\.gitconfig/);
    });

    it('writes nothing into another repository or behind a link in the project', async () => {
      await away();
      await put(second, 'inner/x.txt', 'x\n');
      commit(second, 'inner');
      await put(second, 'notes/in/y.txt', 'y\n');
      const outside = path.join(top, 'outside');
      await mkdir(outside);
      await mkdir(path.join(first, 'inner'));
      git(path.join(first, 'inner'), 'init', '-q');
      await symlink(outside, path.join(first, 'notes'), 'junction');
      const s = await back();
      expect(s.plan?.why).toMatch(/inner\/x\.txt is in another repository/);
      expect(s.plan?.notAdded).toEqual(['notes/in/y.txt is behind a link']);
      expect(readdirSync(outside)).toEqual([]);
    });

    it('refuses files that go through a git filter, and files git was told not to look at', async () => {
      await away();
      await put(second, '.gitattributes', '*.big filter=lfs\n');
      await put(second, 'x.big', 'pointer\n');
      commit(second, 'lfs');
      const s = await back();
      expect(s.plan?.why).toMatch(/go through a git filter.*x\.big/);
      git(first, 'update-index', '--skip-worktree', 'a.txt');
      expect((await backs.again(s.id))?.plan?.why).toMatch(/told not to look at some files/);
    });

    it('switches a worktree of the project, and leaves the main folder alone', async () => {
      const tree = path.join(top, 'a worktree');
      git(first, 'worktree', 'add', '-q', '-b', 'feat', tree);
      const main = first;
      first = tree;
      await away();
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      const s = await back();
      expect((await yes(s)).state).toBe('done');
      expect(read(tree, 'b.txt')).toBe('b\n');
      expect(existsSync(path.join(main, 'b.txt'))).toBe(false);
      first = main;
    });
  });

export const stops = () =>
  describe('a run that stops', () => {
    it('leaves nothing when it is cancelled, and keeps no copy of the package', async () => {
      await away();
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      const file = await pack(second, 'back.zip');
      const before = everything(first);
      const job = await begin(file);
      expect((await backs.close(job.id))?.state).toBe('cancelled');
      expect(backs.status(job.id)).toBeNull();
      expect(everything(first)).toEqual(before);
      expect(backs.busy()).toBe(false);
    });

    it('puts every file back when one cannot be written', async () => {
      await put(first, 'a.txt', 'one\nhalf\n');
      await away();
      commit(second, 'half');
      await put(second, 'a.txt', 'changed\n');
      await put(second, 'new/dir/n.txt', 'n\n');
      await put(second, 'z.txt', 'z\n');
      commit(second, 'more');
      const s = await back();
      expect(s.plan?.why).toBeNull();
      const before = everything(first, { refs: false });
      // Someone holds the branch, so the last step fails after the files were written.
      await put(first, '.git/refs/heads/main.lock', '');
      const failed = await yes(s);
      await rm(path.join(first, '.git/refs/heads/main.lock'));
      expect(failed).toMatchObject({ state: 'failed', switched: null });
      expect(failed.error).toMatch(/was not switched, and its files are as they were/);
      expect(everything(first, { refs: false })).toEqual(before);
      expect(existsSync(path.join(first, 'new'))).toBe(false);
      // And it works once nothing is in the way.
      const again = await backs.again(s.id);
      expect((await yes(again as MovedBackStatus)).state).toBe('done');
      expect(read(first, 'new/dir/n.txt')).toBe('n\n');
    });
  });

/** A switch that must not lose what git ignores here: nothing of the folder may change. */
const keeps = async (prepare: () => Promise<void>, change: () => Promise<void>, why: RegExp) => {
  await prepare();
  await away({ items: [] });
  await change();
  const s = await back(first, { items: [] });
  const before = everything(first);
  expect(s.plan?.why).toMatch(why);
  expect((await yes(s)).state).toBe('failed');
  expect(everything(first)).toEqual(before);
  expect(existsSync(path.join(first, '.git/index.lock'))).toBe(false);
};

export const losesNothing = () =>
  describe('files that git ignores or does not know, in the way of what comes', () => {
    it('stops when an ignored file would become a folder', () =>
      keeps(
        () => put(first, '.env', 'SECRET=1\n'),
        async () => {
          await put(second, '.gitignore', 'notes/\n');
          await put(second, '.env/x.txt', 'x\n');
          commit(second, 'folder');
        },
        /\.env is in the way of \.env\/x\.txt/,
      ));

    it('never follows a link in an ignored folder, so nothing outside is touched', async () => {
      const outside = path.join(top, 'outside');
      await put(outside, 'keep.txt', 'keep\n');
      await keeps(
        async () => {
          await mkdir(path.join(first, 'notes'));
          await symlink(outside, path.join(first, 'notes/link'), 'junction');
        },
        async () => {
          await put(second, '.gitignore', '.env\n');
          await put(second, 'notes', 'a file now\n');
          commit(second, 'notes');
        },
        /link is in the way of notes/,
      );
      expect(read(outside, 'keep.txt')).toBe('keep\n');
    });

    it('changes nothing when an ignored file turns up after the yes', async () => {
      await put(first, 'dir/a.txt', 'a\n');
      await put(first, '.gitignore', '*.log\n');
      commit(first, 'dir');
      await away();
      git(second, 'rm', '-rq', 'dir');
      await put(second, 'dir', 'file\n');
      commit(second, 'dir is a file');
      const s = await back();
      expect(s.plan?.why).toBeNull();
      await put(first, 'dir/late.log', 'late\n');
      const before = everything(first);
      expect((await yes(s)).state).toBe('failed');
      expect(everything(first)).toEqual(before);
    });

    it('keeps a file the other PC stopped tracking and now ignores', async () => {
      await put(first, 'conf.json', '{}\n');
      commit(first, 'conf');
      await away();
      git(second, 'rm', '-q', '--cached', 'conf.json');
      await put(second, '.gitignore', 'notes/\n.env\nconf.json\n');
      commit(second, 'ignore it');
      await put(second, 'conf.json', '{"there":1}\n');
      const s = await back();
      expect(s.plan).toMatchObject({ why: null, add: ['conf.json'], differ: [] });
      expect(await yes(s)).toMatchObject({ state: 'done' });
      expect(read(first, 'conf.json')).toBe('{"there":1}\n');
      expect(git(first, 'status', '--porcelain')).toBe('');
    });

    it('takes an ignored file that is the same as the one the other PC began to track', async () => {
      await put(first, 'notes/plan.md', 'plan\n');
      await away();
      git(second, 'add', '-f', 'notes/plan.md');
      git(second, 'commit', '-qm', 'track it');
      const s = await back();
      expect(s.plan?.why).toBeNull();
      expect(await yes(s)).toMatchObject({ state: 'done' });
      expect(git(first, 'status', '--porcelain')).toBe('');
    });

    it('keeps what was staged here, also when the file on disk went back', async () => {
      await put(first, 'a.txt', 'staged only\n');
      git(first, 'add', 'a.txt');
      await put(first, 'a.txt', 'one\n');
      await away();
      await put(second, 'b.txt', 'b\n');
      commit(second, 'b');
      const s = await back();
      expect(s.plan).toMatchObject({ why: null, keeps: true });
      const after = await yes(s);
      expect(after).toMatchObject({ state: 'done', error: null });
      const kept = after.switched?.kept;
      expect(
        git(first, 'log', '--format=%s', '--all', '-S', 'staged only', '--', 'a.txt'),
      ).toContain('(staged)');
      expect(kept).toBeTruthy();
    });
  });

export const cutOff = () =>
  describe('a switch that fails or is cut off', () => {
    /** Changes of every kind, with a file whose name only changes case, and line endings kept. */
    const mixed = async () => {
      await put(first, 'Readme.md', 'read me\n');
      await put(first, 'gone/deep/x.txt', 'x\n');
      commit(first, 'more');
      await put(first, 'a.txt', 'one\r\nhalf\n');
      await away();
      commit(second, 'half');
      git(second, 'mv', 'Readme.md', 'README.md');
      git(second, 'rm', '-rq', 'gone');
      await put(second, 'gone', 'a file now\n');
      await put(second, 'a.txt', 'changed\n');
      await put(second, 'new/dir/n.txt', 'n\n');
      commit(second, 'everything');
      const s = await back();
      expect(s.plan?.why).toBeNull();
      return s;
    };

    it('puts every file back byte for byte, and uses the branch it kept again', async () => {
      const s = await mixed();
      const before = everything(first, { refs: false });
      await put(first, '.git/refs/heads/main.lock', '');
      for (let i = 0; i < 2; i++) {
        const failed = await yes((await backs.again(s.id)) ?? s);
        expect(failed.error).toMatch(/its files are as they were.*-before/);
        expect(everything(first, { refs: false })).toEqual(before);
      }
      await rm(path.join(first, '.git/refs/heads/main.lock'));
      const refs = () =>
        git(first, 'for-each-ref', '--format=%(refname)', '*-before*', 'refs/heads');
      expect(
        refs()
          .split('\n')
          .filter((r) => r.includes('-before')),
      ).toHaveLength(1);
      expect(await yes((await backs.again(s.id)) ?? s)).toMatchObject({ state: 'done' });
      expect(readdirSync(first)).toContain('README.md');
      expect(read(first, 'gone')).toBe('a file now\n');
      expect(git(first, 'status', '--porcelain')).toBe('');
      expect(readdirSync(path.join(first, '.git')).filter((n) => n.startsWith('fd-'))).toEqual([]);
    });

    it('finishes at the next start, ignored files too, when it stopped at its end', async () => {
      await away();
      await put(second, '.env', 'KEY=there\n');
      await put(second, 'b.txt', 'b\n');
      await backs.dispose();
      let stop = () => {};
      let goOn = () => {};
      const stopped = new Promise<void>((done) => {
        stop = done;
      });
      const hooks = { running: () => running, onSwitched: (root: string) => switched.push(root) };
      backs = new MoveBackService(path.join(top, 'packed.json'), {
        ...hooks,
        step: (name) => {
          if (name !== 'finished') return Promise.resolve();
          stop();
          return new Promise<void>((resolve) => {
            goOn = resolve;
          });
        },
      });
      const s = await back();
      expect(s.plan).toMatchObject({ why: null, add: ['.env'] });
      backs.switch(s.id, s.plan?.state as string);
      await stopped;
      // The app ended there: this one goes on only to clean up after itself.
      const cutOff = backs;
      backs = new MoveBackService(path.join(top, 'packed.json'), hooks);
      await backs.recover();
      expect(await backs.notice()).toMatch(/it is complete now/);
      expect(read(first, '.env')).toBe('KEY=there\n');
      expect(read(first, 'b.txt')).toBe('b\n');
      expect(existsSync(path.join(first, '.git/index.lock'))).toBe(false);
      await backs.noticeSeen();
      expect(await backs.notice()).toBeNull();
      expect(switched).toEqual([first]);
      goOn();
      await cutOff.dispose();
    });

    it('leaves a file alone that someone wrote meanwhile, and says where the old one is', async () => {
      const s = await mixed();
      await put(first, '.git/refs/heads/main.lock', '');
      // Another program writes one of the new files again while the switch still runs.
      const watch = setInterval(() => {
        if (!existsSync(path.join(first, 'new/dir/n.txt'))) return;
        clearInterval(watch);
        writeFileSync(path.join(first, 'a.txt'), 'someone else\n');
      }, 1);
      const failed = await yes(s);
      clearInterval(watch);
      if (read(first, 'a.txt') === 'someone else\n') {
        expect(failed.error).toMatch(/could not be put back: .*a\.txt.*files\.txt/);
      } else expect(read(first, 'a.txt')).toBe('one\r\nhalf\n');
    });
  });

export const refuses = () =>
  describe('what it refuses', () => {
    it('refuses a damaged package before the project is touched', async () => {
      await away();
      const file = await pack(second, 'back.zip');
      const before = everything(first);
      const { seal } = await lookAtPackage(file);
      const at = readFileSync(file).indexOf(Buffer.from('PACK'));
      const handle = await open(file, 'r+');
      await handle.write(Buffer.from([0xff]), 0, 1, at + 40);
      await handle.close();
      const job = await backs.start({ file, seal, folder: first });
      const s = await until(() => backs.status(job.id));
      expect(s).toMatchObject({ state: 'failed', added: null });
      expect(s.error).toMatch(/damaged|changed/);
      expect(everything(first)).toEqual(before);
    });

    it('refuses another project, a folder inside one, no project, and another package', async () => {
      await away();
      const file = await pack(second, 'back.zip');
      const other = path.join(top, 'other');
      await mkdir(other);
      git(other, 'init', '-q', '-b', 'main');
      who(other);
      await put(other, 'x.txt', 'x\n');
      commit(other, 'x');
      const job = await begin(file, other);
      expect((await until(() => backs.status(job.id))).error).toMatch(/shares no history/);
      expect(git(other, 'for-each-ref')).toBe(
        `${git(other, 'rev-parse', 'HEAD')} commit\trefs/heads/main`,
      );
      await mkdir(path.join(first, 'sub'));
      await expect(begin(file, path.join(first, 'sub'))).rejects.toThrow(
        /not a project's own folder/,
      );
      await expect(begin(file, top)).rejects.toThrow(/not a project's own folder/);
      await expect(begin(file, path.join(top, 'nowhere'))).rejects.toThrow(/does not exist/);
      await expect(backs.start({ file, seal: '0'.repeat(64), folder: first })).rejects.toThrow(
        /changed since you looked/,
      );
    });

    it('is not reachable from a phone', () => {
      for (const p of [
        '/moved/back',
        '/moved/back/x',
        '/moved/back/x/switch',
        '/moved/back/x/again',
      ]) {
        for (const method of ['GET', 'POST', 'DELETE']) expect(phoneMay(method, p)).toBe(false);
      }
    });
  });
