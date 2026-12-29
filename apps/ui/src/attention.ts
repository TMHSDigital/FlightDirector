import {
  type AssistantAsk,
  type FlightId,
  type FlightInfo,
  type HoustonState,
  type MissionInfo,
  PERMISSION_HOLD_MS,
  type PermissionCard,
  type PlanUsage,
  pctText,
  REMIND_BEFORE_MS,
  SIGN_IN_UNKNOWN,
  type SignInState,
  signInLevel,
  timeLeft,
  USAGE_TOAST_PCT,
  USAGE_WINDOW_LABELS,
  usageWindows,
} from '@fd/shared';
import { isAssistant } from './assistant';
import { flightLabel } from './layout';
import { shownStatus } from './shownStatus';

/**
 * Whether the flight has news the user has not looked at: a finished run, or a crash. Focusing it
 * marks it seen. Idle flights have already been seen.
 */
export function unseen(flight: FlightInfo): boolean {
  return flight.status === 'done' || (flight.status === 'error' && !flight.crashSeen);
}

/**
 * What "next flight" visits, in the lists' order (fuzzy.ts): blocked, then crashed or stopped on
 * an error, then finished runs.
 */
const VISIT: readonly ((f: FlightInfo) => boolean)[] = [
  (f) => f.status === 'needs-you',
  (f) =>
    (f.status === 'error' && !f.crashSeen) ||
    (f.status === 'done' && shownStatus(f) === 'stopped' && !isAssistant(f)),
  // The Assistant is done after every reply: that is not news to go and look at.
  (f) => f.status === 'done' && !isAssistant(f),
];

/**
 * The flight the next-flight hotkey should jump to: blocked flights first, then crashes and runs
 * stopped on an error not yet seen, then finished runs not yet seen, oldest first within each,
 * never the focused flight. Null when nothing wants the user.
 */
export function nextFlight(
  flights: readonly FlightInfo[],
  focusedId: FlightId | null,
): FlightInfo | null {
  for (const wanted of VISIT) {
    const waiting = flights
      .filter((f) => wanted(f) && f.id !== focusedId)
      .sort((a, b) => a.statusSince - b.statusSince);
    if (waiting[0]) return waiting[0];
  }
  return null;
}

/** The Assistant, running, with a card waiting on the user (docs/SPEC.md, Assistant). */
const asking = (f: FlightInfo, asks: readonly AssistantAsk[]): boolean =>
  asks.length > 0 && isAssistant(f) && f.exit === null;

/**
 * What Houston tells Electron main: the flights that need the user, the crashes not yet seen, and
 * the finished runs, each without muted flights, plus how many flights are still running.
 */
/**
 * What the board's live region says when flights newly need the user (#441), from the same state
 * Houston's toasts come from, so a muted flight says nothing: "api needs you: Allow Bash?", or one
 * line for a burst ("3 flights need you: api, web, docs, and 1 more"). Flights that finished are
 * said too when the user asked for done toasts. Empty when nothing is new.
 */
export function announcement(
  before: { blocked: ReadonlySet<string>; done: ReadonlySet<string> },
  state: HoustonState,
): string {
  const names = (list: readonly { name: string }[]) =>
    list.length > 3
      ? `${list
          .slice(0, 3)
          .map((f) => f.name)
          .join(', ')}, and ${list.length - 3} more`
      : list.map((f) => f.name).join(', ');
  const blocked = state.blocked.filter((f) => !before.blocked.has(f.id));
  const done = state.toastDone ? state.done.filter((f) => !before.done.has(f.id)) : [];
  const parts: string[] = [];
  const one = blocked[0];
  if (blocked.length === 1 && one) {
    parts.push(`${one.name} needs you: ${one.notice ?? 'Claude is waiting for you.'}`);
  } else if (blocked.length > 1) {
    parts.push(`${blocked.length} flights need you: ${names(blocked)}.`);
  }
  if (done.length === 1 && done[0]) parts.push(`${done[0].name} finished.`);
  else if (done.length > 1) parts.push(`${done.length} flights finished: ${names(done)}.`);
  return parts.join(' ');
}

