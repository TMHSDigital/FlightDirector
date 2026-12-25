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
  'rm rmdir rd del erase unlink shred truncate rimraf remove-item ri clear-content clc set-content mkfs format diskpart clear-recyclebin wipefs dropdb',
);

/** Programs that reach the network. */
const NETWORK = words(
  'curl wget invoke-webrequest iwr invoke-restmethod irm start-bitstransfer ssh scp sftp rsync ftp nc ncat telnet gh aws az gcloud kubectl vercel netlify wrangler firebase heroku fly flyctl',
);

/** git subcommands that reach the network. */
const GIT_NETWORK = words('push pull fetch clone ls-remote');

/** git subcommands that change the history, the branches, or the working tree. */
const GIT_WRITES = words(
  'push pull reset checkout switch restore clean rebase merge commit cherry-pick revert stash am rm mv filter-branch filter-repo update-ref worktree gc',
);

/** Package managers whose `publish` sends the package to everyone. */
const PACKAGES = words('npm pnpm yarn bun cargo poetry uv hatch pdm flit dart flutter lerna');
/** Programs that put something online with one of these words. */
const DEPLOYS = words(
  'vercel netlify wrangler firebase heroku fly flyctl gcloud az aws kubectl terraform tofu pulumi serverless sls helm',
);
const DEPLOY_WORDS =
  /^(?:deploy|publish|apply|up|release|install|upgrade|create|replace|patch|sync|cp|put|expose|scale|rollout|(?:put|create|update|modify|publish|send)-.+)$/;
const DESTROY_WORDS =
  /^(?:(?:delete|destroy|terminate|purge|remove|deregister)(?:-.+)?|uninstall|rm|rb)$/;
/** A word after which such a program only looks: `kubectl get deploy`. */
const LOOK_WORDS =
  /^(?:(?:get|describe|list|head)(?:-.+)?|logs?|ls|status|show|diff|plan|info|version|help|top|explain|whoami|template|lint|history|validate|preview)$/;
/** What gh does that only reads, or changes nothing at GitHub. */
const GH_READS = words(
  'list view status checks diff search download watch clone checkout browse completion help verify-asset verify token login logout refresh setup-git switch set-default',
);
const CONTAINERS = words('docker podman nerdctl docker-compose');
const DATABASES = words('psql mysql mariadb sqlite3 sqlcmd duckdb clickhouse-client');
/** Programs that take a request with a method of its own. */
const REQUESTS = words('curl wget invoke-webrequest iwr invoke-restmethod irm');
/** Programs that take a path as short as /etc, where another might take an option such as /s. */
const PATH_TAKERS = words(
  'rm rmdir unlink shred truncate cp mv tar chmod chown rsync tee touch mkdir ln',
);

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

/** A variable set for what comes after it. */
const SETS_VARIABLE = /(?:^|[;&|(\n])\s*(?:export\s+)?[a-z_]\w*=|\$env:\w+\s*=/i;
/** Text handed to the next program: `echo "..." | psql`, or PowerShell's own quoted text. */
const PIPES_TEXT = /\b(?:echo|printf|write-output)\b[^|\n]*\|(?!\|)|^\s*@?["'][^|]*\|(?!\|)/i;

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

export interface Push {
  remote: string | null;
  /** The branches and tags it sends, and those it deletes there. */
  sent: string[];
  deleted: string[];
  /** It may overwrite what is there. */
  force: boolean;
  tags: boolean;
}

/** What a `git push` does, from the words after it. */
export function pushOf(rest: readonly string[]): Push {
  const plain: string[] = [];
  const push: Push = { remote: null, sent: [], deleted: [], force: false, tags: false };
  let gone = false;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] ?? '';
    if (/^(-o|--push-option|--receive-pack|--exec)$/.test(word)) i++;
    else if (/^--repo(=|$)/.test(word)) push.remote = word.slice(7) || (rest[++i] ?? null);
    else if (/^--(force\S*|mirror|prune)$/.test(word)) push.force = true;
    else if (/^--(tags|follow-tags)$/.test(word)) push.tags = true;
    else if (word === '--delete') gone = true;
    else if (/^-[a-z]+$/i.test(word)) {
      push.force ||= word.includes('f');
      gone ||= word.includes('d');
    } else if (!word.startsWith('-')) plain.push(word);
  }
  push.remote ??= plain.shift() ?? null;
  for (const ref of plain) {
    push.force ||= ref.startsWith('+');
    const name = ref.replace(/^\+?[^:]*:/, '').replace(/^\+/, '');
    (gone || ref.startsWith(':') ? push.deleted : push.sent).push(name);
  }
  return push;
}

