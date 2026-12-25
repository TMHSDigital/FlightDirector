// What a call on a permission card may do beyond reading in its own folder (#505, #712): it
// deletes or overwrites, sends something out to others, reaches the network, names a place outside
// the flight's root, writes to git, or cannot be read to its end. From the call's text alone (no
// file is looked at), for the card's tags and for what is said of it aloud (card-speech.ts).
// Advisory only: they change neither which calls ask nor what an "Allow like this" rule covers.
import path from 'node:path';
import type { BashSignal } from '@fd/shared';
import { isInside } from './path-list.js';
import {
  ANY,
  MANY,
  programBase,
  runsWhatItIsGiven,
  type Shell,
  type ShellPart,
  shellParts,
} from './shell-parts.js';

const words = (text: string) => new Set(text.split(' '));

/** Programs that delete or empty files, folders, or disks. */
const DELETES = words(
  'rm rmdir rd del erase unlink shred truncate rimraf remove-item ri clear-content clc set-content mkfs format diskpart clear-recyclebin wipefs',
);

/** Programs that reach the network. */
const NETWORK = words(
  'curl wget invoke-webrequest iwr invoke-restmethod irm start-bitstransfer ssh scp sftp rsync ftp nc ncat telnet gh aws az gcloud kubectl vercel netlify wrangler firebase heroku fly flyctl',
);

/** git subcommands that reach the network. */
const GIT_NETWORK = words('push pull fetch clone ls-remote');

/** git subcommands that change the history, the branches, or the working tree. */
const GIT_WRITES = words(
  'push pull reset checkout switch restore clean rebase merge commit cherry-pick revert stash am rm mv filter-branch filter-repo update-ref worktree reflog gc',
);

/** Package managers whose `publish` sends the package to everyone. */
const PACKAGES = words('npm pnpm yarn bun cargo poetry uv hatch pdm flit dart flutter lerna');
/** Programs that put something online with one of these words. */
const DEPLOYS = words(
  'vercel netlify wrangler firebase heroku fly flyctl gcloud az aws kubectl terraform tofu pulumi serverless sls helm',
);
const DEPLOY_WORDS = words(
  'deploy publish apply up release install upgrade create replace patch sync cp put put-object',
);
const DESTROY_WORDS = words(
  'delete destroy uninstall terminate rm rb purge remove delete-object delete-bucket terminate-instances',
);
/** What gh does that only reads, or changes nothing at GitHub. */
const GH_READS = words(
  'list view status checks diff search download watch clone checkout browse completion help verify-asset verify token login logout refresh setup-git switch',
);
const CONTAINERS = words('docker podman nerdctl docker-compose');
const DATABASES = words('psql mysql mariadb sqlite3 sqlcmd duckdb clickhouse-client');

/** In code another program runs: words that delete. */
const DELETING_CODE =
  /rmtree|rmdir|unlink|\brm(?:Sync)?\b|os\.remove|remove-item|rimraf|deletefile|\[(?:System\.)?IO\.(?:File|Directory)\]::Delete|\bdel\b|\brd\b/i;
const DELETING_SQL = /\b(?:drop|truncate|delete\s+from)\b/i;

/** What git may run besides itself: a setting (-c) that names a program, rebase -x, bisect run. */
const GIT_RUNS_MORE =
  /^git (?:[\w.-]*(?:alias|command|cmd|editor|pager|hook|helper|exec|program)|.*(?:^| )(?:-x|--exec|--\w+-filter|foreach|run)\b)/i;

