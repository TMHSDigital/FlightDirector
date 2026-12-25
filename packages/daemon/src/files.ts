// The Files view (docs/SPEC.md, Files view): the flight's folder as a tree, plus the editor's reads
// and saves, the daemon's only writes to a flight's files. The root is the flight's repo, or its folder outside a
// repo. Every path is checked to stay inside that root after links are resolved, so a symlink or
// junction can never lead the panel elsewhere.

import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  ChangeKind,
  DirEntry,
  DirListing,
  FileChange,
  FileHits,
  FileNames,
  FileRead,
} from '@fd/shared';
import { errorText, FIND_LINE, imageType, MAX_FIND_HITS, MAX_IMAGE_BYTES } from '@fd/shared';
import { RequestError } from './errors.js';
import {
  checkRelative,
  failedRun,
  GitError,
  type GitService,
  MAX_DIFF_BYTES,
  type RunGit,
  resolveInside,
  runGit,
  spawnGit,
  toText,
} from './git.js';
import { parseStatus } from './git-parse.js';
import { linkedGitDir } from './git-watch.js';
import { isGitPath, isInside } from './path-list.js';

/** Which status a folder shows when it holds several kinds of change: the most serious. */
const RANK: Record<ChangeKind, number> = {
  conflicted: 6,
  deleted: 5,
  modified: 4,
  renamed: 4,
  copied: 4,
  typechange: 4,
  added: 3,
  untracked: 2,
};

/**
 * The git status of each entry in folder `dir` (repo-relative, '' for the root), keyed by entry
 * name: a file's own status, or for a folder the most serious change inside it. If `dir` lies
 * inside an untracked folder (git lists that folder as one entry ending in "/"), the key "*"
 * means every entry is untracked. Pure.
 */
export function decorate(dir: string, changes: readonly FileChange[]): Map<string, ChangeKind> {
  const out = new Map<string, ChangeKind>();
  const prefix = dir === '' ? '' : `${dir}/`;
  const put = (name: string, kind: ChangeKind) => {
    const old = out.get(name);
    if (!old || RANK[kind] > RANK[old]) out.set(name, kind);
  };
  for (const change of changes) {
    const p = change.path;
    if (p.endsWith('/') && prefix.startsWith(p)) {
      put('*', change.kind);
      continue;
    }
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf('/');
    put(slash < 0 ? rest : rest.slice(0, slash), change.kind);
  }
  return out;
}

/** What the common file system failures mean, in the user's words (#655). */
const FILE_PROBLEMS: Readonly<Record<string, string>> = {
  EBUSY: 'Another program has the file open. Close it there, then try again.',
  EPERM: 'Windows did not allow it: the file is read-only, or another program has it locked.',
  EACCES: 'Windows did not allow it: the file is read-only, or another program has it locked.',
  ENOENT: 'The file is no longer there.',
  ENOSPC: 'The disk is full.',
  EISDIR: 'That is a folder, not a file.',
  EMFILE: 'Too many files are open at once. Try again in a moment.',
};

/**
 * A file system failure as the user is told it: a plain sentence, never Node's message with its
 * full path (#655). Node's own message goes to daemon.log.
 */
export function fileProblem(err: unknown): string {
  console.warn(`daemon: a file step failed: ${errorText(err)}`);
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return (
    (code !== undefined && Object.hasOwn(FILE_PROBLEMS, code) ? FILE_PROBLEMS[code] : undefined) ??
    'The file could not be read or written. daemon.log (Settings, Logs) says why.'
  );
}

/**
 * A file system step of a request, failing as a refused request that says what went wrong (a
 * file removed meanwhile, or locked by another program), not as a server error.
 */