function gitSignals(args: readonly string[]): BashSignal[] {
  const { sub, rest } = gitCommand(args);
  const has = (pattern: RegExp) => rest.some((a) => pattern.test(a));
  const found: BashSignal[] = [];
  if (GIT_NETWORK.has(sub)) found.push('network');
  const refs = (sub === 'branch' || sub === 'tag') && has(/^(-[dDfmM]|--delete|--force|--move)$/);
  const refLog = sub === 'reflog' && has(/^(expire|delete)$/);
  if (refLog || (GIT_WRITES.has(sub) && !(sub === 'worktree' && has(/^list$/))) || refs) {
    found.push('git-writes');
  }
  if (sub === 'push' && !has(/^(-n|--dry-run)$/)) {
    found.push('publishes');
    const { force, deleted } = pushOf(rest);
    if (force || deleted.length > 0) found.push('deletes');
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
    refLog ||
    (sub === 'update-ref' && has(/^-d$/)) ||
    ((sub === 'branch' || sub === 'tag') && has(/^(-[dD]|--delete)$/))
  ) {
    found.push('deletes');
  }
  // Its command runs in every submodule, and is not followed.
  if (sub === 'submodule' && has(/^foreach$/)) {
    found.push('unclear');
    if (DELETING_CODE.test(rest.join(' '))) found.push('deletes');
  }
  return found;
}

/** What a request sends, but to this PC: curl, wget, and PowerShell's own. */
function requestSignals(args: readonly string[]): BashSignal[] {
  const found: BashSignal[] = [];
  const line = args.join(' ');
  if (/\/\/(localhost|127\.0\.0\.1|\[::1\])\b/i.test(line)) return found;
  const method =
    /(?:^| )-[a-zA-Z]*X ?(\w+)/.exec(line)?.[1] ??
    /(?:^| )(?:--request|--method|-method)[ =:]?(\w+)/i.exec(line)?.[1];
  const sends = args.some((a) =>
    /^(-[a-zA-Z]*[dFT]|-d.+|--(data|form|json|upload-file|post-data|post-file|body)\S*|-(body|infile|form))$/.test(
      /^-[a-z]{3,}$/i.test(a) ? a.toLowerCase() : a,
    ),
  );
  if (/^delete$/i.test(method ?? '')) found.push('deletes');
  const reads = method
    ? /^(get|head|options)$/i.test(method)
    : args.some((a) => /^(-G|--get)$/.test(a));
  if (method ? !reads : sends && !reads) found.push('publishes');
  return found;
}

/** What one command may do, from its program and its words. */
export function commandSignals(program: string, args: readonly string[]): BashSignal[] {
  const lower = args.map((a) => a.toLowerCase());
  const plain = lower.filter((a) => !a.startsWith('-'));
  const found: BashSignal[] = [];
  if (DELETES.has(program) || /^mkfs\./.test(program)) found.push('deletes');
  if (NETWORK.has(program)) found.push('network');
  if (program === 'git') found.push(...gitSignals(args));
  if (REQUESTS.has(program)) found.push(...requestSignals(args));
  // To `host:path`, which is no drive.
  if (/^(scp|rsync)$/.test(program) && /^[^\\/\s:]{2,}:/.test(plain.at(-1) ?? '')) {
    found.push('publishes');
  }
  if (
    (program === 'prisma' && plain.includes('reset')) ||
    (program === 'redis-cli' && plain.some((a) => /^(flushall|flushdb|del|unlink)$/.test(a))) ||
    (/^mongo(sh)?$/.test(program) && /\b(drop\w*|delete\w*|remove)\s*\(/.test(lower.join(' '))) ||
    (program === 'reg' && plain[0] === 'delete')
  ) {
    found.push('deletes');
  }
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
    if (at === 'run' && /^(deploy|publish|release)\b/.test(plain[1] ?? '')) {
      found.push('publishes', 'network');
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
      const writes = plain[1] === 'graphql' ? /\bmutation\b/.test(lower.join(' ')) : fields;
      if (method && plain[1] !== 'graphql' ? method !== 'get' : writes) found.push('publishes');
    } else if (plain[1] && !GH_READS.has(plain[1]) && plain[0] !== 'config') {
      found.push('publishes');
      if (/^(delete|remove|delete-asset)$/.test(plain[1])) found.push('deletes');
    }
  }
  if (DEPLOYS.has(program)) {
    // The first word that says what it does counts, not a name after it.
    const verb = plain.find(
      (a) => LOOK_WORDS.test(a) || DEPLOY_WORDS.test(a) || DESTROY_WORDS.test(a),
    );
    const down =
      program === 'aws' && /^(cp|sync)$/.test(verb ?? '') && !plain.at(-1)?.startsWith('s3:');
    // `vercel` alone deploys.
    if ((verb && DEPLOY_WORDS.test(verb) && !down) || (program === 'vercel' && !plain.length)) {
      found.push('publishes');
    }
    if (verb && DESTROY_WORDS.test(verb)) found.push('deletes');
  }
  if (DATABASES.has(program) && args.some((a) => DELETING_SQL.test(a))) found.push('deletes');
  return found;
}