/** Where output goes that writes no file. */
const NO_FILE = words('/dev/null nul /dev/stdout /dev/stderr /dev/tty');
/** A place only the shell knows, by a name that says it is not the flight's folder. */
const FROM_VARIABLE = /(?:^|[\s"'=])(?:\$\{?home\b|\$env:\w+[\\/]|%\w+%[\\/])/i;

/** The tags in the order a card shows them. */
const ORDER: readonly BashSignal[] = [
  'deletes',
  'publishes',
  'outside',
  'unclear',
  'git-writes',
  'network',
];

/**
 * The folder a word names, made absolute, when it reads as a path that could be outside the
 * flight's root: absolute (a drive, a share, a POSIX path of two parts or more, Git Bash's /c/),
 * from the home folder or an environment variable, or one that climbs out with `..`. Null for
 * anything else (an option such as /s, a URL, a plain name).
 */
function pathOf(word: string, root: string): string | 'elsewhere' | null {
  // --output=C:\x names its path after the =.
  const value = /^--?[\w-]+=(.+)$/.exec(word)?.[1] ?? word;
  // Text of several lines (a commit's message) is no path.
  if (NO_FILE.has(value.toLowerCase()) || value.includes('\n')) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  if (/^~/.test(value)) return 'elsewhere';
  const gitBash = /^\/([a-zA-Z])(\/.*)$/.exec(value);
  if (gitBash && process.platform === 'win32') {
    return `${gitBash[1]?.toUpperCase()}:\\${(gitBash[2] ?? '').slice(1).replace(/\//g, '\\')}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value)) return value;
  if (/^\/[^/\s]+\/\S/.test(value)) return value;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return path.resolve(root, value);
  return null;
}

/** Whether a word names a place outside `root`. */
export function namesOutside(word: string, root: string): boolean {
  const named = pathOf(word, root);
  return named === 'elsewhere' || (named !== null && !isInside(named, root));
}

/** The words of a command: its program as compared, and the rest as written. */
export function commandOf(part: ShellPart): { program: string; args: string[] } {
  const [first = '', ...args] = part.words.slice(part.from).map((w) => w.text);
  return { program: programBase(first), args };
}

/** git's subcommand and what follows it, past `-C <dir>` and `-c <key=value>`. */
export function gitCommand(args: readonly string[]): { sub: string; rest: string[] } {
  let i = 0;
  while (i < args.length && args[i]?.startsWith('-')) i += /^-[Cc]$/.test(args[i] ?? '') ? 2 : 1;
  return { sub: (args[i] ?? '').toLowerCase(), rest: args.slice(i + 1) };
}

/** A push that overwrites or deletes something where it goes. */
export const pushOverwrites = (rest: readonly string[]): boolean =>
  rest.some((a) => /^(-f|--force\S*|-d|--delete|--mirror|--prune|[+:].+)$/.test(a));

function gitSignals(args: readonly string[]): BashSignal[] {
  const { sub, rest } = gitCommand(args);
  const has = (pattern: RegExp) => rest.some((a) => pattern.test(a));
  const found: BashSignal[] = [];
  if (GIT_NETWORK.has(sub)) found.push('network');
  const refs = (sub === 'branch' || sub === 'tag') && has(/^(-[dDfmM]|--delete|--force|--move)$/);
  if ((GIT_WRITES.has(sub) && !(sub === 'worktree' && has(/^list$/))) || refs) {
    found.push('git-writes');
  }
  if (sub === 'push' && !has(/^(-n|--dry-run)$/)) {
    found.push('publishes');
    if (pushOverwrites(rest)) found.push('deletes');
  }
  if (
    (sub === 'clean' && !has(/^(-[a-z]*n[a-z]*|--dry-run)$/)) ||
    (sub === 'reset' && has(/^--hard$/)) ||
    (sub === 'checkout' && has(/^(--|-f|--force|\.)$/)) ||
    (sub === 'switch' && has(/^(-f|--force|--discard-changes)$/)) ||
    (sub === 'restore' && !(has(/^--staged$/) && !has(/^--worktree$/))) ||
    (sub === 'stash' && has(/^(drop|clear)$/)) ||
    (sub === 'worktree' && has(/^remove$/)) ||
    sub === 'rm' ||
    ((sub === 'branch' || sub === 'tag') && has(/^(-[dD]|--delete)$/))
  ) {
    found.push('deletes');
  }
  return found;
}

/** What one command may do, from its program and its words. */
export function commandSignals(program: string, args: readonly string[]): BashSignal[] {
  const lower = args.map((a) => a.toLowerCase());
  const plain = lower.filter((a) => !a.startsWith('-'));
  const some = (set: ReadonlySet<string>) => plain.some((a) => set.has(a));
  const found: BashSignal[] = [];
  if (DELETES.has(program) || /^mkfs\./.test(program)) found.push('deletes');
  if (NETWORK.has(program)) found.push('network');
  if (program === 'git') found.push(...gitSignals(args));
  if (program === 'find' && args.includes('-delete')) found.push('deletes');
  if (program === 'out-file' && !lower.includes('-append')) found.push('deletes');
  if (program === 'tee' && !lower.some((a) => a === '-a' || a === '--append') && plain.length) {
    found.push('deletes');
  }
  if (program === 'dd' && lower.some((a) => a.startsWith('of='))) found.push('deletes');
  if (program === 'robocopy' && lower.some((a) => /^\/(mir|purge|move?)$/.test(a))) {
    found.push('deletes');
  }
  if (program === 'rsync' && lower.some((a) => a.startsWith('--delete'))) found.push('deletes');
  if (CONTAINERS.has(program)) {
    if (plain.some((a) => /^(rm|rmi|prune)$/.test(a))) found.push('deletes');
    if (plain.includes('down') && lower.some((a) => /^(-v|--volumes)$/.test(a))) {
      found.push('deletes');
    }
    if (plain.includes('push')) found.push('publishes', 'network');
  }
  if (PACKAGES.has(program) && plain[0] && !lower.includes('--dry-run')) {
    const at = plain[0] === 'npm' && program === 'yarn' ? plain[1] : plain[0];
    if (at && /^(publish|unpublish|deprecate|dist-tag|pub|yank)$/.test(at)) {
      if (at !== 'pub' || plain[1] === 'publish') found.push('publishes', 'network');
      if (at === 'unpublish') found.push('deletes');
    }
  }
  if (
    (program === 'gem' && plain[0] === 'push') ||
    (program === 'twine' && plain[0] === 'upload')
  ) {
    found.push('publishes', 'network');
  }
  if (program === 'gh') {
    const repo = lower.findIndex((a) => a === '-r' || a === '--repo');
    if (repo >= 0 && repo < lower.indexOf(plain[1] ?? '')) plain.splice(0, 1);
    if (plain[0] === 'search') return found;
    if (plain[0] === 'api') {
      const method = /(?:^| )(?:-x|--method)[ =]?(\w+)/.exec(lower.join(' '))?.[1];
      const fields = lower.some((a) => /^(-f|--field|--raw-field|--input)/.test(a));
      if (method === 'delete') found.push('deletes');
      if (method ? method !== 'get' : fields) found.push('publishes');
    } else if (plain[1] && !GH_READS.has(plain[1]) && plain[0] !== 'config') {
      found.push('publishes');
      if (/^(delete|remove|delete-asset)$/.test(plain[1])) found.push('deletes');
    }
  }
  if (DEPLOYS.has(program)) {
    // `vercel` alone deploys.
    if (some(DEPLOY_WORDS) || (program === 'vercel' && plain.length === 0)) {
      found.push('publishes');
    }
    if (some(DESTROY_WORDS)) found.push('deletes');
  }
  if (DATABASES.has(program) && args.some((a) => DELETING_SQL.test(a))) found.push('deletes');
  return found;
}

/** One command that is run, and what it may do. */
export interface Step {
  program: string;
  args: string[];
  signals: BashSignal[];
  /** It may be only an argument of the program before it, which says it as well. */
  inner: boolean;
}

export interface CommandRead {
  signals: BashSignal[];
  steps: Step[];
  /** The files a `>` empties or overwrites. */
  overwrites: string[];
  /** 'deletes' is only for those: nothing else in it deletes. */
  onlyOverwrites: boolean;
}

/** What a shell command runs, and what it may do beyond reading in `root`. */
export function readCommand(command: string, root?: string, shell: Shell = 'bash'): CommandRead {
  const found = new Set<BashSignal>();
  const read = shellParts(command, shell);
  const { parts, unsure } = read;
  const opaque = read.opaque.filter((c) => !c.startsWith('git ') || GIT_RUNS_MORE.test(c));
  const overwrites = read.overwrites.filter((target) => !NO_FILE.has(target.toLowerCase()));
  if (unsure || opaque.length > 0) found.add('unclear');
  if (opaque.some((code) => DELETING_CODE.test(code))) found.add('deletes');
  if (root && FROM_VARIABLE.test(command)) found.add('outside');
  const steps = parts.map((part) => {
    const { program, args } = commandOf(part);
    const mine = commandSignals(program, args);
    for (const signal of mine) found.add(signal);
    // What it deletes, or where it sends something, only the shell knows.
    const risky = mine.includes('deletes') || mine.includes('publishes');
    if (risky && args.some((a) => a.includes(ANY) || a.includes(MANY))) found.add('unclear');
    if (root && args.some((a) => namesOutside(a, root))) {
      mine.push('outside');
      found.add('outside');
    }
    const inner = parts.some(
      (p) =>
        p.words === part.words && p.from < part.from && !runsWhatItIsGiven(commandOf(p).program),
    );
    return { program, args, signals: mine, inner: inner || !part.sure };
  });
  if (root && overwrites.some((target) => namesOutside(target, root))) found.add('outside');
  const onlyOverwrites = overwrites.length > 0 && !found.has('deletes');
  if (onlyOverwrites) found.add('deletes');
  return { signals: ORDER.filter((s) => found.has(s)), steps, overwrites, onlyOverwrites };
}

/**
 * What this shell command may do beyond reading in `root`, its flight's worktree or folder (#505),
 * in every command it runs, inside a wrapper or a substitution too. Without a root, whether it
 * names a path outside is not said.
 */
export const bashSignals = (command: string, root?: string, shell?: Shell): BashSignal[] =>
  readCommand(command, root, shell).signals;
