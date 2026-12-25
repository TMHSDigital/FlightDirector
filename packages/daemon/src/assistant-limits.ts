// What the Assistant may do by itself in Limited (docs/SPEC.md, Assistant): decided here from the
// request and the user's settings alone, never from anything the Assistant says. A request past a
// limit is not refused: it is put to the user as an "Assistant asks" card (assistant-asks.ts).
// Pure, so each limit has a test that fails if it is removed.
import path from 'node:path';
import { type FlightInfo, type FlightStatus, type PERMISSION_MODES, takesPrompt } from '@fd/shared';
import { cleanPrompt } from './flights.js';
import { isInside, samePath } from './path-list.js';

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** The permission modes from the one that asks most to the one that asks least. */
export const MODE_RANK: Record<PermissionMode, number> = {
  plan: 0,
  manual: 1,
  acceptEdits: 2,
  auto: 3,
};

/**
 * Whether the Assistant needs the user for a permission mode. Leaving it unset is always fine
 * (the user's own default applies), and so is plan, which changes nothing. Any other mode is fine
 * only when the user's default for that kind of start (missions have one in Settings; flights
 * have none) is at least as loose.
 */
export function modeNeedsUser(
  mode: PermissionMode | undefined,
  userDefault: PermissionMode | undefined,
): boolean {
  if (mode === undefined || mode === 'plan') return false;
  return userDefault === undefined || MODE_RANK[mode] > MODE_RANK[userDefault];
}

/** A path cut in the middle to fit a card, keeping its start (the drive or share) and its end. */
export function shortPath(p: string, max = 80): string {
  if (p.length <= max) return p;
  const head = Math.ceil((max - 3) / 2);
  return `${p.slice(0, head)}...${p.slice(p.length - (max - 3 - head))}`;
}

/** A path without the `\\?\` or `\\.\` prefix Windows also takes, which names the same folder. */
export function plainPath(p: string): string {
  return p.replace(/^[\\/]{2}[?.][\\/](?:UNC[\\/])?/i, (prefix) =>
    /UNC/i.test(prefix) ? '\\\\' : '',
  );
}

/**
 * Why a folder needs the user, or null: a whole drive (`C:\`), a whole share (`\\host\share`),
 * the filesystem root, an administrative share (`\\host\C$`), or the user's home folder or a
 * folder that holds it (`C:\Users`). A flight there could reach everything the user has. Folders
 * inside the home folder are where repos live, and are fine.
 *
 * Both paths should be real paths (short names, links, and junctions resolved): the caller
 * resolves them, since that reads the disk and this stays pure.
 */
export function riskyFolder(folder: string, home: string, appData?: string): string | null {
  const shown = shortPath(folder);
  const plain = plainPath(folder.trim());
  // A bare drive letter means that drive's current folder to Windows; here it means the drive.
  if (/^[A-Za-z]:$/.test(plain)) return `${shown} is a whole drive`;
  const resolved = path.resolve(plain);
  if (samePath(resolved, path.parse(resolved).root)) return `${shown} is a whole drive`;
  if (/^[\\/]{2}[^\\/]+[\\/][^\\/]*\$(?:[\\/]|$)/.test(resolved)) {
    return `${shown} is on an administrative share, which reaches a whole drive`;
  }
  const realHome = path.resolve(plainPath(home));
  if (samePath(resolved, realHome)) return `${shown} is your home folder`;
  if (isInside(realHome, resolved)) return `${shown} holds your home folder`;
  if (appData && reachesAppData(folder, appData)) {
    return `${shown} reaches FlightDirector's own data folder`;
  }
  return null;
}

/**
 * Whether a folder is in FlightDirector's own data folder or holds it. Its settings are the
 * Assistant's limits, so a flight that can write there could lift them: a start there asks the
 * user in Full too. Both paths should be real paths, as for riskyFolder.
 */
export function reachesAppData(folder: string, appData: string): boolean {
  const resolved = path.resolve(plainPath(folder.trim()));
  const data = path.resolve(plainPath(appData));
  return isInside(resolved, data) || isInside(data, resolved);
}

/**
 * The hands-off folder (#538) that `folder` is, or is inside, or null. The user keeps every flight
 * there to themselves: the Assistant reads them and acts on none.
 */
export function handsOffFolder(
  folder: string,
  handsOff: readonly string[] | undefined,
): string | null {
  if (!handsOff?.length) return null;
  const resolved = path.resolve(plainPath(folder.trim()));
  return handsOff.find((root) => isInside(resolved, path.resolve(plainPath(root)))) ?? null;
}

/** How many flights may be running before another start by the Assistant asks the user. */
export const MAX_UNASKED_FLIGHTS = 12;

/**
 * How much the Assistant may do in one turn before the next acting call asks the user, in Limited
 * and in Full (#539): acting calls, and flights those calls name. A turn the repeat started gets
 * less. Allowed once, the rest of that turn goes on unasked.
 */
export const TURN_LIMITS = {
  user: { calls: 20, flights: 30 },
  repeat: { calls: 5, flights: 10 },
} as const;