/** The words of a command that may name a place: no pattern to search for, no route of an API. */
function placesIn(program: string, args: readonly string[]): readonly string[] {
  if (program === 'gh') return args.filter((a) => !a.startsWith('/'));
  if (!/^(sed|[gmn]?awk|[efz]?grep|rg|ag|ack)$/.test(program)) return args;
  const given = args.findIndex((a) => /^(-e|-f|--regexp|--expression|--file)$/.test(a));
  const at = given >= 0 ? given + 1 : args.findIndex((a) => !a.startsWith('-'));
  return args.filter((_, i) => i !== at);
}

/** Whether a word is a short path from the root of the disk, as `/` and `/etc` are. */
const nearRoot = (program: string, word: string): boolean =>
  PATH_TAKERS.has(program) &&
  /^\/[^/\s]*$/.test(word) &&
  !(program === 'rmdir' && /^\/[sq]$/i.test(word));

/** One command that is run, and what it may do. */
export interface Step {
  program: string;
  args: string[];
  signals: BashSignal[];
  /** It may be only an argument of the program before it, which says it as well. */
  inner: boolean;
  /** It runs somewhere else, or in cmd, and is said with the program that takes it there. */
  within: boolean;
}

export interface CommandRead {
  signals: BashSignal[];
  steps: Step[];
  /** The files a `>` empties or overwrites. */
  overwrites: string[];
  /** The files a `>>` adds to. */
  appends: string[];
  /** Some of what it is given (its input, a variable) is in no step. */
  more: boolean;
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
  const appends = read.appends.filter((target) => !NO_FILE.has(target.toLowerCase()));
  if (root && FROM_VARIABLE.test(command)) found.add('outside');
  const steps = parts.map((part) => {
    const { program, args } = commandOf(part);
    const mine = commandSignals(program, args);
    for (const signal of mine) found.add(signal);
    // What it deletes, or where it sends something, only the shell knows.
    const risky = mine.includes('deletes') || mine.includes('publishes');
    if (risky && args.some((a) => a.includes(ANY) || a.includes(MANY))) found.add('unclear');
    // Its input is not among its words: a here-document, or what is piped in.
    if (DATABASES.has(program) && DELETING_SQL.test(command)) found.add('deletes');
    if (program === 'ssh' && read.fed && DELETING_CODE.test(command)) found.add('deletes');
    if (
      root &&
      placesIn(program, args).some((a) => namesOutside(a, root) || nearRoot(program, a))
    ) {
      mine.push('outside');
      found.add('outside');
    }
    const inner = parts.some(
      (p) =>
        p.words === part.words && p.from < part.from && !runsWhatItIsGiven(commandOf(p).program),
    );
    const within = parts.some(
      (p) =>
        p.words === part.words && p.from < part.from && /^(ssh|cmd)$/.test(commandOf(p).program),
    );
    return { program, args, signals: mine, inner: inner || !part.sure, within };
  });
  if (root && [...overwrites, ...appends].some((target) => namesOutside(target, root))) {
    found.add('outside');
  }
  const onlyOverwrites = overwrites.length > 0 && !found.has('deletes');
  if (onlyOverwrites) found.add('deletes');
  const signals = ORDER.filter((s) => found.has(s));
  const commits = steps.some((s) => s.program === 'git' && gitCommand(s.args).sub === 'commit');
  const more =
    (read.fed && !commits) ||
    SETS_VARIABLE.test(command) ||
    PIPES_TEXT.test(command.slice(0, 4000));
  return { signals, steps, overwrites, appends, more, onlyOverwrites };
}

/**
 * What this shell command may do beyond reading in `root`, its flight's worktree or folder (#505),
 * in every command it runs, inside a wrapper or a substitution too. Without a root, whether it
 * names a path outside is not said.
 */
export const bashSignals = (command: string, root?: string, shell?: Shell): BashSignal[] =>
  readCommand(command, root, shell).signals;
