// What a shell command on a permission card may do beyond reading in its own folder (#505): it
// deletes or overwrites files, reaches the network, names a path outside the flight's root, or
// writes to git. Read from the command's text alone (no file is looked at), for tags on the card.
// Advisory only: they change neither which calls ask nor what an "Allow like this" rule covers.
import path from 'node:path';
import type { BashSignal } from '@fd/shared';
import { isInside } from './path-list.js';

/** Programs that delete or empty files and folders. */
const DELETES = new Set([
  'rm',
  'rmdir',
  'rd',
  'del',
  'erase',
  'unlink',
  'shred',
  'truncate',
  'rimraf',
  'remove-item',
  'ri',
  'clear-content',
  'set-content',
]);

/** Programs that reach the network. */
const NETWORK = new Set([
  'curl',
  'wget',
  'invoke-webrequest',
  'iwr',
  'invoke-restmethod',
  'irm',
  'start-bitstransfer',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'ftp',
  'nc',
  'ncat',
  'telnet',
]);

/** git subcommands that reach the network. */
const GIT_NETWORK = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote']);

/** git subcommands that change the history, the branches, or the working tree. */
const GIT_WRITES = new Set([
  'push',
  'pull',
  'reset',
  'checkout',
  'switch',
  'restore',
  'clean',
  'rebase',
  'merge',
  'commit',
  'cherry-pick',
  'revert',
  'stash',
  'am',
  'rm',
  'mv',
  'filter-branch',
  'update-ref',
]);

/** Words that run the command after them, which is the one to look at. */
const WRAPPERS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs']);

/** Where output goes that writes no file. */
const NO_FILE = new Set(['/dev/null', 'nul', '$null']);

/** The tags in the order a card shows them. */
const ORDER: readonly BashSignal[] = ['deletes', 'outside', 'git-writes', 'network'];

/** One command between the shell's separators: its words, and the files `>` overwrites. */
interface Simple {
  words: string[];
  overwrites: string[];
}

/**
 * The simple commands of a command line, split where the shell runs another (`;`, `&`, `|`, a
 * line break) outside quotes, with quotes taken off each word. A `>` target is kept apart (an
 * appending `>>` and a redirect into another stream, `2>&1`, are dropped); `<` only reads.
 */
function simpleCommands(command: string): Simple[] {
  const out: Simple[] = [];
  let words: string[] = [];
  let overwrites: string[] = [];
  let word = '';
  let has = false;
  let quote: string | null = null;
  let redirect: 'over' | 'append' | null = null;
  const endWord = () => {
    if (!has) return;
    if (redirect === 'over') overwrites.push(word);
    else if (redirect === null) words.push(word);
    redirect = null;
    word = '';
    has = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length || overwrites.length) out.push({ words, overwrites });
    words = [];
    overwrites = [];
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string;
    if (quote) {
      if (c === quote) quote = null;
      else word += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (c === ' ' || c === '\t') {
      endWord();
    } else if (c === ';' || c === '&' || c === '|' || c === '\n' || c === '\r') {
      endCommand();
    } else if (c === '>') {
      // A stream number before it (2>) is not a word of the command.
      if (has && /^\d+$/.test(word)) {
        word = '';
        has = false;
      } else {
        endWord();
      }
      if (command[i + 1] === '>') {
        redirect = 'append';
        i++;
      } else if (command[i + 1] === '&') {
        // Into another stream (2>&1): no file.
        i++;
        while (/\d/.test(command[i + 1] ?? '')) i++;
      } else {
        redirect = 'over';
      }
    } else if (c === '<') {
      endWord();
    } else {
      word += c;
      has = true;
    }
  }
  endCommand();
  return out;
}

/** A program's name as it runs: the last part of a path, any case, without .exe, .cmd, or .bat. */
const programOf = (word: string) =>
  (word.split(/[\\/]/).pop() ?? word).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

/** git's subcommand: its first word that is not an option, past `-C <dir>` and `-c <key=value>`. */
function gitSubcommand(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const word = args[i] as string;
    if (word === '-C' || word === '-c') i++;
    else if (!word.startsWith('-')) return word.toLowerCase();
  }
  return '';
}

/**
 * The folder a word names, made absolute, when it reads as a path that could be outside the
 * flight's root: absolute (a drive, a share, a POSIX path of two parts or more, Git Bash's /c/),
 * from the home folder or an environment variable, or one that climbs out with `..`. Null for
 * anything else (an option such as /s, a URL, a plain name).
 */
function pathOf(word: string, root: string): string | 'elsewhere' | null {
  // --output=C:\x names its path after the =.
  const value = /^--?[\w-]+=(.+)$/.exec(word)?.[1] ?? word;
  if (NO_FILE.has(value.toLowerCase())) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  if (/^(~|\$env:|\$home\b|%\w+%)/i.test(value)) return 'elsewhere';
  const gitBash = /^\/([a-zA-Z])(\/.*)$/.exec(value);
  if (gitBash && process.platform === 'win32') {
    return `${gitBash[1]?.toUpperCase()}:\\${(gitBash[2] ?? '').slice(1).replace(/\//g, '\\')}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value)) return value;
  if (/^\/[^/\s]+\/\S/.test(value)) return value;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(value)) return path.resolve(root, value);
  return null;
}

/**
 * What this shell command may do beyond reading in `root`, its flight's worktree or folder (#505).
 * Without a root, whether it names a path outside is not said.
 */
export function bashSignals(command: string, root?: string): BashSignal[] {
  const found = new Set<BashSignal>();
  for (const { words, overwrites } of simpleCommands(command)) {
    let i = 0;
    while (
      i < words.length &&
      (/^\w+=/.test(words[i] as string) || WRAPPERS.has(programOf(words[i] as string)))
    ) {
      i++;
    }
    const program = programOf(words[i] ?? '');
    const args = words.slice(i + 1);
    if (DELETES.has(program)) found.add('deletes');
    if (program === 'find' && args.includes('-delete')) found.add('deletes');
    if (program === 'out-file' && !args.some((a) => /^-append$/i.test(a))) found.add('deletes');
    if (NETWORK.has(program)) found.add('network');
    if (program === 'git') {
      const sub = gitSubcommand(args);
      if (GIT_NETWORK.has(sub)) found.add('network');
      const deletesRef = args.some((a) => /^(-[dDfmM]|--delete|--force|--move)$/.test(a));
      if (GIT_WRITES.has(sub) || ((sub === 'branch' || sub === 'tag') && deletesRef)) {
        found.add('git-writes');
      }
    }
    if (overwrites.some((target) => !NO_FILE.has(target.toLowerCase()))) found.add('deletes');
    if (root) {
      for (const word of [...args, ...overwrites]) {
        const named = pathOf(word, root);
        if (named === 'elsewhere' || (named !== null && !isInside(named, root))) {
          found.add('outside');
        }
      }
    }
  }
  return ORDER.filter((s) => found.has(s));
}
