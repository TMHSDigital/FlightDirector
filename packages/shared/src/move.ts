// Moving a flight's work to another computer (docs/SPEC.md, Moving to another computer; #687,
// #688): one zip that holds what git does not have on its server yet, made on the first PC and
// opened on the second. The manifest is read from a file that may come from anyone, so everything
// about it is checked here, by the same rules on both sides.
import { z } from 'zod';
import { RESERVED_DEVICE_NAME, validCloneUrl, validFolderName } from './clone.js';
import { ABSOLUTE_PATH } from './limits.js';

/** What the manifest says it is, and the one version this app writes and reads. */
export const MOVE_FORMAT = 'flightdirector-move';
export const MOVE_VERSION = 1;

/** The most one package holds, unpacked: under the 4 GB a plain zip can say. */
export const MAX_MOVE_BYTES = 4_000_000_000;
/** The most untracked and ignored files one package holds. */
export const MAX_MOVE_FILES = 20_000;
/** The most uncommitted files one package lists. */
export const MAX_MOVE_CHANGES = 20_000;
export const MAX_MOVE_BRANCHES = 500;
export const MAX_MOVE_STASHES = 100;
/** The handoff text becomes a first prompt, so it has a first prompt's limit. */
export const MAX_MOVE_HANDOFF = 20_000;
/** The manifest itself: the lists above at their longest are far below this. */
export const MAX_MOVE_MANIFEST = 32 * 1024 * 1024;

/** The fixed names inside the zip; every other entry is `files/<path in the repo>`. */
export const MOVE_PARTS = {
  manifest: 'manifest.json',
  handoff: 'HANDOFF.md',
  bundle: 'repo.bundle',
  staged: 'staged.patch',
  unstaged: 'unstaged.patch',
} as const;
export const MOVE_FILES = 'files/';

/** Where the bundle keeps what is not a branch: the stashes, and a detached HEAD. */
export const MOVE_STASH_REF = 'refs/moved/stash/';
export const MOVE_HEAD_REF = 'refs/moved/head';

/**
 * Why a path in a package may not be written, or null. Paths use `/`. Refused: one that leaves
 * the folder, one inside any `.git` (by any name Windows opens it by), and one Windows would write
 * somewhere else than it reads: a drive or stream (`:`), a device name, a trailing dot or space,
 * or `.git`'s short name. Another short name (`CLAUDE~1`) can be a real one, so the side that
 * writes looks whether the folder has it by that name.
 */
export function movePathProblem(p: string): string | null {
  if (p === '' || p.length > 1000) return 'is empty or too long';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
  if (/[\u0000-\u001f\u007f<>:"|?*\\]/.test(p)) return 'has a character Windows does not allow';
  if (p.startsWith('/')) return 'does not stay in the project folder';
  const parts = p.split('/');
  if (parts.length > 100) return 'has too many folders in it';
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return 'does not stay in the project folder';
    if (part.length > 255 || /[. ]$/.test(part)) return 'has a name Windows changes';
    if (RESERVED_DEVICE_NAME.test(part)) return 'has a name Windows keeps for a device';
    // Characters some file systems drop when they compare names: `.g<U+200C>it` is `.git` there.
    if (/^\.git$/i.test(part.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, ''))) {
      return 'is inside .git';
    }
    if (/^git~\d/i.test(part)) return 'is inside .git';
  }
  return null;
}

/** Paths as Windows tells them apart: not by case. */
export const movePathKey = (p: string): string => p.normalize('NFC').toLowerCase();

/**
 * Two paths that cannot both be files: the same name in another case, or one that is a folder of
 * the other. Null when every path has its own place.
 */
export function movePathClash(paths: readonly string[]): string | null {
  const files = new Set<string>();
  for (const p of paths) {
    const key = movePathKey(p);
    if (files.has(key)) return p;
    files.add(key);
  }
  // Each folder once, from the innermost: the ones above a folder already seen were seen with it.
  const folders = new Set<string>();
  for (const p of paths) {
    const key = movePathKey(p);
    for (let at = key.lastIndexOf('/'); at > 0; at = key.lastIndexOf('/', at - 1)) {
      const folder = key.slice(0, at);
      if (folders.has(folder)) break;
      if (files.has(folder)) return p;
      folders.add(folder);
    }
  }
  return null;
}

