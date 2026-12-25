// The file step of a switch, stopped at every point as if the app had ended there (#690).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FolderSwitch, fileMark, recoverSwitches } from './move-switch.js';

const links = vi.hoisted(() => ({ fail: false }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const link: typeof real.link = (from, to) =>
    links.fail
      ? Promise.reject(Object.assign(new Error('EISDIR: no links here'), { code: 'EISDIR' }))
      : real.link(from, to);
  return { ...real, link };
});

let top = '';
let root = '';
let data = '';
let git: (...args: string[]) => string;
const put = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const has = (rel: string) => existsSync(path.join(root, rel));
const text = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

/** One ignored file to add, by its content's SHA-256. */
const ENV = [{ path: '.env', sha256: createHash('sha256').update('KEY=1\n').digest('hex') }];
let head = '';
let next = '';
let tree = '';
const OLD = ['a.txt', 'gone/deep/x.txt', 'Readme.md'];
const MADE = ['a.txt', 'gone', 'README.md', 'new/dir/n.txt'];

beforeEach(() => {
  top = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'fd switch ')));
  root = path.join(top, 'project');
  data = path.join(top, 'data');
  mkdirSync(root);
  mkdirSync(data);
  git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [
    ['user.name', 'Test'],
    ['user.email', 'test@example.com'],
    ['core.autocrlf', 'false'],
  ])
    git('config', k as string, v as string);
  // The later state first, to have its tree.
  put('a.txt', 'one\ntwo\nthree\n');
  put('gone', 'a file now\n');
  put('README.md', 'read me\n');
  put('new/dir/n.txt', 'n\n');
  git('add', '-A');
  tree = git('write-tree');
  git('rm', '-rqf', '.');
  put('.gitignore', '.env\n');
  put('a.txt', 'one\n');
  put('gone/deep/x.txt', 'x\n');
  put('Readme.md', 'read me\n');
  git('add', 'a.txt', 'gone', 'Readme.md');
  git('commit', '-qm', 'before');
  rmSync(path.join(root, '.gitignore'));
  writeFileSync(path.join(root, '.git/info/exclude'), '.env\n');
  head = git('rev-parse', 'HEAD');
  next = git('commit-tree', tree, '-p', head, '-m', 'after');
});
afterEach(() => rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

const all = () =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => !path.relative(root, path.join(e.parentPath, e.name)).startsWith('.git'))
      .map((e) => {
        const full = path.join(e.parentPath, e.name);
        return [path.relative(root, full), e.isFile() ? readFileSync(full, 'utf8') : 'folder'];
      })
      .sort(),
  );
const leftovers = () => [
  ...readdirSync(path.join(root, '.git')).filter((n) => /^fd-|\.lock$/.test(n)),
  ...readdirSync(data),
];

/** Switch to the later state, and end as if killed after `steps` steps. Resolves to the steps done. */
async function run(to: string, steps = Number.POSITIVE_INFINITY, at = async (_: string) => {}) {
  const done: string[] = [];
  let killed = () => {};
  const kill = new Promise<void>((resolve) => {
    killed = resolve;
  });
  const step = async (name: string) => {
    done.push(name);
    await at(name);
    if (done.length >= steps) {
      killed();
      await new Promise(() => {});
    }
  };
  const all = async () => {
    const s = await FolderSwitch.begin(
      { root, gitDir: path.join(root, '.git'), index: path.join(root, '.git/index') },
      data,
      step,
    );
    try {
      const old = [];
      for (const p of OLD) {
        const mark = await fileMark(path.join(root, p), p);
        if (!mark) throw new Error(`no ${p}`);
        old.push(mark);
      }
      const copy = path.join(top, 'copy');
      mkdirSync(copy, { recursive: true });
      writeFileSync(path.join(copy, '.env'), 'KEY=1\n');
      await s.prepare({ branch: 'main', head, to, tree, old, made: MADE, copy, add: ENV }, {});
      await s.files();
      const index = path.join(top, 'index');
      rmSync(index, { force: true });
      execFileSync('git', ['read-tree', to === head ? head : tree], {
        cwd: root,
        env: { ...process.env, GIT_INDEX_FILE: index },
      });
      // With the file times in it, as the real one has: never the same bytes as before.
      execFileSync('git', ['add', '-u'], {
        cwd: root,
        env: { ...process.env, GIT_INDEX_FILE: index },
      });
      git('update-ref', 'refs/heads/main', to, head);
      await step('ref');
      await s.finish(index);
      return await s.complete(async () => null);
    } catch (err) {
      const left = await s.undo({});
      throw Object.assign(err as Error, { left });
    }
  };
  const result = await Promise.race([all(), kill.then(() => null)]);
  return { done, result };
}
const recover = async (options = async () => ({})) => {
  const told: string[] = [];
  await recoverSwitches(data, {
    options,
    blocked: async () => null,
    tell: async (text) => void told.push(text),
    finished: async (at) => void finishedIn.push(at),
  });
  return told;
};
let finishedIn: string[] = [];

