import { z } from 'zod';
import { MissionPhase } from './protocol.js';

/** The filters of the Activity view (#506). */
export const ActivityShow = z.enum(['all', 'needs-you', 'finished', 'errors', 'missions']);
export type ActivityShow = z.infer<typeof ActivityShow>;

/** The most lines one read gives, and how many it gives when not told. */
export const MAX_ACTIVITY = 1000;
export const ACTIVITY_PAGE = 200;

/** GET /activity: the newest lines that match. */
export const ActivityQuery = z.object({
  show: ActivityShow.default('all'),
  limit: z.coerce.number().int().min(1).max(MAX_ACTIVITY).default(ACTIVITY_PAGE),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

/**
 * One line of the Activity view. `failed` is a turn that ended on an error or a flight that exited
 * with one; `ask` is a card the Assistant raised. `name` is the flight's or mission's when it
 * happened, so a line still says who after the flight is closed.
 */
export const ActivityLine = z.object({
  /** Its number in the journal: higher is newer. */
  cursor: z.number(),
  at: z.number(),
  kind: z.enum(['started', 'finished', 'needs-you', 'failed', 'exited', 'mission', 'ask']),
  /** The flight's or mission's id; an ask has none to go to. */
  id: z.string().nullable(),
  name: z.string(),
  /** A mission's new phase. */
  phase: MissionPhase.optional(),
});
export type ActivityLine = z.infer<typeof ActivityLine>;

/**
 * The last commands and edits of one flight, oldest first, from its activity record (#517), for a
 * card that waits (#770). `kept` is false while the user has turned the record off.
 */
export const FlightDid = z.object({
  kept: z.boolean(),
  lines: z.array(
    z.object({ at: z.number(), tool: z.string(), text: z.string(), failed: z.boolean() }),
  ),
});
export type FlightDid = z.infer<typeof FlightDid>;

export const ActivityFeed = z.object({
  /** Newest first. */
  lines: z.array(ActivityLine),
  /** There are older ones that match. */
  more: z.boolean(),
  /** When the journal started: the daemon's start, as it is kept in memory only. */
  since: z.number(),
});
export type ActivityFeed = z.infer<typeof ActivityFeed>;
