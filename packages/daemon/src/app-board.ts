// What a connected app sees of the board (docs/SPEC.md, Connected apps; #691). Every field is
// written out here one by one, so a new field of a flight stays in until someone adds it on
// purpose. Never a path, a session id, or a terminal's output.
import { createHmac } from 'node:crypto';
import path from 'node:path';
import {
  type FlightInfo,
  holdsPrompt,
  type MissionInfo,
  type PermissionCard,
  type QuestionCard,
} from '@fd/shared';
import { handsOffFolder, promptRefusal } from './assistant-limits.js';
import {
  type CardSpeech,
  MAX_QUESTION,
  sayCard,
  sayQuestions,
  speakable,
  spokenName,
} from './card-speech.js';
import { pathKey } from './path-list.js';
import { resumableRecords } from './resume.js';

/** The longest message an app is sent, with room to spare below what app-server.ts allows. */
const MAX_BOARD_BYTES = 900 * 1024;
export const MAX_APP_FOLDERS = 30;
const MAX_ASK_IDS = 50;
/** The oldest waits of one flight, and of all: one that asks without end keeps no app out. */
const MAX_FLIGHT_WAITS = 10;
const MAX_WAITS = 200;

/** The registry's own notes on a flight that its row does not show. */
export interface FlightMarks {
  startedAt: number;
  /** Prompts typed or queued by FlightDirector so far. */
  prompts: number;
}

export interface BoardFacts {
  front: boolean;
  flights: readonly FlightInfo[];
  marks: (id: string) => FlightMarks;
  rev: (id: string) => number;
  missions: readonly MissionInfo[];
  /** Every waiting permission card, a mission's included. */
  permissions: readonly PermissionCard[];
  questions: readonly QuestionCard[];
  /** What is said aloud of a waiting permission (#712). */
  speech: (card: string) => CardSpeech | undefined;
  /** The ids of the "Assistant asks" cards. */
  asks: readonly string[];
  handsOff: readonly string[];
  /** The recent folders, and why no flight can be started in each. */
  folders: readonly { path: string; noStart: string | null }[];
  /** Kept on this PC, never sent: without it an app could try paths until an id fits. */
  secret: Buffer;
  now: number;
}

/** A folder's id for an app: the same each time, and it says nothing about the path. */
export const projectId = (secret: Buffer, folder: string): string =>
  `p_${keyed(secret, 'folder', pathKey(folder))}`;
const keyed = (secret: Buffer, what: string, text: string) =>
  createHmac('sha256', secret).update(`${what}\n${text}`).digest('base64url').slice(0, 22);

const homeOf = (f: Pick<FlightInfo, 'cwd' | 'worktree'>) => f.worktree?.repo ?? f.cwd;
/** The last part of a path; a whole drive has none, and shows as its letter. */
export const lastPart = (p: string) =>
  path.basename(path.resolve(p)) || path.parse(p).root.slice(0, 1);

/** Whether the flight is the user's alone: its own mark, or its repo's or folder's. */
export function keptByUser(
  f: Pick<FlightInfo, 'cwd' | 'handsOff' | 'worktree'>,
  handsOff: readonly string[],
): boolean {
  return (
    f.handsOff === true ||
    handsOffFolder(homeOf(f), handsOff) !== null ||
    handsOffFolder(f.cwd, handsOff) !== null
  );
}

/** Why the user does not steer a flight by voice, or null. One kept hands off is still theirs. */
export function theirs(f: FlightInfo, missions: readonly MissionInfo[]): string | null {
  if (f.role === 'assistant') return 'that is the Assistant';
  if (f.signIn) return 'that is the sign-in';
  return inMission(f, missions)
    ? 'that flight belongs to a mission, which its Director steers'
    : null;
}

/** Why a flight takes no message now, not even one held until its turn ends, or null. */
export function tellRefusal(
  f: FlightInfo,
  missions: readonly MissionInfo[],
  now = Date.now(),
): string | null {
  const no = theirs(f, missions);
  if (no || holdsPrompt(f)) return no;
  return promptRefusal('', f.status, f.exit !== null, f, now);
}
const inMission = (f: FlightInfo, missions: readonly MissionInfo[]) =>
  f.role === 'director' || missions.some((m) => m.id === f.constellation?.id);

const errorWord = (f: FlightInfo) => {
  if (f.limit) return 'limit';
  if (f.signedOut) return 'signed-out';
  if (f.status === 'error') return 'crashed';
  return f.turnError !== undefined ? 'failed' : null;
};

