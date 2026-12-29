// Runs the git service against a real temporary repository, so the parsers are checked against
// the output of the installed git, not only hand-written samples.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cloneEnv } from './clone.js';
import { RequestError } from './errors.js';
import {
  branchNames,
  Coalescer,
  checkRelative,
  execGit,
  failedRun,
  GitError,
  GitService,
  gitEnv,
  isGitWrite,
  MAX_LISTED_CHANGES,
  noRepoCommands,
  ROOT_REUSE_MS,
  type RunGit,
  repoFilterDrivers,
  runGit,
  spawnGit,
} from './git.js';
import { isInside } from './path-list.js';
import { PrCache } from './pr.js';
import { trace } from './trace.js';
import { runGitWrite } from './worktrees.js';

describe('repo filter drivers', () => {
  it("keeps only the repo's own drivers, once each", () => {
    const listing = [
      'global\tfilter.lfs.clean',
      'global\tfilter.lfs.process',
      'local\tfilter.x.clean',
      'local\tfilter.x.smudge',
      'worktree\tfilter.a.b.process',
      'command\tfilter.c.clean',
      '',
    ].join('\n');
    expect(repoFilterDrivers(listing)).toEqual(['x', 'a.b']);
  });

  it('turns each driver off after the hook overrides', () => {
    const env = noRepoCommands(['x']);
    expect(env.GIT_CONFIG_COUNT).toBe('11');
    expect(env.GIT_CONFIG_KEY_0).toBe('core.fsmonitor');
    // Long paths on, for worktrees deeper than the main checkout (#581).
    expect([env.GIT_CONFIG_KEY_6, env.GIT_CONFIG_VALUE_6]).toEqual(['core.longpaths', 'true']);
    expect(env.GIT_CONFIG_KEY_7).toBe('filter.x.clean');
    expect(env.GIT_CONFIG_VALUE_7).toBe('');
    expect(env.GIT_CONFIG_KEY_10).toBe('filter.x.required');
    expect(env.GIT_CONFIG_VALUE_10).toBe('false');
  });
});

