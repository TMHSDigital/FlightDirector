import type { FlightInfo } from '@fd/shared';

/**
 * A little early, since the push that drops the card comes after the daemon lets go, and a clock
 * read a moment before it must not miss one.
 */
const SLACK_MS = 5_000;

/** What a held card needs for these: its id, its flight, and when it was asked. */
interface HeldCard {
  id: string;
  flightId: string;
  askedAt: number;
}

/**
 * The cards in `before` that are gone from `after` because the daemon's hold (`holdMs`) ran out:
 * permission cards (#249) and question cards (#665). An answer, in the app or in the tile, ends a
 * card well before that.
 */
export function timedOutCards<C extends HeldCard>(
  before: readonly C[],
  after: readonly C[],
  now: number,
  holdMs: number,
): C[] {
  const still = new Set(after.map((c) => c.id));
  return before.filter((c) => !still.has(c.id) && now - c.askedAt >= holdMs - SLACK_MS);
}

/**
 * The timed-out cards worth saying something about: the newest of each flight that still needs
 * you in the same stretch the card was asked in. Once it leaves needs-you (the tile was answered,
 * the turn ended, it exited) its card is history, even if it needs you again later.
 */
export function waitingInTile<C extends HeldCard>(
  expired: readonly C[],
  flights: readonly FlightInfo[],
): C[] {
  const byId = new Map(flights.map((f) => [f.id, f]));
  const newest = new Map<string, C>();
  for (const card of expired) {
    const flight = byId.get(card.flightId);
    if (flight?.status !== 'needs-you' || flight.statusSince > card.askedAt) continue;
    const seen = newest.get(card.flightId);
    if (!seen || seen.askedAt < card.askedAt) newest.set(card.flightId, card);
  }
  return [...newest.values()];
}
