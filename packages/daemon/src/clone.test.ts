import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CloneService,
  cloneEnv,
  cloneError,
  cloneProgress,
  parseGitHubRepos,
  type SpawnClone,
  spawnClone,
} from './clone.js';
import { RequestError } from './errors.js';
import { NO_REPO_HOOKS } from './git.js';

describe('cloneProgress', () => {
  it("reads the latest step and percent from git's redrawn progress", () => {
    const stderr =
      "Cloning into 'repo'...\nremote: Enumerating objects: 27, done.\nReceiving objects:  10% (3/27)\rReceiving objects:  45% (12/27)\r";
    expect(cloneProgress(stderr)).toEqual({ phase: 'Receiving objects', percent: 45 });
    expect(cloneProgress(`${stderr}\nResolving deltas: 100% (5/5), done.\n`)).toEqual({
      phase: 'Resolving deltas',
      percent: 100,
    });
  });

  it('says it is connecting before git gives a number, and nothing before that', () => {
    expect(cloneProgress("Cloning into 'repo'...\n")).toEqual({
      phase: 'Connecting',
      percent: null,
    });
    expect(cloneProgress('')).toEqual({ phase: null, percent: null });
  });
});

describe('cloneError', () => {
  it('says what went wrong in plain words', () => {
    expect(
      cloneError("remote: Repository not found.\nfatal: repository 'https://x' not found"),
    ).toMatch(/^The repository was not found/);
    expect(cloneError('fatal: Authentication failed for https://x')).toMatch(/could not sign in/);
    expect(cloneError('git@github.com: Permission denied (publickey).')).toMatch(
      /could not sign in/,
    );
    expect(cloneError('fatal: unable to access: Could not resolve host: nope')).toMatch(
      /Could not reach the host/,
    );
    expect(cloneError("Cloning into 'x'...\nfatal: something else broke\n")).toBe(
      'something else broke',
    );
  });
});

describe('parseGitHubRepos', () => {
  it("keeps each repository's name, clone URLs, and visibility", () => {
    const json = JSON.stringify([
      {
        full_name: 'me/app',
        clone_url: 'https://github.com/me/app.git',
        ssh_url: 'git@github.com:me/app.git',
        private: true,
        description: 'An app',
      },
      { full_name: 'broken' },
    ]);
    expect(parseGitHubRepos(json)).toEqual([
      {
        name: 'me/app',
        url: 'https://github.com/me/app.git',
        sshUrl: 'git@github.com:me/app.git',
        private: true,
        description: 'An app',
      },
    ]);
  });
});

