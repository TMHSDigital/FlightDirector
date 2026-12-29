// The part of the Assistant's guard (assistant-guard.ts) that judges a shell command (#684, #724).
// A command that names AppData, or climbs with `..`, is refused unless every such word is shown to
// lead elsewhere. That is only tried for a small, strict part of each shell: plain words, quotes,
// `;`, `&&`, `||`, pipes, and redirects, a few known folders ($env:LOCALAPPDATA, ~), and programs
// known to use a word only as a path. Everything else (other variables, substitutions, blocks,
// inline code, a program that runs or builds what it is given) stays refused. So this can only let
// through what it has followed to the end; it is no reader of whole shells (shell-parts.ts is).
import path from 'node:path';
import { isInside } from './path-list.js';
import { runsInlineCode, runtimeName } from './permissions.js';
import { programBase, runsWhatItIsGiven, type Shell } from './shell-parts.js';

/** Why a shell command is refused, each said as it is: only the first reached the app's files. */
export const SHELL_REFUSALS = {
  data: "A shell command that reaches FlightDirector's own files is not the Assistant's to run. Use your tools for the app, or tell the user what to change in Settings.",
  appdata:
    'This command names AppData, where FlightDirector keeps its own files, in a way that cannot be checked, so it was refused. Name one full, literal path in another folder there, in a plain command: no variables, substitutions, or inline code.',
  up: "This command uses `..` in a way that cannot be followed for certain, and FlightDirector's own files are just above the Assistant's folder, so it was refused. Use the full path, or go to a folder outside AppData first with a literal cd.",
} as const;
export type ShellRefusal = keyof typeof SHELL_REFUSALS;

export interface ShellJudgement {
  refused: ShellRefusal | null;
  /** When not refused: full paths it relies on, `..` kept, still to be looked at on the disk. */
  paths: string[];
  /** Folders a cd or a `..` starts from, which must be there. */
  folders: string[];
}

/** A path or a command with one kind of slash and in one case, for looking a folder up in it. */
export const flat = (text: string) => text.replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();

/** The data folder's 8.3 short name starts with the first six letters of its name (FLIGHT~1). */
export function shortName(dataDir: string): string {
  return `${path
    .basename(dataDir)
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 6)
    .toLowerCase()}~`;
}

// Known folders, written into the text as one character each, which no command may hold itself.
const LOCAL = '\uE010';
const ROAMING = '\uE011';
const HOME = '\uE012';
const NOWHERE = '\uE013';
/** Its own folder, in a text being looked through. */
const OWN = '\uE014';
const PRIVATE = /[\uE000-\uF8FF]/;

