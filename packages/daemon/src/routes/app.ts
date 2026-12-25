// The app's own state: settings, launches, layouts, the preflight, sign-in, and diagnostics.
import {
  ABSOLUTE_PATH,
  ActivityQuery,
  AssistantAnswer,
  AssistantLevelRequest,
  type AssistantLevelState,
  AssistantLogQuery,
  AssistantRepeat,
  type DaemonLogTail,
  type Diagnostics,
  LaunchesState,
  LayoutsState,
  type PageError,
  PageErrorBatch,
  type Preflight,
  type RecordingState,
  RecordRequest,
  RepeatConfirmRequest,
  type RepoDefaults,
  type RepoDefaultsList,
  type RepoDefaultsState,
  SetRepoDefaultsRequest,
  Settings,
  TraceBatch,
  TraceQuery,
  type TracesDeleted,
  type TraceView,
} from '@fd/shared';
import { RequestError } from '../errors.js';
import { flightRuleError } from '../flight-rules.js';
import { readJson, sendJson } from '../http-body.js';
import { longPath, pathKey } from '../path-list.js';
import { canonicalRepo } from '../repo-defaults.js';
import { trace } from '../trace.js';
import { readDaemonLog, readTrace } from '../trace-view.js';
import { type Call, type FixedRoute, post, type Route, type Services } from './types.js';

/**
 * The user's answer to an "Assistant asks" card (docs/SPEC.md, Assistant). Behind the app's own
 * token like every route here: no flight's token, the Assistant's included, reaches it.
 */
async function handleAssistantAsk(
  { req, res, services }: Call,
  match: RegExpExecArray,
): Promise<void> {
  const body = await readJson(req, res, AssistantAnswer);
  if (!body) return;
  const id = decodeURIComponent(match[1] as string);
  if (!services.asks.answer(id, body.allow)) {
    sendJson(res, 404, { error: 'That card is no longer waiting.' });
    return;
  }
  sendJson(res, 200, {});
}

/**
 * Save the settings, for the app's own save and for the Assistant's set_settings in Full. The
 * Assistant's level is never taken from what is saved: `assistant.mode` is written as the daemon
 * holds it (assistant.ts), whatever the caller sent, so no save can turn Full on or off.
 */
export async function saveSettings(
  services: Pick<Services, 'settings' | 'registry' | 'assistant' | 'repeat' | 'load'>,
  body: Settings,
): Promise<Settings> {
  // Neither the level nor the repeat is taken from what is saved: both as the daemon holds them.
  const { mode: _sent, repeat: _sentRepeat, ...assistant } = body.assistant ?? {};
  // Not before the daemon has read what the last run saved: a save that comes first would drop
  // a Full level or a repeat still waiting on the user (#503).
  await Promise.all([services.assistant.ready(), services.repeat.ready()]);
  const mode = services.assistant.savedMode();
  const repeat = services.repeat.saved();
  const section = { ...assistant, ...(mode ? { mode } : {}), ...(repeat ? { repeat } : {}) };
  const { assistant: _old, ...rest } = body;
  const next: Settings = Object.keys(section).length ? { ...rest, assistant: section } : rest;
  const before = await services.settings.get().catch((): Settings => ({}));
  // A rule that would match nothing is refused, not kept as if it guarded something (#519).
  if (JSON.stringify(next.rules) !== JSON.stringify(before.rules)) {
    for (const rule of next.rules ?? []) {
      const why = flightRuleError(rule);
      if (why) throw new RequestError(why);
    }
  }
  await services.settings.put(next);
  // A new way in, or one closed (#637): in daemon.log and the trace whenever it changes.
  const remoteChange = remoteSettingsChange(before, next);
  if (remoteChange) {
    trace.info('remote', 'settings', {}, () => ({ change: remoteChange }));
    process.stderr.write(`daemon: Remote Control settings changed: ${remoteChange}\n`);
  }
  // Detailed logging follows the user's setting at once (docs/SPEC.md, Detailed logging).
  trace.setLevel(next.logging);
  services.load?.setLow(next.lowPriority !== false);
  services.registry.announce({ type: 'settings', settings: next });
  // The Assistant follows its switch: off stops it, on starts it.
  void services.assistant
    .settingsChanged(next)
    .catch((err: unknown) => console.error('daemon: the Assistant did not follow:', err));
  return next;
}

/**
 * What changed in the Remote Control settings between two saves (#637), as "the Assistant on,
 * every flight off, the Assistant's name set", or "" when nothing did. Names it only, never the
 * name itself: that is on the flight's start line.
 */
