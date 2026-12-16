// The mission objects (docs/SPEC.md, Flight Director), built once for the daemon: main.ts makes
// them and disposes them on shutdown, and the HTTP routes, the MCP board, and the WebSocket use
// them (#303).
import { NoteBoard } from './board.js';
import { CrewState, type DirectorServices } from './director.js';
import { DirectorInbox, MemberOutbox } from './director-mail.js';
import { startFlight } from './flight-start.js';
import type { FlightRegistry } from './flights.js';
import { type RunGit, runGit } from './git.js';
import { LandingService } from './landing.js';
import type { SettingsStore } from './layouts.js';
import {
  type MemberReports,
  tellAskedChanges,
  tellCutOffCrews,
  wireDirectorNotes,
} from './member-reports.js';
import { wireMissionCleanup } from './mission-cleanup.js';
import { MissionService } from './missions.js';
import { RefusedEdits } from './ownership.js';
import { PermissionDesk } from './permissions.js';
import type { RecentStore } from './recent.js';
import type { RepoDefaultsStore } from './repo-defaults.js';
import type { ResumeLog } from './resume.js';
import { ShellWriteWatch, wireShellWriteWatch } from './shell-writes.js';
import type { WorktreeService } from './worktrees.js';

/** What the mission objects are built from; each optional one is made fresh when omitted. */
export interface MissionBase {
  registry: FlightRegistry;
  resume: ResumeLog;
  recent: RecentStore;
  worktrees: WorktreeService;
  settings: SettingsStore;
  notes?: NoteBoard;
  missions?: MissionService;
  permissions?: PermissionDesk;
  landing?: LandingService;
  /** Read-only git for the ownership check after a member's turn; the real one when omitted. */
  ownershipGit?: RunGit;
  /** The user's defaults for each repo (Settings, Repos, #511); none when omitted. */
  repoDefaults?: RepoDefaultsStore;
}

export interface MissionServices {
  notes: NoteBoard;
  missions: MissionService;
  permissions: PermissionDesk;
  landing: LandingService;
  inbox: DirectorInbox;
  outbox: MemberOutbox;
  refusals: RefusedEdits;
  reports: MemberReports;
  crew: CrewState;
  /** What a Director's tools run with, built once. */
  director: DirectorServices;
  /** Cleans up a mission that is over (see wireMissionCleanup). */
  cleanup: (missionId: string) => Promise<void>;
  /**
   * Another cleanup pass over every mission that is over and not yet cleaned up: a dismissed
   * offer may have been a landed mission's Director, whose worktree and branch were kept for it.
   */
  cleanupEnded: () => void;
  /** Stops the inbox's and outbox's retries, on shutdown. */
  dispose(): void;
}

/** Build the mission objects and wire them to the registry. */
export function createMissionServices(base: MissionBase): MissionServices {
  const { registry, recent } = base;
  const notes = base.notes ?? new NoteBoard();
  const missions = base.missions ?? new MissionService(null, null);
  const permissions = base.permissions ?? new PermissionDesk();
  const landing = base.landing ?? new LandingService();
  const inbox = new DirectorInbox(registry, missions);
  const outbox = new MemberOutbox(registry, missions, inbox);
  const reports: MemberReports = new Map();
  wireDirectorNotes(registry, missions, inbox, outbox, reports);
  // Members whose turn the last run's end cut off: their Director hears it once it is back (#553).
  // Said once: the records are marked, so a later start that still offers them says nothing (#612).
  void tellCutOffCrews(missions, inbox, base.resume.pending())
    .then((told) => base.resume.markCutOffTold(told))
    .catch((err: unknown) =>
      console.error('daemon: could not tell a mission its crew was cut off:', err),
    );
  // Changes asked for before the last run ended, not yet answered: the note to the Director was
  // held in memory, so it is told again (#575).
  tellAskedChanges(missions, inbox);
  // A member's shell writes to files another member owns, noted to the Director after its turn.
  wireShellWriteWatch(
    registry,
    new ShellWriteWatch({
      flights: () => registry.list(),
      missions,
      tell: (missionId, text) => inbox.tell(missionId, text),
      run: base.ownershipGit ?? runGit,
    }),
  );
  const refusals = new RefusedEdits();
  const crew = new CrewState();
  const director: DirectorServices = {
    registry,
    missions,
    worktrees: base.worktrees,
    settings: base.settings,
    runGit,
    landing,
    outbox,
    notes,
    refusals,
    reports,
    crew,
    resumable: () => base.resume.pending(),
    repoDefaults: base.repoDefaults,
    // A member starts as any flight does (#305).
    create: (cwd, options) => startFlight({ registry, recent }, cwd, options),
  };
  const { cleanup, cleanupEnded } = wireMissionCleanup(director);
  return {
    notes,
    missions,
    permissions,
    landing,
    inbox,
    outbox,
    refusals,
    reports,
    crew,
    director,
    cleanup,
    cleanupEnded,
    dispose: () => {
      inbox.dispose();
      outbox.dispose();
    },
  };
}
