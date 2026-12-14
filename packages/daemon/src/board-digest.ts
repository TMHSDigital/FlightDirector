// board_digest (docs/SPEC.md, Assistant, #541): one compact read of what needs deciding, for a
// check on a large board. Built from the same journal digest as changes_since, so its groups
// cannot disagree with it, and from the flight list for what is not news (counts only).
import path from 'node:path';
import type { FlightInfo, FlightStatus, MissionInfo } from '@fd/shared';
import { handsOffFolder } from './assistant-limits.js';
import type { ChangeDigest } from './changes.js';

/** The most flights one group of a digest lists; more says how many it left out. */
export const DIGEST_GROUP_MAX = 20;
/** The most of a flight's last message a digest holds. */
const MAX_LINE = 160;

export interface DigestFlight {
  id: string;
  name: string;
  repo: string;
  issue?: number;
  /** The start of its last message, or what went wrong. */
  line?: string;
  /** When it continues by itself after the usage limit. */
  continuesAt?: string;
}

export interface BoardDigest {
  cursor: number;
  truncated: boolean;
  /** Each flight once, in the first group it fits, by what would come next. */
  next: {
    failed: DigestFlight[];
    usageLimit: DigestFlight[];
    finishedIssue: DigestFlight[];
    finished: DigestFlight[];
    idle: DigestFlight[];
    exited: DigestFlight[];
  };
  /** What waits on the user: they answer it, the Assistant only points to it. */
  waitsOnYou: {
    flights: string[];
    flightCards: number;
    missions: { id: string; name: string; cards: number }[];
    asks: number;
  };
  /** Missions whose phase changed, with how much of their crew finished, needs the user, or failed. */
  missions: {
    id: string;
    name: string;
    from: string | null;
    to: string;
    crew?: Record<string, number>;
  }[];
  /** Everything else running, by status, and the flights the user keeps hands off. */
  counts: Partial<Record<FlightStatus | 'handsOff', number>>;
  more: Record<string, number>;
}

const clip = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE - 3)}...` : one;
};

/** The digest for `digest` (what changes_since would answer for the same cursor) and the board now. */
export function boardDigest(
  digest: ChangeDigest,
  flights: readonly FlightInfo[],
  missions: readonly MissionInfo[],
  waiting: { flightCards: number; asks: number },
  handsOffFolders: readonly string[],
): BoardDigest {
  const handsOff = (f: FlightInfo) =>
    f.handsOff === true ||
    handsOffFolder(f.worktree?.repo ?? f.cwd, handsOffFolders) !== null ||
    handsOffFolder(f.cwd, handsOffFolders) !== null;
  const all = new Map(flights.map((f) => [f.id, f]));
  const listed = new Set<string>();
  const more: Record<string, number> = { ...digest.more };
  const entry = (f: FlightInfo): DigestFlight => {
    const line = f.turnError ?? f.summary;
    return {
      id: f.id,
      name: f.name ?? f.worktree?.branch ?? path.basename(f.cwd),
      repo: path.basename(f.worktree?.repo ?? f.cwd),
      ...(f.issue ? { issue: f.issue } : {}),
      ...(line ? { line: clip(line) } : {}),
      ...(f.continueAt !== undefined ? { continuesAt: new Date(f.continueAt).toISOString() } : {}),
    };
  };
  /** The flights of `ids` not listed yet and not hands off, capped, each then listed. */
  const group = (
    name: string,
    ids: Iterable<string>,
    keep: (f: FlightInfo) => boolean = () => true,
  ) => {
    const out: DigestFlight[] = [];
    let left = 0;
    for (const id of ids) {
      const f = all.get(id);
      if (!f || listed.has(id) || handsOff(f) || !keep(f)) continue;
      listed.add(id);
      if (out.length < DIGEST_GROUP_MAX) out.push(entry(f));
      else left++;
    }
    if (left > 0) more[name] = (more[name] ?? 0) + left;
    return out;
  };
  const needsYou = new Set(digest.needsYou);
  for (const f of flights) if (!f.exit && f.status === 'needs-you') needsYou.add(f.id);
  const waitsFlights = [...needsYou].filter((id) => {
    const f = all.get(id);
    return f !== undefined && !f.exit && f.status === 'needs-you' && !handsOff(f);
  });
  for (const id of waitsFlights) listed.add(id);
  const running = flights.filter((f) => !f.exit);
  const next = {
    failed: group('failed', digest.failed),
    usageLimit: group(
      'usageLimit',
      running.filter((f) => f.status === 'paused' || f.limit !== undefined).map((f) => f.id),
    ),
    finishedIssue: group('finishedIssue', digest.finished, (f) => f.issue !== undefined),
    finished: group('finished', digest.finished),
    idle: group('idle', digest.idle),
    exited: group('exited', digest.exited),
  };
  const counts: BoardDigest['counts'] = {};
  for (const f of running) {
    if (listed.has(f.id)) continue;
    const key = handsOff(f) ? 'handsOff' : f.status;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return {
    cursor: digest.cursor,
    truncated: digest.truncated,
    next,
    waitsOnYou: {
      flights: waitsFlights,
      flightCards: waiting.flightCards,
      missions: missions
        .filter((m) => m.permissions.length > 0)
        .map((m) => ({ id: m.id, name: m.name, cards: m.permissions.length })),
      asks: waiting.asks,
    },
    missions: digest.missions.map(({ crew, ...m }) =>
      crew
        ? {
            ...m,
            crew: Object.fromEntries(
              Object.entries(crew).map(([list, ids]) => [list, ids?.length ?? 0]),
            ),
          }
        : m,
    ),
    counts,
    more,
  };
}
