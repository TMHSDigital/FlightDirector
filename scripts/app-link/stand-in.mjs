// FlightDirector's own listener for connected apps (docs/SPEC.md, Connected apps; #691) without
// FlightDirector: for whoever writes an app, to try their side against. It runs the daemon's code
// from its build, so run `pnpm build` first. It keeps nothing on disk, starts no flight, and the
// digits are typed here, since there is no window and no keyboard check.
//
//   node scripts/app-link/stand-in.mjs    prints one JSON line with its port, then reads commands:
//     pair              open pairing for an app
//     digits <6 digits> what the app shows
//     next              the made-up board goes on: a permission waits, then a question, a very
//                       long one, a plan, then done
//     remove | off | on | quit
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AppLooking } from '../../packages/daemon/dist/app-looking.js';
import { AppsService } from '../../packages/daemon/dist/apps.js';

/** A made-up board: `next()` takes it one step on. */
function madeUp() {
  const folder = (name) => path.resolve('/made-up', name);
  const flight = (more) => ({
    ...{ args: [], pid: 1, exit: null, status: 'idle', statusSince: Date.now(), sessionId: null },
    ...{ hasConversation: true, muted: false, notice: null, name: null, color: 'blue' },
    ...{ worktree: null, stopped: false, crashSeen: false, hooksMissing: false },
    ...{ promptPending: false, turns: 0, ...more },
  });
  const board = {
    flights: [
      flight({
        ...{ id: 'f-1', name: 'checkout form', cwd: folder('site-fix') },
        worktree: {
          path: folder('site-fix'),
          branch: 'fix/checkout',
          repo: folder('larkspur-site'),
        },
      }),
      flight({ id: 'f-2', cwd: folder('docs'), handsOff: true }),
      flight({
        id: 'f-3',
        cwd: folder('docs'),
        status: 'starting',
        args: ['--permission-mode', 'plan'],
      }),
      flight({ id: 'f-4', cwd: folder('api'), status: 'working', turns: 3, turnSince: Date.now() }),
      flight({ id: 'f-5', cwd: folder('api'), status: 'background', startedBy: 'assistant' }),
      flight({ id: 'f-6', cwd: folder('api'), status: 'done', asked: true, turns: 1 }),
      flight({ id: 'f-7', cwd: folder('api'), status: 'error', exit: { exitCode: 1 } }),
      flight({ id: 'f-8', cwd: folder('api'), status: 'exited', exit: { exitCode: 0 } }),
      flight({ id: 'f-9', cwd: folder('api'), status: 'needs-you', local: 'menu' }),
    ],
    permissions: [],
    questions: [],
  };
  const now = () => ({ askedAt: Date.now(), flightId: 'f-1', member: 'checkout form' });
  const set = (status, more = {}) =>
    Object.assign(board.flights[0], { status, statusSince: Date.now(), ...more });
  const steps = [
    () => {
      set('needs-you', { turns: 1, turnSince: Date.now() });
      board.permissions = [{ id: 'w-1', tool: 'Bash', summary: 'npm test', ...now() }];
    },
    () => {
      board.permissions = [];
      const options = [{ label: 'Card' }, { label: 'Invoice', description: 'Paid later' }];
      board.questions = [
        { id: 'w-2', questions: [{ question: 'Which payment first?', options }], ...now() },
      ];
    },
    () => {
      // As long as a question can be: this line is over 64 KB.
      const text = (n) => 'long '.repeat(n / 5);
      const options = Array.from({ length: 8 }, (_, i) => ({
        ...{ label: `Option ${i + 1}`, description: text(2000) },
      }));
      const questions = [1, 2, 3, 4].map((n) => ({
        ...{ question: `${n}: ${text(1500)}`, multiSelect: n === 2, options },
      }));
      board.questions = [{ id: 'w-3', questions, ...now() }];
    },
    () => {
      board.questions = [];
      board.permissions = [{ id: 'w-4', tool: 'ExitPlanMode', summary: 'The plan', ...now() }];
    },
    () => {
      board.permissions = [];
      set('done', { turnSince: undefined });
    },
  ];
  let at = 0;
  return { board, folder, next: () => steps[at++ % steps.length]() };
}

