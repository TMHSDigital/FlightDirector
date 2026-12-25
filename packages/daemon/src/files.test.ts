import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIND_LINE, MAX_IMAGE_BYTES } from '@fd/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RequestError } from './errors.js';
import {
  decorate,
  FileService,
  grepExec,
  type NamesExec,
  namesExec,
  parseGrep,
  type WriteBytes,
  walkFiles,
} from './files.js';
import { GitService, type RunGit, runGit } from './git.js';

describe('decorate', () => {
  const changes = [
    { path: 'src/app.ts', kind: 'modified' as const },
    { path: 'src/deep/new.ts', kind: 'added' as const },
    { path: 'README.md', kind: 'modified' as const },
    { path: 'notes/', kind: 'untracked' as const },
    { path: 'src/conflict.ts', kind: 'conflicted' as const },
  ];

  it('marks files with their status and folders with the most serious change inside', () => {
    const root = decorate('', changes);
    expect(root.get('README.md')).toBe('modified');
    expect(root.get('src')).toBe('conflicted');
    expect(root.get('notes')).toBe('untracked');
    expect(root.has('package.json')).toBe(false);

    const src = decorate('src', changes);
    expect(src.get('app.ts')).toBe('modified');
    expect(src.get('deep')).toBe('added');
  });

  it('marks everything inside an untracked folder as untracked', () => {
    const inside = decorate('notes/drafts', changes);
    expect(inside.get('*')).toBe('untracked');
  });
});

let base: string;
let repo: string;
let outside: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });

