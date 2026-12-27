import { EventEmitter } from 'node:events';
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GitWatch,
  gitIgnoresWith,
  isIgnored,
  linkedGitDir,
  type WatchFn,
  wireGitWatch,
} from './git-watch.js';

describe('isIgnored', () => {
  it('ignores object storage, logs, dependencies, and build output', () => {
    for (const p of [
      '.git\\objects\\ab\\cdef',
      '.git/logs/HEAD',
      'node_modules\\react\\index.js',
      'apps\\ui\\node_modules\\x.js',
      'apps/ui/dist/index.js',
      'build/out.o',
      'target/debug/app',
      'src\\App\\obj\\Debug\\App.dll',
      '.venv/Lib/site-packages/x.py',
      '.gradle/8.5/fileHashes/fileHashes.lock',
    ]) {
      expect(isIgnored(p)).toBe(true);
    }
  });

  it('keeps sources and the git files that change on stage, commit, and checkout', () => {
    for (const p of [
      'src\\app.ts',
      'README.md',
      '.git\\index',
      '.git/HEAD',
      '.git/refs/heads/main',
    ]) {
      expect(isIgnored(p)).toBe(false);
    }
  });
});

class FakeWatcher extends EventEmitter {
  closed = false;
  close() {
    this.closed = true;
  }
}

function setup(roots: Record<string, string | null>, gitDirs: Record<string, string> = {}) {
  const watchers = new Map<string, FakeWatcher>();
  const watch: WatchFn = (dir, listener) => {
    const w = new FakeWatcher();
    w.on('change', (name: string) => listener('change', name));
    watchers.set(dir, w);
    return w;
  };
  const changed: string[] = [];
  const gw = new GitWatch(
    async (cwd) => roots[cwd] ?? null,
    (id) => changed.push(id),
    { watch, skip: [], gitDir: async (root) => gitDirs[root] ?? null },
  );
  return { gw, watchers, changed };
}

describe('linkedGitDir', () => {
  const root = 'C:\\Users\\Jane Doe\\.flights\\repo\\api';

  it("reads a linked worktree's git folder from its .git file", async () => {
    const read = async (file: string) => {
      expect(file).toBe(`${root}\\.git`);
      return 'gitdir: C:/Users/Jane Doe/repo/.git/worktrees/api\n';
    };
    expect(await linkedGitDir(root, read)).toBe(
      path.resolve('C:/Users/Jane Doe/repo/.git/worktrees/api'),
    );
    // A submodule's is relative to its own folder.
    expect(await linkedGitDir(root, async () => 'gitdir: ../.git/modules/api')).toBe(
      path.resolve(root, '../.git/modules/api'),
    );
  });

  it('is null for an ordinary checkout, whose .git is a folder, and for anything else', async () => {
    const folder = async () => {
      throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });
    };
    expect(await linkedGitDir(root, folder)).toBeNull();
    expect(await linkedGitDir(root, async () => 'not a git file')).toBeNull();
  });
});

