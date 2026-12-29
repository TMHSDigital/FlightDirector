import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { type DaemonReady, type FlightInfo, remoteSessionName, SIGN_IN_UNKNOWN } from '@fd/shared';
import { AppHostBridge, asleepOf, frontOf, sessionEnding, stoppingWhy } from './app-host.js';
import { AppsService } from './apps.js';
import { AssistantService, AssistantStore } from './assistant.js';
import { AssistantAsks } from './assistant-asks.js';
import { AssistantLog } from './assistant-log.js';
import { generateToken } from './auth.js';
import { ChangeJournal } from './changes.js';
import { CloneService } from './clone.js';
import {
  branchStartWith,
  ConflictWatch,
  isAncestorWith,
  revParseWith,
  wireConflictWatch,
} from './conflicts.js';
import { checkDataVersion } from './data-version.js';
import { ErrorLog, toolVersion } from './diagnostics.js';
import { lookUpProgramsOnPathOnly } from './exe-lookup.js';
import { FileService } from './files.js';
import { FlightLoad } from './flight-load.js';
import { FlightRegistry } from './flights.js';
import { GitService, runGit } from './git.js';
import { GitWatch, gitIgnoresWith, wireGitWatch } from './git-watch.js';
import { watchHealth } from './health.js';
import { LandingWatch, wireLandingWatch } from './landing-watch.js';
import { LaunchStore, LayoutStore, SettingsStore } from './layouts.js';
import { createMissionServices } from './mission-services.js';
import { MissionService } from './missions.js';
import { backsFor } from './move-back.js';
import { MoveOpenService } from './move-open.js';
import { MovePackService } from './move-pack.js';
import { isInside } from './path-list.js';
import { PermissionDesk } from './permissions.js';
import { PhoneService } from './phone.js';
import { listenLocal } from './port.js';
import { PrWatch, wirePrWatch } from './pr-watch.js';
import { runPreflight } from './preflight.js';
import { runProgramsInThread } from './program-thread.js';
import { createClaudeSpawner } from './pty.js';
import { QuestionDesk } from './questions.js';
import { RecentStore } from './recent.js';
import { RepoDefaultsStore } from './repo-defaults.js';
import { ResumeLog, resumableRecords, resumeOptions } from './resume.js';
import { createDaemonServer } from './server.js';
import {
  SHUTDOWN_CLONE_WAIT_MS,
  SHUTDOWN_WRITE_WAIT_MS,
  shutdownDaemon,
  stoppedLine,
  wireStop,
} from './shutdown.js';
import { readAuthStatus, SignInWatch, unknownSignInLogger } from './sign-in.js';
import { type SleepAround, SleepWatch } from './sleep.js';
import { type StallWatch, watchStalls } from './stall-watch.js';
import { flushStderr, unblockStderr } from './stderr.js';
import { surviveStrayErrors } from './stray-errors.js';
import { trace } from './trace.js';
import { TranscriptTokens } from './transcript-tokens.js';
import { treeKills } from './tree-kill.js';
import { USAGE_LINE_FILE, UsageStore } from './usage.js';
import { WindowBridge } from './window-bridge.js';
import { WorktreeRepoStore, WorktreeService } from './worktrees.js';

// Electron main passes its userData folder. Without it, layouts, flights, settings, and launches
// are kept in memory only, and hook settings files go to the temp folder.
const dataDir = process.env.FD_DATA_DIR;
// Before anything is started: git and gh run with a repo as their working folder.
lookUpProgramsOnPathOnly();
const startedAt = Date.now();
// Kept from the first line on, so the diagnostics report has what went wrong while starting too.
const errors = new ErrorLog();
// Each also goes into the detailed trace while it is on, at its place on the timeline (#466).
errors.capture(console, (method, text) =>
  trace.info('error', method, {}, () => ({ error: text.split(/\r?\n/).slice(0, 6).join('\n') })),
);

// Before any store reads its file: data last used by a newer version is copied aside first (#621).
if (dataDir) await checkDataVersion(dataDir, process.env.FD_APP_VERSION);