const NAMES_DATA_UP = /(^|[\s"'=;|&(:,\\])\.\.([\s\\"';|&):,.]|$)/;

/** What in a text the guard looks for: the app's data by name, AppData at all, or a way up. */
function triggers(text: string, at: { dataDir: string; own: string }): Set<ShellRefusal> {
  const found = new Set<ShellRefusal>();
  // Its own folder, by its full name, is its own: taken out before anything else is looked for.
  // Only the folder itself: assistant.json and assistant-log.jsonl beside it start the same way
  // and are the app's.
  const own = flat(at.own).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const command = flat(text).replace(new RegExp(`${own}(?=$|[\\\\\\s"'\`;|&)<>,])`, 'g'), '<own>');
  // Quotes inside a name (App""Data) are taken out by the shell.
  const joined = command.replace(/["'`^]/g, '');
  const short = shortName(at.dataDir);
  if (command.includes(flat(at.dataDir)) || command.includes(short) || joined.includes(short)) {
    found.add('data');
  }
  if (
    joined.includes('appdata') ||
    // .NET's name for it (GetFolderPath('ApplicationData')), and the old junctions to it.
    joined.includes('applicationdata') ||
    /\\application\\? data/.test(joined)
  ) {
    found.add('appdata');
  }
  // From its own folder, the folder above is the app's data.
  if (
    /(^|[\s"'=;|&(])\.\.(\\|$|[\s"';|&)])/.test(command) ||
    command.includes('<own>\\..') ||
    command
      .replaceAll('<own>', OWN)
      .split(/[\s"'=;|&()<>,`]+/)
      .some((word) => climbsOut(word, at))
  ) {
    found.add('up');
  }
  return found;
}

/** A `..` further on in a word (`sub\..\..\x`) that leads from its own folder to the data. */
function climbsOut(word: string, at: { dataDir: string; own: string }): boolean {
  if (!word.includes('\\..')) return false;
  const rest = word.startsWith(OWN) ? word.slice(OWN.length + 1) : word;
  const full = path.resolve(at.own, rest);
  return isInside(full, at.dataDir) && !isInside(full, at.own);
}

interface Word {
  text: string;
  quoted: boolean;
}
interface Step {
  /** What joins it to the one before. */
  op: '' | ';' | '&&' | '||' | '|';
  /** NAME=value before the program, or a statement of its own. */
  assigns: { name: string; value: string }[];
  words: Word[];
  /** What a redirect reads or writes. */
  files: Word[];
}

/** Known folders as the shell names them. The variables' names are any case in PowerShell only. */
const KNOWN: Record<Shell, RegExp> = {
  bash: /^(?:\$(LOCALAPPDATA|APPDATA|HOME|USERPROFILE)(?!\w)|\$\{(LOCALAPPDATA|APPDATA|HOME|USERPROFILE)\})/,
  powershell:
    /^(?:\$env:(LOCALAPPDATA|APPDATA|USERPROFILE)(?![\w:])|\$\{env:(LOCALAPPDATA|APPDATA|USERPROFILE)\}|\$(HOME|null)(?![\w:]))/i,
};
const MARK: Record<string, string> = {
  LOCALAPPDATA: LOCAL,
  APPDATA: ROAMING,
  HOME,
  USERPROFILE: HOME,
  NULL: NOWHERE,
};

/** A command in the strict part of the shell this file reads, or null when it holds more. */
function readSteps(src: string, shell: Shell): Step[] | null {
  if (PRIVATE.test(src) || src.length > 20_000) return null;
  const ps = shell === 'powershell';
  // PowerShell takes typographic quotes and dashes for plain ones.
  if (ps && /[\u2013-\u2015\u2018-\u201E\u00A0`]/.test(src)) return null;
  const text = src.replace(/\r\n/g, '\n');
  const steps: Step[] = [];
  const fresh = (op: Step['op']): Step => ({ op, assigns: [], words: [], files: [] });
  let step = fresh('');
  let pos = 0;
  let toFile = false;
  const known = (): string | null => {
    const m = KNOWN[shell].exec(text.slice(pos, pos + 40));
    if (!m) return null;
    pos += m[0].length;
    return MARK[(m[1] ?? m[2] ?? m[3] ?? '').toUpperCase()] ?? null;
  };
  /** Ends a step; false when there was nothing where a command is due. */
  const end = (op: Step['op']): boolean => {
    if (toFile) return false;
    const empty = !step.words.length && !step.assigns.length;
    if (empty && step.files.length) return false;
    if (empty && (step.op === ';' || step.op === '')) {
      if (op !== ';') return false;
      return true;
    }
    if (empty) return false;
    steps.push(step);
    step = fresh(op);
    return true;
  };
  while (pos < text.length) {
    const c = text[pos] as string;
    const next = text[pos + 1];
    if (c === ' ' || c === '\t') {
      pos++;
      continue;
    }
    if (c === '\n' && /^[&|]/.test(step.op) && !step.words.length && !step.files.length) {
      // A line may end after && or a pipe.
      pos++;
      continue;
    }
    if (c === '\n' || c === ';') {
      if (!end(';')) return null;
      pos++;
      continue;
    }
    if (c === '&' && next === '&') {
      if (!end('&&')) return null;
      pos += 2;
      continue;
    }
    if (c === '|') {
      const or = next === '|';
      if (next === '&' || !end(or ? '||' : '|')) return null;
      pos += or ? 2 : 1;
      continue;
    }
    // `& "C:\...\python.exe" x.py`: PowerShell's way to run a quoted program.
    let called = false;
    if (ps && c === '&' && next === ' ' && !step.words.length) {
      called = true;
      pos++;
      while (text[pos] === ' ') pos++;
    }
    const redirect = /^(?:\d?>&\d|&>>?|[\d*]?>>?|<(?![<(&]))/.exec(text.slice(pos, pos + 5))?.[0];
    if (redirect && !called) {
      if (toFile || (ps && /[<]|&>/.test(redirect))) return null;
      pos += redirect.length;
      // 2>&1 names no file.
      toFile = !/>&\d$/.test(redirect);
      if (/^[|&(]/.test(text[pos] ?? '')) {
        if (toFile) return null;
      }
      continue;
    }
    // $env:APPDATA = 'D:\test', a statement of its own.
    if (ps && !step.words.length && !step.assigns.length) {
      const set =
        /^\$env:(\w+)[ \t]*=[ \t]*(?:'([^'\n$]*)'|"([^"\n$]*)"|([\w.:\\/-]+))[ \t]*(?=[;\n]|$)/i.exec(
          text.slice(pos),
        );
      if (set) {
        pos += set[0].length;
        step.assigns.push({
          name: (set[1] as string).toUpperCase(),
          value: set[2] ?? set[3] ?? set[4] ?? '',
        });
        continue;
      }
    }
    let word = '';
    let quoted = false;
    let bare = false;
    let assign: string | null = null;
    const from = pos;
    while (pos < text.length) {
      const d = text[pos] as string;
      if (/[\s;|&<>]/.test(d)) break;
      if (d === "'" || d === '"') {
        // PowerShell splits a word where a quote starts or ends inside it, some of the time.
        if (ps && (bare || quoted)) return null;
        quoted = true;
        pos++;
        for (;;) {
          const e = text[pos];
          if (e === undefined) return null;
          if (e === d) {
            pos++;
            break;
          }
          if (d === '"' && e === '$') {
            const folder = known();
            if (!folder) return null;
            word += folder;
            continue;
          }
          if (d === '"' && e === '`') return null;
          if (d === '"' && !ps && e === '\\') {
            const f = text[pos + 1] ?? '';
            word += /[$`"\\]/.test(f) ? f : `\\${f}`;
            pos += 2;
            continue;
          }
          word += e;
          pos++;
        }
        continue;
      }
      if (ps && quoted) return null;
      if (/[(){}`]/.test(d) || (d === '#' && pos === from) || (ps && d === '@')) return null;
      bare = true;
      if (d === '$') {
        const folder = known();
        if (!folder) return null;
        word += folder;
      } else if (d === '~' && pos === from) {
        if (!/^~(?=$|[\\/\s;|&])/.test(text.slice(pos, pos + 2))) return null;
        word += HOME;
        pos++;
      } else if (!ps && d === '\\') {
        const f = text[pos + 1];
        if (f === undefined) return null;
        if (f !== '\n') word += f;
        pos += 2;
      } else if (!ps && d === '=' && assign === null && !quoted && /^[A-Za-z_]\w*$/.test(word)) {
        assign = word;
        word += d;
        pos++;
      } else {
        word += d;
        pos++;
      }
    }
    if (pos === from) return null;
    if (toFile) {
      step.files.push({ text: word, quoted });
      toFile = false;
    } else if (
      assign !== null &&
      (!step.words.length || (step.words.length === 1 && step.words[0]?.text === 'export'))
    ) {
      step.assigns.push({ name: assign, value: word.slice(assign.length + 1) });
    } else {
      // A quoted word where a command is due is only a value in PowerShell.
      if (ps && quoted && !called && !step.words.length) return null;
      step.words.push({ text: word, quoted });
    }
  }
  if (toFile) return null;
  if (step.words.length || step.assigns.length) steps.push(step);
  else if (step.files.length || (step.op !== ';' && step.op !== '')) return null;
  return steps;
}

const set = (words: string) => new Set(words.split(' '));
/** Programs that only read what they are given, by its path. */
const READERS: Record<Shell, ReadonlySet<string>> = {
  bash: set(
    'cat head tail ls dir wc stat file du df diff cmp sort uniq cut tr nl tac md5sum sha256sum od column jq tree test grep rg find sed',
  ),
  powershell: set(
    'get-content gc cat type get-childitem gci ls dir select-string sls get-item gi test-path get-filehash head tail wc grep rg tree',
  ),
};
/** Programs that change files, by their path. */
const CHANGERS: Record<Shell, ReadonlySet<string>> = {
  bash: set('cp mv rm mkdir rmdir touch'),
  powershell: set(
    'copy-item copy cpi cp move-item move mi mv remove-item ri rm rmdir rd del erase mkdir md',
  ),
};
/**
 * What may follow a pipe: programs that take text and give text. In PowerShell a file command
 * after a pipe would take each line for a path.
 */
const FILTERS: Record<Shell, ReadonlySet<string>> = {
  bash: set('cat head tail wc sort uniq cut tr nl tac column jq grep rg sed'),
  powershell: set(
    'select-object select sort-object sort select-string sls measure-object measure where-object where format-table ft format-list fl out-string out-host out-null head tail wc grep rg',
  ),
};
/** Words that change what the shell's other words mean, or run or link what they are given. */
const NEVER = set(
  '. if then elif else fi for while until do done case esac select function coproc [[ ]] alias unalias unset export read readarray mapfile declare typeset local readonly let trap enable set shopt hash popd pushd dirs return break continue ln link mklink junction subst doskey awk gawk mawk nawk perl tar rsync robocopy xcopy forfeach forfiles make vim vi ed ex emacs env',
);
const HARMLESS = set('echo printf true false pwd exit date sleep whoami hostname');
const CDS = set('cd chdir set-location sl');
/** git's subcommands whose arguments are paths from where it runs. */
const GIT_PATHS = set(
  'status log diff show add ls-files blame shortlog clone worktree init rev-parse grep',
);
/** Options that read a list of paths, or start a program. */
const NEVER_OPTION =
  /^(--(pre|compress-program|files-from|files0-from|symbolic-link|link|file|ext-diff|open-files-in-pager|upload-pack|config|exec-path|git-dir|work-tree)\b|-(exec|execdir|ok|okdir|fprint|fprintf|fprint0|fls|files0-from)$)/;

/** Whether a sed script only prints, deletes, or replaces: no file, no program. */
const plainSed = (script: string) =>
  /^((\d+|\$)(,(\d+|\$))?)?[pdq]$/.test(script) ||
  /^s([/|#,])[^\n;{}]*\1[^\n;{}]*\1[gpI\d]*$/.test(script);

/** Where the first word that is searched for stands (grep, rg, Select-String), or -1. */
function patternAt(words: readonly Word[], from: number, shell: Shell): number {
  const name = programBase(words[from - 1]?.text ?? '');
  if (name === 'select-string' || name === 'sls') {
    const options = words.slice(from).map((w) => (w.quoted ? '' : w.text.toLowerCase()));
    if (
      options.some(
        (o) =>
          o.startsWith('-') &&
          !/^-(pattern|path|literalpath|simplematch|casesensitive|list|quiet|context|include|exclude|notmatch|allmatches|raw)$/.test(
            o,
          ),
      )
    ) {
      return -1;
    }
    const named = options.indexOf('-pattern');
    if (named >= 0) return from + named + 1;
    return options[0] && !options[0].startsWith('-') ? from : words[from]?.quoted ? from : -1;
  }
  if (name !== 'grep' && name !== 'rg') return -1;
  if (shell === 'powershell' && words.some((w) => w.quoted && w.text === '')) return -1;
  let first = -1;
  for (let i = from; i < words.length; i++) {
    const word = words[i]?.text ?? '';
    // -e, -f, and --files move the pattern elsewhere, or have none.
    if (/^-[ABCmgt]$/.test(word)) i++;
    else if (/^-[ABCm]\d+$/.test(word)) continue;
    else if (/^--(include|exclude|exclude-dir|glob|type|color|max-count)=/.test(word)) continue;
    else if (/^--(no-heading|line-number|ignore-case|hidden|color|count)$/.test(word)) continue;
    else if (word.startsWith('-')) {
      if (!/^-[rRnilLcowvEFPHhsaIqS]+$/.test(word)) return -1;
    } else if (first < 0) first = i;
  }
  return first;
}

/** Follows a command's words to where they lead, over the folders it may be in. */
class Follower {
  readonly paths = new Set<string>();
  readonly folders = new Set<string>();
  readonly #home: string | null;

  constructor(
    readonly shell: Shell,
    readonly at: { dataDir: string; own: string },
  ) {
    const parts = at.dataDir.split(/[\\/]/);
    const i = parts.findIndex((p) => p.toLowerCase() === 'appdata');
    this.#home = i > 1 ? parts.slice(0, i).join('\\') : null;
  }

  /** The full path a word names from `cwd` (null: not known), its `..` kept; null for no idea. */
  place(word: Word, cwd: string | null): string | null {
    let text = word.text;
    if (PRIVATE.test(text)) {
      if (!this.#home || PRIVATE.test(text.slice(1))) return null;
      // Bash splits an unquoted variable at the spaces in it.
      if (this.shell === 'bash' && !word.quoted && /\s/.test(this.#home)) {
        if (text[0] !== HOME) return null;
      }
      const base = {
        [LOCAL]: `${this.#home}\\AppData\\Local`,
        [ROAMING]: `${this.#home}\\AppData\\Roaming`,
        [HOME]: this.#home,
      }[text[0] as string];
      if (!base || !/^([\\/]|$)/.test(text.slice(1))) return null;
      text = base + text.slice(1);
    }
    text = text.replace(/\//g, '\\');
    if (this.shell === 'bash') text = text.replace(/^\\([A-Za-z])(?=\\|$)/, '$1:');
    if (!/^[A-Za-z]:(\\|$)/.test(text)) {
      if (!text || text.startsWith('\\') || cwd === null) return null;
      text = `${cwd}\\${text}`;
    } else if (text.length === 2 && word.text.length === 2 && /:$/.test(word.text)) {
      // A bare drive letter is that drive's own current folder.
      return null;
    }
    const [drive = '', ...rest] = text.split('\\');
    const parts: string[] = [];
    let wild = false;
    for (const part of rest) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (wild) return null;
      } else {
        const before = parts.length === 1 && parts[0]?.toLowerCase() === 'users';
        // Windows drops dots and spaces at a name's end, opens a stream after a colon, and gives
        // a long name a short one: any of them is another spelling.
        if (/[. ]$|^ |[:"<>|%$`[\]{}^]/.test(part) || PRIVATE.test(part)) return null;
        if (part.includes('~') && !(before && /^[^~]{1,8}~\d$/.test(part))) return null;
        if (/[*?]/.test(part)) {
          // `.*` may be `..`.
          if (part.startsWith('.')) return null;
          wild = true;
        }
      }
      parts.push(part);
    }
    return [drive, ...parts].join('\\');
  }

  /** Whether a full path leads elsewhere than the app's files, as written. */
  elsewhere(full: string): boolean {
    const wild = full.search(/[^\\]*[*?]/);
    const start = path.resolve(`${wild < 0 ? full : full.slice(0, wild)}\\`);
    if (isInside(start, this.at.own)) return true;
    if (isInside(start, this.at.dataDir) || isInside(this.at.dataDir, start)) return false;
    const base = path.basename(this.at.dataDir).toLowerCase();
    const apps = (part: string | undefined) =>
      part !== undefined && (part.startsWith(base) || part.startsWith('flightdirector'));
    const parts = [
      ...start.split('\\').filter(Boolean),
      ...(wild < 0 ? [] : full.slice(wild).split('\\')),
    ].map((p) => p.toLowerCase());
    return parts.every((part, i) => {
      if (part === 'application data' || part === 'applicationdata') return false;
      if (!part.includes('appdata')) return true;
      if (part !== 'appdata') return !/[*?]/.test(part);
      // Only a named folder below Local, LocalLow, or Roaming, and not one of the app's.
      const [kind = '', first, second] = parts.slice(i + 1);
      if (!/^(local|locallow|roaming)$/.test(kind) || !first || /[*?]/.test(first)) return false;
      if (first === 'programs' && (!second || /[*?]/.test(second))) return false;
      return !apps(first) && !apps(second);
    });
  }

  /**
   * Whether a word may take in the app's files with no name of theirs in it: a folder above them
   * (a search of the home folder reads them all), or a wildcard that starts from one.
   */
  mayTakeIn(word: Word, cwd: string | null): boolean {
    const given = word.text.replace(/^-[\w-]*=/, '');
    const magic = given.search(/[*?[]/);
    if (magic < 0 && given.startsWith('-')) return false;
    // The root of Git Bash's own tree, and its other ways to a drive.
    if (/^[\\/]+(proc|cygdrive|home|mnt|users|\.+|\?)?([\\/]|$)/i.test(given)) return true;
    if (magic < 0 && !/^[A-Za-z]:|^[\\/][A-Za-z]([\\/]|$)/.test(given) && !PRIVATE.test(given)) {
      return false;
    }
    const text = magic < 0 ? given : given.slice(0, magic).replace(/[^\\/]*$/, '');
    const from = text ? this.place({ ...word, text }, cwd) : cwd;
    if (from === null) return /^([\\/]|[A-Za-z]:)/.test(text) || PRIVATE.test(text);
    const start = path.resolve(`${from}\\`);
    if (isInside(start, this.at.own)) return false;
    return isInside(start, this.at.dataDir) || isInside(this.at.dataDir, start);
  }

  /** Notes what the disk must confirm of a full path. */
  note(full: string): void {
    this.paths.add(full);
    const parts = full.split('\\');
    parts.forEach((part, i) => {
      if (part === '..') this.folders.add(parts.slice(0, i).join('\\') || full);
    });
  }
}

/** Judges a Bash or PowerShell command of the Assistant's, as written (see checkOnDisk too). */
export function judgeShell(
  command: string,
  shell: Shell,
  at: { dataDir: string; own: string },
): ShellJudgement {
  const no = (refused: ShellRefusal): ShellJudgement => ({ refused, paths: [], folders: [] });
  const found = triggers(command, at);
  if (found.size === 0) return { refused: null, paths: [], folders: [] };
  if (found.has('data')) return no('data');
  // Said when it cannot be followed: what is in it, and the app's data only when it names that.
  const names = /(appdata|application data)["'}%]*\\+["']*(roaming\\+)?["']*(flight)/.test(
    flat(command),
  );
  const doubt = no(names ? 'data' : found.has('appdata') ? 'appdata' : 'up');

  const steps = readSteps(command, shell);
  if (!steps?.length) return doubt;
  const hits = (word: Word) =>
    /[\uE010\uE011]/.test(word.text) ||
    NAMES_DATA_UP.test(flat(word.text)) ||
    triggers(word.text, at).size > 0;

  // APPDATA set to a test folder for what it starts (never one the command then goes by).
  const assigns = steps.flatMap((s) => s.assigns);
  const carried = steps.some((s) => [...s.words, ...s.files].some(hits));
  if (assigns.length > 0) {
    const plain = assigns.every(
      ({ value }) => !PRIVATE.test(value) && !hits({ text: value, quoted: true }),
    );
    return plain && !carried ? { refused: null, paths: [], folders: [] } : doubt;
  }
  if (!carried) return doubt;
  // Its own folder in a command with `..`: something in it may go back there first.
  if (found.has('up') && flat(command).includes(flat(at.own))) return doubt;

  const follower = new Follower(shell, at);
  /** The folders it may be in by now; null among them for its start, which is not followed. */
  let now: (string | null)[] = [null];
  let before = now;
  let chained = false;
  let sure = true;
  let changed = false;
  /** Whether every use of a word leads elsewhere, noted for the disk. */
  const follows = (word: Word): boolean =>
    now.every((cwd) => {
      const full = follower.place(word, cwd);
      if (full === null || !follower.elsewhere(full)) return false;
      follower.note(full);
      return true;
    });

  for (const [i, step] of steps.entries()) {
    const { op, words, files } = step;
    if (op !== '&&' && op !== '|') {
      // Past a chain whose cd may not have run, it may be in either folder.
      if (chained) now = [...new Set([...before, ...now])];
      before = now;
      chained = false;
      sure = op !== '||';
    }
    const piped = op === '|' || steps[i + 1]?.op === '|';
    const program = words[0] as Word;
    const name = programBase(program.text);
    if (/[\s*?[\]]/.test(name) || PRIVATE.test(name)) return doubt;
    if (runsWhatItIsGiven(name) || NEVER.has(name)) return doubt;
    if (hits(program) && !follows(program)) return doubt;
    if (words.some((w) => NEVER_OPTION.test(w.text))) return doubt;
    if (files.some((f) => f.text !== NOWHERE && hits(f) && !follows(f))) return doubt;

    if (CDS.has(name)) {
      const args = words.slice(1);
      if (shell === 'powershell' && /^-(path|literalpath)$/i.test(args[0]?.text ?? ''))
        args.shift();
      const to = args[0];
      if (piped || files.length || args.length !== 1 || !to) return doubt;
      if (/^-|[*?]/.test(to.text)) return doubt;
      const next = now.map((cwd) => follower.place(to, cwd));
      if (hits(to) && next.some((full) => full === null || !follower.elsewhere(full))) return doubt;
      for (const full of next) {
        if (full === null) continue;
        if (hits(to)) follower.note(full);
        follower.folders.add(full);
      }
      const there = next.map((full) => (full === null ? null : path.resolve(`${full}\\`)));
      if (chained) before = [...before, ...now];
      if (op === '||') now = [...new Set([...now, ...there])];
      else now = there;
      // `a && cd b; c`: c may run without the cd. So may it when the folder may be gone by then.
      if (!sure || changed) chained = true;
      continue;
    }
    sure = false;

    const args = words.slice(1);
    // From a folder above the app's files, a command may take them in with no word of theirs.
    if (now.some((cwd) => cwd !== null && isInside(at.dataDir, cwd))) return doubt;
    if (args.some((w) => now.some((cwd) => follower.mayTakeIn(w, cwd)))) return doubt;
    const pipeline = [i];
    for (let j = i; steps[j]?.op === '|'; j--) pipeline.push(j - 1);
    for (let j = i + 1; steps[j]?.op === '|'; j++) pipeline.push(j);
    const inHit = pipeline.some((j) => steps[j]?.words.some(hits) || steps[j]?.files.some(hits));
    if (op === '|' && inHit && !FILTERS[shell].has(name)) return doubt;

    const reads = READERS[shell].has(name) || FILTERS[shell].has(name);
    if (!reads && !HARMLESS.has(name)) changed = true;
    // cp -s and -l make links.
    if (name === 'cp' && args.some((w) => /^-[a-zA-Z]*[sl]/.test(w.text)) && shell === 'bash') {
      return doubt;
    }
    const runtime = runtimeName(name);
    // Code on the command line or from a pipe is not read, and may put any path together.
    if (runtime && (!args.length || runsInlineCode(words.map((w) => w.text)))) return doubt;
    // PowerShell's own commands that are not listed may run, link, or rename anything.
    if (
      shell === 'powershell' &&
      /^[a-z]+-[a-z]+$/.test(name) &&
      !reads &&
      !CHANGERS[shell].has(name)
    ) {
      return doubt;
    }
    if (name === 'git' && args.some((w) => /^(-c|config)$/.test(w.text))) return doubt;
    if (!args.some(hits)) continue;

    let paths = args;
    if (name === 'git') {
      let at = 0;
      if (args[0]?.text === '-C' && args[1]) {
        // The rest is from that folder, so only the folder itself may climb.
        if (hits(args[1]) && !follows(args[1])) return doubt;
        if (args.slice(2).some(hits)) return doubt;
        continue;
      }
      while (/^(--no-pager|-P)$/.test(args[at]?.text ?? '')) at++;
      const sub = args[at]?.text ?? '';
      if (!GIT_PATHS.has(sub)) return doubt;
      paths = args.slice(at + 1);
      if (sub === 'grep') {
        const own = [{ text: 'grep', quoted: false }, ...paths];
        const pattern = patternAt(own, 1, 'bash');
        if (pattern > 0 && isBareWord(own[pattern]))
          paths = paths.filter((_, j) => j !== pattern - 1);
      }
    } else if (runtime) {
      // A script by its path, as unread as any script.
      if (!/^(python|py|node)$/.test(runtime) || args[0]?.text.startsWith('-')) return doubt;
    } else if (name === 'sed') {
      const at = args.findIndex((w) => !w.text.startsWith('-'));
      if (args.some((w) => w.text.startsWith('-') && !/^-[nEri]+$/.test(w.text))) return doubt;
      if (!plainSed(args[at]?.text ?? '')) return doubt;
      paths = args.slice(at + 1);
    } else if (name === 'grep' || name === 'rg' || name === 'select-string' || name === 'sls') {
      const pattern = patternAt(words, 1, shell);
      if (pattern > 0 && isBareWord(words[pattern]))
        paths = args.filter((_, j) => j !== pattern - 1);
    } else if (!READERS[shell].has(name) && !CHANGERS[shell].has(name)) {
      return doubt;
    }
    for (const word of paths) {
      if (!hits(word)) continue;
      if (word.text.startsWith('-') || (shell === 'powershell' && word.text.includes(',')))
        return doubt;
      if (!follows(word)) return doubt;
    }
  }
  return { refused: null, paths: [...follower.paths], folders: [...follower.folders] };
}

/** A word searched for that could be no path anywhere: letters, digits, and dashes. */
const isBareWord = (word: Word | undefined) => /^[\w -]+$/.test(word?.text ?? '');

/**
 * The rest of the judgement, which needs the disk: every folder a cd or a `..` goes through is
 * there, and every path still leads elsewhere once its links are followed.
 */
export async function checkOnDisk(
  judged: ShellJudgement,
  shell: Shell,
  at: { dataDir: string; own: string },
  real: (p: string) => Promise<string | null>,
  isFolder: (p: string) => Promise<boolean>,
): Promise<ShellRefusal | null> {
  if (judged.refused || (!judged.paths.length && !judged.folders.length)) return judged.refused;
  const [dataDir, own] = await Promise.all([real(at.dataDir), real(at.own)]);
  if (!dataDir || !own) return 'appdata';
  const follower = new Follower(shell, { dataDir, own });
  const there = await Promise.all(judged.folders.map((f) => isFolder(`${f}\\`)));
  if (there.includes(false)) return 'up';
  const checked = await Promise.all(
    judged.paths.map(async (full) => {
      const wild = full.search(/[^\\]*[*?]/);
      const [drive = '', ...parts] = (wild < 0 ? full : full.slice(0, wild)).split('\\');
      let here = `${drive}\\`;
      for (const part of parts.filter(Boolean)) {
        // `..` of a link is the folder above what it leads to.
        if (part === '..') here = path.dirname((await real(here)) ?? '');
        else here = path.join(here, part);
        if (here === '.') return 'up';
      }
      const found = await real(here);
      if (!found) return 'appdata';
      return follower.elsewhere(wild < 0 ? found : path.join(found, full.slice(wild)))
        ? null
        : 'data';
    }),
  );
  return checked.find((said) => said !== null) ?? null;
}
