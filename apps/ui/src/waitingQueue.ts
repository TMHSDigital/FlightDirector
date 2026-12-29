// Waiting on you (docs/SPEC.md, Waiting on you; #770): everything that waits on the user, in the
// order the view shows it, and which one is on screen. Pure, so it can be tested.
import type { AssistantAsk, MissionInfo, PermissionCard, QuestionCard } from '@fd/shared';

/** One thing waiting on the user. */
export type QueueItem = {
  key: string;
  askedAt: number;
  /** Who asks: the flight's name, or the Assistant. */
  name: string;
  /** The flight that asks; none for what the Assistant asks the user's OK for. */
  flightId: string | null;
  /** What is asked, in one line. */
  line: string;
  /** In a word or two, for the flight list's line: the tool, or "question". */
  what: string;
} & (
  | { kind: 'permission'; card: PermissionCard; mission: { id: string; name: string } | null }
  | { kind: 'question'; card: QuestionCard }
  | { kind: 'ask'; ask: AssistantAsk }
  // Its card timed out while its prompt is still open in the tile (#249, #665): answered there.
  | { kind: 'tile'; tool: string | null }
);

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Everything that waits, oldest first. */
export function queueItems(from: {
  permissions: readonly PermissionCard[];
  missions: readonly MissionInfo[];
  questions: readonly QuestionCard[];
  asks: readonly AssistantAsk[];
  permissionsInTile: readonly PermissionCard[];
  questionsInTile: readonly QuestionCard[];
}): QueueItem[] {
  const permission = (card: PermissionCard, mission: { id: string; name: string } | null) => ({
    key: `p:${card.id}`,
    askedAt: card.askedAt,
    name: card.member,
    flightId: card.flightId,
    line: oneLine(card.summary) || card.tool,
    what: card.tool,
    kind: 'permission' as const,
    card,
    mission,
  });
  const question = (card: QuestionCard) => ({
    askedAt: card.askedAt,
    name: card.member,
    flightId: card.flightId,
    line: oneLine(card.questions[0]?.question ?? ''),
    what: 'question',
  });
  return [
    ...from.permissions.map((c) => permission(c, null)),
    ...from.missions.flatMap((m) =>
      m.permissions.map((c) => permission(c, { id: m.id, name: m.name })),
    ),
    ...from.questions.map((card) => ({
      ...question(card),
      key: `q:${card.id}`,
      kind: 'question' as const,
      card,
    })),
    ...from.asks.map((ask) => ({
      key: `a:${ask.id}`,
      askedAt: ask.askedAt,
      name: 'Assistant',
      flightId: null,
      line: oneLine(ask.what),
      what: 'asks',
      kind: 'ask' as const,
      ask,
    })),
    ...from.permissionsInTile.map((card) => ({
      key: `t:${card.id}`,
      askedAt: card.askedAt,
      name: card.member,
      flightId: card.flightId,
      line: oneLine(card.summary) || card.tool,
      what: 'in its tile',
      kind: 'tile' as const,
      tool: card.tool,
    })),
    ...from.questionsInTile.map((card) => ({
      ...question(card),
      key: `t:${card.id}`,
      what: 'in its tile',
      kind: 'tile' as const,
      tool: null,
    })),
  ].sort((a, b) => a.askedAt - b.askedAt);
}

/** What the view shows: the order of its queue, and the one on screen (null when none waits). */
export interface QueueState {
  order: readonly string[];
  current: string | null;
}

/**
 * The queue after what waits changed. Those in it keep their places and new ones go to its end,
 * so nothing takes the place of the one on screen while it still waits. Once that one is gone, the
 * one after it shows, or the one before when it was the last. The same object when nothing changed.
 */
export function followQueue(state: QueueState, items: readonly QueueItem[]): QueueState {
  const waits = new Set(items.map((i) => i.key));
  const had = new Set(state.order);
  const order = [
    ...state.order.filter((k) => waits.has(k)),
    ...items.filter((i) => !had.has(i.key)).map((i) => i.key),
  ];
  let { current } = state;
  if (current === null || !waits.has(current)) {
    const at = current === null ? 0 : state.order.indexOf(current);
    current =
      state.order.slice(at + 1).find((k) => waits.has(k)) ??
      order.find((k) => !had.has(k)) ??
      state.order.slice(0, Math.max(at, 0)).findLast((k) => waits.has(k)) ??
      order[0] ??
      null;
  }
  const same =
    current === state.current &&
    order.length === state.order.length &&
    order.every((k, i) => k === state.order[i]);
  return same ? state : { order, current };
}

/** How long a card that has just come up takes no answer. */
export const CHANGE_MS = 400;
/** The same when it came up by itself, since the user may be in the middle of typing. */
export const SURPRISE_MS = 800;

/**
 * Keeps a click or key meant for the card before from answering the one that took its place. After
 * a change of the user's own (an answer) the new card takes none for CHANGE_MS. After one that came
 * by itself (answered in the tile, on a phone, or no longer asked) for SURPRISE_MS, and each click
 * or key in that time starts it again, so typing that goes on never reaches the card.
 */
export class ChangeGuard {
  #until = 0;
  #again = 0;

  /** Another card is on screen. */
  changed(byUser: boolean, now: number): void {
    this.#until = now + (byUser ? CHANGE_MS : SURPRISE_MS);
    this.#again = byUser ? 0 : SURPRISE_MS;
  }

  /** Whether a click or key now is to be ignored. */
  holds(now: number): boolean {
    if (now >= this.#until) return false;
    if (this.#again > 0) this.#until = now + this.#again;
    return true;
  }
}
