// Copy diagnostics (docs/SPEC.md, Diagnostics): a short report for a bug report, built from the
// daemon's own state, with private details replaced by placeholders so it can be posted in public.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { format } from 'node:util';
import {
  type AssistantLevel,
  type DaemonErrors,
  type FlightInfo,
  FlightStatus,
  landingBranch,
  MAX_DIAGNOSTICS,
  type MissionInfo,
  MissionPhase,
  memberBranch,
  type Preflight,
  SIGN_IN_UNKNOWN,
  type SignInState,
  ToolName,
  type TraceLevel,
  timeLeft,
} from '@fd/shared';
import { runGh } from './gh.js';
import { gitEnv } from './git.js';
import { SLOW_HOOK_MS } from './hook-timing.js';
import { STALL_MS } from './stall-watch.js';
import type { TraceLine } from './trace.js';

/** The kinds of name the report replaces, each by its own placeholder (`<repo>`, `<branch>`). */
const NAME_KINDS = [
  'user',
  'host',
  'mission',
  'flight',
  'repo',
  'branch',
  'phone',
  'login',
] as const;
type NameKind = (typeof NAME_KINDS)[number];

/** What `redact` knows to be private, beyond what it recognizes by shape. */
export interface PrivateDetails {
  /** Secrets, replaced wherever they are: the daemon's token and each flight's hook token. */
  tokens: readonly string[];
  names: Readonly<Partial<Record<NameKind, readonly string[]>>>;
  /**
   * The daemon's own code folder. It is shown as `<app>` with the rest of the path kept, so a
   * stack trace still says which of the app's files it is in.
   */
  appDir?: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One pattern for any of `values`, the longest first so a name inside another never wins. */
const anyOf = (values: readonly string[]) =>
  [...values]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');

const DRIVE = String.raw`[A-Za-z]:[\\/]`;
/**
 * Where a path starts: a drive (`C:\`, `C:/`), a share (`\\server\`, `//server/`), a file URL, the
 * home folder (`~\`, `%USERPROFILE%\`), or an absolute path with forward slashes (`/c/Users/...`,
 * `/home/...`).
 */
const PATH_START = [
  String.raw`file:\/\/\/?(?:${DRIVE})?`,
  `(?<![A-Za-z0-9])${DRIVE}`,
  String.raw`\\\\[^\\/\s]+[\\/]`,
  String.raw`(?<![:/\w])\/\/[^/\s]+\/`,
  String.raw`~[\\/]`,
  String.raw`%[A-Za-z0-9_()]+%[\\/]`,
  String.raw`(?<![\w.:/<>-])\/[^\s/:*?"<>|]+\/`,
].join('|');
/**
 * A path runs to the end of its line, to a character no Windows file name can hold, or to where
 * the next path starts. Folder names hold spaces, quotes, commas, and brackets, so nothing less
 * is sure to take all of it; what follows a path on its line is lost with it.
 */
const PATH = new RegExp(String.raw`(?:${PATH_START})(?:(?!${DRIVE})[^:*?"<>|\r\n])*`, 'g');
/** Punctuation and spaces at the end of what PATH took, which are given back. */
const PATH_END = /[\s'`()[\]{},.;!=-]*$/;

/** The placeholders `redact` writes before it looks for names. */
const PLACEHOLDER = '<(?:app|path|url|token|id|email|ref|name|login|phone)>';

/**
 * Whether a long run of base64 or identifier characters looks random, not like words: it has a
 * digit, or its letters change case far more often than CamelCase does (a third of the time).
 */
function looksRandom(run: string): boolean {
  if (/\d/.test(run)) return true;
  const changes = run.match(/[a-z](?=[A-Z])|[A-Z](?=[a-z])/g)?.length ?? 0;
  return changes * 3 >= run.length;
}

/**
 * Whether a run is a path or a file name's slug, not a token (#679): split at `/`, `+`, `_`, and
 * `-` into three pieces or more, of which at least two thirds are words or numbers (`docs`,
 * `Spackle`, `2026`), and any other piece is short (`phase2a`). A token's pieces are long and mixed.
 */
function looksLikeSlug(run: string): boolean {
  const pieces = run.split(/[/+_-]+/).filter(Boolean);
  if (pieces.length < 3) return false;
  const word = (p: string) => /^(?:[a-z]+|[A-Z][a-z]*|[A-Z]+|\d+)$/.test(p);
  const words = pieces.filter(word).length;
  return words * 3 >= pieces.length * 2 && pieces.every((p) => word(p) || p.length <= 8);
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A piece of a path from this long goes when it looks random. */
const MIN_RANDOM_PIECE = 20;

/** The words of an identifier: `Physics`, `Ray`, `OS`; its digits are left out. */
const camelWords = (name: string) => name.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) ?? [];

/** Whether the words of an identifier are as long as real ones: a token's letters change case often. */
function realWords(words: readonly string[]): boolean {
  const letters = words.reduce((n, w) => n + w.length, 0);
  return words.length > 0 && words.every((w) => w.length > 1) && letters >= words.length * 4;
}

/**
 * Whether a run is a name from code made of several words (#725):
 * `PhysicsRayQueryParameters3D`, `Win32_PerfFormattedData_PerfOS_Processor`. Digits only end a
 * part of it, and words are told apart by case or `_` alone, so a token of one case, such as
 * base32, never counts.
 */
function looksLikeIdentifier(run: string): boolean {
  const parts = run.split('_').filter(Boolean);
  if (!parts.every((p) => /^[A-Za-z]+(?:\d{1,4}[A-Z]?)?$/.test(p))) return false;
  const words = parts.flatMap((p) => camelWords(p.replace(/\d+[A-Z]?$/, '')));
  return (
    words.length >= 3 && realWords(words) && words.every((w) => w.length < 4 || /[aeiouy]/i.test(w))
  );
}

/** Whether a run, or one piece of a path, is a secret as far as its look tells. */
function looksSecret(run: string): boolean {
  // An id is not a secret (#725); what stands around it is judged without it.
  const rest = run.replace(UUID, '');
  return (
    rest.length >= MIN_RANDOM_PIECE &&
    !/^[0-9a-f]{24,40}$/i.test(rest) &&
    !looksLikeSlug(rest) &&
    !looksLikeIdentifier(rest) &&
    looksRandom(rest)
  );
}

/** A plain word or name between two slashes of a path: `tasks`, `AppData`, `node_modules`. */
const plainPiece = (piece: string) =>
  piece
    .split(/[_-]+/)
    .filter(Boolean)
    .every(
      (p) =>
        /^(?:[A-Z]?[a-z]{2,}|[A-Z]{3,})$/.test(p) || (!/\d|\+/.test(p) && realWords(camelWords(p))),
    );

/**
 * A long run without its secrets (#725). A path is judged piece by piece, so one random folder
 * name does not take the rest with it: it is one when at least two of its pieces, and half of
 * them, are plain words, which base64 that holds slashes never comes near. Pieces that are not
 * plain and stand side by side are judged as one, since they may be such base64.
 */
function scrubRun(run: string): string {
  const body = run.replace(/=+$/, '');
  if (run.endsWith('==')) return looksRandom(run) ? '<token>' : run;
  const pieces = body.split('/');
  const named = pieces.filter(Boolean);
  const plain = named.filter(plainPiece).length;
  if (plain < 2 || plain * 2 < named.length) return looksSecret(body) ? '<token>' : run;
  const kept: string[] = [];
  let odd: string[] = [];
  const settle = () => {
    if (odd.length === 0) return;
    const joined = odd.join('/');
    if (looksSecret(joined)) kept.push('<token>');
    else kept.push(joined);
    odd = [];
  };
  for (const piece of pieces) {
    if (piece !== '' && !plainPiece(piece)) {
      odd.push(piece);
      continue;
    }
    settle();
    kept.push(piece);
  }
  settle();
  return kept.join('/') + run.slice(body.length);
}

/** A name that holds a secret: the word may end a longer name (`DB_PASSWORD`, `PGPASSWORD`,
 * `GITHUB_TOKEN`, `_authToken`, `--password`, `MYSQL_PWD`; not `$PWD`, the current folder). */
const SECRET_NAME = String.raw`(?:[A-Za-z0-9_-]*?(?:token|secret|password|passwd|(?:api|access|private)[_-]?key)|[A-Za-z0-9]+_pwd)`;

/**
 * How a secret is written in a command or a log line, each with what replaces it. One list for
 * scrubSecrets and redact, so the two cannot drift (#562).
 */
const CREDENTIALS: readonly [RegExp, string][] = [
  // NAME=value, NAME: value, "name": "value", $env:NAME = "value".
  [
    new RegExp(
      String.raw`(?<![A-Za-z0-9_-])(${SECRET_NAME})(["']?\s*[=:]\s*["']?)[^\s"',;&]+`,
      'gi',
    ),
    '$1$2<token>',
  ],
  // A flag and its value in quotes, with spaces in it.
  [
    /(--(?:token|secret|password|passwd|api[_-]?key|auth[_-]?token)[\s=]+(["']))(?:(?!\2)[^\r\n])+\2/gi,
    '$1<token>$2',
  ],
  // docker login -p, sshpass -p, and the value of gh secret set.
  [
    /(\b(?:sshpass|(?:docker|podman)(?:\.exe)?\s+login)\b[^\r\n|;&]*?\s-p\s*["']?)[^\s"']+/gi,
    '$1<token>',
  ],
  [
    /(\bgh(?:\.exe)?\s+secret\s+set\b[^\r\n|;&]*?\s(?:-b|--body)[\s=]+)(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi,
    '$1<token>',
  ],
  // A flag and its value after a space: --password hunter2, --token "abc".
  [
    /(--(?:token|secret|password|passwd|api[_-]?key|auth[_-]?token))(\s+["']?)(?!-)[^\s"',;&]+/gi,
    '$1$2<token>',
  ],
  // mysql's password joined to -p: mysql -u root -phunter2.
  [/(\bmysql(?:dump|admin)?(?:\.exe)?\b[^\r\n|;&]*?\s-p)(?=[^\s-])[^\s"',;&]+/gi, '$1<token>'],
  // Basic auth: the header, and curl's -u user:password.
  [/(Authorization:\s*Basic\s+)[A-Za-z0-9+/]+={0,2}/gi, '$1<token>'],
  [/((?:^|\s)(?:-u|--user)\s+["']?[^\s:"']+:)[^\s"']+/g, '$1<token>'],
];

function scrubCredentials(text: string): string {
  let out = text;
  for (const [rule, by] of CREDENTIALS) out = out.replace(rule, by);
  return out;
}

/**
 * `text` with only its secrets replaced (#517): the known tokens, a URL's user and password, a
 * bearer header, `token=` and the like (CREDENTIALS), GitHub and `sk-` keys, and long hex or
 * random base64. Paths and names stay: for what is kept on this PC, unlike the diagnostics report.
 */
export function scrubSecrets(text: string, known: readonly string[] = []): string {
  let out = text;
  const tokens = known.filter((t) => t.length >= 8);
  if (tokens.length) out = out.replace(new RegExp(anyOf(tokens), 'g'), '<token>');
  out = scrubCredentials(
    out
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gi, '$1<token>@')
      .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer <token>'),
  );
  return (
    out
      .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[a-z]-)[A-Za-z0-9_-]{8,}/g, '<token>')
      // From 48: a git commit's 40 stay, a 64-character token goes.
      .replace(/\b[0-9a-f]{48,}\b/gi, '<token>')
      // A commit (hex, at most 40) stays, and so do an id, a path, a name from code, and a dated
      // file name (#679, #725); other random runs go.
      .replace(/[A-Za-z0-9+/_-]{24,}={0,2}/g, scrubRun)
  );
}

/**
 * `text` with everything private replaced by a placeholder: the known secrets, paths, URLs,
 * anything shaped like a token (a bearer header, a GitHub or `sk-` key, an id, long hex or
 * base64), email addresses, git refs, and the known names. Pure. Where it cannot tell, it removes
 * more, not less.
 */
export function redact(text: string, details: PrivateDetails): string {
  let out = text;
  const tokens = details.tokens.filter((t) => t.length >= 8);
  if (tokens.length) out = out.replace(new RegExp(anyOf(tokens), 'g'), '<token>');

  if (details.appDir) {
    const dir = details.appDir.replace(/[\\/]+$/, '');
    const spellings = [
      pathToFileURL(dir).href,
      dir,
      dir.replaceAll('\\', '/'),
      dir.replaceAll('\\', '\\\\'),
    ];
    out = out.replace(new RegExp(anyOf(spellings), 'gi'), '<app>');
  }

  out = out
    // Remote URLs name the repo and its owner, and a URL can carry a token.
    .replace(/\b(?!file:)[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '<url>')
    .replace(/[\w.-]+@[\w.-]+:[^\s"'<>]+/g, '<url>')
    .replace(PATH, (found) => `<path>${PATH_END.exec(found)?.[0] ?? ''}`)
    .replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer <token>');
  out = scrubCredentials(out)
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-|xox[a-z]-)[A-Za-z0-9_-]{8,}/g, '<token>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<token>')
    .replace(/[A-Za-z0-9+/_-]{24,}={0,2}/g, (run) => (looksRandom(run) ? '<token>' : run))
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    // A tailnet login need not be an email (#476): user@github, or a tagged node's tag:name.
    .replace(/[\w.+-]+@[A-Za-z][\w-]*/g, '<login>')
    .replace(/\btag:[\w-]+/g, '<login>')
    // daemon.log's lines about a phone carry its name (phone-server.ts).
    .replace(/\bphone "(?:[^"\\\r\n]|\\.)*"/g, 'phone "<phone>"')
    .replace(/\brefs\/[^\s"'<>:]+/g, '<ref>')
    .replace(
      /\b(branch(?:es)?|ref|remote|tag)(\s+(?:named\s+)?)(['"`])[^'"`\r\n]+\3/gi,
      '$1$2$3<name>$3',
    );

  const kinds = new Map<string, NameKind>();
  // Every way a name may be written: lower case alone misses one whose letters change length when
  // folded, as the Turkish İ does ("İlker" lowers to i plus a combining dot), so the name is never
  // found as written (#597). Each spelling is looked up by its own lower case.
  const spellings = new Set<string>();
  for (const kind of NAME_KINDS) {
    for (const name of details.names[kind] ?? []) {
      const written = name.trim().normalize('NFC');
      // One character says nothing about anyone, and would be replaced all over the text.
      if (written.length < 2) continue;
      for (const s of [
        written,
        written.toLowerCase(),
        written.toUpperCase(),
        written.toLocaleLowerCase('tr'),
        written.toLocaleUpperCase('tr'),
      ]) {
        spellings.add(s);
        if (!kinds.has(s.toLowerCase())) kinds.set(s.toLowerCase(), kind);
      }
    }
  }
  if (kinds.size === 0) return out;
  // A name counts where it stands by itself, not inside a longer word ("shop" in "workshop"),
  // and the placeholders put in above are stepped over, so a flight called "path" leaves them be.
  const names = new RegExp(
    `${PLACEHOLDER}|(?<![A-Za-z0-9])(?:${anyOf([...spellings])})(?![A-Za-z0-9])`,
    'giu',
  );
  return out.replace(names, (found) => {
    const kind = kinds.get(found.toLowerCase());
    return kind ? `<${kind}>` : found;
  });
}

/** The last part of a path written with either slash. */
const baseName = (p: string) => path.win32.basename(p.replace(/[\\/]+$/, ''));

/** The private names and secrets the daemon knows of, for `redact`. */
export function privateDetails(known: {
  tokens: readonly string[];
  flights: readonly FlightInfo[];
  missions: readonly Pick<MissionInfo, 'name' | 'base' | 'repo' | 'plan' | 'started'>[];
  user: string;
  home: string;
  host: string;
  appDir?: string;
  /** The paired phones: their names and tailnet logins (#476). */
  phones?: readonly { name: string; login: string }[];
}): PrivateDetails {
  const names: Record<NameKind, string[]> = {
    user: [known.user, baseName(known.home)],
    host: [known.host],
    mission: [],
    flight: [],
    repo: [],
    branch: [],
    phone: (known.phones ?? []).map((p) => p.name),
    login: (known.phones ?? []).map((p) => p.login),
  };
  for (const f of known.flights) {
    if (f.name) names.flight.push(f.name);
    names.repo.push(baseName(f.cwd));
    if (f.worktree) {
      names.repo.push(baseName(f.worktree.repo), baseName(f.worktree.path));
      names.branch.push(f.worktree.branch, ...(f.worktree.base ? [f.worktree.base] : []));
    }
    if (f.constellation) names.mission.push(f.constellation.name);
  }
  for (const m of known.missions) {
    const members = [...(m.plan?.members ?? []), ...m.started].map((member) => member.name);
    names.mission.push(m.name);
    names.flight.push(...members);
    names.repo.push(baseName(m.repo));
    names.branch.push(
      m.base,
      landingBranch(m.name),
      ...members.map((n) => memberBranch(m.name, n)),
    );
  }
  return { tokens: known.tokens, names, ...(known.appDir ? { appDir: known.appDir } : {}) };
}

/** A daemon message kept for the report. */
export interface LoggedError {
  at: number;
  text: string;
  /** console.error or console.warn; an error unless said. */
  level?: 'error' | 'warn';
}

const MAX_ERRORS = 10;
const MAX_ERROR_LINES = 6;
const MAX_ERROR_CHARS = 1000;
/** The most of one error the report holds, so ten of them stay under the protocol's 20,000. */
const MAX_REPORT_ERROR = 1500;

/** The daemon's last errors and warnings, in memory: this run's only (daemon.log has the rest). */
export class ErrorLog {
  readonly #entries: LoggedError[] = [];
  readonly #now: () => number;
  /** Errors (not warnings) since the daemon started, and how many of them the user has seen (#524). */
  #errors = 0;
  #seen = 0;
  readonly #listeners: (() => void)[] = [];

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Keep a message: its first lines only, so a long stack does not fill the report. */
  add(text: string, level: 'error' | 'warn' = 'error'): void {
    const short = text.split(/\r?\n/).slice(0, MAX_ERROR_LINES).join('\n');
    this.#entries.push({ at: this.#now(), text: short.slice(0, MAX_ERROR_CHARS), level });
    if (this.#entries.length > MAX_ERRORS) this.#entries.shift();
    if (level !== 'error') return;
    this.#errors += 1;
    this.#changed();
  }

  /** Errors since the daemon started that the user has not seen in Settings, Logs (#524). */
  unseen(): number {
    return this.#errors - this.#seen;
  }

  /** The user opened the list: what is there now no longer counts. */
  markSeen(): void {
    if (this.#seen === this.#errors) return;
    this.#seen = this.#errors;
    this.#changed();
  }

  /** Called whenever the unseen count changes. */
  onChange(listener: () => void): void {
    this.#listeners.push(listener);
  }

  #changed(): void {
    for (const listener of this.#listeners) {
      try {
        listener();
      } catch {
        // A listener that fails must not stop the error from being kept.
      }
    }
  }

  /** Oldest first. */
  list(): LoggedError[] {
    return [...this.#entries];
  }

  /**
   * Also keep whatever `target.error` and `target.warn` print from now on, and hand each to
   * `also` (the detailed trace, #466) as its method and text.
   */
  capture(
    target: Pick<Console, 'error' | 'warn'>,
    also?: (method: 'error' | 'warn', text: string) => void,
  ): void {
    for (const method of ['error', 'warn'] as const) {
      const print = target[method].bind(target);
      target[method] = (...args: unknown[]) => {
        try {
          const text = format(...args);
          this.add(text, method);
          also?.(method, text);
        } catch {
          // Keeping it failed; printing it matters more.
        }
        print(...args);
      };
    }
  }
}

/** The version in what `git --version` or `gh --version` prints, or null. */
export function parseToolVersion(stdout: string): string | null {
  return /\bversion\s+(\d+(?:\.[0-9A-Za-z]+)*)/.exec(stdout)?.[1] ?? null;
}

/**
 * The version of `git` or `gh`: one fixed read-only query, `--version`. `claude` and `curl` are
 * never run for this (CLAUDE.md, no arbitrary command execution), so the report only says whether
 * they were found.
 */
export async function toolVersion(tool: 'git' | 'gh'): Promise<string | null> {
  if (tool === 'gh') {
    const { err, stdout } = await runGh(['--version'], { timeout: 5_000 });
    return err ? null : parseToolVersion(stdout);
  }
  return new Promise((resolve) => {
    execFile(
      tool,
      ['--version'],
      { encoding: 'utf8', timeout: 5_000, windowsHide: true, env: gitEnv() },
      (err, stdout) => resolve(err ? null : parseToolVersion(stdout)),
    );
  });
}

/** "3 (working 2, idle 1)" in the order of `order`, or "0". */
function tally<T extends string>(values: readonly T[], order: readonly T[]): string {
  const parts = order
    .map((v) => [v, values.filter((x) => x === v).length] as const)
    .filter(([, n]) => n > 0)
    .map(([v, n]) => `${v} ${n}`);
  return parts.length ? `${values.length} (${parts.join(', ')})` : '0';
}

function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** Which of the app's features are in use: levels and counts only, never a path or a name (#523). */
export interface FeatureFacts {
  assistant: { on: boolean; level: AssistantLevel; repeatMinutes: number | null };
  phone: { on: boolean; paired: number };
  /** Detailed logging's level, and whether it includes content. */
  logging: { level: TraceLevel; content: boolean };
  /** Whether the user chose a worktree folder (its path is never said). */
  worktreeFolder: boolean;
  launches: number;
  goalTemplates: number;
  quickActions: number;
}

/** "Features: Assistant on (Limited), repeat every 15 min, device access on (2 paired), ..." */
export function featuresLine(f: FeatureFacts): string {
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const parts = [
    f.assistant.on
      ? `Assistant on (${f.assistant.level === 'full' ? 'Full' : 'Limited'})`
      : 'Assistant off',
    f.assistant.repeatMinutes === null
      ? 'no repeat'
      : `repeat every ${f.assistant.repeatMinutes} min`,
    f.phone.on ? `device access on (${f.phone.paired} paired)` : 'device access off',
    f.logging.level === 'off'
      ? 'detailed logging off'
      : `detailed logging ${f.logging.level}${f.logging.content ? ' with content' : ''}`,
    f.worktreeFolder ? 'worktree folder chosen' : 'worktree folder default',
    count(f.launches, 'saved launch', 'saved launches'),
    count(f.goalTemplates, 'own goal template'),
    count(f.quickActions, 'own quick action'),
  ];
  return `Features: ${parts.join(', ')}`;
}

/** Everything the report says. Only `errors` is free text; the rest is counts and fixed words. */
export interface DiagnosticsFacts {
  /** The app's version, from Electron main; null when the daemon was started without it. */
  appVersion: string | null;
  /** The Windows edition, build, and CPU kind: "Windows 11 Pro 10.0.26100 x64". */
  system: string;
  node: string;
  preflight: Preflight;
  versions: { git: string | null; gh: string | null };
  flights: readonly Pick<FlightInfo, 'status' | 'exit' | 'hooksMissing'>[];
  missions: readonly Pick<MissionInfo, 'phase'>[];
  errors: readonly LoggedError[];
  uptimeMs: number;
  details: PrivateDetails;
  /** Claude Code's sign-in as last read: never a token, an email, or an organization. */
  signIn?: SignInState;
  /** When the report is made, for the time left on the sign-in. */
  now?: number;
  /** The recent detailed trace, while detailed logging is on (#406). */
  trace?: readonly TraceLine[];
  /**
   * How the daemon before this one ended, when Electron main restarted it in this app session
   * (#470): when, its exit code, and its last lines. Free text, so it goes through `redact`.
   */
  previousRun?: string;
  /** Which features are in use (#523). */
  features?: FeatureFacts;
  /** Hooks the daemon was slow to answer this run (#522): event names and times only. */
  slowHooks?: { slow: number; slowest: readonly { event: string; ms: number }[] };
  /** Stalls of the daemon's event loop this run (#549): how many, and the longest. */
  stalls?: { count: number; longestMs: number };
}

/** "Daemon stalls: none past 1000 ms", or how many and the longest (#549). */
export function stallsLine(stalls: NonNullable<DiagnosticsFacts['stalls']>): string {
  if (stalls.count === 0) return `Daemon stalls: none past ${STALL_MS} ms`;
  return `Daemon stalls: ${stalls.count} past ${STALL_MS} ms; longest ${stalls.longestMs} ms (daemon.log says what was in progress)`;
}

/** "none", or "3 past 500 ms; slowest PreToolUse 2400 ms, Stop 700 ms". */
export function slowHooksLine(hooks: NonNullable<DiagnosticsFacts['slowHooks']>): string {
  if (hooks.slow === 0) return `Slow hook answers: none past ${SLOW_HOOK_MS} ms`;
  const slowest = hooks.slowest.map((h) => `${h.event} ${h.ms} ms`).join(', ');
  return `Slow hook answers: ${hooks.slow} past ${SLOW_HOOK_MS} ms; slowest ${slowest}`;
}

/** "signed in (claude.ai, firstParty), ends in 3 days", "not signed in", or "not known". */
export function signInLine(state: SignInState, now: number): string {
  if (!state.known) return 'not known';
  if (!state.loggedIn) return 'not signed in';
  const how = [state.method, state.provider].filter(Boolean).join(', ');
  const left = state.expiresAt === null ? null : state.expiresAt - now;
  const ends = left === null ? '' : left <= 0 ? ', ended' : `, ends in ${timeLeft(left)}`;
  return `signed in${how ? ` (${how})` : ''}${ends}`;
}

/** The report as text. Every free-text line in it has been through `redact`. */
export function diagnosticsReport(facts: DiagnosticsFacts): string {
  const { preflight, versions, flights, details } = facts;
  const clean = (text: string) => redact(text, details);
  const programs = ToolName.options.map((tool) => {
    if (preflight.missing.includes(tool)) return `${tool} not found`;
    const version = tool === 'git' || tool === 'gh' ? versions[tool] : null;
    return version ? `${tool} ${clean(version)}` : `${tool} found`;
  });
  const running = flights.filter((f) => f.exit === null);
  const unhooked = running.filter((f) => f.hooksMissing).length;
  const hooks = [
    `${running.length} running flight${running.length === 1 ? '' : 's'}`,
    `${unhooked} with no hook event yet`,
    ...(preflight.missing.includes('curl') ? ['SessionStart cannot arrive without curl'] : []),
  ];
  const version = facts.appVersion && /^\d+\.\d+\.\d+$/.test(facts.appVersion);
  const lines = [
    'FlightDirector diagnostics',
    `App: ${version ? facts.appVersion : 'unknown version'}`,
    `System: ${clean(facts.system)}, Node ${clean(facts.node)}`,
    `Programs: ${programs.join(', ')}`,
    `Hooks: ${hooks.join(', ')}`,
    `Claude Code sign-in: ${clean(signInLine(facts.signIn ?? SIGN_IN_UNKNOWN, facts.now ?? Date.now()))}`,
    `Flights: ${tally(
      flights.map((f) => f.status),
      FlightStatus.options,
    )}`,
    `Missions: ${tally(
      facts.missions.map((m) => m.phase),
      MissionPhase.options,
    )}`,
    `Daemon: running for ${duration(facts.uptimeMs)}`,
    ...(facts.features ? [featuresLine(facts.features)] : []),
    ...(facts.slowHooks ? [slowHooksLine(facts.slowHooks)] : []),
    ...(facts.stalls ? [stallsLine(facts.stalls)] : []),
    // The error that brought the last daemon down is not this one's: Electron main passed it on.
    ...(facts.previousRun
      ? [
          `Daemon restarted in this app session; the one before ended ${clean(facts.previousRun)
            .slice(0, MAX_REPORT_ERROR)
            .replaceAll('\n', '\n  ')}`,
        ]
      : []),
    facts.errors.length
      ? `Last daemon errors (${facts.errors.length}, oldest first):`
      : 'Last daemon errors: none since the daemon started',
    ...facts.errors.map(
      // Cut again: a placeholder can be longer than what it stands for.
      (e) =>
        `- ${new Date(e.at).toISOString()} ${clean(e.text).slice(0, MAX_REPORT_ERROR).replaceAll('\n', '\n  ')}`,
    ),
  ];
  const footer = 'Paths, names, and tokens were replaced by placeholders such as <path>.';
  // The trace gets what room is left (#475): its newest events, as many as fit.
  const trace = facts.trace ?? [];
  const room = MAX_DIAGNOSTICS - [...lines, footer].join('\n').length - 120;
  const kept: string[] = [];
  let used = 0;
  for (let i = trace.length - 1; i >= 0; i--) {
    const l = trace[i] as TraceLine;
    const line = clean(
      `- ${new Date(l.t).toISOString()} ${l.lvl} ${l.proc} ${l.c} ${l.e}${l.id ? ` ${JSON.stringify(l.id)}` : ''}${l.d !== undefined ? ` ${JSON.stringify(l.d)}` : ''}`,
    ).slice(0, MAX_REPORT_ERROR);
    if (used + line.length + 1 > room) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  if (trace.length) {
    const events = `${trace.length} event${trace.length === 1 ? '' : 's'}`;
    lines.push(
      kept.length === trace.length
        ? `Recent trace (${events}):`
        : `Recent trace (${events}, the newest ${kept.length} shown):`,
      ...kept,
    );
  }
  // Never past what the protocol takes, whatever the parts above came to.
  return [...lines, footer].join('\n').slice(0, MAX_DIAGNOSTICS);
}

/** What main.ts gives the server for the report; the server adds its token, flights, and missions. */
export interface DiagnosticsSource {
  appVersion: string | null;
  errors: ErrorLog;
  startedAt: number;
  versionOf: (tool: 'git' | 'gh') => Promise<string | null>;
  appDir?: string;
  /** How the daemon before this one ended, from Electron main (FD_PREVIOUS_RUN, #470). */
  previousRun?: string | null;
}

/** The signed-in user's name; empty where the system has none (the home folder still names it). */
function userName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}

/** What is private on this PC, to take out of what the daemon shows of itself. */
function detailsFor(
  source: Pick<DiagnosticsSource, 'appDir'>,
  state: {
    tokens: readonly string[];
    flights: readonly FlightInfo[];
    missions: readonly MissionInfo[];
    phones?: readonly { name: string; login: string }[];
  },
): PrivateDetails {
  return privateDetails({
    tokens: state.tokens,
    flights: state.flights,
    missions: state.missions,
    user: userName(),
    home: os.homedir(),
    host: os.hostname(),
    ...(source.appDir ? { appDir: source.appDir } : {}),
    ...(state.phones ? { phones: state.phones } : {}),
  });
}

/**
 * The daemon's last errors and warnings for Settings, Logs (#524), newest first, redacted as Copy
 * diagnostics is, with how many errors the user has not seen.
 */
export function daemonErrors(
  source: Pick<DiagnosticsSource, 'errors' | 'appDir'>,
  state: Parameters<typeof detailsFor>[1],
): DaemonErrors {
  const details = detailsFor(source, state);
  return {
    unseen: source.errors.unseen(),
    errors: source.errors
      .list()
      .reverse()
      .map((e) => ({
        at: e.at,
        level: e.level ?? 'error',
        // Cut again: a placeholder can be longer than what it stands for.
        text: redact(e.text, details).slice(0, MAX_REPORT_ERROR),
      })),
  };
}

/** The report for this daemon, now. Only the two `--version` queries are run, for tools found. */
export async function daemonDiagnostics(
  source: DiagnosticsSource,
  state: {
    tokens: readonly string[];
    flights: readonly FlightInfo[];
    missions: readonly MissionInfo[];
    preflight: Preflight;
    signIn?: SignInState;
    trace?: readonly TraceLine[];
    phones?: readonly { name: string; login: string }[];
    features?: FeatureFacts;
    slowHooks?: DiagnosticsFacts['slowHooks'];
    stalls?: DiagnosticsFacts['stalls'];
  },
  now: number = Date.now(),
): Promise<string> {
  const found = (tool: 'git' | 'gh') =>
    state.preflight.missing.includes(tool) ? null : source.versionOf(tool).catch(() => null);
  const [git, gh] = await Promise.all([found('git'), found('gh')]);
  return diagnosticsReport({
    appVersion: source.appVersion,
    system: `${os.version()} ${os.release()} ${os.arch()}`,
    node: process.versions.node,
    preflight: state.preflight,
    versions: { git, gh },
    flights: state.flights,
    missions: state.missions,
    errors: source.errors.list(),
    uptimeMs: now - source.startedAt,
    ...(state.signIn ? { signIn: state.signIn } : {}),
    ...(state.trace?.length ? { trace: state.trace } : {}),
    ...(source.previousRun ? { previousRun: source.previousRun } : {}),
    ...(state.features ? { features: state.features } : {}),
    ...(state.slowHooks ? { slowHooks: state.slowHooks } : {}),
    ...(state.stalls ? { stalls: state.stalls } : {}),
    now,
    details: detailsFor(source, state),
  });
}
