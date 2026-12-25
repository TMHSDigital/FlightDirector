// What is said aloud of a permission card or a question (docs/SPEC.md, Connected apps, Answering
// by voice; #712). FlightDirector writes the sentence here, in code, and the app reads it out as
// it is. The warnings come first and are worked out from the whole call, never from the shortened
// text of the card, and Claude's own description of the call is never said: the flight wrote it.
import path from 'node:path';
import type { BashSignal, QuestionCard } from '@fd/shared';
import { type CommandRead, gitCommand, pushOf, readCommand, type Step } from './bash-signals.js';
import { scrubSecrets } from './diagnostics.js';
import { relativeBelow } from './path-list.js';
import { oneLine, runsInlineCode, runtimeName, SHELL_TOOLS, showHidden } from './permissions.js';
import { ANY, MANY, runsWhatItIsGiven } from './shell-parts.js';
import { EDIT_TOOLS } from './touched.js';

type Input = Record<string, unknown> | undefined;

/** What is said of a call, but for whose it is: a flight can be renamed while its card waits. */
export interface CardSpeech {
  /** After "wants to". Null for a plan, which is read on the screen. */
  what: string | null;
  signals: BashSignal[];
  /** The careful words, said before anything else, or ''. */
  careful: string;
  /** Said last. */
  after: string;
  /** Not all of the call is in the sentence. */
  cut: boolean;
  /** It runs a plain removal (rm and the like), which Claude Code may ask about for two minutes. */
  removes: boolean;
  /** The whole call on one line, when it is short enough to be read out. */
  full: string | null;
}

/** The longest call that is read out whole. */
const MAX_FULL = 1000;
const MAX_STEP = 90;
const MAX_TARGET = 80;
const MAX_NAMED = 3;
/** No more of a text is looked at than this: the longest that is said is far shorter. */
const MAX_HEARD = 2000;
const UNKNOWN = 'something only the shell knows';

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Text of the flight's, to be heard inside a sentence of FlightDirector's: on one line, without
 * secrets, and with no end of a sentence in it, so it cannot sound like the next one.
 */