const token = generateToken();
let daemonUrl = '';
// Looked up once: the daemon's PATH does not change while it runs.
const preflight = runPreflight();
const hooksDir = path.join(dataDir ?? path.join(os.tmpdir(), 'FlightDirector'), 'hooks');
const registry = new FlightRegistry(
  createClaudeSpawner({
    daemonUrl: () => daemonUrl,
    hooksDir,
    // The plan's usage (#640): on unless the user turned it off, as the daemon holds the settings.
    statusLine: () => settings.held()?.usageStatusLine !== false,
  }),
  {
    noSessionStart: preflight.missing.includes('curl'),
    // Each flight's tokens from its transcript (#611): numbers only.
    tokens: new TranscriptTokens(),
    // Remote Control (#637) from the settings as the daemon holds them, read before any start.
    remoteFor: ({ role, label }) =>
      remoteSessionName(settings.held() ?? {}, { role, label, computer: os.hostname() }),
  },
);
const layouts = new LayoutStore(dataDir ? path.join(dataDir, 'layouts.json') : null);
const resume = await ResumeLog.open(dataDir ? path.join(dataDir, 'flights.json') : null);
const liveRecords = () =>
  resumableRecords(registry.list(), Date.now(), (id) => registry.sleepRecord(id));
registry.onChange(() => resume.saveLiveSoon(liveRecords));
// Starting git can take Windows seconds on a busy PC: a thread waits for it, not the daemon (#568).
runProgramsInThread();
// The Assistant's folder is no project: in a home folder kept in git, that repo is not its own (#727).
const assistantFolder = path.join(dataDir ?? path.join(os.tmpdir(), 'FlightDirector'), 'assistant');
const git = new GitService(undefined, undefined, undefined, (cwd) =>
  isInside(cwd, assistantFolder),
);
// Git panel refreshes: when a flight's repo changes on disk, and whenever Claude finishes a turn.
const gitWatch = new GitWatch(
  (cwd) => git.root(cwd),
  (flightId) => {
    // Its branch may be another one now, so git is asked again for its pull request (#780).
    prWatch.repoChanged(flightId);
    registry.announce({ type: 'git-changed', flightId });
  },
  {
    // A repo can hold these (when the home folder is a repo); they change all the time.
    skip: [
      ...(dataDir ? [dataDir] : []),
      path.join(os.homedir(), '.claude'),
      path.join(os.homedir(), 'AppData'),
    ],
    // Nor does a flight at the top of a whole drive need Windows' own.
    system: [
      process.env.SystemRoot,
      process.env.ProgramData,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
    ].filter((dir) => dir !== undefined),
    // And so can whatever the repo's own .gitignore names (#291).
    gitIgnores: gitIgnoresWith(runGit),
  },
);
wireGitWatch(registry, gitWatch);
// Constellations: predicted merge conflicts between members, after each member's turn.
const conflictWatch = new ConflictWatch({
  flights: () => registry.list(),
  publish: (flightId, conflicts, merged) => registry.setConflicts(flightId, conflicts, merged),
  revParse: revParseWith(runGit),
  isAncestor: isAncestorWith(runGit),
  branchStart: branchStartWith(runGit),
});
wireConflictWatch(registry, conflictWatch);
// Each flight's pull request and checks, for its row (#643).
const prWatch = new PrWatch({
  flights: () => registry.list(),
  head: (folder) => git.prBranch(folder),
  ask: (root, branch) => git.prAnswer(root, branch),
  publish: (flightId, pr) => registry.setPr(flightId, pr),
});
wirePrWatch(registry, prWatch);
prWatch.start();
const settings = new SettingsStore(dataDir ? path.join(dataDir, 'settings.json') : null);
// Detailed logging (docs/SPEC.md, Detailed logging): in logs\, at the level the user set.
trace.configure(dataDir ? path.join(dataDir, 'logs') : null);
trace.setLevel((await settings.get().catch(() => ({}) as { logging?: undefined })).logging);
trace.info('daemon', 'started', {}, () => ({
  version: process.env.FD_APP_VERSION ?? null,
  pid: process.pid,
}));
// What flights start runs at low priority, and each flight's use of the CPU is on its row (#714,
// #715). Both are Windows' own means.
const load =
  process.platform === 'win32'
    ? new FlightLoad(registry, settings.held()?.lowPriority !== false)
    : undefined;