/** File names that usually hold a secret; examples and templates of them do not. */
export function looksSecret(p: string): boolean {
  const name = (p.split(/[\\/]/).at(-1) ?? '').toLowerCase();
  if (/\.(example|sample|template|dist)$/.test(name)) return false;
  const folders = p.toLowerCase().split(/[\\/]/).slice(0, -1);
  if (folders.some((f) => /^\.?(secrets?|credentials?|ssh|aws|gnupg|private[-_]?keys?)$/.test(f))) {
    return true;
  }
  return (
    name === '.envrc' ||
    /^\.env(\..+)?$/.test(name) ||
    /\.env$/.test(name) ||
    /\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk|asc|gpg)$/.test(name) ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) ||
    /^\.?(npmrc|netrc|pypirc|git-credentials|htpasswd|pgpass|dockercfg)$/.test(name) ||
    /^_netrc$/.test(name) ||
    /(credential|secret|password|passwd|service[-_]?account)/.test(name) ||
    /(^|[._-])(api[-_]?key|auth[-_]?token|access[-_]?token)s?([._-]|$)/.test(name) ||
    /^(auth|token|tokens)\.json$/.test(name) ||
    /\.tfstate(\..+)?$|\.tfvars$/.test(name)
  );
}

/** Folders that tools make again by themselves, by the last part of their path. */
const CACHE_FOLDERS = new Set(
  'node_modules bower_components dist build out target bin obj .next .nuxt .svelte-kit .turbo .parcel-cache .cache .venv venv env __pycache__ .pytest_cache .mypy_cache .ruff_cache .tox coverage .nyc_output .gradle .godot .import .vs .angular .terraform tmp temp logs'.split(
    ' ',
  ),
);
export function looksCached(p: string): boolean {
  const name = p.replace(/\/+$/, '').split('/').at(-1)?.toLowerCase() ?? '';
  return CACHE_FOLDERS.has(name) || /\.(log|tmp|pyc|tsbuildinfo)$/.test(name);
}

/**
 * A remote's address without a password or token in it. Only a plain `user@` of an ssh address
 * stays, since that is part of the address.
 */
export function withoutPassword(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)@(.*)$/i.exec(url);
  if (!m) return url;
  const [, scheme = '', user = '', rest = ''] = m;
  const plain = user.split(':')[0] ?? '';
  return scheme.toLowerCase() === 'ssh' && plain ? `ssh://${plain}@${rest}` : `${scheme}://${rest}`;
}

/**
 * Text from a package with the characters nobody sees written out (`[U+202E]`): ones that reorder
 * or hide what is around them. So what the user reads is all there is.
 */
export function showHidden(text: string): string {
  return text.replace(
    /[^\P{C}\n\t]|\u2028|\u2029|\u115f|\u1160|\u3164|\uffa0|\u034f|\u17b4|\u17b5|[\ufe00-\ufe0e]|[\u{e0100}-\u{e01ef}]/gu,
    (c) => `[U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`,
  );
}

/**
 * An origin a package may name: one the app clones, with no password, and plain ASCII, so it is
 * the address it looks like. A user name can never read as an option to ssh.
 */
export const validMoveOrigin = (url: string): boolean =>
  validCloneUrl(url) &&
  withoutPassword(url) === url &&
  /^[\x21-\x7e]+$/.test(url) &&
  !/^(?:ssh:\/\/)?-/i.test(url);

const Sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Size = z.number().int().min(0).max(MAX_MOVE_BYTES);
const Label = z.string().max(300);

/** A branch as a package may name it: git's rules, and nothing Windows cannot keep as a file. */
export const MoveBranchName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\p{L}\p{M}\p{N}._/#+@=,-]+$/u, 'not a branch name a package can hold')
  .refine(
    (b) =>
      !b.startsWith('-') &&
      b !== '@' &&
      showHidden(b) === b &&
      b.toUpperCase() !== 'HEAD' &&
      !b.startsWith('refs/') &&
      !b.includes('..') &&
      b
        .split('/')
        .every((p) => p !== '' && !/^\.|\.$|\.lock$/i.test(p) && !RESERVED_DEVICE_NAME.test(p)),
    'not a branch name a package can hold',
  );

export const MovePath = z
  .string()
  .max(1000)
  .refine((p) => movePathProblem(p) === null, 'not a path inside the project folder');

/** One uncommitted file: what the index and the folder hold, as git's own ids (null: not there). */
export const MoveChange = z.object({
  path: MovePath,
  staged: Sha.nullable(),
  current: Sha.nullable(),
});
export type MoveChange = z.infer<typeof MoveChange>;