function heard(raw: string): string {
  const line = scrubSecrets(showHidden(raw.slice(0, MAX_HEARD)))
    .replaceAll('<token>', 'a secret')
    .replace(/\[U\+[0-9A-F]{4,6}\]/g, ' a hidden character ')
    .replaceAll(ANY, ` ${UNKNOWN} `)
    .replaceAll(MANY, ` ${UNKNOWN} `)
    .replace(/[\u3002\uFF0E\uFF01\uFF1F\uFF61\u2026\u203D\uFF1A\uFF1B]/g, ', ')
    .replace(/[.!?;:]+(?=\s|$)/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
  return line.replace(/^[\s,]+|[\s,]+$/g, '');
}

/** The start of a text at a word's end, and whether any of it is missing. */
function clip(value: string, max: number): { said: string; cut: boolean } {
  if (value.length <= max) return { said: value, cut: false };
  const start = value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');
  return { said: `${start.replace(/\s+\S*$/, '').replace(/[\s,]+$/, '')} and so on`, cut: true };
}

const list = (items: readonly string[], last = 'and'): string =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${last} ${items.at(-1)}`;

const PLAIN_DELETES = new Set(
  'rm rmdir rd del erase unlink shred rimraf remove-item ri'.split(' '),
);
/** Words that are only signs, and would be lost to the ear. */
const SIGNS: [RegExp, string][] = [
  [/^\.[\\/]?$/, 'this whole folder'],
  [/^\.\.[\\/]?$/, 'the folder above'],
  [/^(\.[\\/])?\*$/, 'everything in this folder'],
  [/^[\\/]\*?$/, 'the whole disk'],
  [/^~[\\/]?\*?$/, 'your home folder'],
];
function target(word: string): string {
  const drive = /^([a-z]):[\\/]?\*?$/i.exec(word) ?? /^\/([a-z])\/?$/i.exec(word);
  if (drive) return `drive ${drive[1]?.toUpperCase()}`;
  return SIGNS.find(([sign]) => sign.test(word))?.[1] ?? word;
}
/** The same in a command that is said word for word. */
const word = (a: string) => a.replace(/^(\.{1,2})$/, (dots) => (dots === '.' ? 'dot' : 'dot dot'));

/** A command's words to be said, without the secrets that only its options give away. */
function wordsOf(program: string, args: readonly string[]): string {
  const line = args.join(' ');
  const flag =
    program === 'sshpass' || (/^(docker|podman)$/.test(program) && /\blogin\b/.test(line))
      ? /^-p$/
      : program === 'gh' && /^secret set\b/.test(line)
        ? /^(-b|--body)$/
        : /^--(token|secret|password|passwd|api[_-]?key|auth[_-]?token)$/i;
  return args.map((a, i) => (flag.test(args[i - 1] ?? '') ? '<token>' : word(a))).join(' ');
}

/** Said only when there is nothing else to say. */
const QUIET = new Set(
  'cd pushd popd echo printf true set export sleep pwd write-host write-output'.split(' '),
);

/** One command as something a flight wants to do. */
function stepText({ program, args }: Step): { said: string; cut: boolean } {
  const switches = /^(del|erase|rd|rmdir)$/.test(program) ? /^(-|\/[a-z]$)/i : /^-/;
  const named = args.filter((a) => !switches.test(a));
  if (PLAIN_DELETES.has(program)) {
    if (named.length === 0) return { said: 'delete what it is given', cut: true };
    const shown = named.slice(0, MAX_NAMED).map((a) => clip(heard(target(a)), MAX_TARGET));
    const more = named.length - shown.length;
    const all = [...shown.map((t) => t.said), ...(more > 0 ? [`${more} more`] : [])];
    return { said: `delete ${list(all)}`, cut: more > 0 || shown.some((t) => t.cut) };
  }
  if (program === 'git') {
    const { sub, rest } = gitCommand(args);
    if (sub === 'push') {
      const push = pushOf(rest);
      const at = push.remote ? heard(push.remote) : '';
      const sends = [
        `${push.force ? 'force push' : 'push'} ${at ? `to ${at}` : 'with git'}`,
        ...(push.sent.length > 0 ? [`branch ${list(push.sent.map(heard))}`] : []),
        ...(push.tags ? ['with tags'] : []),
      ].join(', ');
      const deletes = `delete ${list(push.deleted.map(heard))} at ${at || 'the remote'}`;
      const all =
        push.deleted.length === 0 ? [sends] : push.sent.length === 0 ? [deletes] : [deletes, sends];
      return clip(all.join(', and '), 2 * MAX_STEP);
    }
    if (sub === 'commit') {
      const at = rest.findIndex((a) => /^(-[a-z]*m|--message)$/.test(a));
      const message = at < 0 ? '' : heard((rest[at + 1] ?? '').split('\n')[0] ?? '');
      const known = message && !message.includes(UNKNOWN);
      const amend = rest.includes('--amend') ? 'amend the last git commit' : 'make a git commit';
      return { said: known ? `${amend}, ${clip(message, MAX_STEP).said}` : amend, cut: false };
    }
    const { said, cut } = clip(heard(`git ${sub} ${wordsOf('git', rest)}`), MAX_STEP);
    return { said: `run ${said}`, cut };
  }
  if (runtimeName(program) && runsInlineCode([program, ...args])) {
    return { said: `run ${program} code that is written into the command`, cut: true };
  }
  const { said, cut } = clip(heard(`${program} ${wordsOf(program, args)}`), MAX_STEP);
  return { said: `run ${said || 'a command'}`, cut };
}

/** A command as what it does: each step in words, or how many there are and the ones that matter. */
function commandText(read: CommandRead, root?: string): { said: string; cut: boolean } {
  const risky = (s: Step) => s.signals.some((x) => x !== 'network');
  const given = read.steps.filter((s) => !s.within && (!s.inner || risky(s)));
  // `bash -c "rm x"` is said as what it runs, but not what runs on another computer.
  const real = given.filter(
    (s) => !runsWhatItIsGiven(s.program) || /^(ssh|cmd)$/.test(s.program) || s === given.at(-1),
  );
  const loud = real.filter((s) => !QUIET.has(s.program) || risky(s));
  const files = read.overwrites.map((f) => place(f, root));
  const added = read.appends.map((f) => place(f, root));
  const writes = [
    ...(files.length > 0 ? [`write over ${list(files.slice(0, 2).map((f) => f.said))}`] : []),
    ...(added.length > 0 ? [`add to ${list(added.slice(0, 2).map((f) => f.said))}`] : []),
  ];
  const admin = read.steps.some((s) => /^(sudo|doas|runas)$/.test(s.program))
    ? ', as administrator'
    : '';
  const steps = loud.length > 0 || writes.length > 0 ? loud : real;
  const said = new Map<string, { said: string; cut: boolean; signals: BashSignal[] }>();
  for (const step of steps) {
    const one = stepText(step);
    const was = said.get(one.said);
    said.set(one.said, { ...one, signals: [...step.signals, ...(was?.signals ?? [])] });
  }
  const all = [...said.values()];
  const cutFiles =
    read.more || files.length > 2 || added.length > 2 || [...files, ...added].some((f) => f.cut);
  if (all.length <= MAX_NAMED) {
    const parts = [...all.map((s) => s.said), ...writes];
    return {
      said: `${parts.join(', then ') || 'run a command'}${admin}`,
      cut: cutFiles || all.some((s) => s.cut) || parts.length === 0,
    };
  }
  // Those that can do harm are named first, whatever their place in the line: one of each kind,
  // so that three deletes do not hide a push.
  const kinds = (['deletes', 'publishes', 'outside', 'unclear', 'git-writes'] as const).flatMap(
    (kind) => all.find((s) => s.signals.includes(kind)) ?? [],
  );
  const harm = all.filter((s) => s.signals.some((x) => x !== 'network'));
  const named = [...new Set([...kinds, ...harm, ...all])];
  const parts = [...named.slice(0, MAX_NAMED).map((s) => s.said), ...writes];
  const said3 = `run ${all.length} commands in one go, among them: ${list(parts)}${admin}`;
  return { said: said3, cut: true };
}

/** A file or folder: from the flight's folder on when it is inside, else in full. */
function place(file: string, root?: string): { said: string; cut: boolean } {
  const below = root && path.isAbsolute(file) ? relativeBelow(root, file) : null;
  return clip(heard(below || file), MAX_TARGET);
}

const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`;
const countLines = (s: string) => (s === '' ? 0 : s.replace(/\r?\n$/, '').split('\n').length);

function editText(tool: string, input: Input, root?: string): { said: string; cut: boolean } {
  const file = place(text(input?.file_path) || text(input?.notebook_path) || 'a file', root);
  if (tool === 'Write') {
    return {
      ...file,
      said: `write the file ${file.said}, ${lines(countLines(text(input?.content)))}`,
    };
  }
  if (tool === 'NotebookEdit') return { ...file, said: `change a cell of ${file.said}` };
  const edits = Array.isArray(input?.edits) ? (input.edits as Input[]) : [input];
  const before = edits.reduce((n, e) => n + countLines(text(e?.old_string)), 0);
  const after = edits.reduce((n, e) => n + countLines(text(e?.new_string)), 0);
  const how = after === 0 ? `take ${lines(before)} out of ${file.said}` : null;
  return { ...file, said: how ?? `change ${file.said}, ${lines(Math.max(before, after))}` };
}

function otherText(tool: string, input: Input): { said: string; cut: boolean } {
  const [mcp, server, ...rest] = tool.split('__');
  if (mcp === 'mcp' && server && rest.length > 0) {
    const name = (s: string) => clip(heard(s.replace(/[_-]+/g, ' ')), MAX_TARGET).said;
    return { said: `use ${name(rest.join(' '))} of the tool server ${name(server)}`, cut: true };
  }
  const about = (verb: string, what: string) => {
    const { said, cut } = clip(heard(what), MAX_STEP);
    return { said: `${verb} ${said}`, cut };
  };
  if (tool === 'WebFetch') return about('open the web page', text(input?.url));
  if (tool === 'WebSearch') return about('search the web for', text(input?.query));
  const file = text(input?.file_path) || text(input?.path);
  if (tool === 'Read' && file) return about('read the file', file);
  if (/^(Glob|Grep|LS)$/.test(tool)) return about('search in', file || 'its folder');
  return { said: `use the tool ${clip(heard(tool), MAX_TARGET).said}`, cut: true };
}

/** The careful words: only what cannot be taken back, or is not in the user's sight. */
function carefulText(signals: readonly BashSignal[], read: CommandRead | null): string {
  const has = (s: BashSignal) => signals.includes(s);
  const pushes = read?.steps.filter((s) => s.signals.includes('publishes')) ?? [];
  const pushed = pushes.every((s) => s.program === 'git');
  const overwritten = read?.steps
    .filter((s) => s.signals.includes('deletes'))
    .every((s) => {
      const { sub, rest } = gitCommand(s.args);
      return s.program === 'git' && sub === 'push' && pushOf(rest).deleted.length === 0;
    });
  const said = [
    ...(has('deletes') && !read?.onlyOverwrites
      ? [
          overwritten && pushes.length > 0 && !has('unclear')
            ? 'it overwrites what was pushed before'
            : 'it deletes',
        ]
      : []),
    ...(has('publishes')
      ? [pushed ? 'it publishes your work' : 'it sends or publishes something to others']
      : []),
    ...(has('outside') ? ['it reaches outside the project'] : []),
    ...(has('unclear') ? ['part of it cannot be checked'] : []),
  ];
  return said.length > 0 ? `Careful, ${list(said)}. ` : '';
}

/** What is said of a call that waits for the user's yes or no. */
export function cardSpeech(
  call: { tool: string; input: Input },
  root?: string,
  rule?: string,
): CardSpeech {
  const { tool, input } = call;
  const after = rule ? ` ${clip(heard(rule), 200).said}.` : '';
  if (tool === 'ExitPlanMode') {
    return { what: null, signals: [], careful: '', after, cut: false, removes: false, full: null };
  }
  const command = SHELL_TOOLS.has(tool) ? text(input?.command) : '';
  const shell = tool === 'PowerShell' ? 'powershell' : 'bash';
  const read = command ? readCommand(command, root, shell) : null;
  const signals = read?.signals ?? editSignals(tool, input, root);
  const { said, cut } = read
    ? commandText(read, root)
    : EDIT_TOOLS.has(tool)
      ? editText(tool, input, root)
      : otherText(tool, input);
  const whole = !cut ? '' : command || JSON.stringify(input ?? {});
  // Far too long to be read out: not worth the look for its secrets.
  const line =
    whole.length > 4 * MAX_FULL
      ? ''
      : scrubSecrets(showHidden(oneLine(whole))).replaceAll('<token>', 'a secret');
  return {
    what: said,
    signals,
    careful: carefulText(signals, read),
    after: `${signals.includes('network') && !signals.includes('publishes') ? ' It uses the network.' : ''}${after}`,
    cut,
    removes: read?.steps.some((s) => PLAIN_DELETES.has(s.program)) ?? false,
    full: line && line.length <= MAX_FULL ? line : null,
  };
}

/** The tags of an edit's card: whether its file is outside the flight's folder. */
export function editSignals(tool: string, input: Input, root?: string): BashSignal[] {
  const file = text(input?.file_path) || text(input?.notebook_path);
  if (!EDIT_TOOLS.has(tool) || !root || !file) return [];
  return relativeBelow(root, path.resolve(root, file)) === null ? ['outside'] : [];
}

/** The whole sentence. `who` is the flight, as spokenName gives it. */
export function sayCard(speech: CardSpeech, who: string, agent = false): string {
  const name = agent ? `An agent of ${who.replace(/^A flight/, 'a flight')}` : who;
  if (speech.what === null) {
    return `${name} has a plan for you to read.${speech.after} Say open it, or say no and what to change.`;
  }
  const more = speech.full
    ? ' That is not all of it. Say read it all, or open it.'
    : ' That is not all of it. Say open it to see the rest.';
  return `${speech.careful}${name} wants to ${speech.what}.${speech.after}${speech.cut ? more : ''}`;
}

/** A name that sounds like one: a few plain words. A flight's name can come from anywhere. */
const PLAIN_NAME = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]{0,39}$/u;
const plainName = (name: string | null): name is string =>
  name !== null && PLAIN_NAME.test(name) && name.split(/\s+/).length <= 5 && !/\.\s/.test(name);

