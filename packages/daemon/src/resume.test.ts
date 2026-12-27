import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, FlightRecord } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  carryOver,
  MAX_PENDING,
  ResumeLog,
  restartOptions,
  resumableRecords,
  resumeOptions,
} from './resume.js';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd resume '));
  file = path.join(dir, 'flights.json');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

// UUID-shaped, as Claude Code session ids are: the last group encodes the record id.
const sid = (id: string) => `deadbeef-0000-4000-8000-${String(id.charCodeAt(0)).padStart(12, '0')}`;

const rec = (id: string, sessionId = sid(id)): FlightRecord => ({
  id,
  cwd: `C:\\Users\\Jane Doe\\${id}`,
  args: ['--model', 'opus'],
  sessionId,
  savedAt: 1,
});

const onDisk = async () => JSON.parse(await readFile(file, 'utf8')) as FlightRecord[];

describe('ResumeLog', () => {
  it('starts with nothing pending when there is no file or it is corrupt', async () => {
    expect((await ResumeLog.open(file)).pending()).toEqual([]);
    await writeFile(file, '{ nope');
    expect((await ResumeLog.open(file)).pending()).toEqual([]);
  });

  it('does not save over a flights.json it could not read, and reads it on a later save', async () => {
    await writeFile(file, JSON.stringify([rec('a')]));
    let locked = true;
    const read = (f: string) =>
      locked
        ? Promise.reject(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
        : readFile(f, 'utf8');
    const log = await ResumeLog.open(file, read);
    let saved = 0;
    log.onSaved(() => saved++);
    expect(log.pending()).toEqual([]);
    expect(log.unsaved()).toBe(true);
    await log.saveLive([rec('new')]);
    expect((await onDisk()).map((r) => r.id)).toEqual(['a']);
    expect([log.unsaved(), saved]).toEqual([true, 0]);
    locked = false;
    await log.saveLive([rec('new')]);
    expect([log.unsaved(), saved]).toEqual([false, 1]);
    expect(log.pending().map((r) => r.id)).toEqual(['a']);
    expect((await onDisk()).map((r) => r.id)).toEqual(['a', 'new']);
  });

  it('drops only the invalid records, not the whole file', async () => {
    const evil = { ...rec('d'), args: ['--mcp-config', 'C:\\temp\\evil.json'] };
    const original = JSON.stringify([rec('a'), rec('b', 'not-a-uuid'), rec('c'), evil]);
    await writeFile(file, original);
    expect((await ResumeLog.open(file)).pending().map((r) => r.id)).toEqual(['a', 'c']);
    // The original is kept aside, since the next save rewrites flights.json.
    const aside = (await readdir(dir)).filter((f) => f.startsWith('flights.corrupt-'));
    expect(aside).toHaveLength(1);
    expect(await readFile(path.join(dir, aside[0] as string), 'utf8')).toBe(original);
  });

  it('offers the previous run as pending and keeps it on disk next to live flights', async () => {
    await writeFile(file, JSON.stringify([rec('a'), rec('b')]));
    const log = await ResumeLog.open(file);
    expect(log.pending().map((r) => r.id)).toEqual(['a', 'b']);

    await log.saveLive([rec('new')]);
    expect((await onDisk()).map((r) => r.id)).toEqual(['a', 'b', 'new']);
  });

  it('take removes one pending record and returns it; dismiss drops one or all', async () => {
    await writeFile(file, JSON.stringify([rec('a'), rec('b'), rec('c')]));
    const log = await ResumeLog.open(file);
    expect(log.take('b')?.sessionId).toBe(sid('b'));
    expect(log.take('b')).toBeNull();
    await log.dismiss('a');
    expect(log.pending().map((r) => r.id)).toEqual(['c']);
    await log.dismiss();
    expect(log.pending()).toEqual([]);
    expect(await onDisk()).toEqual([]);
  });

  it('marks records whose cut-off turn was told, on disk too, and they still resume as cut off (#612)', async () => {
    await writeFile(file, JSON.stringify([{ ...rec('a'), busy: true }, rec('b')]));
    const log = await ResumeLog.open(file);
    await log.markCutOffTold(['a']);
    expect(log.pending().map((r) => [r.id, r.cutOffTold ?? false])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    const again = await ResumeLog.open(file);
    expect(again.pending()[0]).toMatchObject({ id: 'a', busy: true, cutOffTold: true });
    const told = again.pending()[0] as FlightRecord;
    expect(resumeOptions(told, told.sessionId)).toMatchObject({ interrupted: true });
  });

  it('does not rewrite flights.json when only savedAt changed', async () => {
    const log = await ResumeLog.open(file);
    await log.saveLive([rec('a')]);
    await log.saveLive([{ ...rec('a'), savedAt: 99 }]);
    expect((await onDisk()).map((r) => r.savedAt)).toEqual([1]);
    await log.saveLive([{ ...rec('a'), savedAt: 99, name: 'api' }]);
    expect(await onDisk()).toMatchObject([{ savedAt: 99, name: 'api' }]);
  });

  it('stops writing once frozen, so flights stopped by Quit stay resumable', async () => {
    const log = await ResumeLog.open(file);
    await log.saveLive([rec('a')]);
    log.freeze();
    await log.saveLive([]);
    expect((await onDisk()).map((r) => r.id)).toEqual(['a']);
  });

  it('reads the live records once for a burst of changes in one turn', async () => {
    const log = await ResumeLog.open(file);
    let reads = 0;
    for (const id of ['a', 'b', 'c']) {
      log.saveLiveSoon(() => {
        reads++;
        return [rec(id)];
      });
    }
    expect(reads).toBe(0);
    await new Promise((r) => setImmediate(r));
    await log.settled();
    expect(reads).toBe(1);
    expect((await onDisk()).map((r) => r.id)).toEqual(['c']);
  });

  it('still saves a change from the turn Quit came in, then stops', async () => {
    const log = await ResumeLog.open(file);
    log.saveLiveSoon(() => [rec('a')]);
    log.freeze();
    await log.settled();
    expect((await onDisk()).map((r) => r.id)).toEqual(['a']);
    log.saveLiveSoon(() => []);
    await new Promise((r) => setImmediate(r));
    await log.settled();
    expect((await onDisk()).map((r) => r.id)).toEqual(['a']);
  });

  it('keeps working when flights.json cannot be written', async () => {
    await writeFile(file, JSON.stringify([rec('a'), rec('b')]));
    const log = await ResumeLog.open(file);
    // Writes now fail: the folder is gone. take must not leave an unhandled rejection.
    await rm(dir, { recursive: true, force: true });
    expect(log.take('a')?.id).toBe('a');
    await log.settled();
    await expect(log.saveLive([rec('c')])).rejects.toThrow();
    expect(log.pending().map((r) => r.id)).toEqual(['b']);
  });

  it('keeps everything in memory without a file', async () => {
    const log = await ResumeLog.open(null);
    await log.saveLive([rec('a')]);
    expect(log.pending()).toEqual([]);
  });
});

describe('resumableRecords', () => {
  const info = (
    id: string,
    status: FlightInfo['status'],
    sessionId: string | null,
  ): FlightInfo => ({
    id,
    cwd: `D:\\work\\${id}`,
    args: [],
    pid: 1,
    exit: null,
    status,
    statusSince: 0,
    sessionId,
    hasConversation: id !== 'empty',
    muted: false,
    notice: null,
    name: null,
    color: '#4e94ce',
    worktree: null,
    stopped: false,
    crashSeen: false,
    hooksMissing: false,
    promptPending: false,
  });

  it('gives back the flights that were asleep, once, and offers the others (#641)', async () => {
    const live = resumableRecords(
      [info('sleeper', 'asleep', sid('a')), info('other', 'idle', sid('b'))],
      7,
      (id) => (id === 'sleeper' ? { since: 3, prompt: 'go on' } : undefined),
    );
    expect(live.map((r) => r.asleep)).toEqual([{ since: 3, prompt: 'go on' }, undefined]);
    await writeFile(file, JSON.stringify(live));
    const log = await ResumeLog.open(file);
    expect(log.takeAsleep().map((r) => [r.id, r.asleep.prompt])).toEqual([['sleeper', 'go on']]);
    expect(log.takeAsleep()).toEqual([]);
    expect(log.pending().map((r) => r.id)).toEqual(['other']);
  });

  it('keeps running flights that have a session id and a conversation', () => {
    const flights = [
      info('working', 'working', sid('w')),
      info('starting', 'starting', null),
      info('exited', 'exited', sid('e')),
      info('error', 'error', sid('r')),
      info('done', 'done', sid('d')),
      info('empty', 'idle', sid('x')),
    ];
    expect(resumableRecords(flights, 7).map((r) => [r.id, r.savedAt])).toEqual([
      ['working', 7],
      ['done', 7],
    ]);
  });

  it('never offers the Assistant, which resumes by itself', () => {
    const assistant = { ...info('assistant', 'idle', sid('a')), role: 'assistant' as const };
    expect(
      resumableRecords([assistant, info('done', 'done', sid('d'))], 7).map((r) => r.id),
    ).toEqual(['done']);
  });

  it('marks a flight that was in a turn, and resumes it as cut off (#553)', () => {
    const records = resumableRecords(
      [info('working', 'working', sid('w')), info('done', 'done', sid('d'))],
      7,
    );
    expect(records.map((r) => [r.id, r.busy])).toEqual([
      ['working', true],
      ['done', undefined],
    ]);
    expect(resumeOptions(records[0] as FlightRecord, sid('w')).interrupted).toBe(true);
    expect(resumeOptions(records[1] as FlightRecord, sid('d'))).not.toHaveProperty('interrupted');
    // Resumed as cut off and not sent on yet: idle, but a second Quit keeps it cut off.
    const again = resumableRecords([{ ...info('idle', 'idle', sid('i')), interrupted: true }], 7);
    expect(again.map((r) => r.busy)).toEqual([true]);
  });

  it('leaves out a stopped flight whose worktree was removed', () => {
    const stopped = { ...info('kept', 'exited', sid('k')), stopped: true };
    const gone = { ...info('gone', 'exited', sid('g')), stopped: true, worktreeRemoved: true };
    expect(resumableRecords([stopped, gone], 7).map((r) => r.id)).toEqual(['kept']);
  });
});

describe('resumableRecords settings', () => {
  it("keeps a flight's mute, name, color, and worktree", () => {
    const worktree = {
      repo: 'C:\\Users\\Jane Doe\\api',
      path: 'C:\\Users\\Jane Doe\\api-wt',
      branch: 'flight/api',
    };
    const flight: FlightInfo = {
      id: 'a',
      cwd: worktree.path,
      args: ['--model', 'opus'],
      pid: 1,
      exit: null,
      status: 'idle',
      statusSince: 0,
      sessionId: sid('a'),
      hasConversation: true,
      muted: true,
      notice: null,
      name: 'api',
      color: '#abcdef',
      worktree,
      stopped: false,
      crashSeen: false,
      hooksMissing: false,
      promptPending: false,
    };
    // Kept hands off for the Assistant (#538): the record and the resume keep it.
    const [kept] = resumableRecords([{ ...flight, handsOff: true }], 3);
    expect(kept?.handsOff).toBe(true);
    expect(restartOptions({ args: [], handsOff: true }).handsOff).toBe(true);
    expect(Object.keys(restartOptions({ args: [] }))).not.toContain('handsOff');
    expect(resumableRecords([flight], 3)).toEqual([
      {
        id: 'a',
        cwd: worktree.path,
        args: ['--model', 'opus'],
        sessionId: sid('a'),
        muted: true,
        name: 'api',
        color: '#abcdef',
        worktree,
        savedAt: 3,
      },
    ]);
    const constellation = { id: '5f0c2a8e-3b1d-4e6f-9a7b-1c2d3e4f5a6b', name: 'Checkout' };
    expect(resumableRecords([{ ...flight, constellation }], 3)[0]?.constellation).toEqual(
      constellation,
    );
    expect(restartOptions({ ...flight, constellation }).constellation).toEqual(constellation);
  });
});

describe('carryOver', () => {
  it('keeps the newest record per session and at most MAX_PENDING, in saved order', () => {
    const at = (id: string, savedAt: number, session = sid(id)): FlightRecord => ({
      ...rec(id, session),
      savedAt,
    });
    expect(carryOver([at('a', 1), at('a2', 5, sid('a')), at('b', 2)]).map((r) => r.id)).toEqual([
      'a2',
      'b',
    ]);
    const many = Array.from({ length: MAX_PENDING + 5 }, (_, i) =>
      at(`r${i}`, i, `deadbeef-0000-4000-8000-${String(i).padStart(12, '0')}`),
    );
    const kept = carryOver(many);
    expect(kept).toHaveLength(MAX_PENDING);
    expect(kept[0]?.id).toBe('r5');
    // Those that were asleep are no offers: none is dropped, and they take no other's place (#641).
    const asleep = many.map((r) => ({ ...r, id: `z${r.id}`, asleep: { since: 1 } }));
    expect(carryOver(asleep)).toHaveLength(MAX_PENDING + 5);
  });
});

describe('ResumeLog and live sessions', () => {
  it('drops a pending record once its session is live again', async () => {
    await writeFile(file, JSON.stringify([rec('a'), rec('b')]));
    const log = await ResumeLog.open(file);
    await log.saveLive([{ ...rec('resumed', sid('a')) }]);
    expect(log.pending().map((r) => r.id)).toEqual(['b']);
    expect((await onDisk()).map((r) => r.id)).toEqual(['b', 'resumed']);
  });
});

describe('resumableRecords and stopped flights', () => {
  it('keeps a stopped flight with a conversation, and drops one ended any other way', () => {
    const base = {
      cwd: 'D:\\work\\api',
      args: [],
      pid: 1,
      exit: { exitCode: 1 },
      status: 'exited' as const,
      statusSince: 0,
      sessionId: 'deadbeef-0000-4000-8000-000000000001',
      hasConversation: true,
      muted: false,
      notice: null,
      name: null,
      color: '#4e94ce',
      worktree: null,
      crashSeen: false,
      hooksMissing: false,
      promptPending: false,
    };
    const records = resumableRecords(
      [
        { ...base, id: 'stopped', stopped: true },
        { ...base, id: 'ended', stopped: false },
      ],
      5,
    );
    expect(records.map((r) => r.id)).toEqual(['stopped']);
  });
});

describe("resuming keeps a flight's issue", () => {
  it('saves it and starts with it again', () => {
    const flight: FlightInfo = {
      id: 'i',
      cwd: 'C:UsersJane Doeapi',
      args: [],
      pid: 1,
      exit: null,
      status: 'idle',
      statusSince: 0,
      sessionId: sid('i'),
      hasConversation: true,
      muted: false,
      notice: null,
      name: null,
      color: '#abcdef',
      worktree: null,
      stopped: false,
      crashSeen: false,
      hooksMissing: false,
      promptPending: false,
      issue: 12,
    };
    const [record] = resumableRecords([flight], 1);
    expect(record?.issue).toBe(12);
    expect(restartOptions(flight).issue).toBe(12);
  });
});