const NOT_A_QUESTION = {
  ...{ ok: false, code: 'not-a-question', why: 'that is no question that waits' },
};

/** The service with a stand-in for Electron main: `typed` is what the digits count as. */
export async function standIn({ acting = false } = {}) {
  const kept = {};
  const shown = [];
  const acted = [];
  let typed = '';
  let press = true;
  let takes = 0;
  const apps = new AppsService({
    file: null,
    linkFile: null,
    host: {
      keys: async () => ({ ...kept }),
      keep: async (app, key) => {
        kept[app] = key;
        return true;
      },
      forget: async (app) => delete kept[app],
      watch: async () => true,
      show: async (flight) => {
        shown.push(flight);
        return true;
      },
      count: async () => true,
      typed: async () => ({ digits: typed, madeUp: false, confirmed: true }),
      presses: async () => true,
      press: async () => press,
      program: async () => ({ pid: 1, startedAt: 1, file: 'C:\\Apps\\Test client.exe' }),
      debugged: async () => false,
      tell: async () => true,
    },
    version: '0.0.0',
    acts: { offered: acting },
  });
  // Nothing is done here: what each act would do is only noted.
  apps.run = (act) => {
    acted.push(act);
    const done = act.do === 'answer' && act.wait !== 'w-2' ? NOT_A_QUESTION : { ok: true };
    return { text: act.do, flight: null, done: sleep(takes, done) };
  };
  const { board, folder, next } = madeUp();
  const marks = () => ({ startedAt: 1767000000000, prompts: 0 });
  const looking = new AppLooking({
    facts: async () => () => ({
      ...{ ...board, missions: [], asks: [], handsOff: [], marks, hasDraft: () => false },
      folders: [{ path: folder('larkspur-site'), noStart: null }],
      ...{ secret: apps.secret, now: Date.now() },
    }),
    revs: () => [board.flights, [...board.permissions, ...board.questions], marks],
    last: (id) => (id === 'f-1' ? 'The form now checks the postcode.' : null),
    show: (flight) => apps.show(flight),
  });
  apps.front = () => looking.front;
  apps.onReady = (connection) => looking.ready(connection);
  apps.onGone = (app) => looking.gone(app);
  await apps.load();
  await apps.setOn(true);
  return {
    apps,
    acted,
    /** Whether a mouse button counts as pressed. */
    pressing: (on) => {
      press = on;
    },
    /** How long an act takes, in milliseconds. */
    takes: (ms) => {
      takes = ms;
    },
    /** Type the digits of an app that asks to act, and press Allow. */
    allow: async (text) => {
      for (let i = 0; i < 40 && !apps.acts.state().ask; i++) await sleep(50);
      typed = text;
      return apps.acts.allow(text);
    },
    /** Flights an app asked to be shown. */
    shown,
    next: () => {
      next();
      looking.changed();
    },
    port: () => apps.port,
    digits: async (text) => {
      // A script can be quicker than the app's last message; a person is not.
      for (let i = 0; i < 40 && apps.state().pairing && !apps.state().pairing.app; i++) {
        await sleep(50);
      }
      typed = text;
      return apps.digits(text);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const it = await standIn();
  const say = (message) => console.log(JSON.stringify(message));
  it.apps.onChange(() => say({ state: it.apps.state() }));
  say({ port: it.port() });
  for await (const line of createInterface({ input: process.stdin })) {
    const [what, given = ''] = line.trim().split(/\s+/);
    try {
      if (what === 'pair') await it.apps.startPairing();
      else if (what === 'digits') say({ refused: await it.digits(given) });
      else if (what === 'next') it.next();
      else if (what === 'remove') {
        for (const app of it.apps.state().apps) await it.apps.remove(app.id);
      } else if (what === 'off' || what === 'on') {
        await it.apps.setOn(what === 'on');
        say({ port: it.port() });
      } else if (what === 'quit') break;
      else say({ error: 'pair, digits <6 digits>, next, remove, off, on, or quit' });
    } catch (err) {
      say({ error: err.message });
    }
  }
  await it.apps.dispose('quit');
}
