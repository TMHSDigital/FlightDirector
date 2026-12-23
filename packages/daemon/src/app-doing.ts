// The four things a connected app may do, once the user allowed it (docs/SPEC.md, Connected apps,
// Acting; #691): type a prompt, start a flight, stop one, and pass on the user's answer to a
// question. Whether it may act at all is app-acts.ts. Each is checked again here in the step that
// does it. Never a permission or a plan: those are no questions, and nothing here reaches them.
import { realpath } from 'node:fs/promises';
import {
  type AppAct,
  type FlightInfo,
  type QuestionAnswer,
  type QuestionCard,
  showHidden,
} from '@fd/shared';
import { type ActOutcome, no } from './app-acts.js';
import { actRefusal, projectId } from './app-board.js';
import { startRefusal } from './app-folders.js';
import { commandStart, handsOffFolder, promptRefusal } from './assistant-limits.js';
import { createFlight } from './flight-start.js';
import { FlightError } from './flights.js';
import { missionList } from './mission-start.js';
import type { Services } from './routes/types.js';

type Needs = Parameters<typeof createFlight>[0] &
  Parameters<typeof missionList>[0] &
  Pick<Services, 'registry' | 'questions' | 'recent' | 'settings' | 'assistant' | 'apps'>;

const HANDS_OFF = 'the user keeps that flight to themselves';
const LOOK_MS = 3000;

/**
 * Text with what does not show: keys to a terminal, or words that Claude reads and the user does
 * not. Refused, not dropped. The joiners and styles of emoji and of some scripts are neither.
 */
const hides = (text: string) => {
  const plain = text.replace(/\u200c|\u200d|\ufe0e|\ufe0f/g, '');
  return showHidden(plain) !== plain;
};
const HIDES = 'the text holds characters that do not show';

/** Why a text may not be typed as a prompt, a flight's first one included. */
const textRefusal = (text: string): string | null => {
  if (hides(text)) return HIDES;
  // Enter after it makes a new line, and the text would wait there for the next one.
  if (/\\\s*$/.test(text)) return 'a prompt may not end in a backslash';
  return null;
};

const nameOf = (f: FlightInfo) => f.name ?? f.worktree?.branch ?? 'a flight';

export interface Doing {
  /** What it is, in words, for the note and the list. */
  text: string;
  said?: string;
  flight?: string | null;
  done: Promise<ActOutcome>;
  /** Take back what has not reached Claude yet: the Allow has ended. */
  drop?: () => void;
}

