import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MoveManifest, type MoveRequest, type MoveStatus } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listMove, MovePackService, patchLimit } from './move-pack.js';
import { ZipReader } from './move-zip.js';

// Each test starts real git many times, which a busy PC or a CI runner makes slow.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let top = '';
let repo = '';
let out = '';
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
const put = async (rel: string, text: string | Buffer) => {
  await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
  await writeFile(path.join(repo, rel), text);
};
const commit = (message: string) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', message);
};

beforeEach(async () => {
  top = await mkdtemp(path.join(os.tmpdir(), 'fd move '));
  repo = path.join(top, 'my project');
  out = path.join(top, 'out folder');
  await mkdir(repo);
  await mkdir(out);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'core.autocrlf', 'false');
  await put('.gitignore', 'node_modules/\nnotes/\n.env\n*.log\n');
  await put('a.txt', 'one\n');
  await put('dos.txt', 'one\r\ntwo\r\n');
  await put('pic.bin', Buffer.from([0, 1, 2, 255, 0]));
  commit('first');
});
afterEach(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A repo with one of everything a package can carry. */
async function busy(): Promise<void> {
  git(repo, 'branch', 'side');
  await put('a.txt', 'stashed\n');
  git(repo, 'stash', 'push', '-qm', 'half an idea');
  await put('b.txt', 'b\n');
  commit('second');
  await put('a.txt', 'staged\n');
  git(repo, 'add', 'a.txt');
  await put('a.txt', 'staged and more\n');
  await put('dos.txt', 'one\r\nchanged\r\n');
  await put('pic.bin', Buffer.from([9, 0, 9, 200]));
  await rm(path.join(repo, 'b.txt'));
  await put('new file.txt', 'untracked\r\n');
  await put('docs/ünï.md', 'x');
  await put('notes/plan.md', 'plan');
  await put('notes/deploy.key', 'k');
  await put('node_modules/x/index.js', 'x'.repeat(100));
  await put('.env', 'KEY=1');
}

/** Everything about a repo that packing must leave alone, its index's own bytes included. */
async function snapshot(): Promise<string> {
  const files: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        const bytes = await readFile(p);
        files.push(`${p} ${createHash('sha1').update(bytes).digest('hex')}`);
      }
    }
  };
  await walk(repo);
  return files.sort().join('\n');
}

async function request(more: Partial<MoveRequest> = {}): Promise<MoveRequest> {
  const { draft } = await listMove(repo);
  return {
    state: draft.state,
    parent: out,
    file: 'moved.zip',
    handoff: 'Go on with it.',
    branches: draft.branches.map((b) => b.name),
    stashes: draft.stashes.map((s) => s.sha),
    changes: draft.changesProblem === null,
    items: draft.untracked.map((u) => u.path),
    ...more,
  };
}