export const MoveManifest = z
  .object({
    format: z.literal(MOVE_FORMAT),
    version: z.literal(MOVE_VERSION),
    /** When it was made, ms since epoch. */
    made: z.number().int(),
    /** The project folder's name, offered for the new one. */
    project: z.string().refine(validFolderName),
    /** The name of the flight it came from. */
    name: z.string().max(80),
    /** Where to clone it from, without any password, or null for the bundle alone. */
    origin: z.string().max(2000).refine(validMoveOrigin).nullable(),
    /** Whether git changed line endings there: only told to the user, never set. */
    autocrlf: z.enum(['true', 'false', 'input']),
    head: z.object({ branch: MoveBranchName.nullable(), sha: Sha }),
    branches: z.array(z.object({ name: MoveBranchName, sha: Sha })).max(MAX_MOVE_BRANCHES),
    stashes: z.array(z.object({ sha: Sha, message: Label })).max(MAX_MOVE_STASHES),
    /** Uncommitted changes to files git tracks, or null when they were left out or there are none. */
    changes: z
      .object({
        /** The ids git gives the whole index, and the whole of the tracked files as they are. */
        stagedTree: Sha,
        currentTree: Sha,
        files: z.array(MoveChange).min(1).max(MAX_MOVE_CHANGES),
      })
      .nullable(),
    /**
     * How much git writes when it checks this out: the user sees it, and more is refused, since a
     * few bytes of commits can hold any number of files.
     */
    checkout: z.object({
      files: z.number().int().min(0).max(2_000_000),
      bytes: z.number().int().min(0),
    }),
    /** Untracked and ignored files, by their path in the repo. */
    files: z
      .array(z.object({ path: MovePath, size: Size, sha256: Sha256, ignored: z.boolean() }))
      .max(MAX_MOVE_FILES),
    /** The other parts of the zip. */
    parts: z
      .array(
        z.object({
          name: z.enum([
            MOVE_PARTS.handoff,
            MOVE_PARTS.bundle,
            MOVE_PARTS.staged,
            MOVE_PARTS.unstaged,
          ]),
          size: Size,
          sha256: Sha256,
        }),
      )
      .max(4),
    /** What was left behind, in plain words, for the second PC's user. */
    leftOut: z.array(Label).max(200),
  })
  .superRefine((m, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
    const names = m.parts.map((p) => p.name);
    if (new Set(names).size !== names.length) bad('a part is listed twice');
    if (!names.includes(MOVE_PARTS.bundle)) bad('it has no commits');
    if (!names.includes(MOVE_PARTS.handoff)) bad('it has no handoff text');
    const patched = names.includes(MOVE_PARTS.staged) || names.includes(MOVE_PARTS.unstaged);
    if (patched !== (m.changes !== null)) bad('its uncommitted changes do not match its list');
    if (movePathClash(m.files.map((f) => f.path))) bad('two files have the same place');
    if (movePathClash(m.branches.map((b) => b.name))) bad('two branches have the same name');
    const head = m.branches.find((b) => b.name === m.head.branch);
    if (m.head.branch !== null && head?.sha !== m.head.sha) bad('its branch is not in it');
    const total = [...m.files, ...m.parts].reduce((n, f) => n + f.size, 0);
    if (total > MAX_MOVE_BYTES) bad('it holds more than a package can');
  });
export type MoveManifest = z.infer<typeof MoveManifest>;

/** One line of the untracked or ignored list: a file, or a folder (its path ends in `/`). */
export const MoveItem = z.object({
  path: z.string(),
  files: z.number().int(),
  size: z.number(),
  /** Its name says it holds a secret: never ticked for the user, and warned about. */
  secret: z.boolean(),
  /** A cache or build output, which a tool makes again. */
  cache: z.boolean(),
  /** Too big or too many files to count, so it cannot be picked. */
  tooBig: z.boolean(),
});
export type MoveItem = z.infer<typeof MoveItem>;

