import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, MoveRequest } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FlightRegistry, type PtyLike } from './flights.js';
import { GitService } from './git.js';
import { moveDraft, startMove } from './move.js';
import { backsFor } from './move-back.js';
import { MovePackService } from './move-pack.js';
import { phoneMay } from './phone-server.js';
import { resumableRecords, resumeOptions } from './resume.js';

const SESSION = '7b1f8a52-1d2c-4b7e-9a51-3c5d7e9f1a2b';
let dir = '';
let repo = '';
let exits = true;
let registry: FlightRegistry;
let services: Parameters<typeof startMove>[0] & Parameters<typeof moveDraft>[0];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd move '));
  repo = path.join(dir, 'My Repo');
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo,
    });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://example.com/x/y.git');
  writeFileSync(path.join(repo, 'a.txt'), 'hi\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
  exits = true;
  registry = new FlightRegistry(() => {
    let onExit: ((e: { exitCode: number }) => void) | undefined;
    const pty: PtyLike = {
      pid: 1,
      onData: () => ({ dispose: () => {} }),
      onExit: (fn) => {
        onExit = fn;
        return { dispose: () => {} };
      },
      write: () => {},
      resize: () => {},
      kill: () => {
        if (exits) setTimeout(() => onExit?.({ exitCode: 1 }), 5);
      },
    };
    return pty;
  });
  services = {
    registry,
    git: new GitService(),
    packs: new MovePackService(),
    backs: backsFor(registry, null),
  };
});
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

const start = (more: object = {}): FlightInfo =>
  registry.create(repo, { args: [], name: 'cart', ...more } as never);
async function request(id: string): Promise<MoveRequest> {
  const draft = await moveDraft(services, id);
  return {
    state: draft.state,
    parent: dir,
    file: 'cart.zip',
    handoff: draft.handoff,
    branches: [],
    stashes: [],
    changes: true,
    items: [],
  };
}

describe('moving a flight to another computer (#687)', () => {
  it('stops the flight, packs its work, and marks its row, with no token or session id', async () => {
    const flight = start();
    registry.hook(flight.id, {
      hook_event_name: 'SessionStart',
      session_id: SESSION,
      source: 'startup',
    });
    registry.hook(flight.id, { hook_event_name: 'UserPromptSubmit', prompt: 'go' });
    const other = start({ name: 'beside it' });
    const draft = await moveDraft(services, flight.id);
    expect(draft.running).toEqual(['beside it']);
    expect(draft.handoff).toContain('moved to this folder from another computer');
    expect(draft.handoff).toContain('Origin: https://example.com/x/y.git');
    expect(draft.handoff).toContain('Uncommitted changes:\n- a.txt (modified)');
    expect(draft.handoff).toMatch(/wait for my go-ahead\.$/);
    expect(draft.handoff).not.toContain(dir);
    const job = await startMove(services, flight.id, await request(flight.id));
    expect(registry.info(flight.id).exit).not.toBeNull();
    expect(registry.info(other.id).exit).toBeNull();
    await expect.poll(() => services.packs.status(job.id)?.state, { timeout: 15_000 }).toBe('done');
    const now = registry.info(flight.id);
    expect(now.moved).toEqual({ at: expect.any(Number), file: 'cart.zip' });

    const raw = (await readFile(path.join(dir, 'cart.zip'))).toString('latin1');
    for (const secret of [SESSION, flight.id, ...registry.hookTokens()]) {
      expect(raw).not.toContain(secret);
    }

    // Kept for a resume after a restart, and gone once it goes on here.
    const [record] = resumableRecords([now], 1);
    expect(record?.moved?.file).toBe('cart.zip');
    expect(resumeOptions(now, SESSION)).not.toHaveProperty('moved');
  });

  it('packs nothing when the flight does not stop', async () => {
    exits = false;
    const flight = start();
    const body = await request(flight.id);
    await expect(startMove(services, flight.id, body, 60)).rejects.toThrow(/nothing was packed/);
    expect(existsSync(path.join(dir, 'cart.zip'))).toBe(false);
    expect(registry.info(flight.id).moved).toBeUndefined();
  });

  it("refuses the Assistant, a mission's flight, and the sign-in, before anything stops", async () => {
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Refunds' };
    for (const more of [{ role: 'assistant' }, { constellation }, { signIn: true }]) {
      const f = start(more);
      await expect(moveDraft(services, f.id)).rejects.toThrow(/your own flights/);
      await expect(startMove(services, f.id, {} as never)).rejects.toThrow(/your own flights/);
      expect(registry.info(f.id).exit).toBeNull();
    }
  });

  it('is not reachable from a phone', () => {
    expect(phoneMay('GET', '/flights/x/move')).toBe(false);
    expect(phoneMay('POST', '/flights/x/move')).toBe(false);
    expect(phoneMay('GET', '/move/x')).toBe(false);
    expect(phoneMay('DELETE', '/move/x')).toBe(false);
  });
});