async function finished(service: MovePackService, first: MoveStatus): Promise<MoveStatus> {
  for (;;) {
    const s = service.status(first.id);
    if (!s) throw new Error('the job is gone');
    if (s.state !== 'running') return s;
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function pack(more: Partial<MoveRequest> = {}): Promise<MoveStatus> {
  const service = new MovePackService();
  return finished(service, await service.start(repo, 'api', await request(more), () => {}));
}

async function opened(file: string) {
  const handle = await open(file, 'r');
  try {
    const zip = await ZipReader.open(handle);
    const parts: Record<string, Buffer> = {};
    for (const name of zip.entries.keys()) parts[name] = (await zip.text(name, 1e9)).bytes;
    const manifest = MoveManifest.parse(JSON.parse(String(parts['manifest.json'])));
    return { parts, manifest };
  } finally {
    await handle.close();
  }
}

describe('what a move would take', () => {
  it('lists commits, stashes, changes, untracked and ignored files, and ticks nothing', async () => {
    await busy();
    const { draft } = await listMove(repo);
    expect(draft).toMatchObject({
      branch: 'main',
      project: 'my project',
      origin: null,
      changed: 4,
    });
    expect(draft.unpushed).toBe(2);
    expect(draft.branches).toEqual([expect.objectContaining({ name: 'side', unpushed: 1 })]);
    expect(draft.stashes.map((s) => s.message)).toEqual(['On main: half an idea']);
    expect(draft.changes.map((c) => c.path)).toEqual(['a.txt', 'b.txt', 'dos.txt', 'pic.bin']);
    expect(draft.untracked.map((u) => u.path).sort()).toEqual(['docs/', 'new file.txt']);
    const ignored = Object.fromEntries(draft.ignored.map((i) => [i.path, i]));
    expect(ignored['node_modules/']).toMatchObject({ cache: true, files: 1, size: 100 });
    expect(ignored['notes/']).toMatchObject({ cache: false, secret: false, files: 1 });
    expect(ignored['notes/deploy.key']).toMatchObject({ secret: true });
    expect(ignored['.env']).toMatchObject({ secret: true });
  });

  it('gives the origin without its password, and says so', async () => {
    git(repo, 'remote', 'add', 'origin', 'https://me:s3cret@example.com/x/y.git');
    const { draft } = await listMove(repo);
    expect(draft.origin).toBe('https://example.com/x/y.git');
    expect(JSON.stringify(draft)).not.toContain('s3cret');
    expect(draft.leftOut.join()).toMatch(/sign-in/);
  });

  it('names submodules, LFS files, tags, and other worktrees as left out', async () => {
    await put('.gitattributes', '*.big filter=lfs\n');
    await put('m.big', 'pointer');
    commit('lfs');
    const sha = git(repo, 'rev-parse', 'HEAD').trim();
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${sha},lib/sub`);
    git(repo, 'commit', '-qm', 'sub');
    git(repo, 'tag', 'v1');
    git(repo, 'worktree', 'add', '-q', path.join(top, 'other tree'), '-b', 'tree');
    const text = (await listMove(repo)).draft.leftOut.join('\n');
    expect(text).toMatch(/Submodules: lib\/sub/);
    expect(text).toMatch(/1 Git LFS file: m\.big/);
    expect(text).toMatch(/1 tag/);
    expect(text).not.toMatch(/only a tag/);
    expect(text).toMatch(/1 other worktree folder/);
  });

  it('refuses a folder with no repo, no commit, or part of its history', async () => {
    const plain = path.join(top, 'plain');
    await mkdir(plain);
    process.env.GIT_CEILING_DIRECTORIES = top;
    try {
      await expect(listMove(plain)).rejects.toThrow(/not in a git repository/);
    } finally {
      delete process.env.GIT_CEILING_DIRECTORIES;
    }
    git(plain, 'init', '-q');
    await expect(listMove(plain)).rejects.toThrow(/no commit yet/);
    await put('a.txt', 'two\n');
    commit('second');
    const shallow = path.join(top, 'shallow');
    git(top, 'clone', '-q', '--depth', '1', `file://${repo.replaceAll('\\', '/')}`, shallow);
    await expect(listMove(shallow)).rejects.toThrow(/part of its history/);
  });

  it('says why changes cannot go, and still offers the rest', async () => {
    git(repo, 'checkout', '-qb', 'x');
    await put('a.txt', 'x\n');
    commit('x');
    git(repo, 'checkout', '-q', 'main');
    await put('a.txt', 'y\n');
    commit('y');
    expect(() => git(repo, 'merge', 'x')).toThrow();
    const { draft } = await listMove(repo);
    expect(draft.changesProblem).toMatch(/A merge is under way/);
    await expect(pack({ changes: true })).resolves.toMatchObject({ state: 'failed' });
    expect(await readdir(out)).toEqual([]);
    expect((await pack()).state).toBe('done');
  });
});

describe('what is easily missed', () => {
  it('names a tag whose commits nothing else has, notes, and a folder that is a link', async () => {
    git(repo, 'checkout', '-q', '--detach');
    await put('t.txt', 't');
    commit('only tagged');
    git(repo, 'tag', 'keep');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'notes', 'add', '-m', 'n');
    const outside = path.join(top, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 's.txt'), 's');
    await symlink(outside, path.join(repo, 'jl'), 'junction');
    const { draft } = await listMove(repo);
    const text = draft.leftOut.join('\n');
    expect(text).toMatch(/only a tag here has.*: keep/);
    expect(text).toMatch(/refs\/notes\/commits/);
    expect(text).toMatch(/Links.*jl/);
    expect(draft.untracked).toEqual([]);
    expect((await pack()).state).toBe('done');
  });

  it('does not take a merge under way for plain changes', async () => {
    git(repo, 'checkout', '-qb', 'x');
    await put('x.txt', 'x');
    commit('x');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-commit', '--no-ff', 'x');
    expect((await listMove(repo)).draft.changesProblem).toMatch(/A merge is under way/);
  });

  it('puts likely secrets first, however many files changed, and sees committed ones', async () => {
    for (let i = 0; i < 505; i++) await put(`a/${i}.txt`, '1');
    await put('z/credentials.json', '1');
    await put('secrets/prod.yaml', '1');
    commit('many');
    for (let i = 0; i < 505; i++) await put(`a/${i}.txt`, '2');
    await put('z/credentials.json', '2');
    const { draft } = await listMove(repo);
    expect(draft.changed).toBe(506);
    expect(draft.changes[0]).toEqual({ path: 'z/credentials.json', secret: true });
    expect(draft.committedSecrets.sort()).toEqual(['secrets/prod.yaml', 'z/credentials.json']);
  });

  it('packs two spellings of one name as one, and names the other', async () => {
    await put('caf\u00e9.md', '1');
    await put('cafe\u0301.md', '2');
    const done = await pack();
    expect(done).toMatchObject({ state: 'done', error: null });
    expect(done.leftOut.join('\n')).toMatch(/caf/);
  });

  it('refuses two tracked files Windows cannot keep apart, and a patch git cannot apply', async () => {
    const blob = git(repo, 'rev-parse', 'HEAD:a.txt').trim();
    git(
      repo,
      '-c',
      'core.ignorecase=false',
      'update-index',
      '--add',
      '--cacheinfo',
      `100644,${blob},A.txt`,
    );
    git(repo, 'commit', '-qm', 'case');
    await expect(listMove(repo)).rejects.toThrow(/two files that Windows keeps in one place/);
    async function* big() {
      for (let i = 0; i < 3; i++) yield Buffer.alloc(10);
    }
    const read = async (most: number) => {
      for await (const _ of patchLimit(big(), most));
    };
    await read(30);
    await expect(read(29)).rejects.toThrow(/Commit the large files first/);
  });

  it('does not list a tracked file as untracked when only its case changed', async () => {
    git(repo, 'config', 'core.ignorecase', 'false');
    await rename(path.join(repo, 'a.txt'), path.join(repo, 'A.txt'));
    const { draft } = await listMove(repo);
    expect(draft.untracked).toEqual([]);
  });

  it('works with strict git settings', async () => {
    git(repo, 'config', 'core.autocrlf', 'true');
    git(repo, 'config', 'core.safecrlf', 'true');
    const global = path.join(top, 'gitconfig');
    await writeFile(global, '[safe]\n\tbareRepository = explicit\n[diff]\n\tnoprefix = true\n');
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = global;
    try {
      await put('a.txt', 'lf only\n');
      expect(await pack()).toMatchObject({ state: 'done', error: null });
    } finally {
      process.env.GIT_CONFIG_GLOBAL = before;
    }
  });
});

