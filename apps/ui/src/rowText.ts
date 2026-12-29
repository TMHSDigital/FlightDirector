// What a flight's row in the flight list says (docs/SPEC.md, Layouts), kept pure so it can be
// tested.
import { asksInBackground, type FlightInfo } from '@fd/shared';
import { flightLabel } from './layout';
import { STATUS_LABEL } from './StatusDot';
import { shownStatus } from './shownStatus';
import { elapsed, shortElapsed, stepTime } from './time';

/** The most of a notice or a last message a row carries; the row cuts it to its width. */
const DETAIL_MAX = 140;

/**
 * A row's status and how long the flight has been in it: "working 4m", "needs you 12m",
 * "stopped 2h", "error 5m (code 1)".
 */
export function rowStatus(
  flight: Pick<
    FlightInfo,
    'status' | 'statusSince' | 'exit' | 'stopped' | 'signIn' | 'waking' | 'turnError'
  >,
  now: number,
): string {
  const time = shortElapsed(now - flight.statusSince);
  // The sign-in flight has no hooks, so it is never more than started: say what it is doing.
  if (!flight.exit && flight.signIn) return `signing in ${time}`;
  if (!flight.exit && flight.waking && flight.status === 'asleep') return 'waking up';
  if (!flight.exit) return `${STATUS_LABEL[shownStatus(flight)]} ${time}`;
  if (flight.stopped) return `stopped ${time}`;
  return `${STATUS_LABEL[flight.status]} ${time} (code ${flight.exit.exitCode})`;
}

/**
 * What the Assistant is doing now, and how long that step has taken ("Reading api", "8 s", #693);
 * null while it does not work, or before its first hook says so.
 */
export function workStep(
  flight: Pick<FlightInfo, 'status' | 'exit' | 'work'>,
  now: number,
): { doing: string; time: string | null } | null {
  const { doing, since } = flight.work ?? {};
  if (flight.exit || flight.status !== 'working' || !doing) return null;
  return { doing, time: since === undefined ? null : stepTime(now - since) };
}

/** The same on one line: "Reading api, 8 s". */
export function workLine(flight: Parameters<typeof workStep>[0], now: number): string | null {
  const step = workStep(flight, now);
  return step && (step.time ? `${step.doing}, ${step.time}` : step.doing);
}

/**
 * What a row says after its status, on one line: for a flight that needs you, the start of what
 * it is asking; for a finished one, why its turn ended early (an API error, #300; for the
 * Assistant also a stop, #693), or else the start of Claude's last message. Null otherwise.
 */
export function rowDetail(
  flight: Pick<
    FlightInfo,
    'status' | 'exit' | 'notice' | 'summary' | 'turnError' | 'background' | 'work'
  >,
): string | null {
  if (flight.exit) return null;
  const text =
    flight.status === 'needs-you'
      ? flight.notice
      : ['done', 'idle', 'paused', 'asleep'].includes(flight.status)
        ? (flight.turnError ?? flight.work?.note ?? flight.summary)
        : flight.status === 'background'
          ? backgroundText(flight.background ?? [])
          : flight.status === 'scheduled'
            ? `Starts again by itself${flight.summary ? `: ${flight.summary}` : ''}`
            : null;
  const line = text?.replace(/\s+/g, ' ').trim().slice(0, DETAIL_MAX);
  return line ? line : null;
}

/**
 * What still runs for a background flight (#544): each subagent by what it was asked, then the
 * shells by count, as "Sleep 20 and reply, 1 shell".
 */
export function backgroundText(tasks: NonNullable<FlightInfo['background']>): string | null {
  const named = tasks.filter((t) => t.type !== 'shell' && t.description).map((t) => t.description);
  const unnamed = tasks.filter((t) => t.type !== 'shell' && !t.description).length;
  const shells = tasks.filter((t) => t.type === 'shell').length;
  const parts = [
    ...named,
    ...(unnamed ? [`${unnamed} ${unnamed === 1 ? 'subagent' : 'subagents'}`] : []),
    ...(shells ? [`${shells} ${shells === 1 ? 'shell' : 'shells'}`] : []),
  ];
  return parts.length ? parts.join(', ') : null;
}

/** Where a flight is on screen. */
export type Placement = 'shown' | 'tab' | 'hidden' | 'popped';

/**
 * A row's accessible name (#205), so a screen reader hears the flight and its status at once:
 * its name, its status and the time in it, what it asks or last said, its notes (hooks missing,
 * shared files, merged), its worktree's branch, and where it is.
 */
export function rowName(
  flight: Pick<
    FlightInfo,
    | 'name'
    | 'cwd'
    | 'role'
    | 'status'
    | 'statusSince'
    | 'exit'
    | 'stopped'
    | 'muted'
    | 'notice'
    | 'summary'
    | 'worktree'
    | 'asked'
    | 'waking'
    | 'turnError'
  >,
  at: { now: number; placement: Placement; notes?: readonly string[] },
): string {
  const time = elapsed(at.now - flight.statusSince);
  const status = !flight.exit
    ? flight.waking && flight.status === 'asleep'
      ? 'waking up'
      : STATUS_LABEL[shownStatus(flight)]
    : flight.stopped
      ? 'stopped'
      : `${STATUS_LABEL[flight.status]} (code ${flight.exit.exitCode})`;
  return [
    flightLabel(flight),
    flight.role === 'director' ? 'Director' : null,
    `${status} for ${time}`,
    flight.muted && !flight.exit ? 'muted' : null,
    rowDetail(flight),
    asksInBackground(flight) ? 'asked you something' : null,
    ...(at.notes ?? []),
    flight.worktree ? `branch ${flight.worktree.branch}` : null,
    PLACEMENT_TEXT[at.placement].label,
  ]
    .filter(Boolean)
    .join(', ');
}

/** A placement in a word or two (for screen readers) and as its icon's tooltip. */
export const PLACEMENT_TEXT: Record<Placement, { label: string; title: string }> = {
  shown: { label: 'shown', title: 'Shown in a tile' },
  tab: { label: 'in a tab', title: 'In a tile, behind another tab. Click the row to show it.' },
  hidden: {
    label: 'hidden',
    title: 'In no tile. Click the row to show it, or drag it to a tile.',
  },
  popped: { label: 'popped out', title: 'In its own window' },
};