describe.each([
  ['with new commits', () => next],
  ['with uncommitted work only', () => head],
])('a switch %s', (_what, to) => {
  it('is all of the old state or all of the new one, wherever the app ended', async () => {
    const before = all();
    const steps = (await run(to())).done;
    const after = all();
    const wholeIndex = git('ls-files', '-s');
    expect(after['.env']).toBe('KEY=1\n');
    expect(leftovers()).toEqual([]);
    expect(steps.length).toBeGreaterThan(14);
    const back = () => {
      git('update-ref', 'refs/heads/main', head);
      git('read-tree', head);
      for (const name of readdirSync(root)) {
        if (name !== '.git') rmSync(path.join(root, name), { recursive: true });
      }
      git('checkout-index', '-aq');
    };
    for (let n = 1; n <= steps.length; n++) {
      back();
      finishedIn = [];
      expect(all()).toEqual(before);
      await run(to(), n);
      await recover();
      const finished = n >= steps.indexOf('finished') + 1;
      // All is done at the last step, but for the journal.
      expect(finishedIn).toEqual(finished ? [root] : []);
      expect([steps[n - 1], all()]).toEqual([steps[n - 1], finished ? after : before]);
      expect(git('rev-parse', 'main')).toBe(finished ? to() : head);
      if (finished) expect(git('ls-files', '-s')).toBe(wholeIndex);
      else expect(git('diff', '--cached', '--raw', head)).toBe('');
      expect(leftovers()).toEqual([]);
    }
    // Hundreds of git runs: near the usual limit when the PC is busy.
  }, 120_000);
});