export function remoteSettingsChange(before: Settings, after: Settings): string {
  const a = before.assistant ?? {};
  const b = after.assistant ?? {};
  const changes: string[] = [];
  if ((a.remoteControl === true) !== (b.remoteControl === true)) {
    changes.push(`the Assistant ${b.remoteControl === true ? 'on' : 'off'}`);
  }
  if ((a.remoteFlights === true) !== (b.remoteFlights === true)) {
    changes.push(`every flight ${b.remoteFlights === true ? 'on' : 'off'}`);
  }
  if (a.remoteName !== b.remoteName) {
    changes.push(`the Assistant's name ${b.remoteName === undefined ? 'automatic' : 'set'}`);
  }
  return changes.length ? `${changes.join(', ')} (from the next start)` : '';
}

/** A token-shaped run, or a token in a URL, in what a window reports: never written. */
const PAGE_TOKEN = /\b[0-9a-f]{32,}\b|\b[A-Za-z0-9_-]{40,}\b|(token=)[^&\s"']+/gi;

/** A window's error as daemon.log's line (#463), with anything shaped like a token taken out. */
export function pageErrorLine(e: PageError): string {
  const clean = (s: string) =>
    s.replace(PAGE_TOKEN, (_m, key?: string) => (key ? `${key}<token>` : '<token>'));
  if (e.proc === 'main') return `main: ${clean(e.message)}${e.stack ? `\n${clean(e.stack)}` : ''}`;
  return `daemon: the ${e.proc === 'popout' ? 'pop-out' : 'board'} window hit ${e.kind}: ${clean(e.message)}${e.stack ? `\n${clean(e.stack)}` : ''}`;
}

/** Routes with an id in their path, for the app's own state. */
export const APP_ROUTES: Route[] = [
  { pattern: /^\/assistant\/asks\/([^/]+)$/, takes: post, handle: handleAssistantAsk },
];

/** Fixed paths for the app's own state. */
export const APP_PATHS: Record<string, FixedRoute> = {
  '/settings': {
    GET: async ({ res, services }) => sendJson(res, 200, await services.settings.get()),
    PUT: async ({ req, res, services }) => {
      const body = await readJson(req, res, Settings);
      if (!body) return;
      sendJson(res, 200, await saveSettings(services, body));
    },
  },
  '/assistant/level': {
    // The level as the daemon holds it (docs/SPEC.md, Assistant).
    GET: async ({ res, services }) => {
      await services.assistant.ready();
      sendJson(res, 200, services.assistant.state() satisfies AssistantLevelState);
    },
    // The user's choice, from the confirm in Settings or the note after a restart. The one way
    // the level changes: the app's token only, like every route here.
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AssistantLevelRequest);
      if (!body) return;
      services.assistant.setLevel(body.level);
      await saveSettings(services, await services.settings.get());
      void services.assistantLog.add({
        tool: 'level',
        text: `The user set the Assistant's level to ${body.level === 'full' ? 'Full' : 'Limited'}`,
      });
      sendJson(res, 200, services.assistant.state() satisfies AssistantLevelState);
    },
  },
  // Electron main's and the windows' trace events (trace.ts), with the app's token only: never on
  // the phone listener's list, and no flight's token opens it.
  '/trace': {
    POST: async ({ req, res }) => {
      const body = await readJson(req, res, TraceBatch);
      if (!body) return;
      trace.accept(body.events);
      sendJson(res, 200, {});
    },
  },
  // A window's errors (#463), written to daemon.log whatever the trace level. The app's token
  // only, like /trace: never on the phone listener's list.
  '/page-errors': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, PageErrorBatch);
      if (!body) return;
      for (const e of body.errors) {
        // Electron main's are already in daemon.log, written there by main itself: here they only
        // join the error list, its count, and Copy diagnostics (#593).
        if (e.proc === 'main') services.errorLog.add(pageErrorLine(e));
        else console.error(pageErrorLine(e));
      }
      sendJson(res, 200, {});
    },
  },
  // The repeating quick action (docs/SPEC.md, Assistant, Autopilot): the user's alone, with the
  // app's token like every route here; no tool of the Assistant's reaches it.
  '/assistant/repeat': {
    GET: ({ res, services }) => sendJson(res, 200, services.repeat.state()),
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AssistantRepeat);
      if (!body) return;
      sendJson(res, 200, await services.repeat.set(body));
    },
    DELETE: async ({ res, services }) => sendJson(res, 200, await services.repeat.stop()),
  },
  '/assistant/repeat/confirm': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, RepeatConfirmRequest);
      if (!body) return;
      sendJson(res, 200, await services.repeat.confirm(body.keep));
    },
  },
  '/assistant/repeat/resume': {
    POST: ({ res, services }) => sendJson(res, 200, services.repeat.resume()),
  },
  '/assistant/asks': {
    GET: ({ res, services }) => sendJson(res, 200, services.asks.cards()),
  },
  '/activity': {
    // What happened across the board, newest first (docs/SPEC.md, Activity; #506). A read.
    GET: ({ res, services, searchParams }) => {
      const query = ActivityQuery.safeParse(Object.fromEntries(searchParams));
      if (!query.success) return sendJson(res, 400, { error: 'That activity query is not valid.' });
      sendJson(res, 200, services.changes.feed(query.data));
    },
  },
  '/assistant/log': {
    // What the Assistant did, newest last (docs/SPEC.md, Assistant). The app's token only.
    // With before, tools, or outcome (#442): the matching lines, older ones paged back.
    GET: async ({ res, services, searchParams }) => {
      const query = AssistantLogQuery.safeParse(Object.fromEntries(searchParams));
      if (!query.success) return sendJson(res, 400, { error: 'That log query is not valid.' });
      const { before, tools, outcome } = query.data;
      sendJson(
        res,
        200,
        before === undefined && !tools?.length && outcome === undefined
          ? await services.assistantLog.read()
          : await services.assistantLog.find(query.data),
      );
    },
  },
  '/assistant/start': {
    // Start Assistant (docs/SPEC.md, Assistant): the one running, or a new one in its place.
    POST: async ({ res, services }) => {
      const running = services.assistant.flight();
      // A FlightError goes on to the server, which answers it with its own status (#399).
      const flight = await services.assistant.start();
      sendJson(res, running && !running.exit ? 200 : 201, flight);
    },
  },
  '/assistant/interrupt': {
    // Stop what the Assistant is doing now and keep its session (#694). What it asked goes first,
    // so nothing of this turn can still be allowed.
    POST: async ({ res, services }) => {
      const me = services.assistant.flight();
      if (!me || me.exit) return sendJson(res, 409, { error: 'The Assistant is not running.' });
      if (me.status !== 'working' && me.status !== 'needs-you') return sendJson(res, 200, {});
      const stopped = await services.work.stop(() => {
        services.asks.clear();
        return services.registry.interruptTurn(me.id);
      });
      void services.assistantLog.add({
        tool: 'stop',
        text: 'The user stopped what the Assistant was doing',
        ...(stopped ? {} : { outcome: 'failed: it did not stop' }),
      });
      if (stopped) sendJson(res, 200, {});
      else sendJson(res, 409, { error: 'It did not stop. Open its tile and press Esc there.' });
    },
  },
  '/assistant/restart': {
    // Restart the Assistant (Settings, Assistant), so its start settings apply now (#637). The
    // app's token only: not on the phone's list, and no tool of the Assistant's reaches it.
    POST: async ({ res, services }) => sendJson(res, 201, await services.assistant.restart()),
  },
  '/launches': {
    GET: async ({ res, services }) => sendJson(res, 200, await services.launches.get()),
    PUT: async ({ req, res, services }) => {
      const body = await readJson(req, res, LaunchesState);
      if (!body) return;
      await services.launches.put(body);
      sendJson(res, 200, body);
    },
  },
  '/preflight': {
    GET: ({ res, services }) =>
      sendJson(res, 200, services.preflight ?? ({ missing: [] } satisfies Preflight)),
  },
  '/sign-in': {
    // Claude Code's sign-in as last read (docs/SPEC.md, Signing in).
    GET: ({ res, services }) => sendJson(res, 200, services.signIn.state()),
    // Open the sign-in flight: the one already running, or a new one running `claude auth login`.
    POST: async ({ res, services }) => {
      const { registry } = services;
      const running = registry.list().find((f) => f.signIn && !f.exit);
      if (running) {
        sendJson(res, 200, running);
        return;
      }
      await registry.requireFolder(services.signInFolder);
      const again = registry.list().find((f) => f.signIn && !f.exit);
      const flight =
        again ??
        registry.create(services.signInFolder, { signIn: true, name: 'Sign in to Claude Code' });
      sendJson(res, again ? 200 : 201, flight);
    },
  },
  // ?recording=last: the report with the last recording's trace in place of the last ten
  // minutes (#521).
  '/diagnostics': {
    GET: async ({ res, services, searchParams }) => {
      const last = services.recording.state().last;
      const window = searchParams.get('recording') === 'last' && last ? last : undefined;
      sendJson(res, 200, { report: await services.report(window) } satisfies Diagnostics);
    },
  },
  // The detailed trace and daemon.log, read in Settings, Logs (#520). The app's token only:
  // never a phone (PHONE_ALLOWED), and no tool of the Assistant's reads them.
  '/logs/trace': {
    GET: async ({ res, searchParams }) => {
      const query = TraceQuery.safeParse(Object.fromEntries(searchParams));
      if (!query.success) return sendJson(res, 400, { error: 'That trace query is not valid.' });
      // What is still queued is written first, so the newest events are there.
      await trace.flush();
      sendJson(res, 200, (await readTrace(trace.directory(), query.data)) satisfies TraceView);
    },
    // Delete traces (#622): every trace-*.jsonl, nothing else in the logs folder.
    DELETE: async ({ res }) =>
      sendJson(res, 200, { deleted: await trace.deleteAll() } satisfies TracesDeleted),
  },
  '/logs/daemon': {
    GET: async ({ res }) =>
      sendJson(res, 200, (await readDaemonLog(trace.directory())) satisfies DaemonLogTail),
  },
  // Record a bug (#521): Debug for a while, then back to the user's setting. The app's token
  // only: never a phone (PHONE_ALLOWED), and no tool of the Assistant's starts or stops it.
  '/logging/record': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, RecordRequest);
      if (!body) return;
      sendJson(res, 200, services.recording.start(body.minutes) satisfies RecordingState);
    },
    DELETE: async ({ res, services }) =>
      sendJson(res, 200, services.recording.stop() satisfies RecordingState),
  },
  // The daemon's last errors for Settings, Logs (#524), and the user having read them. The app's
  // token only: a phone never reads them (PHONE_ALLOWED), nor does any tool.
  '/diagnostics/errors': {
    GET: async ({ res, services }) => sendJson(res, 200, services.daemonErrors()),
  },
  '/diagnostics/errors/seen': {
    POST: async ({ res, services }) => {
      services.errorLog.markSeen();
      sendJson(res, 200, services.daemonErrors());
    },
  },
  '/layouts': {
    GET: async ({ res, services }) => sendJson(res, 200, await services.layouts.get()),
    PUT: async ({ req, res, services }) => {
      const body = await readJson(req, res, LayoutsState);
      if (!body) return;
      await services.layouts.put(body);
      sendJson(res, 200, body);
    },
  },
  // Each repo's defaults (Settings, Repos, #511). The app's token only: never a phone's
  // (PHONE_ALLOWED), and no tool of the Assistant's reads or changes them.
  '/repo-defaults': {
    GET: async ({ res, services }) =>
      sendJson(res, 200, (await repoDefaultsList(services)) satisfies RepoDefaultsList),
    PUT: async ({ req, res, services }) => {
      const body = await readJson(req, res, SetRepoDefaultsRequest);
      if (!body) return;
      const repo = await canonicalRepo(services.git, body.repo);
      if (!repo) throw new RequestError(`${body.repo} is not in a git repository.`);
      const repos = await services.repoDefaults.set(repo, body.defaults);
      sendJson(res, 200, { repos } satisfies RepoDefaultsState);
    },
    // One repo at a time, by the root its entry was saved under.
    DELETE: async ({ res, services, searchParams }) => {
      const repo = searchParams.get('repo') ?? '';
      if (!ABSOLUTE_PATH.test(repo)) throw new RequestError('The repo must be a full path.');
      const repos = await services.repoDefaults.remove(repo);
      sendJson(res, 200, { repos } satisfies RepoDefaultsState);
    },
  },
  // The defaults of the repo a folder is in, for the Launch dialog and the mission form to start
  // from; none outside a repo or for a repo with none.
  '/repo-defaults/for': {
    GET: async ({ res, services, searchParams }) => {
      const folder = searchParams.get('folder') ?? '';
      if (!ABSOLUTE_PATH.test(folder)) throw new RequestError('The folder must be a full path.');
      const repo = await canonicalRepo(services.git, folder);
      const found = repo ? await services.repoDefaults.forRepo(repo) : null;
      sendJson(res, 200, (found ?? {}) satisfies RepoDefaults);
    },
  },
};

/** The most repos Settings, Repos lists beside those with defaults. */
const MAX_USED_REPOS = 200;

/**
 * The saved defaults, and the repos the user has used that have none: the roots of the recent
 * folders, the repos launch worktrees were made in, and the missions' repos.
 */
async function repoDefaultsList(services: Services): Promise<RepoDefaultsList> {
  const repos = await services.repoDefaults.list();
  const recent = await services.recent.get().catch(() => [] as string[]);
  const roots = await Promise.all(
    recent.map(async (folder) => {
      const root = await services.git.cachedRoot(folder).catch(() => null);
      return root ? longPath(root) : null;
    }),
  );
  const made = await services.worktreeRepos.get().catch(() => [] as string[]);
  const seen = new Set(repos.map((r) => pathKey(r.repo)));
  const used: string[] = [];
  for (const repo of [...roots, ...made, ...services.missions.list().map((m) => m.repo)]) {
    if (!repo || seen.has(pathKey(repo)) || used.length >= MAX_USED_REPOS) continue;
    seen.add(pathKey(repo));
    used.push(repo);
  }
  return { repos, used };
}
