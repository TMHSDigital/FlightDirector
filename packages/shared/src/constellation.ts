// Constellation overlaps (docs/SPEC.md, Constellation, step 2): two members of one constellation
// that edited the same repo-relative file. Pure, so the daemon and the UI agree.
import { MAX_TOUCHED } from './protocol.js';
import { trimChars } from './trim.js';

/**
 * A name as one branch-safe path component, or `fallback` when nothing is left. Never ending in
 * ".lock", which git refuses in a branch name ("notes.lock" gives notes-lock). A name with letters
 * or digits outside ASCII (Cyrillic, CJK, an accent) loses them here, so a short hash of the whole
 * name is added, and two such names never share a branch (#578): "修复测试" is group-fd8f2fe8.
 */
export function branchSlug(written: string, fallback: string): string {
  const name = written.normalize('NFC');
  const slug = trimChars(
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/\.{2,}/g, '.'),
    '-.',
  ).replace(/\.lock$/, '-lock');
  const beyondAscii = [...name].filter((c) => (c.codePointAt(0) ?? 0) > 0x7f).join('');
  if (!/[\p{L}\p{N}]/u.test(beyondAscii)) return slug || fallback;
  return `${slug || fallback}-${nameHash(name.trim())}`;
}

/** FNV-1a over the name's UTF-16 units: 8 hex digits, the same in the daemon and the page. */
function nameHash(name: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * A constellation member's default branch: constellation/<constellation>/<member>. A member
 * named "landing" gets landing-member, so it never takes the landing branch's name.
 */
export function memberBranch(constellation: string, member: string): string {
  const slug = branchSlug(member, 'member');
  return `constellation/${branchSlug(constellation, 'group')}/${slug === 'landing' ? 'landing-member' : slug}`;
}

/**
 * A list of repo paths cut to what the protocol carries (MAX_TOUCHED paths of at most 1024
 * characters), so one huge conflict cannot make a whole message fail validation.
 */
export function capFiles(files: readonly string[]): string[] {
  return files.slice(0, MAX_TOUCHED).map((f) => f.slice(0, 1024));
}

/**
 * Where a constellation's finished members are merged (step 5): its own branch beside the
 * members', never the base itself, so no checkout of the base is ever touched.
 */
export function landingBranch(constellation: string): string {
  return `constellation/${branchSlug(constellation, 'group')}/landing`;
}

/** What tells whether a member has got to its work yet: a flight, or the part of one that matters. */
interface SetUpSigns {
  exit: unknown;
  status: string;
  touched?: readonly string[] | undefined;
  merged?: boolean | undefined;
  conflicts?: readonly unknown[] | undefined;
}

/**
 * A mission member that is running a turn and has shown no work of its own yet: no file edited
 * through the edit tools, and no commit anyone knows of. A fresh worktree has nothing installed, so
 * a member's first minutes are often an install, and quiet. This is a label for the mission view
 * and the Director, never a status. `commits` is the branch's own commits where the caller has
 * counted them; the board alone only learns of a commit from a merge or a predicted conflict, so
 * there a member that commits without editing through the edit tools still reads as setting up.
 */
export function settingUp(flight: SetUpSigns, commits = 0): boolean {
  if (flight.exit || flight.status !== 'working') return false;
  return (
    commits === 0 &&
    !flight.merged &&
    (flight.touched?.length ?? 0) === 0 &&
    (flight.conflicts?.length ?? 0) === 0
  );
}

interface Member {
  id: string;
  /** The folder it started in, which its edits are relative to when it has no worktree. */
  cwd?: string | undefined;
  /** Its worktree, whose root its edits are relative to, and the repo the worktree is of. */
  worktree?: { path: string; repo?: string } | null | undefined;
  constellation?: { id: string } | undefined;
  /** A mission's Director edits every member's files while it merges, so it never overlaps. */
  role?: string | undefined;
  signIn?: boolean | undefined;
  touched?: readonly string[] | undefined;
}

/** A folder as compared: '/'-separated, no trailing separator, any case. */
const folderKey = (folder: string) =>
  folder
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();

/**
 * Which flights share files, by flight id: a mission's members with each other, and flights in no
 * mission with others in the same working tree (one folder, or one worktree), where they edit the
 * same copy of each file (#346). Worktree flights of one repo are compared too, and with a flight
 * started at that repo's root, since their files have the same paths and meet when the branches
 * merge (#440). Null for a flight that overlaps with nobody: a Director, the Assistant, the sign-in.
 */
function sharedTrees(flights: readonly Member[]): Map<string, string | null> {
  const repos = new Set(
    flights.flatMap((f) =>
      !f.constellation && !f.role && !f.signIn && f.worktree?.repo
        ? [folderKey(f.worktree.repo)]
        : [],
    ),
  );
  const out = new Map<string, string | null>();
  for (const f of flights) {
    let key: string | null = null;
    if (f.constellation) key = f.role === 'director' ? null : `mission:${f.constellation.id}`;
    else if (!f.role && !f.signIn) {
      if (f.worktree?.repo) key = `repo:${folderKey(f.worktree.repo)}`;
      else {
        const root = f.worktree?.path ?? f.cwd;
        if (root) {
          const k = folderKey(root);
          key = repos.has(k) ? `repo:${k}` : `tree:${k}`;
        }
      }
    }
    out.set(f.id, key);
  }
  return out;
}

/** One file a flight edited that another member of its constellation edited too. */
export interface Overlap {
  file: string;
  /** The ids of the other members that edited it. */
  with: string[];
}

/** A repo-relative path as compared: '/'-separated, any case (Windows paths ignore case). */
const fileKey = (file: string) => file.replace(/\\/g, '/').toLowerCase();

/**
 * Each flight's overlaps, by flight id, files in the order it edited them: with the other members
 * of its mission, or, for a flight in no mission, with the others in the same working tree or in
 * worktrees of the same repo (sharedTrees).
 * Flights with no overlap are left out.
 */
export function constellationOverlaps(flights: readonly Member[]): Map<string, Overlap[]> {
  // shared tree -> file key -> ids of the flights that edited it
  const editors = new Map<string, Map<string, string[]>>();
  const trees = sharedTrees(flights);
  for (const f of flights) {
    const c = trees.get(f.id);
    if (!c) continue;
    const files = editors.get(c) ?? new Map<string, string[]>();
    editors.set(c, files);
    for (const key of new Set((f.touched ?? []).map(fileKey))) {
      const ids = files.get(key);
      if (ids) ids.push(f.id);
      else files.set(key, [f.id]);
    }
  }
  const out = new Map<string, Overlap[]>();
  for (const f of flights) {
    const tree = trees.get(f.id);
    const files = tree && editors.get(tree);
    if (!files) continue;
    const seen = new Set<string>();
    const mine: Overlap[] = [];
    for (const file of f.touched ?? []) {
      const key = fileKey(file);
      if (seen.has(key)) continue;
      seen.add(key);
      const others = (files.get(key) ?? []).filter((id) => id !== f.id);
      if (others.length > 0) mine.push({ file, with: others });
    }
    if (mine.length > 0) out.set(f.id, mine);
  }
  return out;
}

/**
 * constellationOverlaps, worked out again only when a flight's edited files or its tree changed
 * (#421): every flight push gives a new list, though few change what they touched. Each caller
 * (a component) keeps its own.
 */
export function overlapsMemo(): (flights: readonly Member[]) => Map<string, Overlap[]> {
  let last: {
    keys: (string | null)[];
    touched: (readonly string[] | undefined)[];
    out: Map<string, Overlap[]>;
  } | null = null;
  const same = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
    a === b ||
    (a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => x === b[i]));
  return (flights) => {
    const trees = sharedTrees(flights);
    const keys = flights.flatMap((f) => [f.id, trees.get(f.id) ?? null]);
    const touched = flights.map((f) => f.touched);
    if (
      last &&
      last.keys.length === keys.length &&
      last.keys.every((k, i) => k === keys[i]) &&
      last.touched.every((t, i) => same(t, touched[i]))
    ) {
      return last.out;
    }
    const out = constellationOverlaps(flights);
    last = { keys, touched, out };
    return out;
  };
}
