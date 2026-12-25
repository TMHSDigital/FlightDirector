import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hello, pair } from '../../../scripts/app-link/client.mjs';
import type { AppHost } from './app-host.js';
import { AppLooking } from './app-looking.js';
import { AppsService } from './apps.js';
import { FileService } from './files.js';
import { FlightRegistry } from './flights.js';
import { GitService } from './git.js';
import { LaunchStore, LayoutStore, SettingsStore } from './layouts.js';
import { listenLocal } from './port.js';
import { RecentStore } from './recent.js';
import { ResumeLog } from './resume.js';
import { createDaemonServer } from './server.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

const undo: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) await step();
});

describe('showing the board to an app', () => {
  const setup = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const sent: { type: string; front?: boolean; last?: string | null }[] = [];
    const shown: (string | null)[] = [];
    const looking = new AppLooking({
      facts: async () => () => ({
        ...{ flights: [], missions: [], permissions: [], questions: [], asks: [], folders: [] },
        ...{
          handsOff: [],
          secret: Buffer.alloc(32),
          now: 0,
          hasDraft: () => false,
          speech: () => undefined,
        },
        marks: () => ({ startedAt: 0, prompts: 0 }),
      }),
      revs: () => [[], [], () => ({ startedAt: 0, prompts: 0 })],
      last: (id) => (id === 'f1' ? 'x'.repeat(2000) : null),
      show: (id) => shown.push(id),
    });
    const app = {
      ...{ app: 'a', name: 'Helper', destroy: () => {} },
      send: (m: unknown) => sent.push(m as (typeof sent)[number]),
    };
    return { looking, app, sent, shown };
  };

  it('sends all of it at once, then at most four times a second, and never the same twice', async () => {
    const { looking, app, sent } = setup();
    looking.ready(app);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    let front = false;
    for (let i = 0; i < 101; i++) {
      front = !front;
      looking.setFront(front);
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(300);
    expect(sent.length).toBeGreaterThan(3);
    expect(sent.length).toBeLessThanOrEqual(7);
    expect(sent.at(-1)?.front).toBe(true);
    const before = sent.length;
    looking.changed();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(before);
    looking.gone('a');
    looking.setFront(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('says of a moment only what was so then, and sends a change made meanwhile soon after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    let status = 'idle';
    let read: () => void = () => {};
    const sent: { flights: { status: string; rev: number }[] }[] = [];
    const flights = () => [{ id: 'f1', cwd: '/x', args: [], status, exit: null } as never];
    const marks = () => ({ startedAt: 0, prompts: 0 });
    const looking = new AppLooking({
      facts: async () => {
        await new Promise<void>((done) => {
          read = done;
        });
        return () => ({
          ...{ missions: [], permissions: [], questions: [], asks: [], folders: [], handsOff: [] },
          ...{
            flights: flights(),
            secret: Buffer.alloc(32),
            now: 0,
            hasDraft: () => false,
            speech: () => undefined,
            marks,
          },
        });
      },
      revs: () => [flights(), [], marks],
      last: () => null,
      show: () => {},
    });
    const change = (to: string) => {
      status = to;
      looking.changed();
    };
    change('idle');
    const send = (m: unknown) => sent.push(m as (typeof sent)[number]);
    looking.ready({ ...{ app: 'a', name: 'Helper', destroy: () => {} }, send });
    await vi.advanceTimersByTimeAsync(300);
    change('working');
    read();
    // After its one moment, before it is done.
    await vi.advanceTimersByTimeAsync(0);
    change('needs-you');
    await vi.advanceTimersByTimeAsync(300);
    read();
    await vi.advanceTimersByTimeAsync(0);
    const seen = sent.map((b) => [b.flights[0]?.status, b.flights[0]?.rev]);
    expect(seen).toEqual([
      ['working', 2],
      ['needs-you', 3],
    ]);
    looking.gone('a');
  });

  it('gives the start of the last message, and comes to the front once in five seconds', async () => {
    const { looking, app, sent, shown } = setup();
    const ask = looking.ready(app);
    await vi.advanceTimersByTimeAsync(0);
    ask({ type: 'detail', id: '1', flight: 'f1' });
    ask({ type: 'detail', id: '2', flight: 'other' });
    expect(sent.slice(1)).toEqual([
      { type: 'detail', id: '1', flight: 'f1', last: 'x'.repeat(600) },
      { type: 'detail', id: '2', flight: 'other', last: null },
    ]);
    ask({ type: 'show', flight: 'f1' });
    ask({ type: 'show' });
    await vi.advanceTimersByTimeAsync(5000);
    ask({ type: 'show' });
    expect(shown).toEqual(['f1', null]);
  });
});

it('an app that paired sees a flight start, wait, and go on, and nothing it could answer', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fd looking '));
  undo.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const kept: Record<string, string> = {};
  const shown: (string | null)[] = [];
  const host: AppHost = {
    keys: async () => ({ ...kept }),
    keep: async (app, key) => {
      kept[app] = key;
      return true;
    },
    ...{ forget: async () => true, watch: async () => true, count: async () => true },
    show: async (flight) => {
      shown.push(flight);
      return true;
    },
    typed: async () => null,
    presses: async () => true,
    press: async () => false,
    program: async () => null,
    debugged: async () => false,
    tell: async () => true,
  };
  const apps = new AppsService({ file: null, linkFile: null, host, version: '1.0.0' });
  undo.push(() => apps.dispose('quit'));
  const tokens = new Map<string, string>();
  const none = { dispose: () => {} };
  const registry = new FlightRegistry(({ flightId, hookToken }) => {
    tokens.set(flightId, hookToken);
    return {
      ...{ pid: 1, onData: () => none, onExit: () => none, write: () => {}, resize: () => {} },
      kill: () => {},
    };
  });
  const git = new GitService();
  const recent = new RecentStore(null);
  await recent.add(dir);
  await recent.add(path.join(dir, 'gone'));
  const server = createDaemonServer('t', {
    ...{ registry, apps, git, recent, files: new FileService(git) },
    ...{ layouts: new LayoutStore(null), settings: new SettingsStore(null) },
    ...{
      launches: new LaunchStore(null),
      resume: await ResumeLog.open(path.join(dir, 'flights.json')),
    },
    ...{ worktrees: new WorktreeService(git), worktreeRepos: new WorktreeRepoStore(null) },
  });
  const port = await listenLocal(server);
  undo.push(() => new Promise((done) => server.close(done)));
  await apps.load();
  await apps.setOn(true);
  await apps.startPairing();
  const app = await pair(apps.port as number, 'Helper', async (digits) => {
    await vi.waitFor(() => expect(apps.state().pairing?.app).toBe('Helper'));
    expect(await apps.digits(digits)).toBeNull();
  });
  if (!app) throw new Error('did not pair');
  const link = await hello(apps.port as number, app.id, app.key, 'Helper');
  undo.push(() => link.socket.destroy());

  // The folders are looked at beside it, and come with the next one.
  expect((await link.next('board')).folders).toEqual([]);
  const empty = await link.next('board');
  expect(empty).toMatchObject({ front: false, flights: [], assistant: null });
  expect(empty.folders).toEqual([
    { ...empty.folders[0], name: 'gone', noStart: 'that folder cannot be found' },
    { ...empty.folders[1], name: path.basename(dir), noStart: null },
  ]);

  const { id } = registry.create(dir, {
    name: 'checkout form',
    args: ['--permission-mode', 'plan'],
  });
  // biome-ignore lint/suspicious/noExplicitAny: read as an app reads it
  const until = async (is: (f: any, board: any) => boolean) => {
    for (;;) {
      const board = await link.next('board');
      if (!board) throw new Error('the connection closed');
      const f = board.flights.find((x: Pick<FlightInfo, 'id'>) => x.id === id);
      if (f && is(f, board)) return { f, board };
    }
  };
  const first = await until(() => true);
  expect(first.f).toMatchObject({ name: 'checkout form', mode: 'plan', by: 'user', waits: [] });
  expect(first.f.project.id).toBe(empty.folders[1].id);
  expect(JSON.stringify(first.board)).not.toContain(JSON.stringify(dir).slice(1, -1));

  const hook = (body: object) =>
    fetch(`http://127.0.0.1:${port}/hooks/${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.get(id)}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  await hook({ hook_event_name: 'SessionStart', session_id: 's' });
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 's' });
  const held = hook({
    ...{ hook_event_name: 'PermissionRequest', session_id: 's', tool_name: 'Bash' },
    tool_input: { command: 'npm test' },
  });
  const waiting = await until((f) => f.waits.length > 0);
  expect(waiting.f).toMatchObject({
    ...{ status: 'needs-you', turns: 1, noPrompt: expect.stringContaining('waiting on the user') },
    waits: [{ kind: 'permission', tool: 'Bash', summary: 'npm test' }],
  });
  expect(waiting.f.rev).toBeGreaterThan(first.f.rev);

  link.send({ type: 'show', flight: id });
  await vi.waitFor(() => expect(shown).toEqual([id]));
  const last = 'All the tests pass.';
  await hook({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: last });
  expect(await held).toEqual({});
  const done = await until((f) => f.status === 'done');
  expect(done.f).toMatchObject({ waits: [], noPrompt: null });
  expect(done.f.rev).toBeGreaterThan(waiting.f.rev);
  link.send({ type: 'detail', id: 'd1', flight: id });
  expect(await link.next('detail')).toEqual({ type: 'detail', id: 'd1', flight: id, last });

  // A message that would answer a permission is none it knows: the connection ends.
  link.send({ type: 'allow', card: waiting.f.waits[0].id });
  await vi.waitFor(async () => expect(await link.next('closed')).toBeNull());
});