describe("git's environment (#614)", () => {
  const outer = {
    PATH: 'C:\\Windows',
    FD_TOKEN: 'a'.repeat(64),
    CLAUDE_CODE_MESSAGING_TOKEN: 'b'.repeat(32),
    git_dir: 'C:\\elsewhere\\.git',
    GIT_WORK_TREE: 'C:\\elsewhere',
    GIT_INDEX_FILE: 'C:\\elsewhere\\.git\\index',
    GIT_CEILING_DIRECTORIES: 'C:\\Users',
  };

  it("keeps no hook token, session variable, or other repo's variable", () => {
    for (const env of [gitEnv(outer), cloneEnv(outer)]) {
      expect(Object.keys(env)).toEqual(expect.arrayContaining(['PATH', 'GIT_CEILING_DIRECTORIES']));
      for (const key of [
        'FD_TOKEN',
        'CLAUDE_CODE_MESSAGING_TOKEN',
        'git_dir',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
      ]) {
        expect(env).not.toHaveProperty(key);
      }
    }
  });

  it('runs git in its own folder, whatever GIT_DIR the daemon inherited', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd-git-env-'));
    const other = await mkdtemp(path.join(os.tmpdir(), 'fd-git-env-other-'));
    const saved = process.env.GIT_DIR;
    try {
      execFileSync('git', ['init', '-q', dir]);
      execFileSync('git', ['init', '-q', other]);
      process.env.GIT_DIR = path.join(other, '.git');
      const { err, stdout } = await spawnGit(dir, ['rev-parse', '--absolute-git-dir'], {
        timeout: 15_000,
        maxBuffer: 1024 * 1024,
      });
      expect(err).toBeNull();
      expect(path.resolve(stdout.trim()).toLowerCase()).toBe(
        path.resolve(dir, '.git').toLowerCase(),
      );
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
      await rm(dir, { recursive: true, force: true });
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('Coalescer', () => {
  it('runs once at a time per key; calls during a run share one next run', async () => {
    const c = new Coalescer<number>();
    let runs = 0;
    const gates: Array<() => void> = [];
    const work = () =>
      new Promise<number>((resolve) => {
        const n = ++runs;
        gates.push(() => resolve(n));
      });
    const first = c.run('repo', work);
    const second = c.run('repo', work);
    const third = c.run('repo', work);
    const other = c.run('other', work);
    await Promise.resolve();
    await Promise.resolve();
    expect(runs).toBe(2); // repo's first run, and other's
    gates[0]?.();
    expect(await first).toBe(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(3); // the one next run for repo
    gates[2]?.();
    expect(await second).toBe(3);
    expect(await third).toBe(3);
    gates[1]?.();
    expect(await other).toBe(2);
  });

  it('starts the next run after a failed one, and starts fresh once idle', async () => {
    const c = new Coalescer<string>();
    let fail = true;
    const work = async () => {
      if (fail) {
        fail = false;
        throw new Error('git failed');
      }
      return 'ok';
    };
    const first = c.run('repo', work);
    const second = c.run('repo', work);
    await expect(first).rejects.toThrow('git failed');
    expect(await second).toBe('ok');
    expect(await c.run('repo', async () => 'later')).toBe('later');
  });
});

let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });

beforeAll(async () => {
  repo = await mkdtemp(path.join(os.tmpdir(), 'fd git repo '));
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'a.txt'), 'one\n');
  await writeFile(path.join(repo, 'old name.txt'), 'rename me\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('checkout', '-q', '-b', 'feat/panel');
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\n');
  git('commit', '-q', '-am', 'feat: two');
  // Staged: an edit and a rename. Unstaged: a further edit. Untracked: a new file.
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
  git('add', 'a.txt');
  git('mv', 'old name.txt', 'new name.txt');
  await writeFile(path.join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\n');
  await writeFile(path.join(repo, 'notes.md'), 'hello\n');
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('a failed git run (#462)', () => {
  it('says which command it was and how it ended', async () => {
    const err = await runGitWrite(repo, [
      'rev-parse',
      '--verify',
      'refs/heads/no-such-branch',
    ]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).run).toEqual({
      args: ['rev-parse', '--verify', 'refs/heads/no-such-branch'],
      code: expect.any(Number),
    });
  });

  it('is in the detailed trace: a write at Info, a read at Debug (#466)', async () => {
    trace.setLevel({ level: 'info', content: false });
    try {
      const since = Date.now();
      await runGitWrite(repo, ['rev-parse', '--verify', 'HEAD']);
      await runGitWrite(repo, ['branch', '-d', 'no-such-branch']).catch(() => {});
      const git = trace.recent(Date.now() - since + 1000).filter((l) => l.c === 'git');
      // Info: only the write, with its arguments and how it ended.
      expect(git.map((l) => l.e)).toEqual(['branch']);
      expect(git[0]?.d).toMatchObject({
        cwd: repo,
        argv: ['branch', '-d', 'no-such-branch'],
        exit: expect.any(Number),
      });
    } finally {
      trace.setLevel(undefined);
    }
  });

  it('counts the paths of a check-ignore in the trace, and lists them at Trace (#708)', async () => {
    const seen = async (level: 'debug' | 'trace') => {
      trace.setLevel({ level });
      const since = Date.now();
      await runGit(repo, ['check-ignore', '--', 'a.txt', 'b.txt']).catch(() => {});
      const all = trace.recent(Date.now() - since + 1000).filter((l) => l.c === 'git');
      trace.setLevel(undefined);
      return all.at(-1)?.d;
    };
    const counted = await seen('debug');
    expect(counted).toMatchObject({ argv: ['check-ignore', '--'], paths: 2 });
    expect(await seen('trace')).toMatchObject({ argv: ['check-ignore', '--', 'a.txt', 'b.txt'] });
  });

  it("knows the daemon's own git writes from its reads", () => {
    expect(isGitWrite(['worktree', 'add', '-b', 'f', 'D:\\wt', 'HEAD'])).toBe(true);
    expect(isGitWrite(['worktree', 'remove', '--force', 'D:\\wt'])).toBe(true);
    expect(isGitWrite(['merge', '--ff-only', 'abc'])).toBe(true);
    expect(isGitWrite(['update-ref', 'refs/heads/main', 'b', 'a'])).toBe(true);
    expect(isGitWrite(['branch', '-d', 'constellation/x/a'])).toBe(true);
    expect(isGitWrite(['worktree', 'list', '--porcelain'])).toBe(false);
    expect(isGitWrite(['branch', '--list'])).toBe(false);
    expect(isGitWrite(['rev-parse', '--show-toplevel'])).toBe(false);
  });
});

describe('GitService', () => {
  const svc = new GitService();

  it('returns null outside a repository', async () => {
    // The temp folder may sit inside a repo (a home folder under git); stop git from looking up.
    const lonely = await mkdtemp(path.join(os.tmpdir(), 'fd no repo '));
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(lonely);
    try {
      expect(await svc.summary(lonely)).toBeNull();
    } finally {
      if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = before;
      await rm(lonely, { recursive: true, force: true });
    }
  });

  it("never runs the command a repo's core.fsmonitor names", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd fsmonitor '));
    const marker = path.join(dir, 'ran.txt');
    const run = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    try {
      run('init', '-q', '-b', 'main');
      await writeFile(path.join(dir, 'a.txt'), 'x\n');
      run('config', 'core.fsmonitor', `echo hit > "${marker.replace(/\\/g, '/')}"`);
      // Plain git runs it, so the check below means something.
      run('status', '--porcelain');
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
      await svc.summary(dir);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never runs a repo's own clean or smudge filter, for queries or worktree add", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd filter '));
    const repo = path.join(dir, 'repo');
    const clean = path.join(dir, 'clean.txt').replace(/\\/g, '/');
    const smudge = path.join(dir, 'smudge.txt').replace(/\\/g, '/');
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
        cwd: repo,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    try {
      await mkdir(repo);
      run('init', '-q', '-b', 'main');
      await writeFile(path.join(repo, '.gitattributes'), '* filter=x\n');
      await writeFile(path.join(repo, 'a.txt'), 'x\n');
      run('add', '.');
      run('commit', '-q', '-m', 'first');
      run('config', 'filter.x.clean', `echo hit >> "${clean}"; cat`);
      run('config', 'filter.x.smudge', `echo hit >> "${smudge}"; cat`);
      run('config', 'filter.x.required', 'true');
      await writeFile(path.join(repo, 'a.txt'), 'y\n');
      // Plain git runs both, so the checks below mean something.
      run('status', '--porcelain');
      run('checkout', '--', 'a.txt');
      expect(existsSync(clean) && existsSync(smudge)).toBe(true);
      await rm(clean);
      await rm(smudge);
      await writeFile(path.join(repo, 'a.txt'), 'z\n');
      await svc.summary(repo);
      await runGitWrite(repo, ['worktree', 'add', '-q', '-b', 'wt', path.join(dir, 'wt')]);
      expect(existsSync(clean)).toBe(false);
      expect(existsSync(smudge)).toBe(false);
      expect(existsSync(path.join(dir, 'wt', 'a.txt'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never runs a repo's own git hooks, even for the daemon's writes", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd hooks '));
    const marker = path.join(dir, 'ran.txt');
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    try {
      run('init', '-q', '-b', 'main');
      await writeFile(path.join(dir, 'a.txt'), 'x\n');
      run('add', '.');
      run('commit', '-q', '-m', 'first');
      const script = `#!/bin/sh\necho hit >> "${marker.replace(/\\/g, '/')}"\n`;
      for (const hook of ['post-checkout', 'post-merge', 'reference-transaction']) {
        await writeFile(path.join(dir, '.git', 'hooks', hook), script, { mode: 0o755 });
      }
      // Plain git runs them, so the checks below mean something.
      run('update-ref', 'refs/heads/plain', 'HEAD');
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
      const tip = run('rev-parse', 'HEAD').trim();
      expect(await execGit(dir, ['update-ref', 'refs/heads/moved', tip])).toMatchObject({
        code: 0,
      });
      expect(await execGit(dir, ['branch', '-d', 'moved'])).toMatchObject({ code: 0 });
      await runGitWrite(dir, ['worktree', 'add', '-b', 'side', path.join(dir, 'side'), 'HEAD']);
      expect(existsSync(path.join(dir, 'side', 'a.txt'))).toBe(true);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never runs a program a repo's own config names to check a commit's signature", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd signature '));
    const repo = path.join(dir, 'repo');
    const marker = path.join(dir, 'ran.txt').replace(/\\/g, '/');
    const run = (input: string | undefined, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
        cwd: repo,
        encoding: 'utf8',
        stdio: 'pipe',
        input,
      });
    try {
      await mkdir(repo);
      run(undefined, 'init', '-q', '-b', 'main');
      await writeFile(path.join(repo, 'a.txt'), 'x\n');
      run(undefined, 'add', '.');
      run(undefined, 'commit', '-q', '-m', 'first');
      // A commit that carries a signature header, whatever it holds.
      const tree = run(undefined, 'rev-parse', 'HEAD^{tree}').trim();
      const parent = run(undefined, 'rev-parse', 'HEAD').trim();
      const body = [
        `tree ${tree}`,
        `parent ${parent}`,
        'author T <t@example.com> 1700000000 +0000',
        'committer T <t@example.com> 1700000000 +0000',
        'gpgsig -----BEGIN PGP SIGNATURE-----',
        ' x',
        ' -----END PGP SIGNATURE-----',
        '',
        'signed',
        '',
      ].join('\n');
      const signed = run(body, 'hash-object', '-t', 'commit', '-w', '--stdin').trim();
      run(undefined, 'update-ref', 'refs/heads/main', signed);
      const program = path.join(dir, 'gpg.sh');
      await writeFile(program, `#!/bin/sh\necho hit >> "${marker}"\nexit 1\n`, { mode: 0o755 });
      run(undefined, 'config', 'log.showSignature', 'true');
      run(undefined, 'config', 'gpg.program', program.replace(/\\/g, '/'));
      // Plain git runs it, so the check below means something.
      run(undefined, 'log', '-1', '--format=%H');
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
      await svc.summary(repo);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never runs a submodule's own clean filter for the status", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd submodule '));
    const lib = path.join(dir, 'lib');
    const top = path.join(dir, 'top');
    const marker = path.join(dir, 'ran.txt').replace(/\\/g, '/');
    const run = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          '-c',
          'protocol.file.allow=always',
          ...args,
        ],
        { cwd, encoding: 'utf8', stdio: 'pipe' },
      );
    try {
      await mkdir(lib);
      await mkdir(top);
      run(lib, 'init', '-q', '-b', 'main');
      await writeFile(path.join(lib, '.gitattributes'), 'a.txt filter=x\n');
      await writeFile(path.join(lib, 'a.txt'), 'x\n');
      run(lib, 'add', '.');
      run(lib, 'commit', '-q', '-m', 'first');
      run(top, 'init', '-q', '-b', 'main');
      run(top, 'submodule', '--quiet', 'add', lib.replace(/\\/g, '/'), 'sub');
      run(top, 'commit', '-q', '-m', 'sub');
      const config = path.join(top, '.git', 'modules', 'sub', 'config');
      execFileSync('git', [
        'config',
        '-f',
        config,
        'filter.x.clean',
        `echo hit >> "${marker}"; cat`,
      ]);
      const touch = async () => {
        const later = new Date(Date.now() + 5000);
        await writeFile(path.join(top, 'sub', 'a.txt'), 'x\n');
        await utimes(path.join(top, 'sub', 'a.txt'), later, later);
      };
      await touch();
      // Plain git runs it, so the check below means something.
      run(top, 'status', '--porcelain');
      expect(existsSync(marker)).toBe(true);
      await rm(marker);
      await touch();
      await svc.summary(top);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('summarizes branch, changes, and the commits not on main', async () => {
    const s = await svc.summary(repo);
    expect(s?.status).toMatchObject({ branch: 'feat/panel', detached: false, upstream: null });
    expect(s?.status.staged).toEqual(
      expect.arrayContaining([
        { path: 'a.txt', kind: 'modified' },
        { path: 'new name.txt', kind: 'renamed', origPath: 'old name.txt' },
      ]),
    );
    expect(s?.status.unstaged).toEqual([
      { path: 'a.txt', kind: 'modified' },
      { path: 'notes.md', kind: 'untracked' },
    ]);
    expect(s?.base).toBe('main');
    expect(s?.ahead).toBe(true);
    expect(s?.commits.map((c) => c.subject)).toEqual(['feat: two']);
  });

  it('reuses a folder\'s repo root for a short while, but never "not a repo"', async () => {
    let clock = 0;
    let lookups = 0;
    let isRepo = true;
    const fake: RunGit = async (_cwd, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') {
        lookups++;
        if (!isRepo) throw new Error('not a git repository');
        return `${repo}\n`;
      }
      if (args[0] === 'status' && isRepo) return '# branch.head main\0';
      throw new Error('not in this test');
    };
    const svc = new GitService(fake, undefined, () => clock);
    const root = path.normalize(repo);
    expect(await Promise.all([svc.cachedRoot(repo), svc.cachedRoot(repo)])).toEqual([root, root]);
    expect((await svc.summary(repo))?.status.branch).toBe('main');
    expect(lookups).toBe(1);
    clock += ROOT_REUSE_MS;
    expect(await svc.cachedRoot(repo)).toBe(root);
    expect(lookups).toBe(2);

    // The folder stops being a repo inside the window: the summary asks again and says so.
    isRepo = false;
    expect(await svc.summary(repo)).toBeNull();
    expect(lookups).toBe(3);
    expect(await svc.cachedRoot(repo)).toBeNull();
    isRepo = true;
    expect(await svc.cachedRoot(repo)).toBe(root);
  });

  it('caps each change list and counts every change in the totals', async () => {
    const many = MAX_LISTED_CHANGES + 7;
    const status = Array.from({ length: many }, (_, i) => `? new ${i}.txt`).join('\0');
    const fake: RunGit = async (_cwd, args) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return `${repo}\n`;
      if (args[0] === 'status') return `# branch.head main\0${status}\0`;
      throw new Error('not in this test');
    };
    const s = await new GitService(fake).summary(repo);
    expect(s?.status.unstaged).toHaveLength(MAX_LISTED_CHANGES);
    expect(s?.status.unstaged[0]).toEqual({ path: 'new 0.txt', kind: 'untracked' });
    expect(s?.totals).toEqual({ staged: 0, unstaged: many, branchFiles: 0 });
  });

  it('gives both sides of unstaged, staged, and commit diffs', async () => {
    const s = await svc.summary(repo);
    const root = s?.root as string;
    expect(await svc.diff(root, { kind: 'unstaged', path: 'a.txt' })).toEqual({
      original: { text: 'one\ntwo\nthree\n' },
      modified: { text: 'one\ntwo\nthree\nfour\n' },
    });
    expect(await svc.diff(root, { kind: 'staged', path: 'a.txt' })).toEqual({
      original: { text: 'one\ntwo\n' },
      modified: { text: 'one\ntwo\nthree\n' },
    });
    expect(
      await svc.diff(root, { kind: 'staged', path: 'new name.txt', origPath: 'old name.txt' }),
    ).toEqual({ original: { text: 'rename me\n' }, modified: { text: 'rename me\n' } });
    expect(await svc.diff(root, { kind: 'unstaged', path: 'notes.md' })).toEqual({
      original: { text: '' },
      modified: { text: 'hello\n' },
    });

    const sha = s?.commits[0]?.sha as string;
    expect(await svc.commitFiles(root, sha)).toEqual([{ path: 'a.txt', kind: 'modified' }]);
    expect(await svc.diff(root, { kind: 'commit', sha, path: 'a.txt' })).toEqual({
      original: { text: 'one\n' },
      modified: { text: 'one\ntwo\n' },
    });
  });

  it('refuses paths outside the repo and bad commit ids', async () => {
    const root = (await svc.root(repo)) as string;
    await expect(svc.diff(root, { kind: 'unstaged', path: '../secret' })).rejects.toThrow(
      RequestError,
    );
    await expect(svc.commitFiles(root, 'HEAD; rm')).rejects.toThrow(GitError);
    // A well-formed id git does not know fails in git itself, with git's message (a 400).
    const unknown = svc.commitFiles(root, 'deadbeef');
    await expect(unknown).rejects.toThrow(GitError);
    await expect(unknown).rejects.toThrow(/deadbeef/);
    await expect(unknown).rejects.not.toThrow(/Command failed/);
    for (const bad of ['C:\\Windows\\win.ini', '/etc/passwd', 'a/../../b', '']) {
      expect(() => checkRelative(bad)).toThrow(RequestError);
    }
    expect(() => checkRelative('src/dir with space/file.ts')).not.toThrow();
  });

  it('never follows a link out of the repo for an unstaged diff', async () => {
    const root = (await svc.root(repo)) as string;
    const outside = await mkdtemp(path.join(os.tmpdir(), 'fd git outside '));
    await writeFile(path.join(outside, 'secret.txt'), 'top secret\n');
    // A junction needs no admin rights on Windows.
    await symlink(outside, path.join(repo, 'escape'), 'junction');
    try {
      await expect(svc.diff(root, { kind: 'unstaged', path: 'escape/secret.txt' })).rejects.toThrow(
        /outside/,
      );
    } finally {
      await rm(path.join(repo, 'escape'), { force: true, recursive: false }).catch(() => {});
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('isInside', () => {
  it('works for a drive root and does not match a sibling with the same prefix', () => {
    const driveRoot = path.parse(os.tmpdir()).root;
    expect(isInside(path.join(driveRoot, 'repo', 'a.txt'), driveRoot)).toBe(true);
    expect(isInside(driveRoot, driveRoot)).toBe(true);
    const repoDir = path.join(driveRoot, 'repo');
    expect(isInside(path.join(driveRoot, 'repo two', 'a.txt'), repoDir)).toBe(false);
    expect(isInside(path.join(driveRoot, 'other'), repoDir)).toBe(false);
    expect(isInside(path.join(repoDir, '..notes.md'), repoDir)).toBe(true);
    expect(isInside(path.join(repoDir, '..', 'x'), repoDir)).toBe(false);
  });
});

describe('GitService branch changes', () => {
  const svc = new GitService();
  let stacked: string;
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: stacked,
      encoding: 'utf8',
    });

  // main <- develop (dev.txt) <- feature (feat.txt, and a rename of keep me.txt).
  beforeAll(async () => {
    stacked = await mkdtemp(path.join(os.tmpdir(), 'fd git stacked '));
    run('init', '-q', '-b', 'main');
    await writeFile(path.join(stacked, 'keep me.txt'), 'kept\n');
    run('add', '.');
    run('commit', '-q', '-m', 'first');
    run('checkout', '-q', '-b', 'develop');
    await writeFile(path.join(stacked, 'dev.txt'), 'dev\n');
    run('add', '.');
    run('commit', '-q', '-m', 'dev');
    run('checkout', '-q', '-b', 'feature');
    await writeFile(path.join(stacked, 'feat.txt'), 'feat\n');
    run('mv', 'keep me.txt', 'moved.txt');
    run('add', '.');
    run('commit', '-q', '-m', 'feat');
  });

  afterAll(async () => {
    await rm(stacked, { recursive: true, force: true });
  });

  it("lists every file the branch changed since main's merge base by default", async () => {
    const s = await svc.summary(stacked);
    expect(s?.base).toBe('main');
    expect(s?.commits.map((c) => c.subject)).toEqual(['feat', 'dev']);
    expect(s?.mergeBase).toBe(run('rev-parse', 'main').trim());
    expect(s?.branchFiles).toEqual(
      expect.arrayContaining([
        { path: 'dev.txt', kind: 'added' },
        { path: 'feat.txt', kind: 'added' },
        { path: 'moved.txt', kind: 'renamed', origPath: 'keep me.txt' },
      ]),
    );
    expect(s?.branchFiles).toHaveLength(3);
  });

  it('compares against the launch base when there is one', async () => {
    const s = await svc.summary(stacked, 'develop');
    expect(s?.base).toBe('develop');
    expect(s?.commits.map((c) => c.subject)).toEqual(['feat']);
    expect(s?.mergeBase).toBe(run('rev-parse', 'develop').trim());
    expect(s?.branchFiles.map((f) => f.path).sort()).toEqual(['feat.txt', 'moved.txt']);
  });

  it('falls back to the default base for a missing or malformed launch base', async () => {
    expect((await svc.summary(stacked, 'gone'))?.base).toBe('main');
    expect((await svc.summary(stacked, '--output=x'))?.base).toBe('main');
  });

  it('has no branch changes on the base branch itself', async () => {
    const s = await svc.summary(stacked, 'feature');
    expect(s).toMatchObject({ ahead: false, mergeBase: null, branchFiles: [] });
  });

  it('diffs a file from the merge base to HEAD', async () => {
    const s = await svc.summary(stacked, 'develop');
    const root = s?.root as string;
    const base = s?.mergeBase as string;
    expect(await svc.diff(root, { kind: 'branch', base, path: 'feat.txt' })).toEqual({
      original: { text: '' },
      modified: { text: 'feat\n' },
    });
    expect(
      await svc.diff(root, { kind: 'branch', base, path: 'moved.txt', origPath: 'keep me.txt' }),
    ).toEqual({ original: { text: 'kept\n' }, modified: { text: 'kept\n' } });
  });
});

describe('GitService merge commits (#372)', () => {
  const svc = new GitService();
  let merged: string;
  const run = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: merged,
      encoding: 'utf8',
    });

  // main: a.txt, then c.txt; feat: b.txt; then feat merged into main with a merge commit.
  beforeAll(async () => {
    merged = await mkdtemp(path.join(os.tmpdir(), 'fd git merged '));
    run('init', '-q', '-b', 'main');
    await writeFile(path.join(merged, 'a.txt'), 'a\n');
    run('add', '.');
    run('commit', '-q', '-m', 'first');
    run('checkout', '-q', '-b', 'feat');
    await writeFile(path.join(merged, 'b file.txt'), 'b\n');
    run('add', '.');
    run('commit', '-q', '-m', 'feat');
    run('checkout', '-q', 'main');
    await writeFile(path.join(merged, 'c.txt'), 'c\n');
    run('add', '.');
    run('commit', '-q', '-m', 'main');
    run('merge', '-q', '--no-edit', 'feat');
  });

  afterAll(async () => {
    await rm(merged, { recursive: true, force: true });
  });

  it('lists the files a merge brought into its first parent', async () => {
    const sha = run('rev-parse', 'HEAD').trim();
    expect(run('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ')).toHaveLength(3);
    expect(await svc.commitFiles(merged, sha)).toEqual([{ path: 'b file.txt', kind: 'added' }]);
    expect(await svc.diff(merged, { kind: 'commit', sha, path: 'b file.txt' })).toEqual({
      original: { text: '' },
      modified: { text: 'b\n' },
    });
  });

  it('still lists the files of an ordinary commit and of the root commit', async () => {
    expect(await svc.commitFiles(merged, run('rev-parse', 'HEAD^1').trim())).toEqual([
      { path: 'c.txt', kind: 'added' },
    ]);
    expect(await svc.commitFiles(merged, run('rev-parse', 'HEAD^2').trim())).toEqual([
      { path: 'b file.txt', kind: 'added' },
    ]);
    expect(
      await svc.commitFiles(merged, run('rev-list', '--max-parents=0', 'HEAD').trim()),
    ).toEqual([{ path: 'a.txt', kind: 'added' }]);
  });
});

describe('branches (#246)', () => {
  it("lists a repo's local branches, from a folder inside it", async () => {
    const branches = await new GitService().branches(repo);
    expect([...branches].sort()).toEqual(['feat/panel', 'main']);
  });

  it('reads full ref names as branch names, local first, without a remote HEAD', () => {
    const refs = [
      'refs/remotes/origin/HEAD',
      'refs/remotes/origin/main',
      'refs/heads/feat/panel',
      'refs/heads/main',
      'refs/tags/v1',
      '',
    ].join('\n');
    expect(branchNames(refs)).toEqual(['feat/panel', 'main', 'origin/main']);
  });
});

describe('GitService.prBranch (#643)', () => {
  it('throws when git was ended at its time limit, not when it answered no (#782)', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd pr late '));
    const late = failedRun(['rev-parse'], { message: 'killed', code: null, signal: 'SIGTERM' }, '');
    const no = failedRun(
      ['rev-parse'],
      { message: 'no', code: 128 },
      'fatal: not a git repository',
    );
    try {
      execFileSync('git', ['init', '-q', dir]);
      const answer = (fail: (args: string[]) => Error | null) =>
        new GitService(async (_cwd, args) => {
          const err = fail(args);
          if (err) throw err;
          return `${dir}\nabc\nmain\n`;
        }).prBranch(dir);
      await expect(answer(() => late)).rejects.toBe(late);
      expect(await answer(() => no)).toBeNull();
      // Nor is a default branch git was too slow to name taken for one with a pull request.
      await expect(answer((a) => (a.includes('origin/HEAD') ? late : null))).rejects.toBe(late);
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('says which branch and commit a folder is on, and whether it is the default one', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fd pr branch '));
    const run = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=test@example.com', ...args], {
        cwd: dir,
        encoding: 'utf8',
      }).trim();
    const svc = new GitService();
    try {
      run('init', '-q', '-b', 'main');
      // No commit yet: nothing to have a pull request.
      expect(await svc.prBranch(dir)).toBeNull();
      run('commit', '-q', '--allow-empty', '-m', 'first');
      const commit = run('rev-parse', 'HEAD');
      const root = await svc.root(dir);
      expect(await svc.prBranch(dir)).toEqual({ root, branch: 'main', commit, isDefault: true });
      run('checkout', '-q', '-b', 'feat/main');
      expect(await svc.prBranch(dir)).toEqual({
        root,
        branch: 'feat/main',
        commit,
        isDefault: false,
      });
      run('checkout', '-q', '--detach');
      expect(await svc.prBranch(dir)).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});

describe('GitService.pr (#490)', () => {
  it('asks gh again once another branch is checked out', async () => {
    let branch = 'feature-a';
    const run: RunGit = async (_cwd, args) => {
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return `${branch}\n`;
      throw new Error(`unexpected: ${args.join(' ')}`);
    };
    const asked: string[] = [];
    const svc = new GitService(
      run,
      new PrCache(async () => {
        asked.push(branch);
        return { pr: null };
      }),
    );
    await svc.pr('C:\\repo');
    await svc.pr('C:\\repo');
    branch = 'feature-b';
    await svc.pr('C:\\repo');
    expect(asked).toEqual(['feature-a', 'feature-b']);
  });
});

describe('GitService.glance (#729)', () => {
  /** A repo whose git takes as long as `gate` says. */
  const repoWith = (gate: () => Promise<void>) => {
    const run: RunGit = async (_cwd, args) => {
      await gate();
      if (args[1] === '--show-toplevel') return 'C:/repo\n';
      if (args[0] === 'status') return '# branch.head main\0';
      throw new Error('nothing there');
    };
    let clock = 0;
    const svc = new GitService(run, undefined, () => clock);
    return { svc, pass: (ms: number) => (clock += ms) };
  };

  it('answers without a slow git, then with the last summary and its age', async () => {
    let slow: Promise<void> | null = null;
    const { svc, pass } = repoWith(async () => slow ?? undefined);
    let open = () => {};
    slow = new Promise((resolve) => (open = resolve));
    const missing = await svc.glance('C:\\repo', undefined, 20);
    expect(missing.git).toBeNull();
    expect(missing.note).toMatch(/slow.*missing/);
    // Git goes on, and the next look has what it read.
    open();
    slow = null;
    const fresh = await svc.glance('C:\\repo', undefined, 5000);
    expect(fresh.git?.status.branch).toBe('main');
    expect(fresh.note).toBeUndefined();
    pass(90_000);
    slow = new Promise(() => {});
    const older = await svc.glance('C:\\repo', undefined, 20);
    expect(older.git).toEqual(fresh.git);
    expect(older.note).toMatch(/from 90 s ago/);
    // Another base is another summary.
    expect((await svc.glance('C:\\repo', 'main', 20)).git).toBeNull();
  });

  it('tells a folder in no repo from a git that fails', async () => {
    const none = new GitService(async () => {
      throw new Error('not a repo');
    });
    expect(await none.glance('C:\\x')).toEqual({ git: null });
    const broken = new GitService(async (_cwd, args) => {
      if (args[1] === '--show-toplevel') return 'C:/repo\n';
      throw new Error('git broke');
    });
    const { git, note } = await broken.glance('C:\\repo');
    expect([git, /failed/.test(note ?? '')]).toEqual([null, true]);
  });
});

describe('a folder that is no project (#727)', () => {
  it('is in no repo, whatever holds it, and git is not asked', async () => {
    const asked: string[] = [];
    const own = 'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector\\assistant';
    const svc = new GitService(
      async (cwd) => {
        asked.push(cwd);
        return 'C:/Users/Jane Doe\n';
      },
      undefined,
      undefined,
      (cwd) => isInside(cwd, own),
    );
    expect(await svc.root(own)).toBeNull();
    expect(await svc.cachedRoot(own)).toBeNull();
    expect(await svc.summary(own)).toBeNull();
    expect(await svc.prBranch(own)).toBeNull();
    expect(asked).toEqual([]);
    expect(await svc.root('C:\\Users\\Jane Doe\\notes')).toBe('C:\\Users\\Jane Doe');
  });
});
