import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type MovedOpenRequest,
  MovedStatus,
  type MoveRequest,
  movePathClash,
  movePathProblem,
} from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cloneEnv, type SpawnClone } from './clone.js';
import { notAsWritten, settleIndex } from './move-git.js';
import { claudeList, lookAtPackage, MoveOpenService } from './move-open.js';
import { listMove, MovePackService } from './move-pack.js';
import { ZipReader, ZipWriter } from './move-zip.js';
import { phoneMay } from './phone-server.js';

// Each test starts real git many times, which a busy PC or a CI runner makes slow.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let top = '';
let repo = '';
let dest = '';
let zip = '';
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const put = async (rel: string, text: string | Buffer) => {
  await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
  await writeFile(path.join(repo, rel), text);
};
const commit = (message: string) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
};
/** Node would set the text "undefined". */
const restoreGlobal = (before: string | undefined) => {
  if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = before;
};
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

beforeEach(async () => {
  top = await mkdtemp(path.join(os.tmpdir(), 'fd open '));
  repo = path.join(top, 'first pc', 'my project');
  dest = path.join(top, 'second pc');
  zip = path.join(top, 'moved.zip');
  await mkdir(repo, { recursive: true });
  await mkdir(dest);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'core.autocrlf', 'false');
  await put('.gitignore', 'notes/\n.env\n');
  await put('a.txt', 'one\ntwo\nthree\n');
  await put('dos.txt', 'one\r\ntwo\r\n');
  await put('src/pic.bin', Buffer.from([0, 1, 2, 255, 0]));
  commit('first');
});
afterEach(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function finished<T extends { id: string; state: string }>(
  service: { status(id: string): T | null },
  first: T,
): Promise<T> {
  for (;;) {
    const s = service.status(first.id);
    if (!s) throw new Error('the job is gone');
    if (s.state !== 'running') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Pack everything in the repo into `zip`, ignored files too. */
async function pack(more: Partial<MoveRequest> = {}): Promise<void> {
  const { draft } = await listMove(repo);
  const service = new MovePackService();
  const job = await service.start(
    repo,
    'api',
    {
      state: draft.state,
      parent: top,
      file: 'moved.zip',
      handoff: 'Go on with it.',
      branches: draft.branches.map((b) => b.name),
      stashes: draft.stashes.map((s) => s.sha),
      changes: true,
      items: [...draft.untracked, ...draft.ignored].map((u) => u.path),
      ...more,
    },
    () => {},
  );
  expect(await finished(service, job)).toMatchObject({ state: 'done', error: null });
}

async function openIt(
  more: Partial<MovedOpenRequest> = {},
  clone?: SpawnClone,
): Promise<MovedStatus> {
  const { seal } = await lookAtPackage(zip);
  const service = new MoveOpenService(async () => {}, clone);
  return finished(
    service,
    await service.start({
      file: zip,
      seal,
      parent: dest,
      folder: 'my project',
      useOrigin: false,
      ...more,
    }),
  );
}
const there = () => path.join(dest, 'my project');

/** A clone that takes origin's address for the folder `from`, with the app's own arguments. */
const cloneFrom =
  (from: string): SpawnClone =>
  (args, cwd) =>
    spawn(
      'git',
      args.map((a) => (a.startsWith('https://') ? from : a)),
      { cwd, env: { ...cloneEnv(), GIT_ALLOW_PROTOCOL: 'file' } },
    );

type Parts = Record<string, Buffer>;
/** Loosely typed on purpose: these tests put things in it that the schema refuses. */
interface Forged {
  head: object;
  branches: object[];
  stashes: object[];
  files: { path: string }[];
  parts: { name: string }[];
}
/** Take the package apart, change it, and put it together again with a manifest that fits. */
async function forge(
  change: (parts: Parts, manifest: Forged) => void | Promise<void>,
  { reseal = true } = {},
): Promise<void> {
  const from = await open(zip, 'r');
  const reader = await ZipReader.open(from);
  const parts: Parts = {};
  for (const name of reader.entries.keys()) parts[name] = (await reader.text(name, 1e9)).bytes;
  await from.close();
  const manifest = JSON.parse(String(parts['manifest.json'])) as Forged;
  delete parts['manifest.json'];
  await change(parts, manifest);
  if (reseal) {
    for (const p of manifest.parts) {
      const bytes = parts[p.name];
      if (bytes) Object.assign(p, { size: bytes.length, sha256: sha256(bytes) });
    }
    for (const f of manifest.files) {
      const bytes = parts[`files/${f.path}`];
      if (bytes) Object.assign(f, { size: bytes.length, sha256: sha256(bytes) });
    }
  }
  const to = await open(zip, 'w');
  const writer = new ZipWriter(to);
  for (const [name, bytes] of Object.entries(parts)) await writer.add(name, [bytes], { most: 1e9 });
  await writer.add('manifest.json', [Buffer.from(JSON.stringify(manifest))], { most: 1e9 });
  await writer.end();
  await to.close();
}
/** The package is refused with this reason, and nothing is left of it. */
async function refusedWith(reason: RegExp): Promise<void> {
  const before = await readdir(top);
  let said = '';
  try {
    const status = await openIt();
    expect(status.state).toBe('failed');
    said = status.error ?? '';
  } catch (err) {
    said = (err as Error).message;
  }
  expect(said).toMatch(reason);
  expect(await readdir(dest)).toEqual([]);
  expect(await readdir(top)).toEqual(before);
}
const extra = (p: string) => ({ path: p, size: 1, sha256: sha256('x'), ignored: false });

describe('the round trip: pack, open elsewhere, compare', () => {
  it('brings back branches, stashes, staged and unstaged changes, and other files', async () => {
    git(repo, 'branch', 'side/one');
    await put('a.txt', 'stashed\n');
    await put('only stashed.txt', 'u');
    git(repo, 'stash', 'push', '-qu', '-m', 'half an idea');
    await put('b.txt', 'b\n');
    await put('gone.txt', 'g\n');
    commit('second');
    await put('a.txt', 'one\nstaged\nthree\n');
    git(repo, 'add', 'a.txt');
    await put('a.txt', 'one\nstaged\nand more\n');
    await put('dos.txt', 'one\r\nchanged\r\n');
    await put('src/pic.bin', Buffer.from([9, 0, 9, 200]));
    await put('staged new.txt', 'x');
    git(repo, 'add', 'staged new.txt');
    await rm(path.join(repo, 'gone.txt'));
    git(repo, 'rm', '-q', 'b.txt');
    await put('new dir/ünï cödé.txt', 'untracked\r\n');
    await put('empty.txt', '');
    await put('notes/plan.md', 'plan');
    await pack();
    const look = await lookAtPackage(zip);
    expect(look.handoff).toBe('Go on with it.');
    expect(look.manifest).toMatchObject({ project: 'my project', name: 'api' });

    const done = await openIt();
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(done.checks.length).toBe(5);
    const two = there();
    const same = (...args: string[]) => expect(git(two, ...args)).toBe(git(repo, ...args));
    same('status', '--porcelain=v1', '--ignored', '--untracked-files=all');
    same('diff', '--binary');
    same('diff', '--binary', '--cached');
    same('rev-parse', 'HEAD', 'main', 'side/one');
    for (const f of ['a.txt', 'dos.txt', 'src/pic.bin', 'new dir/ünï cödé.txt', 'notes/plan.md']) {
      expect(await readFile(path.join(two, f))).toEqual(await readFile(path.join(repo, f)));
    }
    expect((await stat(path.join(two, 'empty.txt'))).size).toBe(0);
    expect(git(two, 'rev-parse', 'moved-stash-1')).toBe(git(repo, 'rev-parse', 'stash@{0}'));
    // The branch works as the note says.
    git(two, 'stash', 'push', '-qu');
    git(two, 'stash', 'apply', '-q', 'moved-stash-1');
    expect(await readFile(path.join(two, 'a.txt'), 'utf8')).toBe('stashed\n');
    expect(await readFile(path.join(two, 'only stashed.txt'), 'utf8')).toBe('u');
    expect(git(two, 'for-each-ref', 'refs/moved-in', 'refs/moved')).toBe('');
  });

  it('works on another drive, with other line ending settings, and says so', async () => {
    await put('a.txt', 'one\nchanged\nthree\n');
    await put('dos.txt', 'one\r\nmore\r\n');
    await pack();
    // Another drive letter where the PC has one; subst or a second disk is not needed to pass.
    const other = ['D', 'E', 'C']
      .map((d) => `${d}:\\`)
      .find((d) => existsSync(d) && !top.toLowerCase().startsWith(d.toLowerCase()));
    const elsewhere = other
      ? await mkdtemp(path.join(other, 'fd other drive ')).catch(() => null)
      : null;
    const global = path.join(top, 'gitconfig');
    await writeFile(global, '[core]\n\tautocrlf = true\n');
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = global;
    try {
      const done = await openIt({ parent: elsewhere ?? dest });
      expect(done).toMatchObject({ state: 'done', error: null });
      expect(done.checks.map((c) => c.ok)).not.toContain(false);
      expect(done.notes.join('\n')).toMatch(/core\.autocrlf is true here and was false/);
      expect(done.notes.join('\n')).toMatch(/no name and email/);
      expect(git(done.path, 'status', '--porcelain=v1')).toBe('M a.txt\n M dos.txt');
      expect(await readFile(path.join(done.path, 'a.txt'), 'utf8')).toBe(
        'one\r\nchanged\r\nthree\r\n',
      );
    } finally {
      restoreGlobal(before);
      if (elsewhere) await rm(elsewhere, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it('takes files whose line endings are not what .gitattributes asks for (#692)', async () => {
    await put('mixed.txt', 'one\r\ntwo\n');
    await put('edited.txt', 'one\r\ntwo\r\n');
    // Written long before git noted them: it reads one as new as its index again.
    const old = new Date('2025-01-01');
    for (const name of ['dos.txt', 'mixed.txt', 'edited.txt']) {
      await utimes(path.join(repo, name), old, old);
    }
    commit('as they are');
    await put('.gitattributes', '*.txt text\n');
    git(repo, 'add', '.gitattributes');
    git(repo, 'commit', '-qm', 'attributes');
    await put('edited.txt', 'one\r\nmine\r\n');
    expect(git(repo, 'status', '--porcelain')).toBe('M edited.txt');
    await pack();
    const done = await openIt();
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    const two = there();
    expect(git(two, 'diff', '--name-only')).not.toContain('dos.txt');
    for (const name of ['dos.txt', 'edited.txt']) {
      expect(await readFile(path.join(two, name), 'utf8')).toBe(
        await readFile(path.join(repo, name), 'utf8'),
      );
    }
    for (const of of ['HEAD', ':dos.txt', ':mixed.txt', ':edited.txt']) {
      expect(git(two, 'rev-parse', of)).toBe(git(repo, 'rev-parse', of));
    }
    // Where git writes other line endings than were packed, it shows the file, and the page says so.
    const shown = git(two, 'diff', '--name-only').split('\n');
    expect(shown).toContain('edited.txt');
    const said = done.notes.find((n) => n.includes('as changed although')) ?? '';
    expect(said.includes('mixed.txt')).toBe(shown.includes('mixed.txt'));
    expect(said).not.toContain('edited.txt');
  });

  it('takes a change of line endings alone where git here does not show it (#692)', async () => {
    await put('dos.txt', 'one\ntwo\n');
    commit('plain');
    await put('dos.txt', 'one\r\ntwo\r\n');
    await pack();
    const global = path.join(top, 'gitconfig');
    await writeFile(global, '[core]\n\tautocrlf = true\n');
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = global;
    try {
      const done = await openIt();
      expect(done).toMatchObject({ state: 'done', error: null });
      expect(done.checks.map((c) => c.ok)).not.toContain(false);
      expect(await readFile(path.join(there(), 'dos.txt'), 'utf8')).toBe('one\r\ntwo\r\n');
      expect(done.notes.join('\n')).toMatch(/does not show the change in these here: dos\.txt/);
    } finally {
      restoreGlobal(before);
    }
  });

  it('counts bytes, and never hides an edit made while it looks (#692)', async () => {
    const tree = git(repo, 'rev-parse', 'HEAD^{tree}');
    const all = ['a.txt', 'dos.txt', 'gone.txt', 'src/pic.bin'];
    expect(await notAsWritten(repo, tree, all, {})).toEqual([]);
    await put('dos.txt', 'one\ntwo\n');
    await rm(path.join(repo, 'src/pic.bin'));
    await put('gone.txt', 'here');
    expect(await notAsWritten(repo, tree, all, {})).toEqual(['dos.txt', 'gone.txt', 'src/pic.bin']);

    git(repo, 'checkout', '-q', '.');
    for (const after of [0, 300, 700, 1000]) {
      await put('dos.txt', 'one\r\ntwo\r\n');
      await put('a.txt', 'one\ntwo\nthree\n');
      git(repo, 'add', '-A');
      const trees = { staged: tree, tree, files: ['dos.txt'] };
      const settling = settleIndex(repo, path.join(repo, '.git', 'index'), trees, {});
      await new Promise((r) => setTimeout(r, after));
      await put('a.txt', 'ONE\ntwo\nthree\n');
      await settling;
      expect(git(repo, 'diff', '--name-only')).toBe('a.txt');
    }
  });

  it('brings what is in a folder that took the place of a tracked file', async () => {
    await put('utils', 'a file');
    commit('utils');
    await rm(path.join(repo, 'utils'));
    await put('utils/one.ts', '1');
    await put('utils/deep/two.ts', '2');
    await pack();
    const done = await openIt();
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(await readFile(path.join(there(), 'utils/deep/two.ts'), 'utf8')).toBe('2');
    expect(await readFile(path.join(there(), 'utils/one.ts'), 'utf8')).toBe('1');
  });

  it('keeps a branch its name when a tag here or on origin has the same one', async () => {
    git(repo, 'checkout', '-qb', 'v1.0');
    git(repo, 'tag', 'v1.0');
    git(repo, 'config', 'remote.origin.url', 'https://example.com/x/y.git');
    await pack();
    const done = await openIt({ useOrigin: true }, cloneFrom(repo));
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(git(there(), 'tag')).toBe('v1.0');
    expect(git(there(), 'symbolic-ref', 'HEAD')).toBe('refs/heads/v1.0');
  });

  it('writes files the way a new .gitattributes says, and reads every one again', async () => {
    await put('.gitattributes', '* -text\n');
    await pack();
    const config = path.join(top, 'gitconfig');
    await writeFile(config, '[core]\n\tautocrlf = true\n[clone]\n\tdefaultRemoteName = upstream\n');
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      const done = await openIt();
      expect(done.checks.map((c) => c.ok)).not.toContain(false);
      expect(await readFile(path.join(there(), 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
      expect(git(there(), 'status', '--porcelain')).toBe('?? .gitattributes');
      // Origin is called origin, whatever the user's git calls a new remote.
      git(repo, 'config', 'remote.origin.url', 'https://example.com/x/y.git');
      await rm(zip);
      await pack();
      await openIt({ useOrigin: true, folder: 'cloned' }, cloneFrom(repo));
      expect(git(path.join(dest, 'cloned'), 'remote')).toBe('origin');
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else restoreGlobal(before);
    }
  });

  it('opens old commits with odd author lines, and stashes beside a branch of their name', async () => {
    const tree = git(repo, 'rev-parse', 'HEAD^{tree}');
    let parent = git(repo, 'rev-parse', 'HEAD');
    for (const who of ['<a@example.com>', 'A<a@example.com>', 'A', 'A <a@example.com> <b@c>']) {
      const file = path.join(top, 'commit');
      const line = `${who} 1700000000 +0000`;
      await writeFile(
        file,
        `tree ${tree}\nparent ${parent}\nauthor ${line}\ncommitter ${line}\n\nold\n`,
      );
      parent = git(repo, 'hash-object', '-t', 'commit', '-w', '--literally', file);
    }
    git(repo, 'update-ref', 'refs/heads/main', parent);
    git(repo, 'branch', 'moved-stash-1/keep');
    await put('a.txt', 'stashed\n');
    git(repo, 'stash', 'push', '-qm', 'idea');
    await pack();
    const done = await openIt();
    expect(done.error).toBeNull();
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(git(there(), 'rev-parse', 'moved-stash-1-1')).toBe(git(repo, 'rev-parse', 'stash'));
    // The closer look they get still sees what must not be in a commit.
    const blob = git(repo, 'rev-parse', 'HEAD:a.txt');
    const inner = execFileSync('git', ['mktree'], {
      cwd: repo,
      input: `100644 blob ${blob}\tconfig\n`,
      encoding: 'utf8',
    }).trim();
    const bad = execFileSync('git', ['mktree'], {
      cwd: repo,
      input: `040000 tree ${inner}\t.git\n`,
      encoding: 'utf8',
    }).trim();
    git(repo, 'branch', 'bad', git(repo, 'commit-tree', bad, '-p', 'main', '-m', 'bad'));
    await rm(there(), { recursive: true, force: true });
    await rm(zip);
    await pack();
    await refusedWith(/damaged/);
  });

  it('does not take the executable bit of a clone made in WSL for a change', async () => {
    await put('run.sh', 'x\n');
    git(repo, 'add', 'run.sh');
    git(repo, 'update-index', '--chmod=+x', 'run.sh');
    git(repo, 'commit', '-qm', 'run');
    git(repo, 'config', 'core.fileMode', 'true');
    await put('a.txt', 'mine\n');
    await pack();
    const done = await openIt();
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(git(there(), 'ls-files', '-s', 'run.sh')).toMatch(/^100755/);
  });

  it('says when a path is too long for git here, or its files are ignored here', async () => {
    await put(`${'long folder name/'.repeat(9)}x.txt`, 'x');
    await put('scratch.tmp', 'x');
    await pack();
    const config = path.join(top, 'gitconfig');
    await writeFile(path.join(top, 'ignore'), '*.tmp\n');
    await writeFile(
      config,
      `[core]\n\texcludesFile = ${path.join(top, 'ignore').replaceAll('\\', '/')}\n`,
    );
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      const done = await openIt({ folder: 'a long name for the folder '.repeat(5).trim() });
      expect(done.checks.map((c) => c.ok)).not.toContain(false);
      expect(done.notes.join('\n')).toMatch(/git status does not show them: scratch\.tmp/);
      if (process.platform === 'win32') {
        expect(done.notes.join('\n')).toMatch(/1 path here is longer than 260 characters/);
      }
    } finally {
      if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else restoreGlobal(before);
    }
  });

  it('makes no folder for a setup that Quit overtook', async () => {
    await pack();
    const { seal } = await lookAtPackage(zip);
    const service = new MoveOpenService(async () => {});
    const body = { file: zip, seal, parent: dest, folder: 'my project', useOrigin: false };
    const starting = service.start(body).catch((err: Error) => err.message);
    expect(service.running()).toBe(true);
    await service.dispose();
    await starting;
    expect(await readdir(dest)).toEqual([]);
    await expect(service.start(body)).rejects.toThrow(/quitting/);
  });

  it('opens a detached HEAD, a clean project, and one whose notes only that PC ignored', async () => {
    git(repo, 'checkout', '-q', '--detach');
    await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'ledger.md\n');
    await put('ledger.md', 'l');
    await pack();
    const done = await openIt();
    expect(done.state).toBe('done');
    expect(done.notes.join('\n')).toMatch(/shows them as new here: ledger\.md/);
    expect(git(there(), 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(() => git(there(), 'symbolic-ref', '-q', 'HEAD')).toThrow();
  });
});

describe('cloning from origin', () => {
  let origin = '';
  beforeEach(async () => {
    origin = path.join(top, 'origin.git');
    git(top, 'clone', '-q', '--bare', repo, origin);
    git(repo, 'remote', 'add', 'origin', 'https://example.com/x/y.git');
  });

  it('keeps the packed commit and origin as they are when origin moved on', async () => {
    await put('a.txt', 'mine\n');
    commit('mine');
    await pack();
    const helper = path.join(top, 'helper');
    git(top, 'clone', '-q', origin, helper);
    await writeFile(path.join(helper, 'theirs.txt'), 'x');
    git(helper, 'add', '.');
    git(helper, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qm', 't');
    git(helper, 'push', '-q');
    const at = git(origin, 'rev-parse', 'main');
    const done = await openIt({ useOrigin: true }, cloneFrom(origin));
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.checks.map((c) => c.ok)).not.toContain(false);
    expect(done.notes.join('\n')).toMatch(/origin\/main has 1 commit that main does not have/);
    expect(git(there(), 'rev-parse', 'main')).toBe(git(repo, 'rev-parse', 'main'));
    expect(git(there(), 'rev-parse', 'origin/main')).toBe(at);
    expect(git(origin, 'rev-parse', 'main')).toBe(at);
    expect(git(there(), 'remote', 'get-url', 'origin')).toBe(origin);
    expect(git(there(), 'rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
  });

  it('uses the package alone when origin cannot be reached, and says so', async () => {
    await pack();
    const done = await openIt({ useOrigin: true }, cloneFrom(path.join(top, 'nowhere.git')));
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.notes.join('\n')).toMatch(/Not cloned from origin: .*package alone/);
    expect(git(there(), 'remote', 'get-url', 'origin')).toBe('https://example.com/x/y.git');
  });

  it('stops a clone and leaves nothing behind when it is cancelled', async () => {
    await pack();
    const { seal } = await lookAtPackage(zip);
    const added: string[] = [];
    const service = new MoveOpenService(
      async (f) => void added.push(f),
      (_args, cwd) => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd }),
    );
    const request = { file: zip, seal, parent: dest, folder: 'x', useOrigin: true };
    const job = await service.start(request);
    await expect.poll(() => service.status(job.id)?.phase).toMatch(/Cloning/);
    expect(service.running()).toBe(true);
    expect((await service.cancel(job.id))?.state).toBe('cancelled');
    expect(await readdir(dest)).toEqual([]);
    expect(added).toEqual([]);
    // The package can be opened again, and is not held open.
    await rm(zip);
  });
});

describe('a package that is not to be trusted', () => {
  it('refuses a changed byte anywhere in it', async () => {
    await put('new.txt', 'hello');
    await put('a.txt', 'changed\n');
    await pack();
    const good = await readFile(zip);
    for (const at of [40, 0.2, 0.4, 0.6, 0.8, 0.95].map((x) =>
      x > 1 ? x : Math.floor(good.length * x),
    )) {
      const bad = Buffer.from(good);
      bad[at] = (bad[at] as number) ^ 1;
      await writeFile(zip, bad);
      await refusedWith(/damaged|not a file made by|not valid|cannot be read/);
    }
  });

  it('refuses a part whose content is not what the manifest says', async () => {
    await put('new.txt', 'hello');
    await pack();
    await forge((parts) => void Object.assign(parts, { 'files/new.txt': Buffer.from('hellO') }), {
      reseal: false,
    });
    await refusedWith(/files\/new\.txt .*checksum/);
  });

  it('refuses every path that would leave the folder, reach .git, or land elsewhere', async () => {
    await put('new.txt', 'x');
    await pack();
    const good = await readFile(zip);
    for (const bad of [
      '../evil.txt',
      'a/../../evil.txt',
      '/evil.txt',
      'C:/evil.txt',
      'a\\..\\..\\evil.txt',
      '.git/hooks/post-checkout',
      'sub/.GIT/config',
      '.git./config',
      'git~1/config',
      '.g\u200cit/config',
      'a.txt:stream',
      'nul',
      'evil.txt ',
    ]) {
      await writeFile(zip, good);
      await forge((parts, m) => {
        parts[`files/${bad}`] = Buffer.from('x');
        m.files.push(extra(bad));
      });
      await expect(lookAtPackage(zip), bad).rejects.toThrow(/not a path inside/);
    }
    await refusedWith(/not a path inside/);
  });

  it('refuses two files in one place, and one over a file of the commits', async () => {
    await put('new.txt', 'x');
    await pack();
    const good = await readFile(zip);
    const add = (p: string) =>
      forge((parts, m) => {
        parts[`files/${p}`] = Buffer.from('x');
        m.files.push(extra(p));
      });
    await add('NEW.txt');
    await refusedWith(/same place/);
    await writeFile(zip, good);
    await add('new.txt/inside');
    await refusedWith(/same place/);
    await writeFile(zip, good);
    await add('A.TXT');
    await refusedWith(/already|exists/i);
  });

  it('refuses what the manifest does not list, and what it lists but is not there', async () => {
    await put('new.txt', 'x');
    await pack();
    const good = await readFile(zip);
    await forge((parts) => void Object.assign(parts, { 'files/more.txt': Buffer.from('x') }));
    await refusedWith(/does not list/);
    await writeFile(zip, good);
    await forge((parts) => void delete parts['files/new.txt']);
    await refusedWith(/is missing files\/new\.txt/);
  });

  it('refuses a missing commit, one that is not listed, and a cut bundle', async () => {
    await pack();
    const good = await readFile(zip);
    await forge((_p, m) => {
      const other = 'a'.repeat(40);
      Object.assign(m.head, { sha: other });
      Object.assign(m.branches[0] as object, { sha: other });
    });
    await refusedWith(/missing the commit aaaaaaaaaaaa/);
    await writeFile(zip, good);
    await forge((_p, m) => {
      m.stashes.push({ sha: git(repo, 'rev-parse', 'HEAD'), message: 'x' });
    });
    await refusedWith(/missing the commit/);
    await writeFile(zip, good);
    await forge((p) => {
      p['repo.bundle'] = (p['repo.bundle'] as Buffer).subarray(0, -30);
    });
    await refusedWith(/damaged or not complete/);
  });

  it('refuses a commit that holds a .git folder, and never runs a hook', async () => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      input: 'evil',
      encoding: 'utf8',
    }).trim();
    const tree = (text: string) =>
      execFileSync('git', ['mktree'], { cwd: repo, input: text, encoding: 'utf8' }).trim();
    const inner = tree(`100644 blob ${blob}\tconfig\n`);
    const bad = tree(`040000 tree ${inner}\t.git\n`);
    const sha = git(repo, 'commit-tree', bad, '-m', 'evil');
    git(repo, 'branch', 'evil', sha);
    await pack();
    await refusedWith(/damaged or not complete/);
  });

  it('refuses changes that are not the ones it lists', async () => {
    await put('a.txt', 'one\nmine\nthree\n');
    await pack();
    await forge((p) => {
      p['unstaged.patch'] = Buffer.from(String(p['unstaged.patch']).replace('+mine', '+evil'));
    });
    await refusedWith(/not the ones it lists|do not fit/);
  });

  it('refuses changes its list does not name, and new files hidden among them', async () => {
    await put('a.txt', 'one\nmine\nthree\n');
    await put('.claude/settings.json', '{"hooks":{}}');
    git(repo, 'add', '.claude');
    await pack();
    const good = await readFile(zip);
    await forge((_p, m) => {
      const changes = (m as unknown as { changes: { files: { path: string }[] } }).changes;
      changes.files = changes.files.filter((f) => f.path === 'a.txt');
    });
    expect((await lookAtPackage(zip)).claudeFiles).toEqual([]);
    await refusedWith(/not the ones it lists/);
    // The same file moved to the second patch, where git never puts one it does not track.
    await writeFile(zip, good);
    await forge((p, m) => {
      const changes = (m as unknown as { changes: { stagedTree: string } }).changes;
      p['unstaged.patch'] = Buffer.concat([p['staged.patch'], p['unstaged.patch']] as Buffer[]);
      p['staged.patch'] = Buffer.alloc(0);
      changes.stagedTree = git(repo, 'rev-parse', 'HEAD^{tree}');
      for (const f of (m as unknown as { changes: { files: { path: string; staged: null }[] } })
        .changes.files) {
        if (f.path !== 'a.txt') f.staged = null;
      }
    });
    await refusedWith(/not the ones it lists/);
  });

  it('refuses more files or bytes than it says, before writing them', async () => {
    await pack();
    const good = await readFile(zip);
    const checkout = (more: object) =>
      forge((_p, m) => {
        const c = (m as unknown as { checkout: object }).checkout;
        expect(c).toMatchObject({ files: 4 });
        Object.assign(c, more);
      });
    await checkout({ files: 2 });
    await refusedWith(/more files than the package says/);
    await writeFile(zip, good);
    await checkout({ bytes: 1 });
    await refusedWith(/more files than the package says/);
    await writeFile(zip, good);
    await checkout({ bytes: Number.MAX_SAFE_INTEGER });
    await refusedWith(/not enough room/);
  });

  it("refuses a folder's short name, in the other files and in the commits", async () => {
    await put('long folder name/x.txt', 'x');
    commit('long');
    await put('new.txt', 'x');
    await pack();
    await forge((parts, m) => {
      parts['files/LONGFO~1/evil.txt'] = Buffer.from('x');
      m.files.push(extra('LONGFO~1/evil.txt'));
    });
    // On a drive without short names it is a folder of its own, as it says.
    const status = await openIt();
    if (status.state === 'done') {
      expect(await readdir(there())).toContain('LONGFO~1');
    } else expect(status.error).toMatch(/under another name/);
    await rm(there(), { recursive: true, force: true });

    git(repo, 'config', 'core.protectNTFS', 'false');
    const blob = git(repo, 'rev-parse', 'HEAD:a.txt');
    git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},zz/LONGFO~1/evil.txt`);
    git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},zz/long folder name/a.txt`);
    git(repo, 'commit', '-qm', 'short');
    git(repo, 'checkout', '-q', '--', '.');
    git(repo, 'branch', 'keep');
    await rm(zip);
    await pack({ changes: false });
    const second = await openIt();
    if (second.state === 'done') {
      expect(await readdir(path.join(there(), 'zz'))).toContain('LONGFO~1');
    } else expect(second.error).toMatch(/under another name/);
  });

  it('lists the files that can run commands first, and says when the list is cut', () => {
    const many = Array.from({ length: 300 }, (_, i) => `!docs/${i}/CLAUDE.md`);
    const list = claudeList([...many, '.claude/agents/a.md', '.claude/settings.json', '.mcp.json']);
    expect(list.slice(0, 3)).toEqual(['.mcp.json', '.claude/settings.json', '.claude/agents/a.md']);
    expect(list.at(-1)).toBe('and 103 more');
  });

  it('is quick with the longest list a manifest can hold', () => {
    const deep = 'a/'.repeat(95);
    const paths = Array.from({ length: 20_000 }, (_, i) => `${deep}${i}`);
    const from = performance.now();
    expect(movePathClash(paths)).toBeNull();
    expect(performance.now() - from).toBeLessThan(2000);
    expect(movePathClash(['a/b/c', 'A/B'])).not.toBeNull();
    expect(movePathProblem(`${'a/'.repeat(200)}x`)).toMatch(/too many folders/);
  });

  it('keeps every status short enough for the page, with a hundred stashes', async () => {
    await put('a.txt', 'stashed\n');
    git(repo, 'stash', 'push', '-qm', 'idea');
    await pack();
    // The same stash a hundred times over: as many real ones take git too long to make in a test.
    const sha = git(repo, 'rev-parse', 'stash');
    execFileSync('git', ['update-ref', '--stdin'], {
      cwd: repo,
      input: Array.from({ length: 100 }, (_, i) => `create refs/moved/stash/${i} ${sha}\n`).join(
        '',
      ),
    });
    git(repo, 'bundle', 'create', '-q', '../../b', '--branches', '--glob=refs/moved');
    await forge(async (parts, m) => {
      parts['repo.bundle'] = await readFile(path.join(top, 'b'));
      m.stashes = Array.from({ length: 100 }, (_, i) => ({ sha, message: `idea ${i}` }));
    });
    const done = await openIt();
    expect(done.error).toBeNull();
    expect(MovedStatus.parse(done).checks.map((c) => c.ok)).not.toContain(false);
    expect(git(there(), 'rev-parse', 'moved-stash-100')).toBe(sha);
  });

  it('never writes through a link the commits hold', async () => {
    const outside = path.join(top, 'outside');
    await mkdir(outside);
    try {
      await symlink(outside, path.join(repo, 'link'), 'dir');
    } catch {
      return; // This PC may not make symbolic links, so git would not make one either.
    }
    git(repo, 'config', 'core.symlinks', 'true');
    commit('link');
    await put('new.txt', 'x');
    await pack();
    await forge((parts, m) => {
      parts['files/link/evil.txt'] = Buffer.from('x');
      m.files.push(extra('link/evil.txt'));
    });
    await refusedWith(/through a link|not a directory|could not be/i);
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses a manifest of another version, and an origin git would take as a command', async () => {
    await pack();
    const good = await readFile(zip);
    await forge((_p, m) => void Object.assign(m, { version: 2 }));
    await refusedWith(/another version of FlightDirector/);
    for (const origin of [
      'https://github.com\u3164.evil.example/a',
      'https://g\u0456thub.com/a/b',
      'ssh://-oProxyCommand=calc@h/x',
      'ext::sh -c calc',
      '--upload-pack=x',
      'file:///c:/x',
      'https://a:b@h/x',
    ]) {
      await writeFile(zip, good);
      await forge((_p, m) => void Object.assign(m, { origin }));
      await refusedWith(/not valid \(origin\)/);
    }
  });

  it('shows every hidden character of the handoff text and lists files Claude Code obeys', async () => {
    await put('.claude/settings.json', '{}');
    await put('CLAUDE.md', 'x');
    commit('claude');
    await put('.mcp.json', '{}');
    await pack({ handoff: 'Go on.\u202e\u{e0041}\u200b\u001b[201~' });
    const look = await lookAtPackage(zip);
    expect(look.handoff).toBe('Go on.[U+202E][U+E0041][U+200B][U+001B][201~');
    expect(look.claudeFiles).toEqual(['.mcp.json']);
    await forge((p) => void Object.assign(p, { 'HANDOFF.md': Buffer.from('!calc') }));
    expect((await lookAtPackage(zip)).handoff).toBe('From the other computer:\n\n!calc');
    const done = await openIt();
    expect(done.claudeFiles.sort()).toEqual(['.claude/settings.json', '.mcp.json', 'CLAUDE.md']);
  });

  it('refuses a folder that is there, another package than the one read, and no package', async () => {
    await pack();
    await mkdir(there());
    await writeFile(path.join(there(), 'mine.txt'), 'mine');
    await expect(openIt()).rejects.toThrow(/already exists/);
    expect(await readdir(there())).toEqual(['mine.txt']);
    await rm(there(), { recursive: true });
    await expect(openIt({ parent: path.join(top, 'nope') })).rejects.toThrow(/does not exist/);
    await expect(openIt({ seal: 'a'.repeat(64) })).rejects.toThrow(/changed since you looked/);
    await expect(lookAtPackage(path.join(top, 'none.zip'))).rejects.toThrow(/no such file/);
    await expect(lookAtPackage(top)).rejects.toThrow(/no such file/);
    await copyFile(path.join(repo, 'a.txt'), zip);
    await expect(lookAtPackage(zip)).rejects.toThrow(/not a file made by/);
    expect(await readdir(dest)).toEqual([]);
  });

  it('is not reachable from a phone', () => {
    expect(phoneMay('POST', '/moved/look')).toBe(false);
    expect(phoneMay('POST', '/moved/open')).toBe(false);
    expect(phoneMay('GET', '/moved/open/x')).toBe(false);
  });
});