export function houstonState(
  flights: readonly FlightInfo[],
  toastDone = false,
  missions: readonly MissionInfo[] = [],
  now = Date.now(),
  signIn: SignInState = SIGN_IN_UNKNOWN,
  /** What the Assistant is asking the user to allow: while any waits, it needs you. */
  asks: readonly AssistantAsk[] = [],
  /** The permission cards waiting, so a flight whose card is about to close is reminded of. */
  cards: readonly PermissionCard[] = [],
  /** The plan's usage windows, as flights last reported them (#640). */
  usage: PlanUsage | null = null,
  /** Whether the user asked for a toast when a pull request's checks fail (#643). */
  toastPrFail = false,
): HoustonState {
  // A card closes PERMISSION_HOLD_MS after it was asked; in its last minutes, one reminder (#349).
  const closing = new Set(
    cards
      .filter((c) => now - c.askedAt >= PERMISSION_HOLD_MS - REMIND_BEFORE_MS)
      .map((c) => c.flightId),
  );
  // The sign-in flight is not one of the user's: its end is no news.
  const own = flights.filter((f) => !f.signIn);
  // Nor is the Assistant: it is not counted, and its finished reply raises nothing. When it
  // needs the user or crashes, it says so like any flight.
  // One asleep runs nothing, and Quit ends nothing of it.
  const active = own.filter(
    (f) => f.exit === null && f.status !== 'asleep' && !isAssistant(f),
  ).length;
  return {
    blocked: own
      .filter((f) => (f.status === 'needs-you' || asking(f, asks)) && !f.muted)
      .map((f) => ({
        id: f.id,
        name: flightLabel(f),
        notice: asking(f, asks) ? `The Assistant asks: ${asks[0]?.what ?? ''}` : f.notice,
        ...(closing.has(f.id) ? { remind: true as const } : {}),
      })),
    crashed: own
      .filter((f) => f.status === 'error' && !f.crashSeen && !f.muted)
      .map((f) => ({ id: f.id, name: flightLabel(f), exitCode: f.exit?.exitCode ?? 0 })),
    done: own
      .filter((f) => f.status === 'done' && !f.muted && !isAssistant(f))
      .map((f) => ({
        id: f.id,
        name: flightLabel(f),
        ...(f.summary ? { summary: f.summary } : {}),
        ...(f.turnError ? { turnError: f.turnError } : {}),
      })),
    ...(toastDone ? { toastDone } : {}),
    active,
    missions: missionNews(missions, now),
    signIn: signInNews(signIn, active, now),
    usage: usageNews(usage, now),
    prs: toastPrFail ? prNews(own, now) : [],
    lapsed: lapsedNews(own),
  };
}

/**
 * Houston's word on the sign-in (docs/SPEC.md, Signing in): once when it is about to end, and once
 * when it has ended (or was never there) while flights run. Null otherwise.
 */
export function signInNews(
  state: SignInState,
  active: number,
  now: number,
): HoustonState['signIn'] {
  const level = signInLevel(state, now);
  if (level === 'soon' && state.expiresAt !== null) {
    return {
      key: `soon:${state.expiresAt}`,
      title: "Claude Code's sign-in ends soon",
      body: `It ends in ${timeLeft(state.expiresAt - now)}. Sign in again from the foot of the flight list so flights keep working.`,
    };
  }
  if (level === 'now' && active > 0) {
    return {
      key: `now:${state.expiresAt ?? 'signed-out'}`,
      title: 'Claude Code needs you to sign in',
      body: 'Flights cannot start turns until you do. Click Sign in at the foot of the flight list.',
    };
  }
  return null;
}

/**
 * The plan's most used window, once past USAGE_TOAST_PCT (#640): one toast for each window until
 * it resets.
 */