describe('GitWatch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shares one watcher per repo and announces every flight in it, debounced', async () => {
    const { gw, watchers, changed } = setup({ 'C:\\r\\a': 'C:\\r', 'C:\\r\\b': 'C:\\r' });
    await gw.track('f1', 'C:\\r\\a');
    await gw.track('f2', 'C:\\r\\b');
    expect([...watchers.keys()]).toEqual(['C:\\r']);

    const w = watchers.get('C:\\r') as FakeWatcher;
    w.emit('change', 'src\\x.ts');
    w.emit('change', 'src\\y.ts');
    w.emit('change', 'node_modules\\z.js');
    expect(changed).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(changed.sort()).toEqual(['f1', 'f2']);
  });

  it('refreshes even when changes never pause', async () => {
    const { gw, watchers, changed } = setup({ 'C:\r': 'C:\r' });
    await gw.track('f1', 'C:\r');
    const w = watchers.get('C:\r') as FakeWatcher;
    // A log written every 400 ms: the 500 ms quiet the debounce waits for never comes.
    for (let t = 0; t < 3000; t += 400) {
      w.emit('change', 'server.log');
      vi.advanceTimersByTime(400);
    }
    expect(changed).toEqual(['f1']);
    // And it keeps refreshing, once per wait, while the changes go on.
    for (let t = 0; t < 3000; t += 400) {
      w.emit('change', 'server.log');
      vi.advanceTimersByTime(400);
    }
    expect(changed).toEqual(['f1', 'f1']);
  });

  it('ignores changes in folders git ignores, asking once per folder (#291)', async () => {
    const watchers = new Map<string, FakeWatcher>();
    const watch: WatchFn = (dir, listener) => {
      const w = new FakeWatcher();
      w.on('change', (name: string) => listener('change', name));
      watchers.set(dir, w);
      return w;
    };
    const asked: string[] = [];
    let ignored = new Set(['.cache/', 'logs/today/']);
    const changed: string[] = [];
    const gw = new GitWatch(
      async () => 'C:\\r',
      (id) => changed.push(id),
      {
        watch,
        skip: [],
        gitDir: async () => null,
        gitIgnores: async (_root, dirs) => {
          asked.push(...dirs);
          return new Set(dirs.filter((dir) => ignored.has(dir)));
        },
      },
    );
    await gw.track('f1', 'C:\\r');
    const w = watchers.get('C:\\r') as FakeWatcher;
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(1000);
    };
    for (let i = 0; i < 5; i++) w.emit('change', `.cache\\blob${i}`);
    w.emit('change', 'logs\\today\\server.log');
    await settle();
    expect(changed).toEqual([]);
    expect(asked).toEqual(['.cache/', 'logs/today/']);

    w.emit('change', 'src\\app.ts');
    await settle();
    expect(changed).toEqual(['f1']);

    // A .gitignore change forgets the answers: the folder is asked about again.
    ignored = new Set();
    w.emit('change', '.gitignore');
    await settle();
    w.emit('change', '.cache\\blob9');
    await settle();
    expect(asked.filter((d) => d === '.cache/')).toHaveLength(2);
    expect(changed).toEqual(['f1', 'f1', 'f1']);
  });

  it('asks about many changed folders in one go, one ask at a time (#568)', async () => {
    const watcher = new FakeWatcher();
    const asks: string[][] = [];
    const answer: ((ignored: string[]) => void)[] = [];
    const changed: string[] = [];
    const gw = new GitWatch(
      async () => 'C:\\r',
      (id) => changed.push(id),
      {
        watch: (_dir, listener) => {
          watcher.on('change', (name: string) => listener('change', name));
          return watcher;
        },
        gitDir: async () => null,
        gitIgnores: (_root, dirs) => {
          asks.push([...dirs]);
          return new Promise((resolve) => answer.push((ignored) => resolve(new Set(ignored))));
        },
      },
    );
    await gw.track('f1', 'C:\\r');
    // A package cache unpacked in the repo: the first folder is asked about, the rest wait for it.
    for (let i = 0; i < 300; i++) watcher.emit('change', `cache\\p${i}\\index.js`);
    watcher.emit('change', 'cache\\p0\\more.js');
    expect(asks).toEqual([['cache/p0/']]);
    answer[0]?.(['cache/p0/']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks).toHaveLength(2);
    expect(asks[1]).toHaveLength(299);
    expect(changed).toEqual([]);

    // One folder of the batch is not ignored: the panel refreshes, once.
    answer[1]?.((asks[1] ?? []).slice(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toEqual(['f1']);
    // Nothing is asked twice, and a folder inside an ignored one is not asked about at all.
    watcher.emit('change', 'cache\\p7\\again.js');
    watcher.emit('change', 'cache\\p7\\lib\\deep\\x.js');
    await vi.advanceTimersByTimeAsync(1000);
    expect(asks).toHaveLength(2);
    expect(changed).toEqual(['f1']);
  });

  it('keeps no answer that an ignore file changed under (#568)', async () => {
    const watcher = new FakeWatcher();
    const asks: string[][] = [];
    const answer: ((ignored: string[]) => void)[] = [];
    const gw = new GitWatch(
      async () => 'C:\\r',
      () => {},
      {
        watch: (_dir, listener) => {
          watcher.on('change', (name: string) => listener('change', name));
          return watcher;
        },
        gitDir: async () => null,
        gitIgnores: (_root, dirs) => {
          asks.push([...dirs]);
          return new Promise((resolve) => answer.push((ignored) => resolve(new Set(ignored))));
        },
      },
    );
    await gw.track('f1', 'C:\\r');
    watcher.emit('change', 'logs\\a.log');
    watcher.emit('change', '.gitignore');
    answer[0]?.([]);
    await vi.advanceTimersByTimeAsync(1000);
    watcher.emit('change', 'logs\\b.log');
    expect(asks).toEqual([['logs/'], ['logs/']]);
  });

  it('ignores changes only in ignored paths', async () => {
    const { gw, watchers, changed } = setup({ 'C:\\r': 'C:\\r' });
    await gw.track('f1', 'C:\\r');
    watchers.get('C:\\r')?.emit('change', '.git\\objects\\aa\\bb');
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([]);
  });

  it("ignores the app's data folder and Claude's session files inside a watched repo", async () => {
    const watchers = new Map<string, FakeWatcher>();
    const changed: string[] = [];
    const gw = new GitWatch(
      async () => 'C:\\Users\\Jane Doe',
      (id) => changed.push(id),
      {
        watch: (dir, listener) => {
          const w = new FakeWatcher();
          w.on('change', (name: string) => listener('change', name));
          watchers.set(dir, w);
          return w;
        },
        skip: [
          'C:\\Users\\Jane Doe\\AppData\\Roaming\\FlightDirector',
          'C:\\Users\\Jane Doe\\.claude',
        ],
      },
    );
    await gw.track('f1', 'C:\\Users\\Jane Doe\\notes');
    const w = watchers.get('C:\\Users\\Jane Doe') as FakeWatcher;
    w.emit('change', 'AppData\\Roaming\\FlightDirector\\flights.json');
    w.emit('change', '.claude\\projects\\x\\session.jsonl');
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([]);
    w.emit('change', 'notes\\todo.md');
    vi.advanceTimersByTime(500);
    expect(changed).toEqual(['f1']);
  });

  it('does not watch what it skips, nor Windows folders under a whole drive (#727)', async () => {
    const asked: [string, readonly string[] | undefined][] = [];
    const home = 'C:\\Users\\Jane Doe';
    const gw = new GitWatch(
      async (cwd) => cwd,
      () => {},
      {
        watch: (dir, _listener, skip) => {
          asked.push([dir, skip]);
          return new FakeWatcher();
        },
        skip: [`${home}\\AppData`, `${home}\\.claude`],
        system: ['C:\\Windows'],
        gitDir: async () => null,
      },
    );
    await gw.track('home', home);
    await gw.track('drive', 'C:\\');
    await gw.track('repo', `${home}\\shop`);
    await gw.track('temp', `${home}\\AppData\\Local\\Temp\\shop`);
    expect(asked).toEqual([
      [home, [`${home}\\AppData`, `${home}\\.claude`]],
      ['C:\\', [`${home}\\AppData`, `${home}\\.claude`, 'C:\\Windows']],
      [`${home}\\shop`, []],
      [`${home}\\AppData\\Local\\Temp\\shop`, []],
    ]);
  });

  it('closes the watcher when the last flight in the repo is untracked', async () => {
    const { gw, watchers } = setup({ 'C:\\r\\a': 'C:\\r', 'C:\\r\\b': 'C:\\r' });
    await gw.track('f1', 'C:\\r\\a');
    await gw.track('f2', 'C:\\r\\b');
    gw.untrack('f1');
    expect(watchers.get('C:\\r')?.closed).toBe(false);
    gw.untrack('f2');
    expect(watchers.get('C:\\r')?.closed).toBe(true);
  });

  it("watches a linked worktree's git folder too, so a commit there refreshes the panel", async () => {
    const root = 'C:\\.flights\\r\\api';
    const gitDir = 'C:\\r\\.git\\worktrees\\api';
    const { gw, watchers, changed } = setup({ [root]: root }, { [root]: gitDir });
    await gw.track('f1', root);
    expect([...watchers.keys()]).toEqual([root, gitDir]);

    const w = watchers.get(gitDir) as FakeWatcher;
    // Its logs change with every commit and say nothing new.
    w.emit('change', 'logs\\HEAD');
    vi.advanceTimersByTime(1000);
    expect(changed).toEqual([]);
    w.emit('change', 'index');
    w.emit('change', 'HEAD');
    watchers.get(root)?.emit('change', 'src\\x.ts');
    vi.advanceTimersByTime(500);
    expect(changed).toEqual(['f1']);

    gw.untrack('f1');
    expect(watchers.get(root)?.closed).toBe(true);
    expect(w.closed).toBe(true);
  });

  it('starts no watch for a flight untracked while its repo was looked at', async () => {
    const watchers: string[] = [];
    let release = (_dir: string | null) => {};
    const read = new Promise<string | null>((resolve) => {
      release = resolve;
    });
    let asked = () => {};
    const reading = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const gw = new GitWatch(
      async () => 'C:\\r',
      () => {},
      {
        watch: (dir) => {
          watchers.push(dir);
          return new FakeWatcher();
        },
        skip: [],
        gitDir: () => {
          asked();
          return read;
        },
      },
    );
    const tracking = gw.track('f1', 'C:\\r');
    await reading;
    gw.untrack('f1');
    release(null);
    await tracking;
    expect(watchers).toEqual([]);
  });

  it('pokes one flight at once (the Stop hook) and skips folders outside any repo', async () => {
    const { gw, watchers, changed } = setup({ 'C:\\plain': null });
    await gw.track('f1', 'C:\\plain');
    expect(watchers.size).toBe(0);
    gw.poke('f1');
    expect(changed).toEqual(['f1']);
  });
});