describe('the clone environment (#342)', () => {
  it('allows only https and ssh, never prompts, and turns every repo hook off', () => {
    // A parent env with file allowed must not leak through: the clone sets its own limit.
    const env = cloneEnv({ PATH: process.env.PATH, GIT_ALLOW_PROTOCOL: 'file' });
    expect(env.GIT_ALLOW_PROTOCOL).toBe('https:ssh');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.LC_ALL).toBe('C');
    for (const key of [
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_KEY_0',
      'GIT_CONFIG_VALUE_0',
      'GIT_CONFIG_KEY_1',
      'GIT_CONFIG_VALUE_1',
    ]) {
      expect(NO_REPO_HOOKS[key]).toBeDefined();
      expect(env[key]).toBe(NO_REPO_HOOKS[key]);
    }
    expect(env.GIT_CONFIG_COUNT).toBe(NO_REPO_HOOKS.GIT_CONFIG_COUNT);
    expect(env.GIT_CONFIG_KEY_0).toBe('core.fsmonitor');
    expect(env.GIT_CONFIG_KEY_1).toBe('core.hooksPath');
  });

  it("reaches real git: a file:// URL fails with transport 'file' not allowed", async () => {
    const work = await mkdtemp(path.join(os.tmpdir(), 'fd clone env '));
    try {
      const source = path.join(work, 'source');
      const target = path.join(work, 'target');
      await mkdir(source);
      execFileSync('git', ['init', '--quiet'], { cwd: source });
      await writeFile(path.join(source, 'README.md'), 'hi');
      const git = (args: string[]) =>
        execFileSync(
          'git',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
          { cwd: source },
        );
      git(['add', '.']);
      git(['commit', '--quiet', '-m', 'first']);
      const child = spawnClone(['clone', '--', pathToFileURL(source).href, target], work);
      let stderr = '';
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
      expect(code).not.toBe(0);
      expect(stderr).toMatch(/transport 'file' not allowed/);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
});

/** A stand-in for git clone: writes into the target, prints `stderr`, and exits with `code`. */
function fakeGit(code: number, stderr: string, calls: string[][], hold = false): SpawnClone {
  return (args) => {
    calls.push([...args]);
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const err = new PassThrough();
    // Killed, it writes nothing more, as git stops writing once it has exited.
    let killed = false;
    Object.assign(child, {
      stderr: err,
      kill: () => {
        killed = true;
        setTimeout(() => child.emit('close', null), 0);
      },
    });
    const target = args.at(-1) as string;
    setTimeout(async () => {
      try {
        if (killed) return;
        await mkdir(target, { recursive: true });
        if (killed) return;
        await writeFile(path.join(target, 'README.md'), 'hi');
      } catch {
        return; // the folder went (a cancel): nothing more to write
      }
      err.write(stderr);
      if (!hold) setTimeout(() => child.emit('close', code), 5);
    }, 5);
    return child;
  };
}

const settle = (svc: CloneService, id: string) =>
  new Promise<ReturnType<CloneService['status']>>((resolve) => {
    const tick = () => {
      const s = svc.status(id);
      if (s && s.state !== 'cloning') resolve(s);
      else setTimeout(tick, 5);
    };
    tick();
  });

describe('CloneService (#102)', () => {
  let parent: string;
  beforeEach(async () => {
    parent = await mkdtemp(path.join(os.tmpdir(), 'fd clone '));
  });
  afterEach(async () => {
    await rm(parent, { recursive: true, force: true });
  });
  const url = 'https://github.com/me/app.git';

  it('runs a fixed git clone with the URL after --, then adds the folder to Recent', async () => {
    const calls: string[][] = [];
    const recent: string[] = [];
    const svc = new CloneService(async (f) => void recent.push(f), fakeGit(0, '', calls));
    const started = await svc.start({ url, parent, folder: 'app' });
    expect(calls).toEqual([
      ['clone', '--progress', '--no-recurse-submodules', '--', url, path.join(parent, 'app')],
    ]);
    expect((await settle(svc, started.id))?.state).toBe('done');
    expect(recent).toEqual([path.join(parent, 'app')]);
  });

  it('removes the folder of a clone that failed, and says why', async () => {
    const svc = new CloneService(async () => {}, fakeGit(128, 'fatal: Authentication failed', []));
    const started = await svc.start({ url, parent, folder: 'app' });
    const end = await settle(svc, started.id);
    expect(end?.state).toBe('failed');
    expect(end?.error).toMatch(/could not sign in/);
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
  });

  it('cancels a running clone and removes its folder', async () => {
    const svc = new CloneService(async () => {}, fakeGit(0, '', [], true));
    const started = await svc.start({ url, parent, folder: 'app' });
    // Cancel once the clone has written something, however slow the disk is.
    while (!existsSync(path.join(parent, 'app', 'README.md'))) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((await svc.cancel(started.id))?.state).toBe('cancelled');
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
  });

  it("removes a cancelled clone's folder that stays busy for a while after git is stopped (#493)", async () => {
    const svc = new CloneService(async () => {}, fakeGit(0, '', [], true));
    const started = await svc.start({ url, parent, folder: 'app' });
    const file = path.join(parent, 'app', 'README.md');
    while (!existsSync(file)) await new Promise((r) => setTimeout(r, 5));
    // As a helper git started (git-remote-https, index-pack) holds the folder open a moment longer.
    const helper = spawn(process.execPath, [
      '-e',
      'const fs = require("node:fs"); fs.openSync(process.argv[1], "r"); process.chdir(process.argv[2]); setTimeout(() => {}, 2000);',
      file,
      path.join(parent, 'app'),
    ]);
    await new Promise((r) => setTimeout(r, 300));
    expect((await svc.cancel(started.id))?.state).toBe('cancelled');
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
    helper.kill();
  }, 30_000);

  it('at Quit, stops every running clone and removes its folder, leaving finished ones', async () => {
    const done = new CloneService(async () => {}, fakeGit(0, '', []));
    const finished = await done.start({ url, parent, folder: 'kept' });
    while (done.status(finished.id)?.state === 'cloning') {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(done.running()).toBe(false);
    await done.dispose();
    expect(existsSync(path.join(parent, 'kept'))).toBe(true);

    const svc = new CloneService(async () => {}, fakeGit(0, '', [], true));
    const a = await svc.start({ url, parent, folder: 'a' });
    const b = await svc.start({ url, parent, folder: 'b' });
    // Quit waits longer while one runs (#617).
    expect(svc.running()).toBe(true);
    for (const f of ['a', 'b']) {
      while (!existsSync(path.join(parent, f, 'README.md'))) {
        await new Promise((r) => setTimeout(r, 5));
      }
    }
    await svc.dispose();
    expect([svc.status(a.id)?.state, svc.status(b.id)?.state]).toEqual(['cancelled', 'cancelled']);
    expect(svc.running()).toBe(false);
    expect(existsSync(path.join(parent, 'a'))).toBe(false);
    expect(existsSync(path.join(parent, 'b'))).toBe(false);
  });

  it('refuses a folder that exists, a missing parent, and a URL it does not take', async () => {
    const calls: string[][] = [];
    const svc = new CloneService(async () => {}, fakeGit(0, '', calls));
    await mkdir(path.join(parent, 'taken'));
    await writeFile(path.join(parent, 'taken', 'keep.txt'), 'mine');
    await expect(svc.start({ url, parent, folder: 'taken' })).rejects.toThrow(/already exists/);
    expect(existsSync(path.join(parent, 'taken', 'keep.txt'))).toBe(true);
    await expect(
      svc.start({ url, parent: path.join(parent, 'nope'), folder: 'a' }),
    ).rejects.toThrow(/does not exist/);
    await expect(svc.start({ url: 'ext::sh -c x', parent, folder: 'a' })).rejects.toBeInstanceOf(
      RequestError,
    );
    expect(calls).toEqual([]);
  });

  it('reports a clone whose git never starts, and removes its folder', async () => {
    const calls: string[][] = [];
    const missing: SpawnClone = (args) => {
      calls.push([...args]);
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      Object.assign(child, { stderr: new PassThrough(), kill: () => {} });
      setTimeout(() => {
        child.emit('error', Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }));
        // Node follows it with 'close' at once: the reason stays the first one (#495).
        child.emit('close', -2);
      }, 5);
      return child;
    };
    const svc = new CloneService(async () => {}, missing);
    const started = await svc.start({ url, parent, folder: 'app' });
    expect(calls).toHaveLength(1);
    const end = await settle(svc, started.id);
    expect(end?.state).toBe('failed');
    expect(end?.error).toBe('Could not start git: spawn git ENOENT');
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
  });

  it('removes its folder, and keeps no job, when git cannot even be asked (#495)', async () => {
    const svc = new CloneService(
      async () => {},
      () => {
        throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
      },
    );
    await expect(svc.start({ url, parent, folder: 'app' })).rejects.toThrow(
      'Could not start git: spawn EPERM',
    );
    expect(existsSync(path.join(parent, 'app'))).toBe(false);
    // The name is free again.
    const again = new CloneService(async () => {}, fakeGit(0, '', []));
    const second = await again.start({ url, parent, folder: 'app' });
    expect((await settle(again, second.id))?.state).toBe('done');
  });

  it('leaves a finished clone alone when cancel is asked, and answers null for an unknown id', async () => {
    const svc = new CloneService(async () => {}, fakeGit(0, '', []));
    expect(await svc.cancel('unknown')).toBeNull();
    const started = await svc.start({ url, parent, folder: 'app' });
    expect((await settle(svc, started.id))?.state).toBe('done');
    const after = await svc.cancel(started.id);
    expect(after?.state).toBe('done');
    expect(existsSync(path.join(parent, 'app', 'README.md'))).toBe(true);
  });

  it("refuses a second clone into a running clone's folder, and leaves the first alone", async () => {
    const calls: string[][] = [];
    const svc = new CloneService(async () => {}, fakeGit(0, '', calls, true));
    const both = await Promise.allSettled([
      svc.start({ url, parent, folder: 'app' }),
      svc.start({ url, parent, folder: 'app' }),
    ]);
    const won = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    const lost = both.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : []));
    expect(won).toHaveLength(1);
    expect(lost).toEqual([expect.stringMatching(/already exists/)]);
    expect(calls).toHaveLength(1);
    expect(existsSync(path.join(parent, 'app'))).toBe(true);
    await svc.cancel((won[0] as { id: string }).id);
  });
});