/** The act tools that only read, ask, or record, and so never count toward a turn's limit. */
export const UNCOUNTED_ACTS: ReadonlySet<string> = new Set([
  'list_previous',
  'search_output',
  'mission_log',
  'clone_status',
  'window_look',
  'ask_user',
  'set_followup',
  'waiting_questions',
]);

/**
 * The flights an act call names: its `flight` (or a previous flight's `id`), and each entry of its
 * `flights` list (ids, or a launch's rows).
 */
export function flightsNamed(args: Record<string, unknown>): number {
  const one = typeof args.flight === 'string' || typeof args.id === 'string' ? 1 : 0;
  const list = Array.isArray(args.flights) ? args.flights.length : 0;
  return one + list;
}

/** Why a flight the Assistant wants to start needs the user; empty when it is within its limits. */
export function launchNeedsUser(
  row: {
    folder: string;
    mode?: PermissionMode | undefined;
    addDirs?: readonly string[] | undefined;
    chrome?: boolean | undefined;
  },
  home: string,
  appData?: string,
): string[] {
  const reasons: string[] = [];
  if (modeNeedsUser(row.mode, undefined)) {
    reasons.push(
      `the permission mode ${row.mode} lets it do more without asking than your own default`,
    );
  }
  if (row.chrome) {
    reasons.push('Claude in Chrome lets it use your own Chrome, with your sign-ins');
  }
  for (const folder of [row.folder, ...(row.addDirs ?? [])]) {
    const risky = riskyFolder(folder, home, appData);
    if (risky) reasons.push(risky);
  }
  return reasons;
}

/** The same for a mission: its mode against the user's mission default, and its repo. */
export function missionNeedsUser(
  req: { repo: string; mode?: PermissionMode | undefined },
  userDefault: PermissionMode | undefined,
  home: string,
  appData?: string,
): string[] {
  const reasons: string[] = [];
  if (modeNeedsUser(req.mode, userDefault)) {
    reasons.push(
      `the permission mode ${req.mode} lets the crew do more without asking than your mission default`,
    );
  }
  const risky = riskyFolder(req.repo, home, appData);
  if (risky) reasons.push(risky);
  return reasons;
}

/**
 * Why the Assistant may not type this text into a flight in that status, or null. Only a flight
 * waiting for its next prompt takes one: in a flight that needs you, the text could answer a
 * permission prompt or a question. And never text Claude Code would not read as a prompt: `/`
 * starts a command (`/permissions` changes the flight's own limits), `!` runs a shell command,
 * and `#` writes to its memory. Nor into a flight stopped at the usage limit until it resets
 * (#531): the prompt would fail at once, and one waiting on its continue goes on by itself.
 */
export function promptRefusal(
  text: string,
  status: FlightStatus,
  exited: boolean,
  wait: Pick<FlightInfo, 'continueAt' | 'limit' | 'background' | 'local'> = {},
  now = Date.now(),
): string | null {
  if (exited) return 'that flight has ended';
  // Its status says needs-you or working, but no card or turn is behind it (#682).
  if (wait.local === 'menu') {
    return 'a menu is open in its terminal, where a prompt could choose an option; only the user answers it, in its tile';
  }
  if (wait.local === 'command') {
    return 'a slash command still runs in its terminal; a prompt can be typed once it is done';
  }
  if (!takesPrompt({ status, background: wait.background })) {
    return status === 'needs-you'
      ? 'that flight is waiting on the user (a permission or a question), and only they answer it'
      : status === 'background'
        ? 'that flight has background work other than a shell (a subagent, for example) still running; a prompt can be typed once it is done'
        : `that flight is ${status}; a prompt can be typed once it waits for its next prompt`;
  }
  if (wait.continueAt !== undefined) {
    return `that flight stopped at the usage limit and continues by itself at ${new Date(wait.continueAt).toISOString()}, when the limit resets`;
  }
  const resetAt = wait.limit?.resetAt;
  if (resetAt !== undefined && resetAt > now) {
    return `that flight stopped at the usage limit, which resets at ${new Date(resetAt).toISOString()}; a prompt before then fails at once`;
  }
  return commandRefusal(text);
}

/** Why text Claude Code would not read as a prompt is never typed, whenever it would be. */
export function commandRefusal(text: string): string | null {
  const first = commandStart(text);
  return first
    ? `a prompt may not start with ${first}: Claude Code would read it as a command, not as a prompt`
    : null;
}

/**
 * The character that would make Claude Code read this text as something other than a prompt, or
 * null: `/` (a command), `!` (a shell command), `#` (a memory note). Looked for in the text as it
 * will be typed (control characters are dropped on the way), past any space, including the ones
 * that do not show.
 */
export function commandStart(text: string): '/' | '!' | '#' | null {
  const first = cleanPrompt(text).replace(
    /^[\s\u0085\u180e\u200b-\u200f\u2028-\u202f\u2060-\u2064\ufeff]+/,
    '',
  )[0];
  return first === '/' || first === '!' || first === '#' ? first : null;
}