describe('packing', () => {
  it('makes one checked file and leaves the repo byte for byte as it was', async () => {
    await busy();
    const before = await snapshot();
    const status = git(repo, 'status', '--porcelain=v2', '--ignored');
    const again = await snapshot();
    const done = await pack({ items: ['docs/', 'new file.txt', 'notes/'] });
    expect(done).toMatchObject({ state: 'done', error: null, percent: 100 });
    expect(await snapshot()).toBe(again);
    expect(git(repo, 'status', '--porcelain=v2', '--ignored')).toBe(status);
    expect(before.length).toBeGreaterThan(0);

    const bytes = await readFile(done.path);
    expect(done.size).toBe(bytes.length);
    expect(done.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    const { parts, manifest } = await opened(done.path);
    expect(Object.keys(parts).sort()).toEqual([
      'HANDOFF.md',
      'files/docs/ünï.md',
      'files/new file.txt',
      'files/notes/plan.md',
      'manifest.json',
      'repo.bundle',
      'staged.patch',
      'unstaged.patch',
    ]);
    for (const f of [...manifest.parts, ...manifest.files]) {
      const part = parts['name' in f ? f.name : `files/${f.path}`] as Buffer;
      expect(part.length).toBe(f.size);
      expect(createHash('sha256').update(part).digest('hex')).toBe(f.sha256);
    }
    expect(manifest.head).toEqual({ branch: 'main', sha: git(repo, 'rev-parse', 'HEAD').trim() });
    expect(manifest.branches.map((b) => b.name)).toEqual(['main', 'side']);
    expect(manifest.changes?.files.map((f) => f.path)).toEqual([
      'a.txt',
      'b.txt',
      'dos.txt',
      'pic.bin',
    ]);
    expect(parts['files/new file.txt']?.toString()).toBe('untracked\r\n');
    const left = done.leftOut.join('\n');
    expect(left).toMatch(/Ignored files: .*notes\/deploy\.key/);
    expect(left).toMatch(/Caches and build output: node_modules\//);
    expect(manifest.leftOut).toEqual(done.leftOut);
    // Nothing of this computer's: not even where the project was.
    expect(JSON.stringify(manifest)).not.toContain(path.basename(top));

    const bundle = path.join(top, 'b.bundle');
    await writeFile(bundle, parts['repo.bundle'] as Buffer);
    expect(git(repo, 'bundle', 'list-heads', bundle)).toMatch(/refs\/moved\/stash\/0/);
  });

  it('leaves the index alone when its times are stale, and a split one', async () => {
    await busy();
    git(repo, 'config', 'core.splitIndex', 'true');
    // Touched, not changed: git would like to write that down.
    await put('.gitignore', await readFile(path.join(repo, '.gitignore')));
    const before = await snapshot();
    expect((await pack()).state).toBe('done');
    expect(await snapshot()).toBe(before);
  });

  it('writes nothing for a changed Git LFS file, and names it', async (t) => {
    try {
      git(top, 'lfs', 'version');
    } catch {
      return t.skip();
    }
    const global = path.join(top, 'gitconfig');
    await writeFile(
      global,
      '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
    );
    const before = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = global;
    try {
      await put('.gitattributes', '*.big filter=lfs diff=lfs merge=lfs -text\n');
      await put('m.big', 'first contents');
      commit('lfs');
      await put('m.big', 'other contents');
      const was = await snapshot();
      const done = await pack();
      expect(done).toMatchObject({ state: 'done', error: null });
      expect(await snapshot()).toBe(was);
      expect(done.leftOut.join('\n')).toMatch(/Your changes to Git LFS files.*m\.big/);
    } finally {
      process.env.GIT_CONFIG_GLOBAL = before;
    }
  });

  it('names what was unticked', async () => {
    await busy();
    const done = await pack({ branches: [], stashes: [], changes: false, items: [] });
    const left = done.leftOut.join('\n');
    expect(left).toMatch(/Branches: side \(1 unpushed commit\)/);
    expect(left).toMatch(/Stashes: On main: half an idea/);
    expect(left).toMatch(/Uncommitted changes to 4 files/);
    expect(left).toMatch(/Untracked files: .*new file\.txt/);
    expect((await opened(done.path)).manifest.changes).toBeNull();
  });

  it('packs a detached HEAD and a linked worktree', async () => {
    const tree = path.join(top, 'tree');
    git(repo, 'worktree', 'add', '-q', '--detach', tree);
    await writeFile(path.join(tree, 'a.txt'), 'in the tree\n');
    repo = tree;
    const { manifest } = await opened((await pack({ branches: [] })).path);
    expect(manifest.head.branch).toBeNull();
    expect(manifest.changes?.files.map((f) => f.path)).toEqual(['a.txt']);
  });

  it('does not follow links or take a repository inside the project', async () => {
    const secret = path.join(top, 'elsewhere');
    await mkdir(secret);
    await writeFile(path.join(secret, 's.txt'), 'outside');
    await put('notes/plan.md', 'plan');
    await symlink(secret, path.join(repo, 'notes', 'link'), 'junction');
    await put('notes/inner/x.txt', 'x');
    git(path.join(repo, 'notes', 'inner'), 'init', '-q');
    const done = await pack({ items: ['notes/'] });
    expect(Object.keys((await opened(done.path)).parts)).toContain('files/notes/plan.md');
    expect(Object.keys((await opened(done.path)).parts).join()).not.toMatch(/s\.txt|x\.txt/);
    expect(done.leftOut.join('\n')).toMatch(/notes\/link/);
    expect(done.leftOut.join('\n')).toMatch(/notes\/inner\/ \(a repository of its own\)/);
  });

  it('refuses an existing file, a folder that is gone, and one inside the project', async () => {
    await writeFile(path.join(out, 'moved.zip'), 'mine');
    await expect(pack()).rejects.toThrow(/already exists/);
    expect(await readFile(path.join(out, 'moved.zip'), 'utf8')).toBe('mine');
    const service = new MovePackService();
    await expect(
      service.start(repo, 'x', await request({ parent: path.join(top, 'nope') }), () => {}),
    ).rejects.toThrow(/does not exist/);
    await expect(
      service.start(repo, 'x', await request({ parent: repo }), () => {}),
    ).rejects.toThrow(/outside the project/);
  });

  it('refuses when the project changed since the list, before or while it packs', async () => {
    const asked = await request();
    await put('late.txt', 'x');
    const service = new MovePackService();
    await expect(service.start(repo, 'x', asked, () => {})).rejects.toThrow(/changed since/);
    const job = await service.start(repo, 'x', await request(), () => {});
    await put('a.txt', 'changed while packing\n');
    expect(await finished(service, job)).toMatchObject({ state: 'failed', error: /changed since/ });
    // An untracked file git only knows by name, rewritten meanwhile.
    const again = await service.start(repo, 'x', await request(), () => {});
    await put('late.txt', 'rewritten');
    expect((await finished(service, again)).error).toMatch(/changed since/);
    expect(await readdir(out)).toEqual([]);
  });

  it('leaves nothing behind when it is cancelled, and says it is done only when it is', async () => {
    await put('big.dat', Buffer.alloc(30_000_000, 'abc'));
    let marked = 0;
    const service = new MovePackService();
    const job = await service.start(repo, 'x', await request(), () => void marked++);
    expect(await service.cancel(job.id)).toMatchObject({ state: 'cancelled' });
    expect(await readdir(out)).toEqual([]);
    expect(marked).toBe(0);
    await finished(service, await service.start(repo, 'x', await request(), () => void marked++));
    expect(marked).toBe(1);
    expect((await stat(path.join(out, 'moved.zip'))).size).toBeGreaterThan(1000);
  });
});