describe('GitWatch root lookups', () => {
  it('looks up a folder once, also when it is in no repo', async () => {
    let lookups = 0;
    const gw = new GitWatch(
      async () => {
        lookups++;
        return null;
      },
      () => {},
      { watch: () => new FakeWatcher() },
    );
    await Promise.all([gw.track('f1', 'C:\\plain'), gw.track('f1', 'C:\\plain')]);
    await gw.track('f1', 'C:\\plain');
    expect(lookups).toBe(1);
  });

  // Root lookups that answer only when the test says so, in the order they were asked.
  function heldLookups() {
    const answers: ((root: string | null) => void)[] = [];
    const watchers = new Map<string, FakeWatcher>();
    const gw = new GitWatch(
      () => new Promise((resolve) => answers.push(resolve)),
      () => {},
      {
        watch: (dir) => {
          const w = new FakeWatcher();
          watchers.set(dir, w);
          return w;
        },
        skip: [],
        gitDir: async () => null,
      },
    );
    return { gw, answers, watchers };
  }

  it('starts no watch for a flight untracked while its repo root was looked up (#385)', async () => {
    const { gw, answers, watchers } = heldLookups();
    const tracking = gw.track('f1', 'C:\\r');
    gw.untrack('f1');
    answers[0]?.('C:\\r');
    await tracking;
    expect(watchers.size).toBe(0);

    // Tracked again later, it is watched as usual.
    const again = gw.track('f1', 'C:\\r');
    answers[1]?.('C:\\r');
    await again;
    expect([...watchers.keys()]).toEqual(['C:\\r']);
    gw.untrack('f1');
    expect(watchers.get('C:\\r')?.closed).toBe(true);
  });

  it('forgets a folder in no repo when its flight is untracked during the lookup (#385)', async () => {
    const { gw, answers, watchers } = heldLookups();
    const tracking = gw.track('f1', 'C:\\plain');
    gw.untrack('f1');
    answers[0]?.(null);
    await tracking;

    // Not remembered as outside any repo: tracking it again looks it up again.
    const again = gw.track('f1', 'C:\\r');
    expect(answers).toHaveLength(2);
    answers[1]?.('C:\\r');
    await again;
    expect([...watchers.keys()]).toEqual(['C:\\r']);
  });

  it('keeps the newer lookup when a flight is untracked and tracked again during one (#385)', async () => {
    const { gw, answers, watchers } = heldLookups();
    const first = gw.track('f1', 'C:\\r');
    gw.untrack('f1');
    const second = gw.track('f1', 'C:\\r');
    expect(answers).toHaveLength(2);
    answers[0]?.('C:\\r');
    await first;
    expect(watchers.size).toBe(0);
    answers[1]?.('C:\\r');
    await second;
    expect([...watchers.keys()]).toEqual(['C:\\r']);
    gw.untrack('f1');
    expect(watchers.get('C:\\r')?.closed).toBe(true);
  });
});