beforeAll(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'fd files '));
  repo = path.join(base, 'my repo');
  outside = path.join(base, 'outside');
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  mkdirSync(path.join(repo, 'node_modules', 'left-pad'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'nope\n');
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(repo, 'README.md'), '# Repo\n');
  writeFileSync(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 2;\n');
  mkdirSync(path.join(repo, 'drafts'));
  writeFileSync(path.join(repo, 'drafts', 'idea.md'), 'idea\n');
  writeFileSync(path.join(repo, 'logo.bin'), Buffer.from([0, 1, 2, 3]));
  // A junction (no admin rights needed on Windows) that leads out of the repo.
  symlinkSync(outside, path.join(repo, 'escape'), 'junction');
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('FileService', () => {
  const files = new FileService(new GitService());

  it('shows the first hits when git grep prints more than the buffer, a long line included (#420)', async () => {
    const big = mkdtempSync(path.join(os.tmpdir(), 'fd find big '));
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: big });
      writeFileSync(path.join(big, 'many.txt'), 'the line\n'.repeat(2000));
      writeFileSync(path.join(big, 'wide.txt'), `${'the '.repeat(50_000)}\n`);
      // 20 hits a file, 9 bytes each, and one 200 KB line: far past a 4 KB buffer.
      const small = new FileService(
        new GitService(),
        undefined,
        undefined,
        undefined,
        grepExec(4096),
      );
      const found = await small.find(big, 'the', false);
      expect(found.truncated).toBe(true);
      expect(found.hits.length).toBeGreaterThan(0);
      expect(found.hits.every((h) => h.text.length <= FIND_LINE + 3)).toBe(true);
    } finally {
      // The git grep cut off at the buffer can hold the folder a moment after it is killed, and
      // Windows refuses the delete meanwhile (EPERM) under a loaded run.
      rmSync(big, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  it('keeps the first hit, cut, when it is one line longer than the buffer (#471)', async () => {
    const wide = mkdtempSync(path.join(os.tmpdir(), 'fd find wide '));
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: wide });
      writeFileSync(path.join(wide, 'wide.txt'), `${'the '.repeat(50_000)}\n`);
      const small = new FileService(
        new GitService(),
        undefined,
        undefined,
        undefined,
        grepExec(4096),
      );
      const found = await small.find(wide, 'the', false);
      expect(found.truncated).toBe(true);
      expect(found.hits).toEqual([
        { path: 'wide.txt', line: 1, text: `${'the '.repeat(50_000).slice(0, FIND_LINE)}...` },
      ]);
    } finally {
      // git was stopped for its output and can hold .git a moment longer: a temp folder that is
      // slow to go is not this test's failure (#661).
      try {
        rmSync(wide, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      } catch {}
    }
  });

  it('finds text in tracked and untracked files, not ignored or binary ones (#347)', async () => {
    const found = await files.find(repo, 'EXPORT const', false);
    expect(found).toMatchObject({ repo: true, truncated: false });
    expect(found.hits).toEqual([{ path: 'src/app.ts', line: 1, text: 'export const a = 2;' }]);
    // Untracked counts; node_modules is ignored; logo.bin is binary.
    expect((await files.find(repo, 'idea', false)).hits.map((h) => h.path)).toEqual([
      'drafts/idea.md',
    ]);
    expect((await files.find(repo, 'module.exports', false)).hits).toEqual([]);
    // Match case, and a query git could take for an option or a pattern is only text.
    expect((await files.find(repo, 'EXPORT const', true)).hits).toEqual([]);
    expect((await files.find(repo, '--version', false)).hits).toEqual([]);
    expect((await files.find(repo, 'a = [12]', false)).hits).toEqual([]);
    expect(await files.find(outside, 'nope', false)).toMatchObject({ repo: false, hits: [] });
  });

  it('lists a folder: folders first, git colors, ignored dimmed, links out marked, no .git', async () => {
    const listing = await files.list(repo, '');
    expect(listing.root).toBe(path.normalize(repo));
    const byName = Object.fromEntries(listing.entries.map((e) => [e.name, e]));
    expect(listing.entries.map((e) => e.name)).toEqual([
      'drafts',
      'escape',
      'node_modules',
      'src',
      '.gitignore',
      'logo.bin',
      'README.md',
    ]);
    expect(byName.src).toMatchObject({ kind: 'dir', status: 'modified', ignored: false });
    expect(byName.drafts).toMatchObject({ kind: 'dir', status: 'untracked' });
    expect(byName.node_modules).toMatchObject({ kind: 'dir', ignored: true, status: null });
    expect(byName.escape).toMatchObject({ kind: 'outside' });
    expect(byName['README.md']).toMatchObject({ kind: 'file', status: null, path: 'README.md' });
  });

  it('lists inside folders, and everything in an ignored folder is ignored', async () => {
    const src = await files.list(repo, 'src');
    expect(src.entries).toEqual([
      { name: 'app.ts', path: 'src/app.ts', kind: 'file', ignored: false, status: 'modified' },
    ]);
    const nm = await files.list(repo, 'node_modules');
    expect(nm.entries[0]).toMatchObject({ name: 'left-pad', ignored: true });
    const drafts = await files.list(repo, 'drafts');
    expect(drafts.entries[0]).toMatchObject({ name: 'idea.md', status: 'untracked' });
  });

  it('dims ignored files in a folder whose names add up past one command line', async () => {
    // 210 names of 170 characters: 200 of them at once is over the 32,767 Windows allows.
    const long = path.join(repo, 'long');
    mkdirSync(long);
    try {
      writeFileSync(path.join(long, '.gitignore'), '*.tmp\n');
      for (let i = 0; i < 210; i++) {
        writeFileSync(path.join(long, `${'x'.repeat(162)}${String(i).padStart(4, '0')}.tmp`), '');
      }
      const listed = await files.list(repo, 'long');
      const tmp = listed.entries.filter((e) => e.name.endsWith('.tmp'));
      expect(tmp).toHaveLength(210);
      expect(tmp.filter((e) => !e.ignored)).toEqual([]);
      expect(listed.entries.find((e) => e.name === '.gitignore')).toMatchObject({ ignored: false });
    } finally {
      rmSync(long, { recursive: true, force: true });
    }
  });

  it('reads files as text, flags binaries, and refuses anything outside the root', async () => {
    expect(await files.read(repo, 'src/app.ts')).toEqual({
      text: 'export const a = 2;\n',
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(await files.read(repo, 'logo.bin')).toEqual({ binary: true });
    await expect(files.read(repo, 'escape/secret.txt')).rejects.toThrow(RequestError);
    await expect(files.list(repo, 'escape')).rejects.toThrow(RequestError);
    await expect(files.read(repo, '../outside/secret.txt')).rejects.toThrow(RequestError);
    await expect(files.read(repo, 'src')).rejects.toThrow(RequestError);
  });

  it('serves a picture by its extension, and refuses other files and anything outside (#644)', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    writeFileSync(path.join(repo, 'shot.PNG'), png);
    expect(await files.image(repo, 'shot.PNG')).toEqual({ type: 'image/png', bytes: png });
    await expect(files.image(repo, 'logo.bin')).rejects.toThrow(
      /does not show this kind of picture/,
    );
    await expect(files.image(repo, 'src/app.ts')).rejects.toThrow(RequestError);
    await expect(files.image(repo, '../outside/x.png')).rejects.toThrow(RequestError);
    writeFileSync(path.join(repo, 'huge.png'), Buffer.alloc(MAX_IMAGE_BYTES + 1));
    await expect(files.image(repo, 'huge.png')).rejects.toThrow(/too large/);
  });

  it('answers unchanged for a known hash until the file changes, never for a fresh write', async () => {
    const file = path.join(repo, 'settled.txt');
    const old = new Date(Date.now() - 60_000);
    writeFileSync(file, 'first\n');
    utimesSync(file, old, old);
    const read = await files.read(repo, 'settled.txt');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    expect(await files.read(repo, 'settled.txt', read.hash)).toEqual({ unchanged: true });
    expect(await files.read(repo, 'settled.txt', '0'.repeat(64))).toMatchObject({
      text: 'first\n',
    });

    // Same size, new content: the new modified time gives it away.
    writeFileSync(file, 'other\n');
    expect(await files.read(repo, 'settled.txt', read.hash)).toMatchObject({ text: 'other\n' });
    // Written just now, so its time may not show a second write: read in full every time.
    const fresh = await files.read(repo, 'settled.txt');
    if (!('text' in fresh) || !fresh.hash) throw new Error('expected text with a hash');
    expect(await files.read(repo, 'settled.txt', fresh.hash)).toMatchObject({ text: 'other\n' });
    rmSync(file);
  });

  it('runs one git status for folders listed together, and a new one later', async () => {
    let statuses = 0;
    let clock = 1000;
    const counting: RunGit = (cwd, args) => {
      if (args[0] === 'status') statuses++;
      return runGit(cwd, args);
    };
    const counted = new FileService(new GitService(), counting, () => clock);
    const lists = await Promise.all(
      ['', 'src', 'drafts', 'node_modules'].map((d) => counted.list(repo, d)),
    );
    expect(lists[1]?.entries[0]).toMatchObject({ name: 'app.ts', status: 'modified' });
    expect(statuses).toBe(1);
    clock += 1000;
    await counted.list(repo, 'src');
    expect(statuses).toBe(2);
  });

  it('asks git what is ignored again only when the folder or an ignore file changed (#293)', async () => {
    let checks = 0;
    let clock = 1000;
    const counting: RunGit = (cwd, args) => {
      if (args.includes('check-ignore')) checks++;
      return runGit(cwd, args);
    };
    const counted = new FileService(new GitService(), counting, () => clock);
    const first = await counted.list(repo, '');
    const asked = checks;
    expect(asked).toBeGreaterThan(0);
    clock += 1000;
    const again = await counted.list(repo, '');
    expect(checks).toBe(asked);
    expect(again.entries.map((e) => [e.name, e.ignored])).toEqual(
      first.entries.map((e) => [e.name, e.ignored]),
    );
    // A new entry in the folder is asked about.
    const extra = path.join(repo, 'extra-293.txt');
    writeFileSync(extra, 'x');
    try {
      clock += 1000;
      await counted.list(repo, '');
      expect(checks).toBeGreaterThan(asked);
    } finally {
      rmSync(extra);
    }
  });

  it('asks again when a file is added to the index of a linked worktree (#500)', async () => {
    const tree = path.join(path.dirname(repo), 'linked tree 500');
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'linked-500', tree], { cwd: repo });
    try {
      writeFileSync(path.join(tree, '.gitignore'), '*.log\n');
      writeFileSync(path.join(tree, 'kept.log'), 'x');
      let clock = 1000;
      const listed = new FileService(new GitService(), runGit, () => clock);
      const ignored = async () =>
        (await listed.list(tree, '')).entries.find((e) => e.name === 'kept.log')?.ignored;
      expect(await ignored()).toBe(true);
      // Added anyway: the worktree's own index (in .git\worktrees\<name>) changes.
      execFileSync('git', ['add', '-f', 'kept.log'], { cwd: tree });
      clock += 1000;
      expect(await ignored()).toBe(false);
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', tree], { cwd: repo });
    }
  });

  it('never shares a slow status run that started before a later change', async () => {
    let statuses = 0;
    let clock = 1000;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow: RunGit = async (cwd, args) => {
      if (args[0] !== 'status') return runGit(cwd, args);
      statuses++;
      started();
      const out = await runGit(cwd, args);
      // The run takes 2 s of clock time, longer than GitWatch's debounce.
      clock += 2000;
      return out;
    };
    const counted = new FileService(new GitService(), slow, () => clock);
    const first = counted.list(repo, 'src');
    await firstStarted;
    // The watcher's refresh for a change made just after the first run started.
    clock += 500;
    await Promise.all([first, counted.list(repo, 'src')]);
    expect(statuses).toBe(2);
  });

  it('works in a folder outside any repo, with no git colors', async () => {
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = base;
    try {
      const listing = await files.list(outside, '');
      expect(listing.entries).toEqual([
        { name: 'secret.txt', path: 'secret.txt', kind: 'file', ignored: false, status: null },
      ]);
    } finally {
      if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = before;
    }
  });
});

