// Claude Code's countdown on some permission prompts (docs/SPEC.md, Hook wiring, #705, #718): in
// auto and bypassPermissions mode it blocks the call when nobody answers within two minutes, so
// that an unattended session goes on. Here the user is told and has a card, so the countdown is
// stopped, with a key that answers nothing, and the prompt waits for as long as they chose.
import { type HookPayload, PROMPT_WAIT_MINUTES, type PromptWait } from '@fd/shared';
import type { FlightRegistry } from './flights.js';
import { COUNTDOWN_MS, countsDown, type PermissionDesk } from './permissions.js';

/** How often the terminal is looked at. */
const LOOK_MS = 500;
/** Looks for a countdown once the card's prompt is the one shown: past them it would be over. */
const FIRST_LOOKS = (COUNTDOWN_MS + 10_000) / LOOK_MS;
/** Looks at a removal's prompt, which is known to count down, before the key is pressed unseen. */
const UNSEEN_LOOKS = 10;
/** How often the key is pressed, with some looks after each, before it counts as not taken. */
const MAX_KEYS = 4;
const LOOKS_PER_KEY = 3;
/** How often the terminal is looked at once a countdown that was left to run is over. */
const LAST_LOOKS = 20;
/** Looks at a prompt that is still open after the user's Allow before it counts as not taken. */
const ALLOW_LOOKS = 40;
const STILL_OPEN = 8;

export interface CountdownWatch {
  /** The card is answered or gone. */
  stop: () => void;
  /** Whether a key was pressed, so the prompt no longer ends by itself. */
  held: () => boolean;
}

interface Watched {
  registry: Pick<
    FlightRegistry,
    'countdown' | 'stopCountdown' | 'typedSince' | 'promptGone' | 'permissionAnswered'
  >;
  permissions: PermissionDesk;
}

/**
 * Watches the terminal of a flight whose permission card has just been raised for Claude Code's
 * countdown. With `wait` 'claude' it runs: the card says until when, and lapses once the prompt is
 * gone (no hook says so until every call of the batch is over, #704). Otherwise it is stopped, and
 * with a number of minutes the call is refused once they are over, as Claude Code would have,
 * unless a key was pressed in the tile meanwhile: that stops Claude Code's own countdown too.
 */
export function watchCountdown(
  { registry, permissions }: Watched,
  flightId: string,
  payload: HookPayload,
  cardId: string,
  wait: PromptWait | undefined,
): CountdownWatch {
  const askedAt = Date.now();
  /** Such a removal counts down, also where its prompt is too tall for the tile to show it. */
  const removal = countsDown(payload) && permissions.speech(cardId)?.removes === true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let looks = 0;
  let keys = 0;
  const next = (look: () => void) => {
    timer = setTimeout(look, LOOK_MS);
  };

  // Claude Code's own time: 'claude', or a key that a later version does not take.
  let until: number | null = null;
  let gone = 0;
  let last = 0;
  const runs = (at: number) => {
    // To the second it changes by itself between looks: the card is not sent again for that.
    if (until !== null && Math.abs(at - until) < 2_000) return;
    until = at;
    permissions.setWaitsUntil(cardId, at);
  };
  const letRun = () => {
    if (!permissions.waits(cardId)) return;
    // Claude Code shows one prompt at a time: another of this flight's can be before it.
    const open = permissions.isNext(cardId);
    const shown = open ? registry.countdown(flightId) : null;
    if (typeof shown === 'number') runs(Date.now() + shown);
    else if (registry.typedSince(flightId, askedAt)) {
      permissions.setWaitsUntil(cardId, null);
      return;
    } else if (until === null) {
      if (open && removal) runs(Date.now() + COUNTDOWN_MS);
      else if (open && ++looks >= FIRST_LOOKS) return;
    } else if (Date.now() >= until) {
      gone = registry.promptGone(flightId) ? gone + 1 : 0;
      if (gone === 2) {
        permissions.lapse(cardId);
        registry.permissionAnswered(flightId, payload);
        return;
      }
      if (++last >= LAST_LOOKS) return;
    }
    next(letRun);
  };

  // Stopped, with a time of the user's own.
  const limit = (heldAt: number, deadline: number, minutes: number) => {
    const look = () => {
      if (!permissions.waits(cardId)) return;
      if (registry.typedSince(flightId, heldAt)) permissions.setWaitsUntil(cardId, null);
      else if (Date.now() < deadline) next(look);
      else permissions.timeUp(cardId, minutes);
    };
    permissions.setWaitsUntil(cardId, deadline);
    next(look);
  };

  let counted = removal;
  let shownAt = 0;
  let since = 0;
  let quiet = 0;
  const hold = () => {
    if (!permissions.waits(cardId)) return;
    if (!permissions.isNext(cardId)) return next(hold);
    const shown = registry.countdown(flightId);
    if (typeof shown === 'number') counted = true;
    if (typeof shown === 'number' || (shown === 'cut' && keys === 0)) {
      quiet = 0;
      if (keys > 0 && ++since < LOOKS_PER_KEY) return next(hold);
      since = 0;
      if (keys === MAX_KEYS) {
        console.warn(
          `daemon: Claude Code's countdown in flight ${flightId} did not stop for a key; it blocks the call by itself`,
        );
        permissions.setHeld(cardId, false);
        keys = 0;
        letRun();
        return;
      }
      if (keys++ === 0) shownAt = Date.now();
      permissions.setHeld(cardId, true);
      registry.stopCountdown(flightId);
      return next(hold);
    }
    if (keys === 0) {
      if (++looks === UNSEEN_LOOKS && removal && !registry.typedSince(flightId, askedAt)) {
        // The countdown runs whether or not this version's screen can be read (#718).
        console.warn(
          `daemon: flight ${flightId} shows no countdown on a prompt that has one; the key that stops it was pressed unseen`,
        );
        keys++;
        shownAt = Date.now();
        permissions.setHeld(cardId, true);
        registry.stopCountdown(flightId);
      } else if (looks >= FIRST_LOOKS) return;
      return next(hold);
    }
    // Gone in two looks, so a screen caught half drawn is not taken for it.
    if (++quiet < 2) return next(hold);
    const minutes = wait === undefined || wait === 'claude' ? null : PROMPT_WAIT_MINUTES[wait];
    if (minutes !== null && counted) limit(shownAt, shownAt + minutes * 60_000, minutes);
  };

  if (wait === 'claude') letRun();
  else next(hold);
  return { stop: () => clearTimeout(timer), held: () => keys > 0 };
}

/**
 * In auto mode Claude Code can ignore a hook's allow for such a call, and its own prompt stays
 * open. With its countdown stopped nothing would end it, and the card is gone: so a prompt still
 * there some seconds after the user's Allow makes the flight needs-you again, to be answered in
 * its tile.
 */
export function watchAllow(
  registry: Pick<FlightRegistry, 'promptOpen' | 'allowNotTaken'>,
  permissions: PermissionDesk,
  flightId: string,
  cardId: string,
): void {
  let open = 0;
  let looks = 0;
  const look = () => {
    if (!permissions.awaitsRun(cardId)) return;
    // Another call's prompt has a card of its own.
    const other = permissions.allCards().some((c) => c.flightId === flightId);
    open = !other && registry.promptOpen(flightId) ? open + 1 : 0;
    if (open === STILL_OPEN) registry.allowNotTaken(flightId);
    else if (++looks < ALLOW_LOOKS) setTimeout(look, LOOK_MS);
  };
  setTimeout(look, LOOK_MS);
}