// Flights that have long been idle give their memory back (#641).
const sleepWatch = new SleepWatch(registry, {
  settings: () => settings.held() ?? undefined,
  around: (info) => sleepAround(info),
  knowsRunning: load !== undefined,
});
const sleepAround = (info: FlightInfo): SleepAround => ({
  mission: info.constellation && missions.get(info.constellation.id),
  running: load?.running(info.id) ?? null,
});
const launches = new LaunchStore(dataDir ? path.join(dataDir, 'launches.json') : null);
const worktreeRepos = new WorktreeRepoStore(
  dataDir ? path.join(dataDir, 'worktree-repos.json') : null,
);
const recent = new RecentStore(dataDir ? path.join(dataDir, 'recent.json') : null);
// The user's defaults for each repo (Settings, Repos, #511): in the app's data, never the repo.
const repoDefaults = new RepoDefaultsStore(
  dataDir ? path.join(dataDir, 'repo-defaults.json') : null,
);
// Flight Director missions: their records, and a log per mission.
const missions = new MissionService(
  dataDir ? path.join(dataDir, 'missions.json') : null,
  dataDir ? path.join(dataDir, 'missions') : null,
);
await missions.load();
// Each new commit on a Director's branch goes into its mission's log.
const landingWatch = new LandingWatch(missions, runGit);
wireLandingWatch(registry, landingWatch);
// Not waited for: the daemon listens at once, and a look at a branch waits for it (#400).
void landingWatch
  .prime()
  .catch((err: unknown) => console.error('daemon: could not read the mission branches:', err));
// Permission cards for mission flights; released on shutdown so Quit never waits on one.
const permissions = new PermissionDesk();
// Claude Code's sign-in, read with `claude auth status --json` (docs/SPEC.md, Signing in). The
// sign-in flight runs in the app's data folder, never one of the user's repos.
const signInFolder = dataDir ?? os.tmpdir();
// Why it is unknown, when it is, goes to daemon.log once per reason (#469).
const signInUnknown = unknownSignInLogger();
const signIn = new SignInWatch(() => {
  if (preflight.missing.includes('claude')) {
    signInUnknown('claude was not found on PATH');
    return Promise.resolve(SIGN_IN_UNKNOWN);
  }
  return readAuthStatus(signInFolder, undefined, signInUnknown);
});
signIn.start();
// The Assistant: one flight in its own folder in the app's data (docs/SPEC.md, Assistant).
const assistantStore = new AssistantStore(dataDir ? path.join(dataDir, 'assistant.json') : null);
// What changed on the board, for its checks, with the user's answers about idle flights kept in
// assistant.json past a restart (#536).
const changes = new ChangeJournal({
  save: (followUps) =>
    void assistantStore
      .merge({ followUps })
      .catch((err: unknown) => console.error('daemon: saving assistant.json failed:', err)),
});
await assistantStore
  .get()
  .then((record) => changes.restore(record.followUps ?? []))
  .catch((err: unknown) => console.error('daemon: reading assistant.json failed:', err));