export function usageNews(usage: PlanUsage | null, now: number): HoustonState['usage'] {
  const top = usageWindows(usage, now)[0];
  if (!top || top.window.usedPct < USAGE_TOAST_PCT) return null;
  const label = USAGE_WINDOW_LABELS[top.name];
  return {
    key: `${top.name}:${top.window.resetsAt}`,
    title: `${label} plan usage at ${pctText(top.window.usedPct)}`,
    body: `It resets in ${timeLeft(top.window.resetsAt - now)}. Flights stop when it runs out: hold new launches, or stop flights you can wait on.`,
  };
}

/** Calls that asked the user and were not run (#705), a toast each, except of a muted flight. */
export const lapsedNews = (flights: readonly FlightInfo[]): HoustonState['lapsed'] =>
  flights.flatMap((f) =>
    f.lapsed && !f.muted
      ? [
          {
            key: `lapsed:${f.id}:${f.lapsed.at}`,
            flightId: f.id,
            title: f.lapsed.allowed
              ? `${flightLabel(f)} did not run what you allowed`
              : `${flightLabel(f)} went on without your answer`,
            body: `Not run: ${f.lapsed.tool} ${f.lapsed.summary}`.slice(0, 1000),
          },
        ]
      : [],
  );

/** How long after its checks failed a pull request still gets its toast. */
const PR_NEWS_MS = 10 * 60_000;

/**
 * Pull requests whose checks went from pending to failing in the last minutes (#643), one for each
 * however many flights are on its branch.
 */
export function prNews(flights: readonly FlightInfo[], now: number): HoustonState['prs'] {
  const news = new Map<string, HoustonState['prs'][number]>();
  for (const f of flights) {
    if (f.muted || !f.pr || f.pr.failedAt === undefined || now - f.pr.failedAt >= PR_NEWS_MS)
      continue;
    const pull = `${f.worktree?.repo ?? f.cwd}\0${f.pr.number}`;
    if (news.has(pull)) continue;
    news.set(pull, {
      key: `${f.id}:${f.pr.number}:${f.pr.failedAt}`,
      flightId: f.id,
      title: `${flightLabel(f)}: checks failed on #${f.pr.number}`,
      body: 'Its Git view names the checks that fail.',
    });
  }
  return [...news.values()];
}

/** How long after landing a mission still gets its "landed" toast (so a restart does not repeat old ones). */
const LANDED_NEWS_MS = 10 * 60_000;

/** Missions with news for Houston: a plan waiting for approval, or a landing in the last minutes. */
export function missionNews(
  missions: readonly MissionInfo[],
  now: number,
): HoustonState['missions'] {
  return missions.flatMap((m) => {
    if (!m.directorId) return [];
    if (m.phase === 'approval') {
      return [
        {
          key: `${m.id}:plan:${shortHash(JSON.stringify(m.plan))}`,
          directorId: m.directorId,
          title: `${m.name}: a plan is ready`,
          body: 'The Flight Director proposed a crew. Approve it, or ask for changes, in the app.',
        },
      ];
    }
    if (m.phase === 'landed' && m.landedAt !== null && now - m.landedAt < LANDED_NEWS_MS) {
      return [
        {
          key: `${m.id}:landed`,
          directorId: m.directorId,
          title: `${m.name} landed`,
          body: `The crew's work is on ${m.base}.`,
        },
      ];
    }
    // Both need the user: nothing moves until they act.
    if (m.phase === 'stopped') {
      return [
        {
          key: `${m.id}:stopped`,
          directorId: m.directorId,
          title: `${m.name} stopped before landing`,
          body: 'Its Flight Director ended. Resume it, or abandon the mission, in the app.',
        },
      ];
    }
    if (m.landRefused && m.phase !== 'landed' && m.phase !== 'abandoned') {
      return [
        {
          key: `${m.id}:refused:${shortHash(m.landRefused)}`,
          directorId: m.directorId,
          title: `${m.name}: landing is waiting`,
          body: m.landRefused.length > 200 ? `${m.landRefused.slice(0, 200)}...` : m.landRefused,
        },
      ];
    }
    return [];
  });
}

/** A short, stable key for a text (not for security). */
function shortHash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
