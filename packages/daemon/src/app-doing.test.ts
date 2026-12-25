import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, QuestionCard } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  askToAct,
  hello,
  type Link,
  pair,
  resumeActing,
} from '../../../scripts/app-link/client.mjs';
import { answersFor } from './app-answers.js';
import type { AppHost } from './app-host.js';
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
  for (const step of undo.splice(0).reverse()) await step();
});

/** The daemon with a paired app that may act, over its real listener; only the PTY is made up. */
async function setUp({ acting = true, screen = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fd doing '));
  undo.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const project = path.join(dir, 'project');
  await mkdir(project);
  const kept: Record<string, string> = {};
  const world = { digits: '', pressed: true };
  const host: AppHost = {
    keys: async () => ({ ...kept }),
    keep: async (app, key) => {
      kept[app] = key;
      return true;
    },
    ...{ forget: async () => true, watch: async () => true, count: async () => true },
    ...{ show: async () => true, presses: async () => true, debugged: async () => false },
    typed: async () => ({ digits: world.digits, madeUp: false, confirmed: true }),
    press: async () => world.pressed,
    program: async () => ({ pid: 1, startedAt: 1, file: 'C:\\Apps\\Helper.exe' }),
    tell: async () => true,
  };
  const apps = new AppsService({
    ...{ file: null, linkFile: null, host, version: '1.0.0', acts: { offered: acting } },
    logFile: path.join(dir, 'app-acts.jsonl'),
  });
  undo.push(() => apps.dispose('quit'));
  const tokens = new Map<string, string>();
  const typed = new Map<string, string>();
  const spawned: { args: readonly string[]; cwd: string }[] = [];
  const none = { dispose: () => {} };
  const registry = new FlightRegistry((options) => {
    const { flightId, hookToken } = options;
    tokens.set(flightId, hookToken);
    spawned.push(options as never);
    let exit: (e: { exitCode: number }) => void = () => {};
    let show: (data: string) => void = () => {};
    // Claude's prompt box: a paste shows in it, and Enter empties it.
    const draw = (text: string) => {
      const rule = '─'.repeat(60);
      const box = `${rule}\r\n❯ ${text}\r\n${rule}\r\n  manual mode on`;
      if (screen) show(`\x1b[2J\x1b[H${box}\x1b[2;${3 + text.length}H`);
    };
    return {
      ...{ pid: 1, resize: () => {} },
      onData: (cb: typeof show) => {
        show = cb;
        setTimeout(() => draw(''), 0);
        return none;
      },
      onExit: (cb: typeof exit) => {
        exit = cb;
        return none;
      },
      write: (data: string) => {
        typed.set(flightId, (typed.get(flightId) ?? '') + data);
        draw(data === '\r' ? '' : data.replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', ''));
      },
      kill: () => exit({ exitCode: 1 }),
    };
  });
  const git = new GitService();
  const recent = new RecentStore(null);
  await recent.add(project);
  const settings = new SettingsStore(null);
  const server = createDaemonServer('t', {
    ...{ registry, apps, git, recent, settings, files: new FileService(git) },
    ...{ layouts: new LayoutStore(null), launches: new LaunchStore(null) },
    resume: await ResumeLog.open(path.join(dir, 'flights.json')),
    ...{ worktrees: new WorktreeService(git), worktreeRepos: new WorktreeRepoStore(null) },
  });
  const port = await listenLocal(server);
  undo.push(() => new Promise((done) => server.close(done)));
  await apps.load();
  await apps.setOn(true);
  await apps.startPairing();
  const app = await pair(apps.port as number, 'Helper', async (digits) => {
    world.digits = digits;
    await vi.waitFor(() => expect(apps.state().pairing?.app).toBe('Helper'));
    expect(await apps.digits(digits)).toBeNull();
  });
  if (!app) throw new Error('did not pair');
  const connect = async () => {
    const link = await hello(apps.port as number, app.id, app.key, 'Helper');
    undo.push(() => link.socket.destroy());
    return link;
  };
  const allow = (link: Link) =>
    askToAct(link, async (digits) => {
      await vi.waitFor(() => expect(apps.acts.state().ask).not.toBeNull());
      world.digits = digits;
      expect(await apps.acts.allow(digits)).toBeNull();
    });
  const link = await connect();
  const may = acting ? await allow(link) : null;
  const hook = (id: string, body: object) =>
    fetch(`http://127.0.0.1:${port}/hooks/${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.get(id)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 's', ...body }),
    }).then((r) => r.json());
  /** A flight at rest, ready for a prompt. */
  const flight = async (more: object = {}, cwd = project) => {
    const { id } = registry.create(cwd, { name: 'checkout form', ...more });
    await hook(id, { hook_event_name: 'SessionStart' });
    return id;
  };
  const act = (what: object) => (may as NonNullable<typeof may>).act(what);
  const info = (id: string) => registry.list().find((f) => f.id === id) as FlightInfo;
  return {
    ...{ dir, project, apps, app, registry, settings, world, spawned, typed, link, may, port },
    ...{ connect, hook, flight, act, info, rev: (id: string) => apps.rev(id) },
  };
}

it('can look and not act while acting is not offered', async () => {
  const { link, apps } = await setUp({ acting: false });
  expect(link.hello.acts).toBe('none');
  link.send({ type: 'acts.ask', commit: 'A'.repeat(43) });
  expect(await link.next('acts')).toBeNull();
  expect(apps.acts.state().ask).toBeNull();
});

describe('a prompt', () => {
  it('is typed as given, once, and only while the flight is as the app saw it', async () => {
    const { act, flight, rev, typed, apps } = await setUp();
    const id = await flight();
    const prompt = { do: 'prompt', flight: id, text: 'fix the\r\ntests\tnow' };
    expect(await act({ ...prompt, rev: rev(id) + 1 })).toMatchObject({ code: 'changed' });
    const was = rev(id);
    expect(await act({ ...prompt, rev: was })).toMatchObject({ ok: true });
    expect(typed.get(id)).toContain('fix the\ntests\tnow');
    // The same board again: it says something else by now.
    expect(await act({ ...prompt, rev: was })).toMatchObject({ code: 'changed' });
    const log = await apps.actsLog();
    expect(log[0]).toMatchObject({ app: 'Helper', text: 'prompted checkout form' });
    expect(log[0]?.refused).toBeDefined();
    expect(log[1]).toMatchObject({ said: 'fix the\ntests\tnow' });
    expect(log[1]?.refused).toBeUndefined();
  });

  it.each([
    ['a command', '/permissions', 'refused'],
    ['a shell command', ' !dir', 'refused'],
    ['a memory note', '#note', 'refused'],
    ['a key', 'go\u001b[B', 'refused'],
    ['an Enter of its own', 'go\ron', 'refused'],
    ['text that a new line keeps in the box', 'go \\', 'refused'],
    ['words nobody sees', 'go\u{e0068}\u{e0069}', 'refused'],
    ['text in another order', 'go \u202eon', 'refused'],
  ])('is not typed when it is %s', async (_what, text, code) => {
    const { act, flight, rev, typed } = await setUp();
    const id = await flight();
    expect(await act({ do: 'prompt', flight: id, rev: rev(id), text })).toMatchObject({ code });
    expect(typed.get(id) ?? '').toBe('');
  });

  it('says that nobody can tell, once it left the box and Claude said nothing', async () => {
    const { act, flight, rev, typed, registry } = await setUp({ screen: true });
    const id = await flight();
    await new Promise((done) => setTimeout(done, 100));
    const prompt = { do: 'prompt', flight: id, text: 'fix it' };
    expect(await act({ ...prompt, rev: rev(id) })).toMatchObject({ code: 'unsure' });
    expect(typed.get(id)).toContain('\r');
    // Sent again, it could be done twice.
    expect(await act({ ...prompt, rev: rev(id) })).toMatchObject({ code: 'refused' });
    // One that ended says so, whatever stood in its box.
    const other = await flight();
    await new Promise((done) => setTimeout(done, 100));
    const going = act({ ...prompt, flight: other, rev: rev(other) });
    await vi.waitFor(() => expect(typed.get(other)).toContain('fix it'));
    registry.stop(other);
    expect(await going).toMatchObject({ why: expect.stringMatching(/the flight ended before/) });
  });

  it('is not sent after End now, and nothing goes out behind it', async () => {
    const { act, flight, rev, typed, apps, registry } = await setUp();
    const id = await flight();
    void act({ do: 'prompt', flight: id, rev: rev(id), text: 'fix it' });
    await vi.waitFor(() => expect(typed.get(id)).toContain('fix it'));
    apps.acts.end('ended');
    await new Promise((done) => setTimeout(done, 1500));
    expect(typed.get(id)).not.toContain('\r');
    expect(registry.hasDraft(id)).toBe(true);
    expect(registry.typeFor(id, 'next').sent).toEqual([]);
    expect((await apps.actsLog()).some((l) => l.refused?.includes('prompt box'))).toBe(true);
  });

  it('never goes to a flight the user keeps, by its mark, its folder, or a link into that', async () => {
    const { act, flight, rev, typed, settings, dir, project, registry } = await setUp();
    const mine = path.join(dir, 'mine');
    const link = path.join(dir, 'link');
    await mkdir(mine);
    await symlink(mine, link, 'junction');
    const now = await settings.get();
    await settings.put({ ...now, assistant: { ...now.assistant, handsOff: [mine] } } as never);
    const marked = await flight({}, project);
    registry.setHandsOff(marked, true);
    for (const id of [marked, await flight({}, mine), await flight({}, link)]) {
      for (const what of [
        { do: 'prompt', rev: rev(id), text: 'go' },
        { do: 'stop', startedAt: registry.marks(id).startedAt },
      ]) {
        expect(await act({ flight: id, ...what })).toMatchObject({ code: 'hands-off' });
      }
      expect(typed.get(id) ?? '').toBe('');
    }
  });
});

it('stops the run it saw, and no later one', async () => {
  const { act, flight, registry, info } = await setUp();
  const id = await flight();
  const { startedAt } = registry.marks(id);
  const stop = { do: 'stop', flight: id };
  expect(await act({ ...stop, startedAt: startedAt - 1 })).toMatchObject({ code: 'changed' });
  expect(info(id).exit).toBeNull();
  expect(await act({ ...stop, startedAt })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(info(id)).toMatchObject({ stopped: true, status: 'exited' }));
  expect(await act({ ...stop, startedAt })).toMatchObject({ code: 'refused' });
});

const ASKED = {
  hook_event_name: 'PermissionRequest',
  tool_name: 'AskUserQuestion',
  tool_input: {
    questions: [
      { question: 'Which payment first?', options: [{ label: 'Card' }, { label: 'Invoice' }] },
    ],
  },
};

describe('an answer', () => {
  it('is the pick on the card, in its own words', async () => {
    const s = await setUp();
    const id = await s.flight();
    const held = s.hook(id, ASKED);
    const f = await waits(s.link, id);
    const answer = { do: 'answer', flight: id, rev: f.rev, wait: f.waits[0].id };
    expect(await s.act({ ...answer, answers: [{ picks: [2] }] })).toMatchObject({
      code: 'incomplete',
    });
    expect(await s.act({ ...answer, answers: [{ picks: [1] }] })).toMatchObject({ ok: true });
    expect(JSON.stringify(await held)).toContain('"Which payment first?":"Invoice"');
  });

  // Inside, a question and a permission wait on the same hook, and an answer allows the call.
  it.each([
    ['a permission', { tool_name: 'Bash', tool_input: { command: 'npm test' } }],
    ['a plan', { tool_name: 'ExitPlanMode', tool_input: { plan: 'Do it all' } }],
  ])('never decides %s, whatever its id is sent as', async (_what, tool) => {
    const s = await setUp();
    const id = await s.flight();
    let decided: unknown = null;
    const held = s.hook(id, { hook_event_name: 'PermissionRequest', ...tool }).then((x) => {
      decided = x;
    });
    const f = await waits(s.link, id);
    const wait = f.waits[0].id;
    for (const answers of [[{ picks: [0] }], [{ other: 'allow' }]]) {
      expect(await s.act({ do: 'answer', flight: id, rev: f.rev, wait, answers })).toMatchObject({
        code: 'not-a-question',
      });
    }
    expect(await s.act({ do: 'prompt', flight: id, rev: f.rev, text: '1' })).toMatchObject({
      code: 'refused',
    });
    expect(s.typed.get(id) ?? '').toBe('');
    expect(decided).toBeNull();
    // Stopping ends it with no decision.
    const { startedAt } = s.registry.marks(id);
    expect(await s.act({ do: 'stop', flight: id, startedAt })).toMatchObject({ ok: true });
    await held;
    expect(JSON.stringify(decided)).not.toContain('allow');
  });
});

describe('a start', () => {
  it('is in a folder of the list, in manual mode and with nothing else', async () => {
    const s = await setUp();
    const { folders } = await board(s.link, (b) => b.folders.length > 0);
    const start = { do: 'start', folder: folders[0].id, name: 'api', text: 'fix it' };
    expect(await s.act({ ...start, folder: 'p_other' })).toMatchObject({ code: 'refused' });
    expect(await s.act({ ...start, text: '!dir' })).toMatchObject({ code: 'refused' });
    expect(s.registry.list()).toEqual([]);
    expect(await s.act(start)).toMatchObject({ ok: true });
    expect(s.registry.list()).toMatchObject([
      { name: 'api', cwd: s.project, startedBy: 'app', args: ['--permission-mode', 'manual'] },
    ]);
  });

  it.each(['fix it \\', 'fix it \\\n', 'a\u202eb'])('has no first prompt like %j', async (text) => {
    const s = await setUp();
    const { folders } = await board(s.link, (b) => b.folders.length > 0);
    const start = { do: 'start', folder: folders[0].id, name: null, text };
    expect(await s.act(start)).toMatchObject({ code: 'refused' });
    expect(s.registry.list()).toEqual([]);
  });

  it('is not in a folder the user keeps', async () => {
    const s = await setUp();
    const { folders } = await board(s.link, (b) => b.folders.length > 0);
    const now = await s.settings.get();
    await s.settings.put({ ...now, assistant: { ...now.assistant, handsOff: [s.dir] } } as never);
    expect(
      await s.act({ do: 'start', folder: folders[0].id, name: null, text: null }),
    ).toMatchObject({ code: 'refused' });
    expect(s.registry.list()).toEqual([]);
  });
});

it('goes on after a break with the same Allow, and ends for a second connection', async () => {
  const s = await setUp();
  const id = await s.flight();
  s.link.socket.destroy();
  await vi.waitFor(() => expect(s.apps.state().apps[0]?.connected).toBe(false));
  const again = await s.connect();
  const may = await resumeActing(again, (s.may as NonNullable<typeof s.may>).grant);
  const { startedAt } = s.registry.marks(id);
  expect(await may?.act({ do: 'stop', flight: id, startedAt })).toMatchObject({ ok: true });
  const second = await hello(s.apps.port as number, s.app.id, s.app.key, 'Helper');
  expect(second.hello).toEqual({ type: 'busy' });
  expect(await again.next('acts')).toMatchObject({ state: 'closed', why: 'second' });
  expect(s.apps.acts.state().note?.text).toContain('another program');
});

// biome-ignore lint/suspicious/noExplicitAny: read as an app reads it
async function board(link: Link, is: (b: any) => boolean): Promise<any> {
  for (;;) {
    const b = await link.next('board');
    if (!b) throw new Error('the connection closed');
    if (is(b)) return b;
  }
}
const waits = async (link: Link, id: string) => {
  // biome-ignore lint/suspicious/noExplicitAny: read as an app reads it
  const mine = (b: any) => b.flights.find((f: any) => f.id === id && f.waits.length > 0);
  return mine(await board(link, mine));
};

it('does nothing whose Allow ended while it was looked at', async () => {
  const s = await setUp();
  const id = await s.flight();
  const { startedAt } = s.registry.marks(id);
  const no = () => false;
  const { folders } = await board(s.link, (b) => b.folders.length > 0);
  const start = { do: 'start', folder: folders[0].id, name: null, text: null } as const;
  for (const what of [
    { do: 'stop', flight: id, startedAt } as const,
    { do: 'prompt', flight: id, rev: s.rev(id), text: 'go' } as const,
    start,
  ]) {
    const { done } = s.apps.run({ id: 'x', ...what }, no);
    expect(await done).toMatchObject({ ok: false, code: 'closed' });
  }
  expect(s.registry.list()).toHaveLength(1);
  expect(s.info(id).exit).toBeNull();
  expect(s.typed.get(id) ?? '').toBe('');
});

it('takes no connection from another loopback address, which can share a port', async () => {
  const { apps } = await setUp();
  const socket = net.connect({
    ...{ port: apps.port as number, host: '127.0.0.1', localAddress: '127.0.0.2' },
  });
  socket.on('error', () => {});
  await new Promise((closed) => socket.once('close', closed));
  expect(socket.bytesRead).toBe(0);
});

describe('answersFor', () => {
  const options = [{ label: 'A' }, { label: 'B' }];
  const card = (questions: object[]) => ({ questions }) as Pick<QuestionCard, 'questions'>;
  it('takes only what fits the card exactly', () => {
    const one = card([{ question: 'Q', options }]);
    const many = card([{ question: 'Q', multiSelect: true, options }]);
    expect(answersFor(one, [{ picks: [1] }])).toEqual({ answers: { Q: { labels: ['B'] } } });
    expect(answersFor(many, [{ picks: [1, 0] }])).toEqual({
      answers: { Q: { labels: ['B', 'A'] } },
    });
    expect(answersFor(one, [{ picks: [0, 1] }])).toBeNull();
    expect(answersFor(many, [{ picks: [0, 0] }])).toBeNull();
    expect(answersFor(one, [{ picks: [0] }, { picks: [0] }])).toBeNull();
    expect(answersFor(one, [{ other: ' x' }])).toEqual({ answers: { Q: { other: 'x' } } });
    expect(answersFor(one, [{ other: '  ' }])).toBeNull();
    expect(answersFor(one, [{ other: 'x\u001b' }])).toBeNull();
    const twice = [
      { question: 'Q', options },
      { question: 'Q', options },
    ];
    expect(answersFor(card(twice), [{ picks: [0] }, { picks: [1] }])).toBeNull();
    const alike = card([{ question: 'Q', options: [{ label: 'A' }, { label: 'A' }] }]);
    expect(answersFor(alike, [{ picks: [0] }])).toBeNull();
    expect(answersFor(card([{ question: '__proto__', options }]), [{ picks: [0] }])).toBeNull();
  });
});
