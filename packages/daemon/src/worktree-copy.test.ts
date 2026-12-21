import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyIntoWorktree, MAX_COPIED_BYTES, MAX_COPIED_FILES } from './worktree-copy.js';

describe('copying listed files into a new worktree (#639)', () => {
  let dir: string;
  let repo: string;
  let tree: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const put = (root: string, rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const inTree = (rel: string) => existsSync(path.join(tree, rel));
  const copy = (...listed: string[]) => copyIntoWorktree(repo, tree, listed);

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd copy '));
    repo = path.join(dir, 'My Repo');
    tree = path.join(dir, 'tree');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    put(repo, '.gitignore', '.env*\nfixtures/\nlocal/\nlinks/\n*.log\n');
    put(repo, 'README.md', 'hi\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
    git(repo, 'worktree', 'add', '-q', '-b', 'flight/x', tree);
  });
  afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

  it('copies ignored files and folders, as copies: a change there leaves the checkout alone', async () => {
    put(repo, '.env', 'KEY=1\n');
    put(repo, 'packages/api/.env.local', 'PORT=2\n');
    put(repo, 'fixtures/a/one.json', '{}');
    put(repo, 'fixtures/two.json', '[]');
    expect(await copy('.env', 'packages/api/.env.local', 'fixtures')).toEqual([]);
    expect(readFileSync(path.join(tree, '.env'), 'utf8')).toBe('KEY=1\n');
    expect(inTree('packages/api/.env.local')).toBe(true);
    expect(readFileSync(path.join(tree, 'fixtures', 'a', 'one.json'), 'utf8')).toBe('{}');
    // Nothing for the flight to commit by mistake.
    expect(git(tree, 'status', '--porcelain')).toBe('');
    writeFileSync(path.join(tree, '.env'), 'KEY=changed\n');
    expect(readFileSync(path.join(repo, '.env'), 'utf8')).toBe('KEY=1\n');
  });

  it('names what it leaves out, and still copies the rest', async () => {
    put(repo, '.env', 'KEY=1\n');
    put(repo, 'notes.txt', 'mine\n');
    put(repo, 'fixtures/kept.json', '{}');
    git(repo, 'add', '-f', 'fixtures/kept.json');
    expect(
      await copy('missing.env', 'README.md', 'notes.txt', 'fixtures', '.git/config', '.env'),
    ).toEqual([
      { path: 'missing.env', why: 'it is not there' },
      { path: 'README.md', why: 'git tracks it' },
      { path: 'notes.txt', why: 'git does not ignore it' },
      { path: 'fixtures', why: 'git tracks files in it' },
      { path: '.git/config', why: 'it is in .git' },
    ]);
    expect(inTree('.env')).toBe(true);
    expect(inTree('notes.txt')).toBe(false);
    expect(inTree('fixtures')).toBe(false);
  });

  it('never leaves the repo: not by .., an absolute path, or a link', async () => {
    const outside = path.join(dir, 'outside');
    put(outside, 'secret.log', 'secret\n');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    // The folder itself a link, a link further up the path, and one inside a listed folder.
    symlinkSync(outside, path.join(repo, 'links'), type);
    put(repo, 'fixtures/one.json', '{}');
    symlinkSync(outside, path.join(repo, 'fixtures', 'out'), type);
    const left = await copy(
      '../outside/secret.log',
      path.join(outside, 'secret.log'),
      'links',
      'links/secret.log',
      'fixtures',
    );
    expect(left).toHaveLength(5);
    expect(left[0]?.why).toBe('it is not inside the repo');
    expect(left[1]?.why).toBe('it is not inside the repo');
    expect(left[2]?.why).toMatch(/link/);
    expect(left[3]?.why).toMatch(/link/);
    expect(left[4]?.why).toMatch(/link/);
    expect(git(tree, 'status', '--porcelain', '--ignored')).toBe('');
  });

  it('writes through no link the new worktree has', async () => {
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    put(repo, 'local/a/x.log', 'x\n');
    // As a branch that holds a link where the checkout has a folder.
    mkdirSync(path.join(tree, 'local'));
    symlinkSync(
      outside,
      path.join(tree, 'local', 'a'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const [left] = await copy('local/a/x.log');
    expect(left?.path).toBe('local/a/x.log');
    expect(existsSync(path.join(outside, 'x.log'))).toBe(false);
  });

  it("does not copy what the worktree's branch does not ignore, where it could be committed", async () => {
    put(repo, '.env', 'KEY=1\n');
    writeFileSync(path.join(tree, '.gitignore'), '*.log\n');
    expect(await copy('.env')).toEqual([
      { path: '.env', why: "git does not ignore it on the worktree's branch" },
    ]);
    expect(inTree('.env')).toBe(false);
  });

  it('never replaces a file that is there', async () => {
    put(repo, '.env', 'KEY=1\n');
    put(tree, '.env', 'mine\n');
    expect(await copy('.env')).toEqual([{ path: '.env', why: 'it is already in the worktree' }]);
    expect(readFileSync(path.join(tree, '.env'), 'utf8')).toBe('mine\n');
  });

  it('copies none of a path past the limits, on count or on size', async () => {
    for (let i = 0; i <= MAX_COPIED_FILES; i++) put(repo, `fixtures/${i}.json`, '');
    writeFileSync(path.join(repo, 'big.log'), Buffer.alloc(MAX_COPIED_BYTES + 1));
    put(repo, '.env', 'KEY=1\n');
    const left = await copy('fixtures', 'big.log', '.env');
    expect(left.map((l) => l.path)).toEqual(['fixtures', 'big.log']);
    expect(left[0]?.why).toContain('more than 500 files or 50 MB');
    expect(inTree('fixtures')).toBe(false);
    expect(inTree('big.log')).toBe(false);
    expect(inTree('.env')).toBe(true);
  });

  it.runIf(process.platform === 'win32')('finds a file in any case, as Windows does', async () => {
    put(repo, '.env', 'KEY=1\n');
    // Tracked under its real name, whatever case it is listed in.
    expect(await copy('readme.md')).toEqual([{ path: 'readme.md', why: 'git tracks it' }]);
    expect(await copy('.ENV')).toEqual([]);
    expect(inTree('.env')).toBe(true);
  });
});