describe('FileService.names', () => {
  const files = new FileService(new GitService());

  it('lists tracked and untracked files in a repo, never ignored ones', async () => {
    const { root, paths, truncated } = await files.names(path.join(repo, 'src'));
    expect(root).toBe(path.normalize(repo));
    expect(truncated).toBe(false);
    expect(paths).toEqual(
      expect.arrayContaining([
        '.gitignore',
        'README.md',
        'src/app.ts',
        'drafts/idea.md',
        'logo.bin',
      ]),
    );
    expect(paths.some((p) => p.startsWith('node_modules/'))).toBe(false);
  });

  it('shows the names that came when git is stopped at its buffer, not an error (#570)', async () => {
    const full = (await files.names(repo)).paths;
    // A buffer that holds a few names: git is stopped part way through the tracked files.
    const small = new FileService(
      new GitService(),
      undefined,
      undefined,
      undefined,
      undefined,
      namesExec(24),
    );
    const { paths, truncated } = await small.names(repo);
    expect(truncated).toBe(true);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.length).toBeLessThan(full.length);
    // Never a name cut short.
    for (const p of paths) expect(full).toContain(p);
  });

  it('lists tracked files first, and stops once a list was cut (#570)', async () => {
    const asked: string[][] = [];
    const exec: NamesExec = async (_cwd, args) => {
      asked.push(args);
      return { stdout: 'a.ts\0b.ts\0c.t', cut: true };
    };
    const cutting = new FileService(
      new GitService(),
      undefined,
      undefined,
      undefined,
      undefined,
      exec,
    );
    expect(await cutting.names(repo)).toEqual({
      root: path.normalize(repo),
      paths: ['a.ts', 'b.ts'],
      truncated: true,
    });
    expect(asked).toEqual([['ls-files', '-z', '--cached']]);
  });

  describe('when untracked files are slow to list (#683)', () => {
    const slow = (others: (n: number) => ReturnType<NamesExec>) => {
      const asked: string[] = [];
      const clock = { now: 0 };
      const service = new FileService(
        new GitService(),
        undefined,
        () => clock.now,
        undefined,
        undefined,
        async (_cwd, args) => {
          asked.push(args[2] as string);
          if (args[2] === '--cached') return { stdout: 'a.ts\0b.ts\0', cut: false };
          return others(asked.filter((a) => a === '--others').length);
        },
        20,
      );
      return { service, asked, clock };
    };

    it('shows the tracked ones when git is stopped with nothing printed', async () => {
      const { service } = slow(async () => {
        throw new Error('git ls-files was stopped');
      });
      expect(await service.names(repo)).toMatchObject({ paths: ['a.ts', 'b.ts'], truncated: true });
    });

    it('does not wait for them, lists them once, and shows them when they are there', async () => {
      let finish: (stdout: string) => void = () => {};
      const { service, asked, clock } = slow(
        () => new Promise((r) => (finish = (stdout) => r({ stdout, cut: false }))),
      );
      const partial = { paths: ['a.ts', 'b.ts'], truncated: true };
      expect(await service.names(repo)).toMatchObject(partial);
      expect(await service.names(repo)).toMatchObject(partial);
      clock.now = 9_000;
      finish('new.ts\0');
      const whole = { paths: ['a.ts', 'b.ts', 'new.ts'], truncated: false };
      expect(await service.names(repo)).toMatchObject(whole);
      clock.now += 60_000;
      expect(await service.names(repo)).toMatchObject(whole);
      expect(asked.filter((a) => a === '--others')).toHaveLength(1);
      // Old by now, so they are listed again.
      clock.now += 5 * 60_000;
      expect(await service.names(repo)).toMatchObject(partial);
      expect(asked.filter((a) => a === '--others')).toHaveLength(2);
    });

    it('lists them anew each time in a repo where that is quick', async () => {
      const { service } = slow(async (n) => ({ stdout: `new${n}.ts\0`, cut: false }));
      expect((await service.names(repo)).paths).toContain('new1.ts');
      expect((await service.names(repo)).paths).toContain('new2.ts');
    });
  });

  it('walks a folder outside any repo, skipping node_modules and .git', async () => {
    const plain = path.join(base, 'plain folder');
    mkdirSync(path.join(plain, 'src', 'deep'), { recursive: true });
    mkdirSync(path.join(plain, 'node_modules', 'x'), { recursive: true });
    mkdirSync(path.join(plain, '.git'));
    writeFileSync(path.join(plain, 'src', 'deep', 'a.ts'), '');
    writeFileSync(path.join(plain, 'b.md'), '');
    writeFileSync(path.join(plain, 'node_modules', 'x', 'index.js'), '');
    writeFileSync(path.join(plain, '.git', 'HEAD'), '');
    expect(await walkFiles(plain, 100)).toEqual(['b.md', 'src/deep/a.ts']);
    expect(await walkFiles(plain, 1)).toEqual(['b.md']);
    const before = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = base;
    try {
      expect(await files.names(plain)).toEqual({
        root: path.resolve(plain),
        paths: ['b.md', 'src/deep/a.ts'],
        truncated: false,
      });
    } finally {
      if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = before;
    }
  });
});