const assistant = new AssistantService({
  registry,
  settings,
  signIn,
  store: assistantStore,
  folder: assistantFolder,
  claudeMissing: preflight.missing.includes('claude'),
  canStart: () => daemonUrl !== '',
  log: (entry) => assistantLog.add(entry),
});
// Window control for the Assistant: requests to Electron main go out as lines on stdout, and its
// answers come back as lines on stdin (docs/SPEC.md, Assistant). Nothing listens for them.
const windowBridge = new WindowBridge((line) => process.stdout.write(`${line}\n`));
// Connected apps (docs/SPEC.md, Connected apps; #691): their keys and the keyboard check go the
// same way. Loaded once the ready line is out, since main reads nothing before it.
const appHost = new AppHostBridge((line) => process.stdout.write(`${line}\n`));
const apps = new AppsService({
  file: dataDir ? path.join(dataDir, 'connected-apps.json') : null,
  linkFile: dataDir ? path.join(dataDir, 'app-link.json') : null,
  logFile: dataDir ? path.join(dataDir, 'app-acts.jsonl') : null,
  host: appHost,
  version: process.env.FD_APP_VERSION ?? '0.0.0',
  startedAt,
});
let stoppingFor: 'quit' | 'update' = 'quit';
/** The watch on the event loop, once the daemon listens. */
let stalls: StallWatch | null = null;
createInterface({ input: process.stdin }).on('line', (line) => {
  windowBridge.receive(line);
  appHost.receive(line);
  stoppingFor = stoppingWhy(line) ?? stoppingFor;
  if (sessionEnding(line)) registry.windowsEnding();
  const front = frontOf(line);
  if (front !== null) apps.onFront(front);
  const asleep = asleepOf(line);
  if (asleep !== null) stalls?.power(asleep, performance.now());
});
// What the Assistant asks the user to allow; released on shutdown so Quit never waits on one.
const asks = new AssistantAsks();
// Question cards (#637): released on shutdown too, so Quit never waits on one.
const questions = new QuestionDesk();
// Device access over Tailscale (docs/SPEC.md, Device access): off unless the user turned it on.
const phone = new PhoneService({ file: dataDir ? path.join(dataDir, 'devices.json') : null });
await phone.load();
const worktrees = new WorktreeService(git);
// The mission objects, built once here so Quit can dispose them (#303).
const mission = createMissionServices({
  registry,
  resume,
  recent,
  worktrees,
  settings,
  missions,
  permissions,
  repoDefaults,
});
// Clones are the daemon's to stop at Quit, with their half-made folders.
const clones = new CloneService((folder) => recent.add(folder));
// So are half-made packages for another computer (#687).
const packs = new MovePackService();
// And moved projects being set up, with their new folders (#688).
const opens = new MoveOpenService((folder) => recent.add(folder));
// And moved work brought back, with the note of how each packed folder was (#690).
const backs = backsFor(registry, dataDir ? path.join(dataDir, 'packed.json') : null, resume);
// A switch that a crash or a power cut stopped halfway is taken back before anything starts.
await backs
  .recover()
  .catch((err: unknown) =>
    console.error('daemon: switches that were cut off could not be looked for:', err),
  );
// What the Assistant did, kept here so Quit waits for its last line (#617).
const assistantLog = new AssistantLog(dataDir ? path.join(dataDir, 'assistant-log.jsonl') : null);
const server = createDaemonServer(token, {
  clones,
  packs,
  opens,
  backs,
  changes,
  registry,
  layouts,
  resume,
  git,
  settings,
  files: new FileService(git),
  launches,
  worktrees,
  worktreeRepos,
  recent,
  repoDefaults,
  conflictWatch,
  load,
  sleepAround,
  mission,
  preflight,
  signIn,
  signInFolder,
  assistant,
  asks,
  questions,
  window: windowBridge,
  phone,
  apps,
  usage: new UsageStore(path.join(hooksDir, USAGE_LINE_FILE)),
  // Electron main says where the built UI is; the phone listener serves it as the phone page.
  phoneUiDir: process.env.FD_UI_DIR ?? null,
  assistantLog,
  activityDir: dataDir ? path.join(dataDir, 'activity') : null,
  diagnostics: {
    // Electron main passes the app's version; the daemon has none of its own.
    appVersion: process.env.FD_APP_VERSION ?? null,
    errors,
    startedAt,
    versionOf: toolVersion,
    // This package's folder (the parent of dist), so a stack keeps the daemon's own file names.
    appDir: path.dirname(import.meta.dirname),
    // Set when Electron main restarted the daemon after the last one stopped unexpectedly (#470).
    previousRun: process.env.FD_PREVIOUS_RUN?.slice(0, 2000) ?? null,
  },
});

