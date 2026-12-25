// FlightDirector's own listener for connected apps (docs/SPEC.md, Connected apps; #691) without
// FlightDirector: for whoever writes an app, to try their side against. It runs the daemon's code
// from its build, so run `pnpm build` first. It keeps nothing on disk, starts no flight, and the
// digits are typed here, since there is no window.
//
//   node scripts/app-link/stand-in.mjs    prints one JSON line with its port, then reads commands:
//     pair              open pairing for an app
//     digits <6 digits> what the app shows
//     next              the made-up board goes on: a permission waits, then a question, a very
//                       long one, a plan, two permissions at once, then done
//     answers on|off   the user's switch: whether the app may answer cards by voice. Each answer
//                       taken is printed, and the card goes
//     steers on|off    the user's switch: whether the app may message, start, and stop flights by
//                       voice. The made-up flights take it, and each reply is what the app gets
//     remove | off | on | quit
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { AppAnswers } from '../../packages/daemon/dist/app-answers.js';
import { AppLooking } from '../../packages/daemon/dist/app-looking.js';
import { AppSteering } from '../../packages/daemon/dist/app-steer.js';
import { AppsService } from '../../packages/daemon/dist/apps.js';
import { cardSpeech } from '../../packages/daemon/dist/card-speech.js';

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
      board.permissions = [
        { id: 'w-5', tool: 'Bash', summary: 'git push origin main', ...now() },
        { id: 'w-6', tool: 'Bash', summary: 'rm -rf dist && npm ci && npm test', ...now() },
      ];
    },
    () => {
      board.permissions = [];
      set('done', { turnSince: undefined });
    },
  ];
  let at = 0;
  return { board, folder, next: () => steps[at++ % steps.length]() };
}

/** What a request by voice needs of the daemon's flights, for the made-up ones. */
function madeUpRegistry(board, changed) {
  const find = (id) => board.flights.find((f) => f.id === id);
  const held = new Map();
  const set = (id, more) => {
    Object.assign(find(id), { statusSince: Date.now(), ...more });
    changed();
  };
  const works = (id) =>
    set(id, { status: 'working', turns: (find(id).turns ?? 0) + 1, turnSince: Date.now() });
  const rests = (id) => set(id, { status: 'done', turnSince: undefined });
  return {
    ...{ find, list: () => board.flights },
    tell: (id, text) => {
      if (find(id).status !== 'working') {
        works(id);
        return 'typed';
      }
      held.set(id, text);
      return 'held';
    },
    takeBack: (id, text) => held.get(id) === text && held.delete(id),
    toldTurn: (id) => (find(id).status === 'working' ? 'runs' : 'over'),
    promptSettled: async () => null,
    interruptTurn: async (id) => {
      rests(id);
      return true;
    },
    stop: (id) => set(id, { status: 'exited', stopped: true, exit: { exitCode: 0 } }),
    requireFolder: async () => {},
    create: (cwd, { prompt } = {}) => {
      const id = `f-${board.flights.length + 1}`;
      board.flights.push({ ...board.flights[0], id, cwd, name: null, worktree: null, turns: 0 });
      if (prompt === undefined) set(id, { status: 'idle' });
      else works(id);
      return find(id);
    },
  };
}

/** The service with a stand-in for Electron main. `tell` hears of each answer that was taken. */
export async function standIn(tell = () => {}) {
  const kept = {};
  const shown = [];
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
      show: async (flight) => {
        shown.push(flight);
        return true;
      },
    },
    version: '0.0.0',
  });
  const { board, folder, next } = madeUp();
  const marks = () => ({ startedAt: 1767000000000, prompts: 0 });
  const speech = (id) => {
    const card = board.permissions.find((c) => c.id === id);
    return card && cardSpeech({ tool: card.tool, input: { command: card.summary } });
  };
  /** The card goes, and what was answered is only told. */
  const settle = (kind, id, given) => {
    const card = board[kind].find((c) => c.id === id);
    board[kind] = board[kind].filter((c) => c.id !== id);
    tell({ card: id, ...given });
    looking.changed();
    return card;
  };
  const answers = new AppAnswers(
    {
      registry: { list: () => board.flights },
      permissions: {
        allCards: () => board.permissions,
        flightCards: () => board.permissions,
        ...{ missionOf: () => null, speech },
        answer: (id, given) => ({ card: settle('permissions', id, given), rule: null }),
      },
      questions: {
        card: (id) => board.questions.find((c) => c.id === id),
        answer: (id, given) => ({ ok: true, card: settle('questions', id, given) }),
      },
      asks: { cards: () => [] },
    },
    (app) => apps.mayAnswer(app),
    (line) => apps.log(line),
  );
  const registry = madeUpRegistry(board, () => looking.changed());
  const steering = new AppSteering(
    {
      ...{ registry, missions: { list: () => [] }, permissions: { cards: () => [] } },
      recent: {
        list: async () => [{ path: folder('larkspur-site'), exists: true }],
        add: async () => {},
      },
      assistant: { folder: folder('data/assistant') },
      apps,
    },
    (app) => apps.maySteer(app),
    (line) => apps.log(line),
  );
  const looking = new AppLooking({
    facts: async () => () => ({
      ...{ ...board, missions: [], asks: [], handsOff: [], marks },
      folders: [{ path: folder('larkspur-site'), noStart: null }],
      ...{ secret: apps.secret, now: Date.now(), speech },
    }),
    revs: () => [board.flights, [...board.permissions, ...board.questions], marks],
    last: (id) => (id === 'f-1' ? 'The form now checks the postcode.' : null),
    show: (flight) => apps.show(flight),
  });
  apps.front = () => looking.front;
  apps.onReady = (connection) => {
    const asked = looking.ready(connection);
    return (message) => {
      if (message.type === 'answer') void answers.answer(connection, message);
      else if (message.type === 'steer') void steering.steer(connection, message);
      else asked(message);
    };
  };
  apps.onGone = (app) => looking.gone(app);
  await apps.load();
  await apps.setOn(true);
  return {
    apps,
    /** The user's switch for each app: whether it may answer cards by voice. */
    answers: async (on) => {
      for (const app of apps.state().apps) await apps.setSwitch(app.id, 'answers', on);
    },
    /** And whether it may message, start, and stop flights by voice. */
    steers: async (on) => {
      for (const app of apps.state().apps) await apps.setSwitch(app.id, 'steers', on);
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
      return apps.digits(text);
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const say = (message) => console.log(JSON.stringify(message));
  const it = await standIn((answered) => say({ answered }));
  it.apps.onChange(() => say({ state: it.apps.state() }));
  say({ port: it.port() });
  for await (const line of createInterface({ input: process.stdin })) {
    const [what, given = ''] = line.trim().split(/\s+/);
    try {
      if (what === 'pair') await it.apps.startPairing();
      else if (what === 'digits') say({ refused: await it.digits(given) });
      else if (what === 'next') it.next();
      else if (what === 'answers' && /^(on|off)$/.test(given)) await it.answers(given === 'on');
      else if (what === 'steers' && /^(on|off)$/.test(given)) await it.steers(given === 'on');
      else if (what === 'remove') {
        for (const app of it.apps.state().apps) await it.apps.remove(app.id);
      } else if (what === 'off' || what === 'on') {
        await it.apps.setOn(what === 'on');
        say({ port: it.port() });
      } else if (what === 'quit') break;
      else
        say({
          error:
            'pair, digits <6 digits>, next, answers on|off, steers on|off, remove, off, on, or quit',
        });
    } catch (err) {
      say({ error: err.message });
    }
  }
  await it.apps.dispose('quit');
}