/** GET /flights/<id>/move: what would go into the package. Nothing is written. */
export const MoveDraft = z.object({
  /** What was listed, for the request that packs it: another state is refused. */
  state: z.string(),
  root: z.string(),
  project: z.string(),
  /** The proposed file name. */
  file: z.string(),
  origin: z.string().nullable(),
  branch: z.string().nullable(),
  head: z.string(),
  /** Commits on this branch that no remote has. */
  unpushed: z.number().int(),
  branches: z.array(z.object({ name: z.string(), sha: z.string(), unpushed: z.number().int() })),
  stashes: z.array(z.object({ sha: z.string(), message: z.string(), secret: z.boolean() })),
  changes: z.array(z.object({ path: z.string(), secret: z.boolean() })),
  /** Files in commits no remote has whose name says they hold a secret. */
  committedSecrets: z.array(z.string()),
  /** How many uncommitted files there are; `changes` lists the first ones. */
  changed: z.number().int(),
  /** Why the uncommitted changes cannot be packed, or null. */
  changesProblem: z.string().nullable(),
  untracked: z.array(MoveItem),
  ignored: z.array(MoveItem),
  leftOut: z.array(z.string()),
  /** Other flights at work in the same repo, by name. */
  running: z.array(z.string()),
  handoff: z.string(),
});
export type MoveDraft = z.infer<typeof MoveDraft>;

/** POST /flights/<id>/move: make the package. */
export const MoveRequest = z.object({
  state: z.string().max(200),
  /** The folder the file goes into: it must exist, outside the repo. */
  parent: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  file: z
    .string()
    .refine((n) => validFolderName(n) && /\.zip$/i.test(n), 'must be a plain name ending in .zip'),
  handoff: z.string().trim().min(1).max(MAX_MOVE_HANDOFF),
  branches: z.array(z.string().max(200)).max(MAX_MOVE_BRANCHES),
  /** Stashes to take, by commit. */
  stashes: z.array(Sha).max(MAX_MOVE_STASHES),
  changes: z.boolean(),
  /** The items picked from the untracked and ignored lists, by path as listed. */
  items: z.array(z.string().max(1000)).max(MAX_MOVE_FILES),
});
export type MoveRequest = z.infer<typeof MoveRequest>;

const JobState = z.enum(['running', 'done', 'failed', 'cancelled']);

/** A package being made, as GET /move/<id> answers it. */
export const MoveStatus = z.object({
  id: z.string(),
  state: JobState,
  phase: z.string().max(200).nullable(),
  percent: z.number().min(0).max(100).nullable(),
  /** The package's full path. */
  path: z.string(),
  size: z.number().nullable(),
  sha256: z.string().nullable(),
  /** What is not in it, once it is made. */
  leftOut: z.array(z.string()),
  error: z.string().max(2000).nullable(),
});
export type MoveStatus = z.infer<typeof MoveStatus>;

/** A flight whose work was packed: when, and the file's name. */
export const MovedMark = z.object({ at: z.number(), file: z.string().max(260) });
export type MovedMark = z.infer<typeof MovedMark>;

/**
 * On a request that starts a moved flight again: the user was asked, and said yes. Without it the
 * daemon refuses, whichever page or device asks (#687).
 */
export const MOVED_HERE = 'movedHere';

/** POST /moved/look: what a package holds. Nothing is written. */
export const MovedLookRequest = z.object({
  file: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
});
export const MovedLook = z.object({
  /** The manifest's own checksum: setting it up is refused if the file's is another by then. */
  seal: Sha256,
  manifest: MoveManifest,
  handoff: z.string(),
  /** Files in it that can make Claude Code run commands: settings, hooks, MCP servers. */
  claudeFiles: z.array(z.string()),
  /** Projects that were packed here, the likely one first: where it could be brought back to. */
  backTo: z.array(z.string()),
});
export type MovedLook = z.infer<typeof MovedLook>;

/** POST /moved/open: set the project up in a new folder. */
export const MovedOpenRequest = z.object({
  file: MovedLookRequest.shape.file,
  seal: Sha256,
  parent: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
  folder: z.string().refine(validFolderName, 'must be a plain folder name'),
  /** Clone from the package's origin first; without it, from the package alone. */
  useOrigin: z.boolean(),
});
export type MovedOpenRequest = z.infer<typeof MovedOpenRequest>;

/** One line of the final check. */
export const MovedCheck = z.object({ ok: z.boolean(), text: z.string().max(1000) });
export type MovedCheck = z.infer<typeof MovedCheck>;