listenLocal(server).then(
  (port) => {
    daemonUrl = `http://127.0.0.1:${port}`;
    // Those that slept when the last run ended are on the board as the first window opens.
    for (const record of resume.takeAsleep()) {
      registry.restoreAsleep(record, resumeOptions(record, record.sessionId));
    }
    sleepWatch.start();
    const ready: DaemonReady = { type: 'ready', port, token };
    process.stdout.write(`${JSON.stringify(ready)}\n`);
    // From here no log line waits for Electron main to read it (#568); while starting they are
    // written at once, so a failure to start loses none.
    unblockStderr();
    void apps.load();
    // Stalls of the event loop go to daemon.log with what was in progress (#549); from here, so
    // the work of starting up is not taken for one.
    const watch = watchStalls(() => registry.list().length);
    stalls = watch;
    watchHealth({
      version: process.env.FD_APP_VERSION ?? null,
      flights: () => registry.list(),
      longestDelay: () => watch.takeLongestDelay(),
    });
    // Once Claude Code's sign-in is known: signed out, it waits for the sign-in instead.
    void signIn
      .check()
      .catch((err: unknown) => console.error('daemon: the sign-in check failed:', err))
      .then(() => assistant.autoStart());
  },
  (err: unknown) => {
    console.error('daemon: could not listen:', err);
    void flushStderr().then(() => process.exit(1));
  },
);

// Quit: the parent closes our stdin (or it crashed), or a signal. Every store with pending JSON
// writes is listed, so the last change before Quit is kept.
wireStop(
  process,
  async (why) => {
    const stopping = Date.now();
    conflictWatch.dispose();
    sleepWatch.dispose();
    prWatch.dispose();
    assistant.dispose();
    asks.dispose();
    windowBridge.dispose();
    permissions.dispose();
    questions.releaseAll();
    mission.dispose();
    landingWatch.dispose();
    const named = (name: string, s: { settled(): Promise<void> }) => ({
      name,
      settled: () => s.settled(),
    });
    // A clone cut off by Quit is stopped and its folder removed; Quit waits longer for that, since
    // git's helpers let go of the folder a moment after git ends (#617).
    const cloning = clones.running() || packs.running() || opens.running() || backs.busy();
    const pending = await shutdownDaemon(
      resume,
      registry,
      server,
      [
        // A phone's last change is on disk.
        { name: 'devices.json', settled: () => phone.dispose() },
        // Connected apps hear why it goes, and the file with the port goes too.
        { name: 'connected apps', settled: () => apps.dispose(stoppingFor) },
        { name: 'clones', settled: () => clones.dispose() },
        { name: 'packages', settled: () => packs.dispose() },
        { name: 'moved projects', settled: () => opens.dispose() },
        { name: 'work brought back', settled: () => backs.dispose() },
        // A stopped flight's taskkill still running: Quit does not leave its tree behind (#552).
        treeKills,
        named('layouts.json', layouts),
        named('settings.json', settings),
        named('launches.json', launches),
        named('worktree-repos.json', worktreeRepos),
        named('recent.json', recent),
        named('missions.json', missions),
        named('repo-defaults.json', repoDefaults),
        named('assistant.json', assistantStore),
        named('assistant-log.jsonl', assistantLog),
      ],
      cloning ? SHUTDOWN_CLONE_WAIT_MS : SHUTDOWN_WRITE_WAIT_MS,
    );
    // The run's last line, so a clean stop can be told from one that never got here (#468).
    const line = stoppedLine(why, Date.now() - stopping, pending);
    // The trace's last quarter second, the stop included, is written before the exit.
    trace.info('daemon', 'stopped', {}, () => ({ why, pending }));
    await trace.flush().catch(() => {});
    await new Promise<void>((resolve) => process.stderr.write(line, () => resolve()));
  },
  () => process.exit(0),
);
// A stray rejection or a throw in an event callback must never take every flight down with the
// daemon (only Quit stops them). Set up last, so a failure while starting still ends the daemon.
surviveStrayErrors(process, (message) =>
  registry.announce({ type: 'error', message, stray: true }),
);