describe('a switch that was cut off, and what came after', () => {
  /** Ended with every new file in, before the branch moved. */
  const cut = async (to = next) => {
    const { done } = await run(to, 4 + 1 + OLD.length + MADE.length);
    expect(done.at(-1)).toBe('put new/dir/n.txt');
  };

  it('keeps an edit made at the last moment, in both kinds of switch', async () => {
    await run(head, 6, async (name) => {
      if (name === 'files') writeFileSync(path.join(root, 'a.txt'), 'edited just now\n');
    });
    await recover();
    expect(text('a.txt')).toBe('edited just now\n');
  });

  it('touches nothing once someone went on in the folder', async () => {
    await cut();
    rmSync(path.join(root, '.git/index.lock'));
    git('reset', '-q', '--hard', next);
    put('b.txt', 'mine\n');
    git('add', 'b.txt');
    git('commit', '-qm', 'mine');
    const now = all();
    expect((await recover()).join()).toMatch(/someone worked in the folder since.*files\.txt/);
    expect(all()).toEqual(now);
    expect(leftovers()).toHaveLength(1);
  });

  it("leaves another program's lock alone", async () => {
    await cut();
    writeFileSync(path.join(root, '.git/index.lock'), 'not ours');
    const now = all();
    await recover();
    expect(all()).toEqual(now);
    expect(text('.git/index.lock')).toBe('not ours');
  });

  it('never takes a file of the user for a new one that was cut off', async () => {
    await run(next, 4 + 1 + OLD.length);
    put('a.txt', 'one\ntwo\n');
    put('new/dir/n.txt', '');
    const told = (await recover()).join();
    expect(text('a.txt')).toBe('one\ntwo\n');
    expect(has('new/dir/n.txt')).toBe(true);
    expect(told).toMatch(/could not be put back: a\.txt\..*files\.txt/);
    expect(has('Readme.md')).toBe(true);
  });

  it('waits for a folder that cannot be reached, and then takes it back', async () => {
    const before = all();
    await cut();
    const away = path.join(top, 'unplugged');
    // Windows can hold a folder for a moment after git wrote in it.
    await vi.waitFor(() => renameSync(root, away), 10_000);
    expect((await recover()).join()).toMatch(/cannot be reached now/);
    await vi.waitFor(() => renameSync(away, root), 10_000);
    expect((await recover()).join()).toMatch(/put back as it was/);
    expect(all()).toEqual(before);
    expect(leftovers()).toEqual([]);
  });

  it('changes nothing, and waits, when git cannot answer or the index cannot be read', async () => {
    const before = all();
    await cut();
    const now = all();
    const noGit = async () => {
      throw new Error('git was not found.');
    };
    expect((await recover(noGit)).join()).toMatch(/git was not found.*next start/);
    const index = path.join(root, '.git/index');
    renameSync(index, `${index}.away`);
    mkdirSync(index);
    expect((await recover()).join()).toMatch(/next start/);
    rmSync(index, { recursive: true });
    renameSync(`${index}.away`, index);
    expect(all()).toEqual(now);
    expect((await recover()).join()).toMatch(/put back as it was/);
    expect(all()).toEqual(before);
    expect(leftovers()).toEqual([]);
  });

  it('gives its own lock back when the branch was moved by hand since', async () => {
    await cut();
    git('update-ref', 'refs/heads/main', git('commit-tree', tree, '-m', 'other'));
    const now = all();
    expect((await recover()).join()).toMatch(/someone worked in the folder/);
    expect(all()).toEqual(now);
    expect(has('.git/index.lock')).toBe(false);
  });

  it('says once that a folder is gone, and sets notes it cannot read aside', async () => {
    await cut();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    writeFileSync(path.join(data, 'switching-00000000-0000-4000-8000-000000000000.json'), '{');
    expect((await recover()).join()).toMatch(/cannot (read|be reached).*cannot (read|be reached)/);
    expect(await recover()).toEqual([]);
    expect(readdirSync(data).sort()).toEqual([
      'switching-00000000-0000-4000-8000-000000000000.json.unreadable',
      expect.stringMatching(/^switching-.*\.json$/),
    ]);
  });

  it('says that a new file was replaced by another one meanwhile', async () => {
    await cut();
    rmSync(path.join(root, 'new/dir/n.txt'));
    put('new/dir/n.txt', 'saved by an editor');
    expect((await recover()).join()).toMatch(/could not be put back: new\/dir\/n\.txt\./);
    expect(text('new/dir/n.txt')).toBe('saved by an editor');
  });

  it('keeps what a program wrote to an old file after it was moved', async () => {
    const { result } = await run(next, undefined, async (name) => {
      if (name !== 'put gone') return;
      const aside = readdirSync(path.join(root, '.git')).find((n) => n.startsWith('fd-switch-'));
      appendFileSync(path.join(root, '.git', aside as string, 'old/0'), 'late\n');
    });
    expect(result?.changed).toEqual(['a.txt']);
    const aside = path.join('.git', leftovers()[0] as string);
    expect(text(path.join(aside, 'old/0'))).toBe('one\nlate\n');
    expect(text(path.join(aside, 'files.txt'))).toContain('old/0: a.txt');
  });
});

describe('a drive that cannot link files', () => {
  it('is refused before anything changes', async () => {
    const before = all();
    links.fail = true;
    try {
      await expect(run(next)).rejects.toThrow(/cannot be put in place safely on this drive/);
    } finally {
      links.fail = false;
    }
    expect(all()).toEqual(before);
    expect(leftovers()).toEqual([]);
  });

  it('still gives the old files back when links fail halfway', async () => {
    const before = all();
    const failing = run(next, undefined, async (name) => {
      if (name === 'put a.txt') links.fail = true;
    });
    await expect(
      failing.finally(() => {
        links.fail = false;
      }),
    ).rejects.toMatchObject({ left: [] });
    expect(all()).toEqual(before);
    expect(leftovers()).toEqual([]);
  });
});