function modeOf(args: readonly string[]): string | null {
  const at = args.indexOf('--permission-mode');
  return at === -1 ? null : (args[at + 1] ?? null);
}

/** What a flight is called aloud: its name, with its project when another has the same one. */
export function spoken(f: FlightInfo, flights: readonly FlightInfo[]): string {
  const name = f.name?.toLowerCase();
  const twice = flights.some((o) => o.id !== f.id && o.name?.toLowerCase() === name);
  return spokenName(f.name, lastPart(homeOf(f)), twice);
}

/** What an app reads out for a card, word for word, and how it may be answered (#712). */
export interface Ask {
  /** One text for each thing to answer: a question with several parts has several. */
  say: string[];
  /** What the call may do, as the card's tags. */
  warnings: string[];
  /** Not all of the call is in `say`. */
  cut: boolean;
  /** The whole call on one line, when it is short enough to be read out. */
  full: string | null;
  /** Until when Claude Code may wait, when its own prompt counts down. */
  until: number | null;
  /** 'click': a yes is given in FlightDirector only. A no is taken by voice for a plan. */
  by: 'voice' | 'click';
}

export function sayWait(
  card: PermissionCard | QuestionCard,
  f: FlightInfo,
  flights: readonly FlightInfo[],
  speech: CardSpeech | undefined,
): Ask {
  const who = spoken(f, flights);
  const plain = { warnings: [], cut: false, full: null, until: null };
  if ('questions' in card) {
    return speakable(card)
      ? {
          ...{ ...plain, say: sayQuestions(card, who), by: 'voice' },
          cut: card.questions.some((q) => q.question.length > MAX_QUESTION),
        }
      : { ...plain, say: [`${who} asks something. Say open it to answer.`], by: 'click' };
  }
  if (!speech) return { ...plain, say: [`${who} asks for a permission.`], by: 'click' };
  return {
    say: [sayCard(speech, who, card.agent !== undefined)],
    ...{ warnings: speech.signals, cut: speech.cut, full: speech.full },
    until: card.waitsUntil ?? null,
    by: speech.what === null ? 'click' : 'voice',
  };
}

function waitsOf(f: FlightInfo, facts: BoardFacts) {
  const ask = (c: PermissionCard | QuestionCard) =>
    sayWait(c, f, facts.flights, facts.speech(c.id));
  return [
    ...facts.permissions
      .filter((c) => c.flightId === f.id)
      .map((c) =>
        c.tool === 'ExitPlanMode'
          ? { id: c.id, kind: 'plan' as const, since: c.askedAt, ask: ask(c) }
          : {
              ...{ id: c.id, kind: 'permission' as const, since: c.askedAt },
              ...{ tool: c.tool, summary: c.summary, ask: ask(c) },
            },
      ),
    ...facts.questions
      .filter((c) => c.flightId === f.id)
      .map((c) => ({
        ...{ id: c.id, kind: 'question' as const, since: c.askedAt, ask: ask(c) },
        questions: c.questions.map((q) => ({
          ...{ question: q.question, header: q.header ?? null, multiSelect: !!q.multiSelect },
          options: q.options.map((o) => ({ label: o.label, description: o.description ?? null })),
        })),
      })),
    ...(f.local === 'menu'
      ? [
          {
            id: `m_${keyed(facts.secret, 'menu', `${f.id} ${f.statusSince}`)}`,
            kind: 'menu' as const,
            since: f.statusSince,
          },
        ]
      : []),
  ]
    .sort((a, b) => a.since - b.since)
    .slice(0, MAX_FLIGHT_WAITS);
}

function flightOf(f: FlightInfo, facts: BoardFacts, project: (folder: string) => object) {
  const exited = f.exit !== null;
  return {
    id: f.id,
    name: f.name,
    project: project(homeOf(f)),
    branch: f.worktree?.branch ?? null,
    // An app made before flights slept knows this as idle, which it is (#641).
    status: f.status === 'asleep' ? ('idle' as const) : f.status,
    ...(f.status === 'asleep' ? { asleep: true } : {}),
    since: f.statusSince,
    startedAt: facts.marks(f.id).startedAt,
    turnSince: f.turnSince ?? null,
    turns: f.turns ?? 0,
    rev: facts.rev(f.id),
    mode: modeOf(f.args),
    handsOff: keptByUser(f, facts.handsOff),
    muted: f.muted,
    mission: inMission(f, facts.missions),
    by: f.startedBy ?? 'user',
    moved: f.moved?.at ?? null,
    asked: f.asked === true,
    error: errorWord(f),
    resumable: exited && resumableRecords([f], facts.now).length > 0,
    remembered: f.remembered?.length ?? 0,
    noPrompt: tellRefusal(f, facts.missions, facts.now),
    noStop: theirs(f, facts.missions) ?? (exited ? 'that flight has ended' : null),
    waits: waitsOf(f, facts),
  };
}