/** What a flight is called aloud: its name, with its project when another has the same one. */
export function spokenName(name: string | null, project: string, twice: boolean): string {
  const where = plainName(project) ? ` in ${project}` : '';
  if (!plainName(name)) return `A flight${where}`;
  return twice && where ? `${name}${where}` : name;
}

/** The longest question that is read out whole. */
export const MAX_QUESTION = 400;
const NUMBERS = 'One Two Three Four Five Six Seven Eight'.split(' ');

/** Each question of a card with its options, to be read out one after another. */
export function sayQuestions(card: Pick<QuestionCard, 'questions'>, who: string): string[] {
  const many = card.questions.length;
  return card.questions.map((q, i) => {
    const lead = i === 0 ? `${who} asks${many > 1 ? ` ${many} questions` : ''}: ` : 'Next: ';
    const asked = clip(heardQuestion(q.question), MAX_QUESTION).said;
    const options = q.options.map(
      (o, n) =>
        `${NUMBERS[n] ?? n + 1}, ${clip(heard(o.label), MAX_TARGET).said || 'an option without words'}.`,
    );
    const several = q.multiSelect ? ' You can pick several.' : '';
    const own = options.length > 0 ? 'Or say tell it, and' : 'Say tell it, and';
    return [lead + asked, ...options, `${several.trim()} ${own} your own answer.`.trim()].join(' ');
  });
}

/** A question keeps its own punctuation, and ends with some. */
function heardQuestion(raw: string): string {
  const line = scrubSecrets(showHidden(raw.slice(0, MAX_HEARD)))
    .replaceAll('<token>', 'a secret')
    .replace(/\s+/g, ' ');
  return /[.?!]$/.test(line.trim()) ? line.trim() : `${line.trim()}.`;
}

/** The user's own words said back to them, on one line and not at length. */
export const sayWords = (raw: string): string => {
  const { said, cut } = clip(heardQuestion(raw), MAX_SAID_BACK);
  return cut ? `${said}.` : said;
};
const MAX_SAID_BACK = 200;

/** Whether a card's questions and options can be told apart, as Claude Code does by their text. */
export function speakable({ questions }: Pick<QuestionCard, 'questions'>): boolean {
  const alike = (texts: string[]) => new Set(texts).size !== texts.length;
  return (
    !alike(questions.map((q) => q.question)) &&
    questions.every(
      (q) => !(q.question in Object.prototype) && !alike(q.options.map((o) => o.label)),
    )
  );
}