describe('wireGitWatch', () => {
  it('tracks running flights, untracks exited ones, and refreshes on a Stop hook', () => {
    let flights: Pick<FlightInfo, 'id' | 'cwd' | 'exit'>[] = [];
    let changed = () => {};
    let hooked = (_id: string, _payload: HookPayload) => {};
    const registry = {
      list: () => flights as FlightInfo[],
      onChange: (fn: () => void) => {
        changed = fn;
      },
      onHook: (fn: (id: string, payload: HookPayload) => void) => {
        hooked = fn;
      },
    };
    const calls: string[] = [];
    wireGitWatch(registry, {
      track: async (id, cwd) => {
        calls.push(`track ${id} ${cwd}`);
      },
      untrack: (id) => calls.push(`untrack ${id}`),
      poke: (id) => calls.push(`poke ${id}`),
    });

    const cwd = 'C:\\Users\\Jane Doe\\repo';
    flights = [{ id: 'a', cwd, exit: null }];
    changed();
    hooked('a', { hook_event_name: 'SessionStart' } as HookPayload);
    expect(calls).toEqual([`track a ${cwd}`]);
    hooked('a', { hook_event_name: 'Stop' } as HookPayload);
    flights = [{ id: 'a', cwd, exit: { exitCode: 0 } }];
    changed();
    expect(calls).toEqual([`track a ${cwd}`, 'poke a', 'untrack a']);
  });
});