/** A project being set up, as GET /moved/open/<id> answers it. */
export const MovedStatus = z.object({
  id: z.string(),
  state: JobState,
  phase: z.string().max(200).nullable(),
  percent: z.number().min(0).max(100).nullable(),
  path: z.string(),
  /** The final check, once it is set up. */
  checks: z.array(MovedCheck),
  /** Things to know that are not wrong: where it was cloned from, a branch that moved on. */
  notes: z.array(z.string().max(2000)),
  /** Claude Code's own files in the project, which can run commands, committed ones too. */
  claudeFiles: z.array(z.string()),
  error: z.string().max(2000).nullable(),
});
export type MovedStatus = z.infer<typeof MovedStatus>;

/** How a checkout was when it was packed here (#690): the folder is only switched if it still is. */
export const PackedState = z.object({
  root: z.string(),
  at: z.number(),
  file: z.string(),
  branch: z.string(),
  head: Sha,
  stagedTree: Sha,
  /** Git's id of every file git does not ignore, new ones too. */
  tree: Sha,
  /** Whether its uncommitted changes went into the package, or there were none. */
  changes: z.boolean(),
  /** The new files that went into it. */
  files: z.array(z.string()),
});
export type PackedState = z.infer<typeof PackedState>;
export const PackedStates = z.array(PackedState);
export const MAX_PACKED_STATES = 50;

/** POST /moved/back: add a package's work to a project that is already there (#690). */
export const MovedBackRequest = z.object({
  file: MovedLookRequest.shape.file,
  seal: Sha256,
  /** The project's own folder. */
  folder: z.string().max(1024).regex(ABSOLUTE_PATH, 'must be an absolute path'),
});
export type MovedBackRequest = z.infer<typeof MovedBackRequest>;

/** One packed branch beside the project's own of the same name. */
export const BackBranch = z.object({
  name: z.string(),
  /** The branch made for it, or null when the project has all of it. */
  made: z.string().nullable(),
  /** ahead: the package has more; behind: the project has; apart: both have. */
  is: z.enum(['new', 'same', 'ahead', 'behind', 'apart']),
  ahead: z.number().int(),
  behind: z.number().int(),
});
export type BackBranch = z.infer<typeof BackBranch>;

/** What a switch would do, or why there is none. */
export const BackPlan = z.object({
  /** What the user read: a switch is refused when it is another by then. */
  state: z.string(),
  /** Why the folder cannot be switched, or null. */
  why: z.string().max(2000).nullable(),
  branch: z.string().nullable(),
  /** Files that differ between the folder and the package, the first ones. */
  files: z.array(z.object({ path: z.string(), how: z.enum(['new', 'changed', 'gone']) })),
  changed: z.number().int(),
  /** Whether uncommitted work of the folder is kept as a branch before the switch. */
  keeps: z.boolean(),
  /** Ignored files: added because they are missing, the same, different, or not written. */
  add: z.array(z.string()),
  same: z.number().int(),
  differ: z.array(z.string()),
  notAdded: z.array(z.string()),
  /** Files it writes that can run commands: Claude Code's own, and git hooks in the project. */
  runs: z.array(z.string()),
  /** How many more of each there are than the lists name. */
  more: z.object({ add: z.number().int(), differ: z.number().int(), notAdded: z.number().int() }),
});
export type BackPlan = z.infer<typeof BackPlan>;

/** GET /moved/back/<id>. */
export const MovedBackStatus = z.object({
  id: z.string(),
  state: JobState,
  phase: z.string().max(200).nullable(),
  percent: z.number().min(0).max(100).nullable(),
  path: z.string(),
  /** Set once the branches were added. */
  added: z
    .object({
      branches: z.array(BackBranch),
      /** The uncommitted work, as a branch, or null when there was none. */
      uncommitted: z.string().nullable(),
      stashes: z.array(z.object({ name: z.string(), message: z.string() })),
      /** What was left out when it was packed. */
      leftOut: z.array(z.string()),
    })
    .nullable(),
  plan: BackPlan.nullable(),
  /** Set once the folder was switched. */
  switched: z
    .object({
      kept: z.string().nullable(),
      checks: z.array(MovedCheck),
      notes: z.array(z.string()),
    })
    .nullable(),
  error: z.string().max(2000).nullable(),
});
export type MovedBackStatus = z.infer<typeof MovedBackStatus>;

/** GET and DELETE /moved/notice: what a start did with a switch that was cut off. */
export const MovedNotice = z.object({ text: z.string().nullable() });
export type MovedNotice = z.infer<typeof MovedNotice>;

/** POST /moved/back/<id>/switch: the user's yes to the plan they read. */
export const MovedSwitchRequest = z.object({ state: z.string().max(200) });
