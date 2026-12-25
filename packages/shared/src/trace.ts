import { z } from 'zod';
import { cutText } from './trim.js';

// Detailed logging (docs/SPEC.md, Detailed logging, #406): a structured trace of what the app does,
// for finding a bug from the log alone. Off unless the user turns it on in Settings, Logs. The
// daemon writes it; Electron main and the windows send their events to it in batches.

/** How much the trace holds: `info` what changes state, `debug` every event, `trace` also each frame. */
export const TRACE_LEVELS = ['off', 'info', 'debug', 'trace'] as const;
export const TraceLevel = z.enum(TRACE_LEVELS);
export type TraceLevel = z.infer<typeof TraceLevel>;
/** The levels an event is written at. */
export type TraceAt = Exclude<TraceLevel, 'off'>;

/** Whether an event at `at` is written when the trace is at `level`. */
export function traceLevelOn(level: TraceLevel | undefined, at: TraceAt): boolean {
  return TRACE_LEVELS.indexOf(level ?? 'off') >= TRACE_LEVELS.indexOf(at);
}

/** The setting: the level, and whether what the user and Claude wrote may be written whole. */
export const LoggingSettings = z.object({
  level: TraceLevel,
  /** Include typed text, prompts, and terminal output; off, each is written as its length. */
  content: z.boolean().optional(),
});
export type LoggingSettings = z.infer<typeof LoggingSettings>;

/** Where an event comes from. */
export const TraceProc = z.enum(['daemon', 'main', 'renderer', 'popout', 'phone']);
export type TraceProc = z.infer<typeof TraceProc>;

/** One event, as a window or Electron main sends it. The daemon adds the time it was written and a sequence. */
export const WindowTraceEvent = z.object({
  /** When it happened, ms since epoch. */
  t: z.number(),
  proc: TraceProc.extract(['main', 'renderer', 'popout']),
  /** The part of the app: board, ipc, update, window... */
  c: z.string().min(1).max(40),
  /** What happened, in a word or two. */
  e: z.string().min(1).max(60),
  /** The ids it is about: flightId, missionId, cardId, connId, reqId. */
  id: z.record(z.string().max(40), z.string().max(120)).optional(),
  d: z.record(z.string().max(60), z.unknown()).optional(),
});
export type WindowTraceEvent = z.infer<typeof WindowTraceEvent>;

/**
 * The part of the app of the regular line on its memory and load (#709), from the daemon, Electron
 * main, and each window: the one part of the last two written at Info, not only at Debug.
 */
export const HEALTH = 'health';
/** How often each writes it. */
export const HEALTH_EVERY_MS = 5 * 60_000;

export const TraceBatch = z.object({ events: z.array(WindowTraceEvent).max(500) });
export type TraceBatch = z.infer<typeof TraceBatch>;

/**
 * An error a window did not otherwise handle (#463): one that broke drawing it, or one the page
 * did not catch. The daemon writes it to daemon.log whatever the trace level.
 */
export const PageError = z.object({
  /** `main` is Electron main's own (#593), already in daemon.log, for the error list. */
  proc: TraceProc.extract(['renderer', 'popout', 'main']),
  /** What failed: render, error, unhandled rejection. */
  kind: z.string().min(1).max(40),
  message: z.string().max(1000),
  /** The first lines of its stack, and of React's component stack for a render error. */
  stack: z.string().max(4000).optional(),
});
export type PageError = z.infer<typeof PageError>;

/** A window's errors, sent together; a page sends at most MAX_PAGE_ERRORS in its life. */
export const MAX_PAGE_ERRORS = 20;
export const PageErrorBatch = z.object({ errors: z.array(PageError).max(MAX_PAGE_ERRORS) });
export type PageErrorBatch = z.infer<typeof PageErrorBatch>;

/** Keys whose value is a secret: never written, whatever the settings. */
const SECRET =
  /token|secret|password|authorization|cookie|^code$|pairing|credential|apikey|api_key/i;
/** Keys whose value is what the user or Claude wrote: written as its length unless content is on. */
const CONTENT =
  /^(text|prompt|data|output|input|body|goal|message|reply|summary|answer|command|content|stderr|stdout|notice|why|changes|what|query|reason|like|task|instructions)$/i;
/**
 * Keys whose whole value is written by a model or the user, whatever its own keys are called: a
 * tool call's arguments (#431). Every string under one is written as its length unless content
 * is on, so a new tool's free-text argument is never written by accident.
 */
const CONTENT_TREE = /^args$/i;
/** A long run of hex or base64-ish characters: a token in a value that is not named as one. */
const TOKEN_LIKE = /\b[0-9a-f]{32,}\b|\b[A-Za-z0-9_-]{40,}\b/g;

const MAX_STRING = 300;
const MAX_ITEMS = 20;
const MAX_DEPTH = 3;

/**
 * What may go into a trace line: secrets out, what was written cut to its length unless `content`,
 * strings cut to 300 characters, and values no deeper than 3 levels or wider than 20 items.
 */
export function redactTraceData(
  value: unknown,
  content: boolean,
  depth = 0,
  key = '',
  /** Inside a CONTENT_TREE value: every string is content. */
  written = false,
): unknown {
  if (key && SECRET.test(key)) return '[redacted]';
  const all = written || (key !== '' && CONTENT_TREE.test(key));
  if (typeof value === 'string') {
    if ((all || (key && CONTENT.test(key))) && !content) return `[${value.length} chars]`;
    const cut = value.length > MAX_STRING ? `${cutText(value, MAX_STRING)}...` : value;
    return cut.replace(TOKEN_LIKE, '[hex]');
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[...]';
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ITEMS)
      .map((v) => redactTraceData(v, content, depth + 1, '', all));
    return value.length > MAX_ITEMS ? [...items, `[+${value.length - MAX_ITEMS}]`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value).slice(0, MAX_ITEMS)) {
    out[k] = redactTraceData(v, content, depth + 1, k, all);
  }
  return out;
}