export function appDoing(services: Needs): (act: AppAct, still: () => boolean) => Doing {
  const { registry, questions, settings } = services;
  const find = (id: string) => registry.list().find((f) => f.id === id);
  const keptFolders = async () => (await settings.get()).assistant?.handsOff ?? [];

  /** Where the flight really is: a link into a folder the user keeps must not hide that. */
  const handsOffByLink = async (f: FlightInfo, kept: readonly string[]) => {
    if (kept.length === 0) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LOOK_MS);
    });
    const at = await Promise.race([realpath(f.cwd).catch(() => null), late]);
    clearTimeout(timer);
    // One that cannot be told is taken as kept.
    return at === null || handsOffFolder(at, kept) !== null;
  };
  /** The flight as it is now, if an app may touch it. Nothing waits after this. */
  const allowed = async (id: string): Promise<{ flight: FlightInfo } | ActOutcome> => {
    const kept = await keptFolders();
    const before = find(id);
    if (!before) return no('refused', 'that flight is gone');
    const linked = await handsOffByLink(before, kept);
    const flight = find(id);
    if (!flight) return no('refused', 'that flight is gone');
    const why = actRefusal(flight, kept, missionList(services));
    if (why || linked) return no('hands-off', why ?? HANDS_OFF);
    return { flight };
  };
  const changed = () => no('changed', 'the flight has changed since');
  /** The user ended it while this was on its way. */
  const ended = () => no('closed', 'it may no longer act');

  const prompt = async (
    act: Extract<AppAct, { do: 'prompt' }>,
    still: () => boolean,
    typing: { on: boolean },
  ): Promise<ActOutcome> => {
    const text = act.text.replaceAll('\r\n', '\n');
    const bad = textRefusal(text);
    if (bad) return no('refused', bad);
    const now = await allowed(act.flight);
    if (!('flight' in now)) return now;
    const { flight } = now;
    if (services.apps.rev(flight.id) !== act.rev) return changed();
    const why = registry.hasDraft(flight.id)
      ? 'the user is typing in that flight, or an earlier prompt is not settled'
      : flight.promptPending || flight.queued
        ? 'another prompt still waits there'
        : promptRefusal(text, flight.status, !!flight.exit, flight);
    if (why) return no('refused', why);
    if (!still()) return ended();
    if (registry.typeFor(flight.id, text).sent.length === 0) {
      return no('refused', 'that flight takes no prompt just now');
    }
    typing.on = true;
    const lost = await registry.promptSettled(flight.id);
    typing.on = false;
    if (lost === null) return { ok: true };
    if (find(flight.id)?.exit !== null) {
      return no('unsure', 'the flight ended before Claude said that it began on it');
    }
    // FlightDirector presses no Enter for it any more, and types nothing behind it.
    return registry.giveUpTyping(flight.id)
      ? no('unsure', `${lost}; Enter was pressed, so Claude may still begin on it`)
      : no('not-taken', `${lost}; it may still stand in its prompt box`);
  };

  const stop = async (
    act: Extract<AppAct, { do: 'stop' }>,
    still: () => boolean,
  ): Promise<ActOutcome> => {
    const now = await allowed(act.flight);
    if (!('flight' in now)) return now;
    if (now.flight.exit) return no('refused', 'that flight has ended');
    if (registry.marks(act.flight).startedAt !== act.startedAt) return changed();
    if (!still()) return ended();
    registry.stop(act.flight);
    return { ok: true };
  };

  const answer = async (
    act: Extract<AppAct, { do: 'answer' }>,
    still: () => boolean,
  ): Promise<ActOutcome> => {
    const now = await allowed(act.flight);
    if (!('flight' in now)) return now;
    // Only among the questions: a permission waits on the same hook, and has an id as well.
    const card = questions.cards().find((c) => c.id === act.wait && c.flightId === act.flight);
    if (!card) return no('not-a-question', 'that is no question that waits');
    if (services.apps.rev(act.flight) !== act.rev) return changed();
    const given = answersFor(card, act.answers);
    if (!given) return no('incomplete', 'the answers do not fit the question');
    if (!still()) return ended();
    const done = questions.answer(card.id, given, 'connected-app');
    return done.ok ? { ok: true } : no(done.gone ? 'not-a-question' : 'incomplete', done.error);
  };

  const start = async (
    act: Extract<AppAct, { do: 'start' }>,
    still: () => boolean,
  ): Promise<ActOutcome> => {
    const text = act.text?.replaceAll('\r\n', '\n') ?? null;
    const bad = textRefusal(text ?? '') ?? (hides(act.name ?? '') ? HIDES : null);
    if (bad) return no('refused', bad);
    const first = text === null ? null : commandStart(text);
    if (first) return no('refused', `a prompt may not start with ${first}`);
    const { secret } = services.apps;
    const folder = (await services.recent.list()).find(
      (r) => projectId(secret, r.path) === act.folder,
    );
    if (!folder) return no('refused', 'that folder is not in the list');
    const why =
      (await startRefusal(services.assistant, folder.path, await keptFolders())) ??
      registry.refuseStart(folder.path);
    if (why) return no('refused', why);
    let over = false;
    const started = createFlight(
      services,
      {
        cwd: folder.path,
        // Always, so the user's own default, which can be looser, never applies.
        args: ['--permission-mode', 'manual'],
        ...(act.name === null ? {} : { name: act.name }),
        ...(text === null ? {} : { prompt: text }),
      },
      { startedBy: 'app' },
      () => {
        over = !still();
        if (over) throw new FlightError('it may no longer act');
      },
    );
    return started.then(
      (): ActOutcome => ({ ok: true }),
      (err: unknown) => {
        if (over) return ended();
        throw err;
      },
    );
  };

  const named = (id: string) => {
    const f = find(id);
    return f ? nameOf(f) : 'a flight that is gone';
  };
  return (act, still) => {
    switch (act.do) {
      case 'prompt': {
        const typing = { on: false };
        return {
          ...{ text: `prompted ${named(act.flight)}`, said: act.text, flight: act.flight },
          done: prompt(act, still, typing),
          drop: () => {
            if (typing.on) registry.giveUpTyping(act.flight);
          },
        };
      }
      case 'stop':
        return { text: `stopped ${named(act.flight)}`, flight: act.flight, done: stop(act, still) };
      case 'answer': {
        const card = questions.cards().find((c) => c.id === act.wait);
        const given = card && answersFor(card, act.answers);
        return {
          ...{ text: `answered ${named(act.flight)}`, flight: act.flight },
          ...(given ? { said: Object.values(given.answers).map(said).join('\n') } : {}),
          done: answer(act, still),
        };
      }
      case 'start':
        return {
          text: `started ${act.name ?? 'a flight'}`,
          ...(act.text === null ? {} : { said: act.text }),
          flight: null,
          done: start(act, still),
        };
    }
  };
}

const said = (a: QuestionAnswer['answers'][string]) =>
  'other' in a ? a.other : a.labels.join(', ');

/** The card's own words for what was picked, or null when the answers do not fit it exactly. */
export function answersFor(
  card: Pick<QuestionCard, 'questions'>,
  given: Extract<AppAct, { do: 'answer' }>['answers'],
): QuestionAnswer | null {
  const { questions } = card;
  const texts = questions.map((q) => q.question);
  // Claude Code tells them apart by their text alone.
  if (given.length !== questions.length || new Set(texts).size !== texts.length) return null;
  const answers: [string, QuestionAnswer['answers'][string]][] = [];
  for (const [i, q] of questions.entries()) {
    const one = given[i];
    if (!one || q.question in Object.prototype) return null;
    if ('other' in one) {
      if (one.other !== one.other.trim() || hides(one.other)) return null;
      answers.push([q.question, { other: one.other }]);
      continue;
    }
    const labels = q.options.map((o) => o.label);
    const picks = new Set(one.picks);
    if (new Set(labels).size !== labels.length || picks.size !== one.picks.length) return null;
    if (picks.size > 1 && !q.multiSelect) return null;
    const picked = one.picks.map((p) => labels[p]);
    if (picked.some((label) => label === undefined)) return null;
    answers.push([q.question, { labels: picked as string[] }]);
  }
  return { answers: Object.fromEntries(answers) };
}
