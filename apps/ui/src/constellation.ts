// Constellations on the board (docs/SPEC.md, Constellation): members grouped under their
// constellation, kept pure so it can be tested.

import type {
  BoardNote,
  ConstellationRef,
  FlightInfo,
  MissionInfo,
  MissionLogEntry,
  Overlap,
} from '@fd/shared';
import { MAX_MISSIONS_COLLAPSED, sameMemberName, settingUp } from '@fd/shared';

export interface FlightGroup {
  /** The constellation, or null for the flights that belong to none. */
  constellation: ConstellationRef | null;
  /** The base branch the members were cut from, when known. */
  base: string | null;
  flights: FlightInfo[];
}

/**
 * Flights as groups: each constellation with its members, in the order its first member appears,
 * then the flights in no constellation. Member order is kept.
 */
export function groupByConstellation(flights: readonly FlightInfo[]): FlightGroup[] {
  const groups = new Map<string, FlightGroup>();
  const loose: FlightInfo[] = [];
  for (const f of flights) {
    const c = f.constellation;
    if (!c) {
      loose.push(f);
      continue;
    }
    const group = groups.get(c.id);
    if (group) {
      group.flights.push(f);
      group.base ??= f.worktree?.base ?? null;
    } else {
      groups.set(c.id, { constellation: c, base: f.worktree?.base ?? null, flights: [f] });
    }
  }
  return [
    ...groups.values(),
    ...(loose.length > 0 ? [{ constellation: null, base: null, flights: loose }] : []),
  ];
}

/**
 * What a member's row says about its overlaps: the first file and who else edited it, with a
 * count of the rest, and every file in the title. Null when there are none.
 */
export function overlapNote(
  overlaps: readonly Overlap[] | undefined,
  nameOf: (flightId: string) => string,
): { text: string; title: string } | null {
  const first = overlaps?.[0];
  if (!overlaps || !first) return null;
  const line = (o: Overlap) => `${o.file} (also ${o.with.map(nameOf).join(', ')})`;
  const more = overlaps.length - 1;
  return {
    text: `Also edited by ${first.with.map(nameOf).join(', ')}: ${first.file}${more > 0 ? ` +${more} more` : ''}`,
    title: `Files another flight also edited:\n${overlaps.map(line).join('\n')}`,
  };
}

/**
 * A member's overlaps without the files it is already shown to conflict on, so one file is not
 * warned about twice (the conflict says more).
 */
export function overlapsBesideConflicts(
  overlaps: readonly Overlap[] | undefined,
  flight: FlightInfo,
): Overlap[] {
  const key = (f: string) => f.replace(/\\/g, '/').toLowerCase();
  const conflicted = new Set((flight.conflicts ?? []).flatMap((c) => c.files.map(key)));
  return (overlaps ?? []).filter((o) => !conflicted.has(key(o.file)));
}

/** How many files in a constellation more than one member edited. */
export function overlapCount(
  members: readonly FlightInfo[],
  overlaps: ReadonlyMap<string, readonly Overlap[]>,
): number {
  const files = new Set<string>();
  for (const m of members) {
    for (const o of overlaps.get(m.id) ?? []) files.add(o.file.replace(/\\/g, '/').toLowerCase());
  }
  return files.size;
}

/**
 * What a member's row says about predicted merge conflicts (docs/SPEC.md, Constellation, step 3):
 * the first branch it would conflict with and how many files, with every file in the title.
 */
export function conflictNote(
  flight: FlightInfo,
  nameOf: (flightId: string) => string,
): { text: string; title: string } | null {
  // Once merged, resolving a conflict is the other member's job: its own row says so.
  const conflicts = flight.merged ? [] : (flight.conflicts ?? []);
  const first = conflicts[0];
  if (!first) return null;
  const base = flight.worktree?.base ?? 'the base';
  const who = (withId: string | null) => (withId === null ? base : nameOf(withId));
  const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;
  const more = conflicts.length - 1;
  return {
    text: `Would conflict with ${who(first.with)}: ${first.files.length === 1 ? first.files[0] : files(first.files.length)}${more > 0 ? ` +${more} more` : ''}`,
    title: `Committed work that would conflict if merged today:\n${conflicts
      .map((c) => `${who(c.with)}: ${c.files.join(', ')}`)
      .join('\n')}`,
  };
}