async function refused<T>(step: Promise<T>): Promise<T> {
  try {
    return await step;
  } catch (err) {
    throw new RequestError(fileProblem(err));
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const byName = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * How long after it starts one repo's `git status` serves further listings. The Files view reloads
 * every open folder at once when the repo changes, so they share one status. It stays below
 * GitWatch's 500 ms debounce, so the refresh for the next change never joins a run that started
 * before that change, however long the run takes.
 */
const STATUS_REUSE_MS = 250;

/**
 * How long a folder's ignored entries are reused while its entries and ignore files are as they
 * were: ignores change only with an ignore file, and those the key does not see (a global
 * excludes file, a linked worktree's info/exclude) are read again after this.
 */
const IGNORED_REUSE_MS = 60_000;
/** Folders whose ignored entries are kept, across every flight. */
const MAX_IGNORED_KEPT = 500;

/**
 * A file's hash is trusted from its size and modified time only once that time is this old, so a
 * second write within the file system's timestamp resolution (2 s on FAT) is never missed.
 */
const SETTLED_MS = 2000;

/** At most this many files' hashes are remembered. */
const MAX_HASHES = 256;

/** The most paths "Go to file" is sent. */
export const MAX_FILE_NAMES = 20_000;

/** The most folders a walk outside a repo reads, so a huge tree cannot keep it busy. */
const MAX_WALK_DIRS = 5_000;

/**
 * The most characters of paths one `git check-ignore` run is given. Windows refuses a command line
 * over 32,767 characters, so a fixed count of paths fails in a folder of long names.
 */
const MAX_ARG_CHARS = 16_000;

/** Folders a walk outside a repo never enters. */
const SKIPPED_DIRS = new Set(['.git', 'node_modules']);

/**
 * Files under `root` (root-relative, forward slashes), folder by folder, for a folder outside any
 * repo. Never enters .git or node_modules, never follows links, and stops after `limit` files or
 * MAX_WALK_DIRS folders. A folder that cannot be read is skipped.
 */
export async function walkFiles(root: string, limit: number): Promise<string[]> {
  const out: string[] = [];
  const queue = [''];
  for (let read = 0; queue.length > 0 && read < MAX_WALK_DIRS; read++) {
    const rel = queue.shift() as string;
    let dirents: Dirent[];
    try {
      dirents = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => byName.compare(a.name, b.name));
    for (const d of dirents) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) {
        if (!SKIPPED_DIRS.has(d.name.toLowerCase())) queue.push(p);
      } else if (d.isFile()) {
        out.push(p);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

/** Writes a file's whole content, as fs.writeFile does; a test passes one that fails. */
export type WriteBytes = (file: string, data: Buffer) => Promise<void>;

/** Whether a failed write never opened its file, so it cannot have truncated it. */
function failedAtOpen(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'syscall' in err && err.syscall === 'open';
}

/**
 * `git grep -z -n` output as hits: each line is `<path>\0<line>\0<text>`. Lines are cut to
 * FIND_LINE characters, and at most MAX_FIND_HITS are kept. Pure.
 */
export function parseGrep(out: string): { hits: FileHits['hits']; truncated: boolean } {
  const hits: FileHits['hits'] = [];
  let truncated = false;
  for (const record of out.split('\n')) {
    if (!record) continue;
    const [file, line, ...rest] = record.split('\0');
    const n = Number(line);
    if (!file || !Number.isInteger(n) || n < 1) continue;
    if (hits.length === MAX_FIND_HITS) {
      truncated = true;
      break;
    }
    const text = rest.join('\0').trim();
    hits.push({
      path: file,
      line: n,
      text: text.length > FIND_LINE ? `${text.slice(0, FIND_LINE)}...` : text,
    });
  }
  return { hits, truncated };
}

/** A git grep run: its exit code and output, and whether the output was cut at the buffer. */
export type GrepExec = (
  cwd: string,
  args: string[],
) => Promise<{ code: number; stdout: string; stderr: string; cut?: boolean }>;

/**
 * Find in files' git grep (#420). Exit 1 is no match. Output past `maxBuffer` is not an error:
 * git is stopped, and the whole records before the cut are kept, since only the first
 * MAX_FIND_HITS are shown anyway; or, when none ended before the cut, the first one as far as it
 * came.
 */
export function grepExec(maxBuffer = 8 * 1024 * 1024): GrepExec {
  return async (cwd, args) => {
    const { err, stdout, stderr } = await spawnGit(cwd, args, { timeout: 30_000, maxBuffer });
    if (!err) return { code: 0, stdout, stderr };
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      // A first record longer than the buffer is kept as far as it came (parseGrep cuts its
      // text), rather than losing every hit (#471).
      const end = stdout.lastIndexOf('\n');
      return { code: 0, stdout: end < 0 ? stdout : stdout.slice(0, end + 1), stderr, cut: true };
    }
    if (typeof err.code === 'number') return { code: err.code, stdout, stderr };
    throw new GitError(stderr.trim() || err.message);
  };
}

/** Go to file's `git ls-files -z`: its output, and whether git was stopped before it finished. */
export type NamesExec = (cwd: string, args: string[]) => Promise<{ stdout: string; cut: boolean }>;

/**
 * Go to file's name list (#570). Only the first MAX_FILE_NAMES are shown, so output past
 * `maxBuffer`, or a git still listing at `timeout`, is not an error: what came is kept, and the
 * caller drops the last name, which may be cut short. A large repo (or one inside a home folder
 * that is a repo) lists far more than is shown.
 */
export function namesExec(maxBuffer = 8 * 1024 * 1024, timeout = 15_000): NamesExec {
  return async (cwd, args) => {
    const { err, stdout, stderr } = await spawnGit(cwd, args, {
      timeout,
      maxBuffer,
      env: { GIT_OPTIONAL_LOCKS: '0' },
    });
    if (!err) return { stdout, cut: false };
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || (err.killed && stdout.length > 0)) {
      return { stdout, cut: true };
    }
    throw failedRun(args, err, stderr);
  };
}

/** How long Go to file waits for the untracked names; the tracked ones are there at once (#683). */
const UNTRACKED_WAIT_MS = 3_000;
/** How long untracked names that took longer than that are used again. */
const UNTRACKED_REUSE_MS = 5 * 60_000;

/** What `git ls-files -z` printed; when git was stopped, without the last name, cut short or not. */
const listedNames = (stdout: string): string[] => stdout.split('\0').slice(0, -1).filter(Boolean);

interface Untracked {
  names: string[];
  /** Not all of them: git was stopped, failed, or still lists. */
  cut: boolean;
}

export class FileService {
  readonly #git: GitService;
  readonly #run: RunGit;
  readonly #now: () => number;
  readonly #write: WriteBytes;
  readonly #grep: GrepExec;
  readonly #names: NamesExec;
  /** Each repo root's latest status run, shared for STATUS_REUSE_MS after it started. */
  readonly #statuses = new Map<
    string,
    { started: number; output: Promise<string>; parsed?: Promise<ReturnType<typeof parseStatus>> }
  >();
  /** Each listed folder's ignored entries, with what they were worked out from (#293). */
  readonly #ignoredKept = new Map<string, { at: number; key: string; ignored: Set<string> }>();
  readonly #untrackedWaitMs: number;
  /** Each repo root's listing of untracked names that runs, or was slow a while ago (#683). */
  readonly #untrackedKept = new Map<string, { until: number; listing: Promise<Untracked> }>();
  /** The hash of each file read lately, by real path, with the size and time it had then. */
  readonly #hashes = new Map<string, { size: number; mtimeMs: number; hash: string }>();

  constructor(
    git: GitService,
    run: RunGit = runGit,
    now: () => number = Date.now,
    write: WriteBytes = writeFile,
    /** Find in files' git grep, which exits 1 for no match: with its exit code. */
    grep: GrepExec = grepExec(),
    /** Go to file's git ls-files, which may stop early: what it listed so far. */
    names: NamesExec = namesExec(),
    untrackedWaitMs = UNTRACKED_WAIT_MS,
  ) {
    this.#untrackedWaitMs = untrackedWaitMs;
    this.#git = git;
    this.#run = run;
    this.#grep = grep;
    this.#names = names;
    this.#now = now;
    this.#write = write;
  }

  /** The repo's porcelain status, shared by listings that ask for it at about the same time. */
  #status(root: string): Promise<string> {
    const now = this.#now();
    const cached = this.#statuses.get(root);
    // Shared by its start time, not its end: a slow run that started before a change must not
    // answer the refresh for that change.
    if (cached && now - cached.started < STATUS_REUSE_MS) return cached.output;
    const entry = {
      started: now,
      output: this.#run(root, ['status', '--porcelain=v2', '-z', '--untracked-files=normal']),
    };
    this.#statuses.set(root, entry);
    entry.output.catch(() => {
      if (this.#statuses.get(root) === entry) this.#statuses.delete(root);
    });
    return entry.output;
  }

  /** The repo's status, parsed once per run however many folders are listed from it. */
  #parsedStatus(root: string): Promise<ReturnType<typeof parseStatus>> {
    const output = this.#status(root);
    const entry = this.#statuses.get(root);
    if (entry?.output !== output) return output.then(parseStatus);
    entry.parsed ??= output.then(parseStatus);
    return entry.parsed;
  }

  /**
   * A folder's ignored entries, from the last check while the folder holds the same entries and
   * its ignore files (each .gitignore from the root down, and .git/info/exclude) are unchanged:
   * a listing is asked for again on every repo change, and git check-ignore is a process start
   * per folder.
   */
  async #ignoredKeptOr(root: string, rel: string, entries: DirEntry[]): Promise<Set<string>> {
    const folders =
      rel === '' ? [''] : ['', ...rel.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'))];
    // In a linked worktree .git is a file naming its git dir, whose index is its own, while
    // info/exclude is shared from the repo's common dir (#500).
    const gitDir = (await linkedGitDir(root)) ?? path.join(root, '.git');
    const commonDir = await readFile(path.join(gitDir, 'commondir'), 'utf8').then(
      (text) => path.resolve(gitDir, text.trim()),
      () => gitDir,
    );
    const sources = [
      ...folders.map((f) => path.join(root, f, '.gitignore')),
      path.join(commonDir, 'info', 'exclude'),
      // A file added to the index is no longer ignored.
      path.join(gitDir, 'index'),
    ];
    const stamps = await Promise.all(
      sources.map((p) =>
        stat(p).then(
          (st) => `${st.mtimeMs}:${st.size}`,
          () => '-',
        ),
      ),
    );
    const key = `${stamps.join('|')}\0${entries.map((e) => `${e.kind}:${e.name}`).join('\0')}`;
    const id = `${root}\0${rel}`;
    const now = this.#now();
    const kept = this.#ignoredKept.get(id);
    if (kept && kept.key === key && now - kept.at < IGNORED_REUSE_MS) return kept.ignored;
    const ignored = await this.#ignored(root, rel, entries);
    this.#ignoredKept.delete(id);
    if (this.#ignoredKept.size >= MAX_IGNORED_KEPT) {
      const oldest = this.#ignoredKept.keys().next().value;
      if (oldest !== undefined) this.#ignoredKept.delete(oldest);
    }
    this.#ignoredKept.set(id, { at: now, key, ignored });
    return ignored;
  }

  /**
   * The tree's root and whether it is a git repo, through the git service's shared root cache,
   * so the Files and Git views agree (a folder that just became a repo is seen at once).
   */
  async #root(cwd: string): Promise<{ root: string; repo: boolean }> {
    const repoRoot = await this.#git.cachedRoot(cwd);
    return repoRoot ? { root: repoRoot, repo: true } : { root: path.resolve(cwd), repo: false };
  }

  /** The real path of `rel` under the root, or a RequestError if it is outside or missing. */
  async #resolve(root: string, rel: string): Promise<string> {
    if (rel !== '') checkRelative(rel);
    const real = await resolveInside(root, rel);
    if (!real) throw new RequestError(`${rel} is not there.`);
    return real;
  }

  /** One folder of the flight's root, folders first, each entry with its git colors. */
  async list(cwd: string, rel: string): Promise<DirListing> {
    const { root, repo } = await this.#root(cwd);
    const dir = await this.#resolve(root, rel);
    const rootReal = await realpath(root);
    let dirents: Dirent[];
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      throw new RequestError(`${rel} is not a folder.`);
    }

    const entries: DirEntry[] = [];
    for (const d of dirents) {
      if (d.name === '.git') continue;
      const full = path.join(dir, d.name);
      let kind: DirEntry['kind'] = d.isDirectory() ? 'dir' : 'file';
      if (d.isSymbolicLink()) {
        try {
          const target = await realpath(full);
          kind = !isInside(target, rootReal)
            ? 'outside'
            : (await stat(target)).isDirectory()
              ? 'dir'
              : 'file';
        } catch {
          kind = 'outside'; // a broken link
        }
      }
      const entryPath = rel === '' ? d.name : `${rel}/${d.name}`;
      entries.push({ name: d.name, path: entryPath, kind, ignored: false, status: null });
    }

    if (repo) {
      const ignored = await this.#ignoredKeptOr(root, rel, entries);
      const status = await this.#parsedStatus(root);
      const colors = decorate(rel, [...status.staged, ...status.unstaged]);
      for (const e of entries) {
        e.ignored = ignored.has(e.path);
        if (!e.ignored) e.status = colors.get(e.name) ?? colors.get('*') ?? null;
      }
    }

    entries.sort(
      (a, b) =>
        Number(a.kind === 'file') - Number(b.kind === 'file') || byName.compare(a.name, b.name),
    );
    return { root, path: rel, entries };
  }

  /**
   * Text in the root's files, for Find in files (#347): one fixed, read-only `git grep` of the
   * query as a fixed string (never a pattern), tracked and untracked files that are not ignored,
   * binary ones skipped, 20 hits a file. Outside a repo nothing is searched.
   */
  async find(cwd: string, query: string, matchCase: boolean): Promise<FileHits> {
    const { root, repo } = await this.#root(cwd);
    if (!repo) return { root, hits: [], truncated: false, repo: false };
    const args = ['grep', '-z', '-n', '-I', '--untracked', '--fixed-strings', '--max-count=20'];
    if (!matchCase) args.push('-i');
    const r = await this.#grep(root, [...args, '-e', query, '--']);
    // 1 is no match; anything above is git's own failure.
    if (r.code > 1) throw new Error(r.stderr.trim() || 'git grep failed');
    const { hits, truncated } = parseGrep(r.stdout);
    return { root, hits, truncated: truncated || r.cut === true, repo: true };
  }

  /**
   * Every file under the root, for "Go to file": in a repo, `git ls-files` of tracked files and
   * untracked ones not ignored; outside one, walkFiles. Opening one still goes through read.
   * Untracked names that are slow to come (a home folder that is a repo) never hold up or lose
   * the tracked ones: the list is `truncated` without them (#683).
   */
  async names(cwd: string): Promise<FileNames> {
    const { root, repo } = await this.#root(cwd);
    let paths: string[];
    let cut = false;
    if (repo) {
      // Tracked files first, then untracked ones not ignored, so untracked files cannot crowd
      // out tracked ones when the list is cut. A conflicted file is listed once per stage.
      const tracked = await this.#names(root, ['ls-files', '-z', '--cached']);
      const listed = new Set(listedNames(tracked.stdout));
      cut = tracked.cut;
      if (!cut && listed.size <= MAX_FILE_NAMES) {
        const untracked = await this.#untracked(root);
        for (const n of untracked.names) listed.add(n);
        cut = untracked.cut;
      }
      paths = [...listed];
    } else {
      paths = await walkFiles(root, MAX_FILE_NAMES + 1);
    }
    const truncated = cut || paths.length > MAX_FILE_NAMES;
    return { root, paths: truncated ? paths.slice(0, MAX_FILE_NAMES) : paths, truncated };
  }

  /**
   * The repo's untracked names, as far as they have come in UNTRACKED_WAIT_MS: a slow listing goes
   * on (until namesExec stops it), one at a time per repo, and what it found is used for a while.
   */
  async #untracked(root: string): Promise<Untracked> {
    const kept = this.#untrackedKept.get(root);
    let listing = kept && this.#now() < kept.until ? kept.listing : null;
    if (!listing) {
      const started = this.#now();
      listing = this.#names(root, ['ls-files', '-z', '--others', '--exclude-standard'])
        .then((r): Untracked => ({ names: listedNames(r.stdout), cut: r.cut }))
        // The run is in the trace; the tracked names are worth more than an error.
        .catch((): Untracked => ({ names: [], cut: true }))
        .then((found) => {
          const slow = this.#now() - started >= this.#untrackedWaitMs;
          if (slow) entry.until = this.#now() + UNTRACKED_REUSE_MS;
          else this.#untrackedKept.delete(root);
          return found;
        });
      const entry = { until: Number.POSITIVE_INFINITY, listing };
      this.#untrackedKept.set(root, entry);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<Untracked>((resolve) => {
      timer = setTimeout(() => resolve({ names: [], cut: true }), this.#untrackedWaitMs);
    });
    return Promise.race([listing, waited]).finally(() => clearTimeout(timer));
  }

  /**
   * Read one file under the root as text, or say it is binary or too large to show. With `known`,
   * the hash the caller already holds, answers { unchanged: true } without reading the file when
   * its size and modified time show it has not changed since it was read with that hash.
   */
  async read(cwd: string, rel: string, known?: string): Promise<FileRead> {
    checkRelative(rel);
    const { root } = await this.#root(cwd);
    const real = await this.#resolve(root, rel);
    const info = await refused(stat(real));
    if (!info.isFile()) throw new RequestError(`${rel} is not a file.`);
    if (info.size > MAX_DIFF_BYTES) return { tooLarge: true };
    const seen = this.#hashes.get(real);
    if (
      known !== undefined &&
      seen?.hash === known &&
      seen.size === info.size &&
      seen.mtimeMs === info.mtimeMs
    ) {
      return { unchanged: true };
    }
    const bytes = await refused(readFile(real));
    const text = toText(bytes);
    if (!('text' in text)) return text;
    const hash = sha256(bytes);
    this.#hashes.delete(real);
    if (this.#now() - info.mtimeMs >= SETTLED_MS) {
      this.#hashes.set(real, { size: info.size, mtimeMs: info.mtimeMs, hash });
      const oldest = this.#hashes.keys().next().value;
      if (this.#hashes.size > MAX_HASHES && oldest !== undefined) this.#hashes.delete(oldest);
    }
    return isUtf8(bytes) ? { ...text, hash } : { ...text, hash, notUtf8: true };
  }

  /**
   * One picture under the root, as its bytes and the type to send them as (#644): only a file
   * whose extension is in IMAGE_TYPES, refused past MAX_IMAGE_BYTES. Read like any file of the
   * Files view: under the root, never through a link out of it.
   */
  async image(cwd: string, rel: string): Promise<{ type: string; bytes: Buffer }> {
    checkRelative(rel);
    const type = imageType(rel);
    if (!type) throw new RequestError(`The Files view does not show this kind of picture: ${rel}.`);
    const { root } = await this.#root(cwd);
    const real = await this.#resolve(root, rel);
    const info = await refused(stat(real));
    if (!info.isFile()) throw new RequestError(`${rel} is not a file.`);
    if (info.size > MAX_IMAGE_BYTES) {
      throw new RequestError(
        `picture too large to show (over ${MAX_IMAGE_BYTES / 1024 / 1024} MB): ${rel}`,
      );
    }
    return { type, bytes: await refused(readFile(real)) };
  }

  /**
   * Save an edited text file under the root. Only an existing file, never inside .git, never
   * binary or over the size the Files view shows. Refused with { conflict: true } if the file's
   * bytes no longer match `baseHash` (someone, usually Claude, changed it since it was opened).
   * A save that fails part way puts the file's previous bytes back (#377).
   */
  async write(
    cwd: string,
    rel: string,
    text: string,
    baseHash: string,
  ): Promise<{ hash: string } | { conflict: true }> {
    checkRelative(rel);
    if (isGitPath(rel)) {
      throw new RequestError(`A file inside .git is not saved from here: ${rel}.`);
    }
    if (text.includes('\0'))
      throw new RequestError('This holds binary content, which the editor does not save.');
    const bytes = Buffer.from(text, 'utf8');
    if (bytes.length > MAX_DIFF_BYTES)
      throw new RequestError('This is too large to save from here (over 2 MB).');
    const { root } = await this.#root(cwd);
    const real = await this.#resolve(root, rel);
    // The same check on the whole real path, so a link, a short (8.3) name, or a stream name
    // cannot lead a save into .git, and neither can a flight whose own folder is inside one.
    if (isGitPath(real)) {
      throw new RequestError(`A file inside .git is not saved from here: ${rel}.`);
    }
    const info = await refused(stat(real));
    if (!info.isFile()) throw new RequestError(`${rel} is not a file.`);
    // Never read a file that grew past what the editor opens: it was not the one read (#500).
    if (info.size > MAX_DIFF_BYTES) {
      throw new RequestError(`${rel} is too large on disk to save over (over 2 MB).`);
    }
    const current = await refused(readFile(real));
    if (sha256(current) !== baseHash) return { conflict: true };
    // Saving is UTF-8 text, so it would replace every byte of another encoding.
    if (!isUtf8(current))
      throw new RequestError(`${rel} is not UTF-8 text, so the editor does not save it.`);
    // Whatever happens next, the hash kept from the last read no longer describes the file.
    this.#hashes.delete(real);
    this.#statuses.delete(root);
    try {
      await this.#write(real, bytes);
    } catch (err) {
      // A write truncates the file when it opens it, so a failure after that (a full disk, a
      // share that dropped) leaves it empty or cut short. A failure to open left it alone.
      if (!failedAtOpen(err)) {
        try {
          await this.#write(real, current);
        } catch (restoreErr) {
          console.error(`daemon: could not put ${real} back after a failed save:`, restoreErr);
          throw new RequestError(
            `${fileProblem(err)} The file could not be put back as it was, and may now be empty or cut short: ${rel}`,
          );
        }
      }
      throw new RequestError(fileProblem(err));
    }
    return { hash: sha256(bytes) };
  }

  /**
   * Entries matched by .gitignore. Inside an ignored folder everything is ignored, so that case
   * needs one check, not one per entry. Paths go to git as arguments in chunks, folders with a
   * trailing slash so folder-only patterns (node_modules/) match.
   */
  async #ignored(root: string, rel: string, entries: DirEntry[]): Promise<Set<string>> {
    const check = async (paths: string[]): Promise<string[]> => {
      try {
        // -z needs --stdin, which runGit does not feed, so one path per line; quotepath off keeps
        // non-ASCII names as they are, so they match the names we asked about.
        return (await this.#run(root, ['-c', 'core.quotepath=off', 'check-ignore', '--', ...paths]))
          .split(/\r?\n/)
          .filter(Boolean);
      } catch {
        return []; // exit 1: nothing ignored
      }
    };
    if (rel !== '' && (await check([`${rel}/`])).length > 0) {
      return new Set(entries.map((e) => e.path));
    }
    const out = new Set<string>();
    const asked = entries.map((e) => (e.kind === 'dir' ? `${e.path}/` : e.path));
    let chunk: string[] = [];
    let chars = 0;
    const flush = async () => {
      for (const p of await check(chunk)) out.add(p.replace(/\/$/, ''));
      chunk = [];
      chars = 0;
    };
    for (const p of asked) {
      // Each path costs its length, its quotes, and a space on the command line.
      if (chunk.length > 0 && chars + p.length + 3 > MAX_ARG_CHARS) await flush();
      chunk.push(p);
      chars += p.length + 3;
    }
    if (chunk.length > 0) await flush();
    return out;
  }
}