/** The start of a text, never half of a character that takes two. */
export const cutText = (text: string, max: number): string =>
  text.length <= max ? text : text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

/**
 * Every text cut short, for the rare board that would not fit in one message. What is read out
 * before an answer stays whole.
 */
function cut(value: unknown): unknown {
  if (typeof value === 'string') return value.length > 200 ? `${cutText(value, 199)}…` : value;
  if (Array.isArray(value)) return value.map(cut);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, k === 'say' ? v : k === 'full' ? null : cut(v)]),
  );
}

const tooLong = (board: object) => Buffer.byteLength(JSON.stringify(board)) > MAX_BOARD_BYTES;

export function appBoard(facts: BoardFacts): object {
  const flights = facts.flights.filter((f) => f.role !== 'assistant' && !f.signIn);
  const folders = facts.folders.slice(0, MAX_APP_FOLDERS);
  // Two folders with one name are told apart by the name of the folder above.
  const named = new Map<string, Set<string>>();
  for (const p of [...flights.map(homeOf), ...folders.map((f) => f.path)]) {
    const name = lastPart(p).toLowerCase();
    named.set(name, (named.get(name) ?? new Set()).add(pathKey(p)));
  }
  const project = (folder: string) => {
    const name = lastPart(folder);
    const twice = (named.get(name.toLowerCase())?.size ?? 0) > 1;
    return {
      ...{ id: projectId(facts.secret, folder), name },
      ...(twice ? { hint: lastPart(path.dirname(path.resolve(folder))) } : {}),
    };
  };
  const me = facts.flights.find((f) => f.role === 'assistant' && !f.exit);
  let left = MAX_WAITS;
  const seen = flights.map((f) => {
    const flight = flightOf(f, facts, project);
    flight.waits = flight.waits.slice(0, left);
    left -= flight.waits.length;
    return flight;
  });
  const board = {
    type: 'board',
    front: facts.front,
    flights: seen,
    folders: folders.map((f) => ({ ...project(f.path), noStart: f.noStart })),
    assistant: me
      ? {
          status: me.status,
          waits: [...facts.asks, ...waitsOf(me, facts).map((w) => w.id)].slice(0, MAX_ASK_IDS),
        }
      : null,
  };
  if (!tooLong(board)) return board;
  const short = cut(board) as typeof board;
  if (!tooLong(short)) return short;
  // Only that there is a question, then: it is answered in FlightDirector.
  for (const f of short.flights)
    for (const w of f.waits) if (w.kind === 'question') w.questions = [];
  return short;
}

/**
 * A number per flight that rises with each change that could make an act on it wrong: its status,
 * a wait new or ended, a turn begun or ended, a prompt typed or queued. Told of every change as it
 * happens, so two quick ones that cancel out still count.
 */
export class FlightRevs {
  readonly #seen = new Map<string, { rev: number; key: string }>();

  observe(
    flights: readonly FlightInfo[],
    waits: readonly { id: string; flightId: string }[],
    marks: (id: string) => FlightMarks,
  ): void {
    const waiting = new Map<string, string[]>();
    for (const w of waits) waiting.set(w.flightId, [...(waiting.get(w.flightId) ?? []), w.id]);
    const here = new Set<string>();
    for (const f of flights) {
      here.add(f.id);
      const key = JSON.stringify([
        ...[f.status, f.statusSince, f.turnSince, f.turns, f.queued, f.local, f.exit !== null],
        ...[marks(f.id).prompts, waiting.get(f.id)],
      ]);
      const was = this.#seen.get(f.id);
      if (was?.key !== key) this.#seen.set(f.id, { rev: (was?.rev ?? 0) + 1, key });
    }
    for (const id of this.#seen.keys()) if (!here.has(id)) this.#seen.delete(id);
  }

  of(id: string): number {
    return this.#seen.get(id)?.rev ?? 0;
  }
}