/** A note's line on the board: who, when (local time), and what. */
export function noteLine(note: BoardNote): { who: string; when: string; text: string } {
  const when = new Date(note.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return { who: note.name, when, text: note.text };
}

/**
 * A mission's phase, as its heading says it (docs/SPEC.md, Flight Director). One the user paused
 * says so while it would otherwise be planning or working (#510).
 */
export function missionPhaseText(
  m: Pick<MissionInfo, 'phase' | 'base' | 'started'> & Partial<Pick<MissionInfo, 'pausedAt'>>,
): string {
  const running = m.phase !== 'landed' && m.phase !== 'stopped' && m.phase !== 'abandoned';
  if (m.pausedAt !== undefined && running) return 'Paused by you';
  switch (m.phase) {
    case 'planning':
      return 'The Director is planning';
    case 'approval':
      return 'A plan is ready for you';
    case 'working':
      return m.started.length ? 'The crew is working' : 'Starting the crew';
    case 'integrating':
      return 'The Director is merging and testing';
    case 'landed':
      return `Landed on ${m.base}`;
    case 'stopped':
      return 'Stopped before landing';
    case 'abandoned':
      return 'Abandoned';
  }
}

/** A mission that is over: landed, or given up. Its group collapses by itself. */
export const missionOver = (m: Pick<MissionInfo, 'phase'>): boolean =>
  m.phase === 'landed' || m.phase === 'abandoned';

/**
 * Whether a mission's group shows only its heading: what the user last chose for it, or, with no
 * choice, collapsed once it is over.
 */
export function missionCollapsed(
  saved: Readonly<Record<string, boolean>> | undefined,
  mission: Pick<MissionInfo, 'id' | 'phase'>,
): boolean {
  return saved?.[mission.id] ?? missionOver(mission);
}

/**
 * The remembered collapsed states after the user toggles `mission`. Only a choice that differs
 * from what the mission would do by itself is kept, so a mission left open still collapses when it
 * lands. Missions the daemon no longer has are dropped (`known` is every mission's id, or null
 * while the daemon has not sent them yet), and the oldest choices past the cap.
 */
export function toggleMissionCollapsed(
  saved: Readonly<Record<string, boolean>> | undefined,
  mission: Pick<MissionInfo, 'id' | 'phase'>,
  known: readonly string[] | null,
): Record<string, boolean> {
  const next = !missionCollapsed(saved, mission);
  const kept = Object.entries(saved ?? {}).filter(
    ([id]) => id !== mission.id && (known === null || known.includes(id)),
  );
  if (next !== missionOver(mission)) kept.push([mission.id, next]);
  return Object.fromEntries(kept.slice(-MAX_MISSIONS_COLLAPSED));
}

/**
 * A collapsed mission's one line, beside its name: its phase, and how many of its flights need
 * you (null when none do).
 */
export function collapsedMissionLine(
  mission: Pick<MissionInfo, 'phase' | 'base' | 'started'>,
  members: readonly FlightInfo[],
): { phase: string; needsYou: number; needs: string | null } {
  const needsYou = members.filter((f) => !f.exit && f.status === 'needs-you').length;
  return {
    phase: missionPhaseText(mission),
    needsYou,
    needs: needsYou === 0 ? null : needsYou === 1 ? '1 needs you' : `${needsYou} need you`,
  };
}

/**
 * The accessible name of a mission's heading in the flight list (#205): the mission, its phase,
 * how many of its flights need you, how many it has, and whether its group is open.
 */
export function missionRowName(
  mission: Pick<MissionInfo, 'name' | 'phase' | 'base' | 'started'>,
  members: readonly FlightInfo[],
  collapsed: boolean,
): string {
  const line = collapsedMissionLine(mission, members);
  return [
    `Mission ${mission.name}`,
    line.phase,
    line.needs,
    `${members.length} flight${members.length === 1 ? '' : 's'}`,
    collapsed ? 'collapsed' : 'expanded',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The flights **Close mission** removes from the list: those of the mission that have exited. */
export function missionFlightsToClose(
  missionId: string,
  flights: readonly FlightInfo[],
): FlightInfo[] {
  return flights.filter((f) => f.constellation?.id === missionId && f.exit !== null);
}

/** One crew member in the mission view: the plan's member, its flight if started, and its state. */
export interface CrewRow {
  name: string;
  task: string;
  owns: string[];
  flight: FlightInfo | null;
  /**
   * In words: not started, closed (it started, and its flight has left the flight list), setting
   * up (in a turn, with no file edited and no commit seen yet), or the flight's status.
   */
  state: string;
}

/** What "setting up" means, for the tooltip on a crew member's state. */
export const SETTING_UP_TITLE =
  'In a turn, with no file edited yet. A fresh worktree has nothing installed, so the first minutes are often an install.';

/** The mission view's crew: every plan member, with the newest flight started for it. */
export function crewRows(mission: MissionInfo, flights: readonly FlightInfo[]): CrewRow[] {
  return (mission.plan?.members ?? []).map((m) => {
    const ids = mission.started
      .filter((s) => sameMemberName(s.name, m.name))
      .map((s) => s.flightId);
    const flight = [...flights].reverse().find((f) => ids.includes(f.id)) ?? null;
    const state = !flight
      ? // A member that started and has no flight left was closed: it did start.
        ids.length > 0
        ? 'closed'
        : 'not started'
      : flight.exit
        ? flight.stopped
          ? 'stopped'
          : 'ended'
        : flight.status === 'needs-you'
          ? 'needs you'
          : settingUp(flight)
            ? 'setting up'
            : flight.status;
    return {
      name: m.name,
      task: m.task,
      owns: mission.owners.filter((o) => sameMemberName(o.member, m.name)).map((o) => o.path),
      flight,
      state,
    };
  });
}

/**
 * A mission's log as just read from the daemon, with the lines that arrived live while it was
 * being read and are not in it yet.
 */
export function mergeLog(
  read: readonly MissionLogEntry[],
  live: readonly MissionLogEntry[] = [],
): MissionLogEntry[] {
  const key = (e: MissionLogEntry) => `${e.at}|${e.kind}|${e.member ?? ''}|${e.text}`;
  const have = new Set(read.map(key));
  const last = read.at(-1)?.at ?? 0;
  return [...read, ...live.filter((e) => e.at >= last && !have.has(key(e)))];
}

/**
 * How many lines of a mission's log the board keeps. The daemon reads back at most this many (its
 * MAX_LOG_READ), so a log followed live for a long mission holds no more than one read fresh.
 */
export const MISSION_LOG_KEEP = 2000;

/** A mission's log with a line that just arrived, dropping the oldest lines past `keep`. */
export function appendLog(
  log: readonly MissionLogEntry[],
  entry: MissionLogEntry,
  keep = MISSION_LOG_KEEP,
): MissionLogEntry[] {
  return [...log, entry].slice(-keep);
}

/** What each kind of mission log line is called in the mission view. */
export function logLabel(kind: MissionLogEntry['kind']): string {
  return {
    mission: 'Mission',
    plan: 'Plan',
    member: 'Crew',
    ownership: 'Files',
    refused: 'Refused',
    permission: 'Permission',
    git: 'Branch',
    director: 'Director',
    landing: 'Landing',
  }[kind];
}

type LogKind = MissionLogEntry['kind'];

/** The kinds of line in a log, in the order they first appear, each with how many it has. */
export function logKinds(log: readonly MissionLogEntry[]): { kind: LogKind; count: number }[] {
  const counts = new Map<LogKind, number>();
  for (const e of log) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

/**
 * A log's lines of one kind (all of them with no kind), newest first. Each keeps its place in
 * the whole log, which is a stable key since a log only grows at its end.
 */
export function filterLog(
  log: readonly MissionLogEntry[],
  kind: LogKind | null,
): { entry: MissionLogEntry; index: number }[] {
  return log
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => kind === null || entry.kind === kind)
    .reverse();
}

/** Whether a mission still has a flight in the flight list (its group is how it is reached). */
export const missionOnBoard = (missionId: string, flights: readonly FlightInfo[]): boolean =>
  flights.some((f) => f.constellation?.id === missionId);

/** When a past mission ended, as far as the board knows: when it landed, else when it started. */
export const missionWhen = (m: Pick<MissionInfo, 'landedAt' | 'createdAt'>): number =>
  m.landedAt ?? m.createdAt;

/**
 * The missions Mission history lists (docs/SPEC.md, Flight Director, step 5), newest first:
 * every mission that is over (landed or abandoned), and every one with no flight left in the
 * flight list, which nothing else on the board leads to.
 */
export function pastMissions(
  missions: readonly MissionInfo[],
  flights: readonly FlightInfo[],
): MissionInfo[] {
  return missions
    .filter((m) => missionOver(m) || !missionOnBoard(m.id, flights))
    .sort((a, b) => missionWhen(b) - missionWhen(a));
}