describe('FileService.write', () => {
  const files = new FileService(new GitService());
  // The repo is shared with every describe in this file: put back what these tests save, so the
  // others see the fixture whatever order they run in (#566).
  afterEach(() => {
    writeFileSync(path.join(repo, 'README.md'), '# Repo\n');
    writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 2;\n');
  });

  it('saves when the file is unchanged since it was read, and returns the new hash', async () => {
    const read = await files.read(repo, 'README.md');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    const saved = await files.write(repo, 'README.md', '# Repo, edited\n', read.hash);
    expect(saved).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await files.read(repo, 'README.md')).toEqual({
      text: '# Repo, edited\n',
      hash: (saved as { hash: string }).hash,
    });
  });

  it('refuses to save over a file that grew past 2 MB, without reading it (#500)', async () => {
    const grown = path.join(repo, 'grown.log');
    writeFileSync(grown, 'small\n');
    const read = await files.read(repo, 'grown.log');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    writeFileSync(grown, Buffer.alloc(3 * 1024 * 1024, 0x61));
    await expect(files.write(repo, 'grown.log', 'edited\n', read.hash)).rejects.toThrow(
      /too large on disk to save over/,
    );
    rmSync(grown);
  });

  it('marks a file that is not UTF-8 and refuses to save over it', async () => {
    const ansi = path.join(repo, 'ansi.txt');
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]); // "café" in Windows-1252
    writeFileSync(ansi, bytes);
    const read = await files.read(repo, 'ansi.txt');
    expect(read).toMatchObject({ notUtf8: true });
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    await expect(files.write(repo, 'ansi.txt', `${read.text} `, read.hash)).rejects.toThrow(
      /not UTF-8/,
    );
    expect(readFileSync(ansi)).toEqual(bytes);
    rmSync(ansi);
  });

  it('refuses with a conflict when the file changed on disk since it was read', async () => {
    const read = await files.read(repo, 'src/app.ts');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    writeFileSync(path.join(repo, 'src', 'app.ts'), 'export const a = 3; // Claude\n');
    expect(await files.write(repo, 'src/app.ts', 'mine\n', read.hash)).toEqual({ conflict: true });
    expect(await files.read(repo, 'src/app.ts')).toMatchObject({
      text: 'export const a = 3; // Claude\n',
    });
  });

  it('never writes into .git, outside the root, a missing file, or binary content', async () => {
    const hash = '0'.repeat(64);
    await expect(files.write(repo, '.git/config', 'x', hash)).rejects.toThrow(/inside .git/);
    await expect(files.write(repo, 'escape/secret.txt', 'x', hash)).rejects.toThrow(RequestError);
    await expect(files.write(repo, '../outside/secret.txt', 'x', hash)).rejects.toThrow(
      RequestError,
    );
    await expect(files.write(repo, 'nope.txt', 'x', hash)).rejects.toThrow(RequestError);
    await expect(files.write(repo, 'README.md', 'a\0b', hash)).rejects.toThrow(/binary/);
  });

  it('checks .git case-insensitively, and again after links are resolved', async () => {
    const hash = '0'.repeat(64);
    const config = path.join(repo, '.git', 'config');
    const before = readFileSync(config, 'utf8');
    await expect(files.write(repo, '.GIT/config', 'x', hash)).rejects.toThrow(/inside .git/);
    await expect(files.write(repo, 'sub/.Git/hooks/pre-commit', 'x', hash)).rejects.toThrow(
      /inside .git/,
    );
    // A junction inside the repo that leads into .git: the requested path has no .git in it.
    symlinkSync(path.join(repo, '.git'), path.join(repo, 'gitdir'), 'junction');
    try {
      const read = await files.read(repo, 'gitdir/config');
      if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
      await expect(files.write(repo, 'gitdir/config', 'x', read.hash)).rejects.toThrow(
        /inside .git/,
      );
      expect(readFileSync(config, 'utf8')).toBe(before);
    } finally {
      rmdirSync(path.join(repo, 'gitdir'));
    }
  });

  it('never writes into .git for a flight whose own folder is inside it', async () => {
    const gitDir = path.join(repo, '.git');
    const description = path.join(gitDir, 'description');
    const before = readFileSync(description, 'utf8');
    const read = await files.read(gitDir, 'description');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    await expect(files.write(gitDir, 'description', 'x', read.hash)).rejects.toThrow(/inside .git/);
    const hooks = path.join(gitDir, 'hooks');
    writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\n');
    try {
      const hook = await files.read(hooks, 'pre-commit');
      if (!('text' in hook) || !hook.hash) throw new Error('expected text with a hash');
      await expect(files.write(hooks, 'pre-commit', 'x', hook.hash)).rejects.toThrow(/inside .git/);
      expect(readFileSync(path.join(hooks, 'pre-commit'), 'utf8')).toBe('#!/bin/sh\n');
    } finally {
      rmSync(path.join(hooks, 'pre-commit'));
    }
    expect(readFileSync(description, 'utf8')).toBe(before);
  });

  // NTFS reaches a folder by its stream name too, the trick behind CVE-2019-1352 in git itself.
  it.runIf(process.platform === 'win32')(
    'never writes into .git through an NTFS stream name',
    async () => {
      const config = path.join(repo, '.git', 'config');
      const before = readFileSync(config, 'utf8');
      const rel = '.git::$INDEX_ALLOCATION/config';
      const read = await files.read(repo, rel);
      if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
      await expect(files.write(repo, rel, 'x', read.hash)).rejects.toThrow(/inside .git/);
      expect(readFileSync(config, 'utf8')).toBe(before);
    },
  );

  it('opens and saves a file whose name starts with two dots', async () => {
    const file = path.join(repo, '..notes.md');
    writeFileSync(file, 'draft\n');
    try {
      const read = await files.read(repo, '..notes.md');
      if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
      expect(read.text).toBe('draft\n');
      expect(await files.write(repo, '..notes.md', 'final\n', read.hash)).toHaveProperty('hash');
      expect(readFileSync(file, 'utf8')).toBe('final\n');
    } finally {
      rmSync(file, { force: true });
    }
  });

  it('refuses a body over 2 MB and a folder', async () => {
    const read = await files.read(repo, 'README.md');
    if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
    const tooBig = 'a'.repeat(2 * 1024 * 1024 + 1);
    await expect(files.write(repo, 'README.md', tooBig, read.hash)).rejects.toThrow(/too large/);
    await expect(files.write(repo, 'src', 'x', read.hash)).rejects.toThrow(/not a file/);
  });

  /** A Node file system error, as fs.writeFile rejects with. */
  const fsError = (code: string, syscall: string) =>
    Object.assign(new Error(`${code}: it failed, ${syscall}`), { code, syscall });

  /** Saves 'new\n' over a file holding 'old\n' with `write`; what was thrown, and the file after. */
  const failedSave = async (write: WriteBytes) => {
    const file = path.join(repo, 'saved.md');
    writeFileSync(file, 'old\n');
    try {
      const service = new FileService(new GitService(), runGit, Date.now, write);
      const read = await service.read(repo, 'saved.md');
      if (!('text' in read) || !read.hash) throw new Error('expected text with a hash');
      const error = await service.write(repo, 'saved.md', 'new\n', read.hash).catch((err) => err);
      return { error, after: readFileSync(file, 'utf8') };
    } finally {
      rmSync(file, { force: true });
    }
  };

  it('puts the previous bytes back when a save fails after truncating the file (#377)', async () => {
    const writes: string[] = [];
    const saved = await failedSave(async (file, data) => {
      writes.push(data.toString('utf8'));
      if (writes.length > 1) return writeFileSync(file, data);
      writeFileSync(file, '');
      throw fsError('ENOSPC', 'write');
    });
    expect(writes).toEqual(['new\n', 'old\n']);
    expect(saved.after).toBe('old\n');
    expect(saved.error).toBeInstanceOf(RequestError);
    expect(saved.error.message).toBe('The disk is full.');
  });

  it('does not write again when a save could not open the file', async () => {
    let writes = 0;
    const saved = await failedSave(async () => {
      writes++;
      throw fsError('EBUSY', 'open');
    });
    expect(writes).toBe(1);
    expect(saved.after).toBe('old\n');
    expect(saved.error).toBeInstanceOf(RequestError);
    expect(saved.error.message).toBe(
      'Another program has the file open. Close it there, then try again.',
    );
  });

  it('says so when the previous bytes could not be put back', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const saved = await failedSave(async (file) => {
        writeFileSync(file, '');
        throw fsError('ENOSPC', 'write');
      });
      expect(saved.after).toBe('');
      expect(saved.error).toBeInstanceOf(RequestError);
      expect(saved.error.message).toMatch(
        /^The disk is full\. The file could not be put back.*saved\.md$/,
      );
      expect(errors).toHaveBeenCalledTimes(1);
    } finally {
      errors.mockRestore();
    }
  });
});

describe('parseGrep (#347)', () => {
  it('reads git grep -z -n lines, cuts long ones, and caps the hits', () => {
    const long = 'x'.repeat(300);
    expect(parseGrep(`src/a b.ts\x003\x00  const a = 1;\nREADME.md\x0010\x00${long}\n`)).toEqual({
      hits: [
        { path: 'src/a b.ts', line: 3, text: 'const a = 1;' },
        { path: 'README.md', line: 10, text: `${'x'.repeat(200)}...` },
      ],
      truncated: false,
    });
    const many = Array.from({ length: 501 }, (_, i) => `f.ts\x00${i + 1}\x00hit`).join('\n');
    const out = parseGrep(many);
    expect(out.hits).toHaveLength(500);
    expect(out.truncated).toBe(true);
  });
});
