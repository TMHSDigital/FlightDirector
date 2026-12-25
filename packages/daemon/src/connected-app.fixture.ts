// A daemon with one paired app, for the tests of what the user says through it (#712, #716).
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AppAnswer } from '@fd/shared';
import { expect, vi } from 'vitest';
import { hello, pair } from '../../../scripts/app-link/client.mjs';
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

/** The daemon with a paired app, over its real listener and its real hooks; only the PTY is made up. */
export async function pairedApp(undo: (() => unknown)[], { on = true } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fd answers '));
  undo.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const project = path.join(dir, 'shop');
  await mkdir(project);
  const kept: Record<string, string> = {};
  const host: AppHost = {
    keys: async () => ({ ...kept }),
    keep: async (app, key) => {
      kept[app] = key;
      return true;
    },
    ...{ forget: async () => true, show: async () => true },
  };
  const file = path.join(dir, 'connected-apps.json');
  const logFile = path.join(dir, 'app-acts.jsonl');
  const apps = new AppsService({ file, linkFile: null, logFile, host, version: '1.0.0' });
  undo.push(() => apps.dispose('quit'));
  const tokens = new Map<string, string>();
  /** What was typed into each flight. */
  const ptys = new Map<string, { typed: string[]; exit: (code: number) => void }>();
  const none = { dispose: () => {} };
  const registry = new FlightRegistry(({ flightId, hookToken }) => {
    tokens.set(flightId, hookToken);
    const typed: string[] = [];
    let exit: (code: number) => void = () => {};
    ptys.set(flightId, { typed, exit: (code) => exit(code) });
    return {
      ...{ pid: 1, onData: () => none, resize: () => {} },
      onExit: (told) => {
        exit = (exitCode) => told({ exitCode });
        return none;
      },
      write: (data) => void typed.push(String(data)),
      kill: () => exit(1),
    };
  });
  const git = new GitService();
  const recent = new RecentStore(null);
  const server = createDaemonServer('t', {
    ...{ registry, apps, git, recent, files: new FileService(git) },
    ...{ layouts: new LayoutStore(null), launches: new LaunchStore(null) },
    ...{ settings: new SettingsStore(null) },
    resume: await ResumeLog.open(path.join(dir, 'flights.json')),
    ...{ worktrees: new WorktreeService(git), worktreeRepos: new WorktreeRepoStore(null) },
  });
  const port = await listenLocal(server);
  undo.push(() => {
    const closed = new Promise((done) => server.close(done));
    // A card nobody answered is still held.
    server.closeAllConnections();
    return closed;
  });
  await apps.load();
  await apps.setOn(true);
  await apps.startPairing();
  const app = await pair(apps.port as number, 'Helper', async (digits) => {
    await vi.waitFor(() => expect(apps.state().pairing?.app).toBe('Helper'));
    expect(await apps.digits(digits)).toBeNull();
  });
  if (!app) throw new Error('did not pair');
  expect(apps.state().apps[0]?.answers).toBe(false);
  const api = (method: string, where: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${where}`, {
      method,
      headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const turn = (to: boolean, what = 'answers') =>
    api('POST', `/apps/paired/${app.id}/${what}`, { on: to });
  if (on) expect((await turn(true)).status).toBe(200);
  const connect = async () => {
    const link = await hello(apps.port as number, app.id, app.key, 'Helper');
    undo.push(() => link.socket.destroy());
    return link;
  };
  const link = await connect();
  const hook = (id: string, body: object) =>
    fetch(`http://127.0.0.1:${port}/hooks/${id}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.get(id)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 's', ...body }),
    }).then((r) => r.json());
  const flight = async (more: object = {}) => {
    const { id } = registry.create(project, { name: 'checkout', ...more });
    await hook(id, { hook_event_name: 'SessionStart' });
    await hook(id, { hook_event_name: 'UserPromptSubmit' });
    return id;
  };
  /** A call that asks: what Claude Code gets back, and the wait as the app sees it. */
  const ask = async (id: string, tool: string, input: object, from = link) => {
    const held = hook(id, {
      ...{ hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: input },
    });
    held.catch(() => {}); // Still held when a test ends: the server cuts it off.
    // biome-ignore lint/suspicious/noExplicitAny: read as an app reads it
    let wait: any;
    const known = new Set(seen);
    while (!wait) {
      const board = await from.next('board');
      if (!board) throw new Error('the connection closed');
      const waits = board.flights.flatMap((f: { waits: { id: string }[] }) => f.waits);
      wait = waits.find((w: { id: string }) => !known.has(w.id));
    }
    seen.add(wait.id);
    return { held, wait };
  };
  const seen = new Set<string>();
  const say = async (card: string, what: Record<string, unknown>, from = link) => {
    from.send({ type: 'answer', card, heard: 'yes', voice: 'user', ...what } as AppAnswer);
    const reply = await from.next('answered');
    expect(reply.card).toBe(card);
    return reply.result;
  };
  const list = async () => (await api('GET', '/apps/acts/log')).json();
  return {
    ...{
      dir,
      project,
      recent,
      ptys,
      file,
      logFile,
      app,
      apps,
      registry,
      link,
      connect,
      hook,
      flight,
      ask,
      say,
    },
    ...{ api, turn, list },
  };
}