describe('gitIgnoresWith', () => {
  const failed = (message: string) => Promise.reject(new Error(message));

  it('asks about many folders with few runs, one at a time, each within the command line (#568)', async () => {
    let running = 0;
    let most = 0;
    const runs: string[][] = [];
    const ignores = gitIgnoresWith(async (_cwd, args) => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running--;
      const dirs = args.slice(args.indexOf('--') + 1);
      runs.push(dirs);
      const ignored = dirs.filter((d) => d.includes('cache'));
      return ignored.length ? `${ignored.join('\n')}\n` : failed('exit 1');
    });
    const dirs = Array.from({ length: 1000 }, (_, i) => `${i % 2 ? 'cache' : 'src'}/package ${i}/`);
    const out = await ignores('C:\\r', dirs);
    expect(out.size).toBe(500);
    expect(runs.flat()).toEqual(dirs);
    expect(runs.length).toBeLessThan(4);
    expect(most).toBe(1);
    for (const run of runs) expect(run.join('" "').length).toBeLessThan(30_000);
  });

  it('still answers for the rest when folders are inside a submodule or past a link', async () => {
    let runs = 0;
    const ignores = gitIgnoresWith((_cwd, args) => {
      runs++;
      const dirs = args.slice(args.indexOf('--') + 1);
      const inside = dirs.find((d) => d.startsWith('sub/'));
      if (inside) return failed(`fatal: Pathspec '${inside}' is in submodule 'sub'`);
      const past = dirs.find((d) => d.startsWith('link/'));
      if (past) return failed(`fatal: pathspec '${past}' is beyond a symbolic link`);
      const ignored = dirs.filter((d) => d.startsWith('out'));
      return ignored.length ? Promise.resolve(`${ignored.join('\n')}\n`) : failed('exit 1');
    });
    const inside = Array.from({ length: 200 }, (_, i) => `sub/p${i}/`);
    const dirs = ['out1/', ...inside, 'subway/', 'link/x/', 'out2/'];
    expect([...(await ignores('C:\\r', dirs))]).toEqual(['out1/', 'out2/']);
    // One more run for the submodule, however many of its folders changed, and one for the link.
    expect(runs).toBe(3);
  });

  it('runs git once when it cannot answer at all', async () => {
    let runs = 0;
    const ignores = gitIgnoresWith(() => {
      runs++;
      return failed('fatal: not a git repository');
    });
    expect((await ignores('C:\\r', ['a/', 'b/', 'c/'])).size).toBe(0);
    expect(runs).toBe(1);
  });
});
