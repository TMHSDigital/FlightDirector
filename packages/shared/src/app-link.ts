// Connected apps (docs/SPEC.md, Connected apps; #691): what an app on this PC and FlightDirector
// say to each other, one JSON object on each line, and what Settings shows. An app may pass on the
// user's spoken answer to one card once its switch is on (#712), and what the user asks for by voice
// once another is (#716). There is on purpose no message here that approves a plan, answers what the Assistant asks, or changes a setting.
import { z } from 'zod';
import { FlightId } from './protocol.js';

/** The version of the link. */
export const APP_LINK = 1;
/** The TLS identity that is taken only while the user pairs an app; its key is 32 zero bytes. */
export const PAIRING_IDENTITY = 'pairing-1';
export const MAX_APPS = 5;
export const MAX_APP_NAME = 40;
/** The longest line an app may send, and FlightDirector sends, in bytes. */
export const MAX_APP_LINE = 64 * 1024;
export const MAX_APP_REPLY = 1024 * 1024;

/** 32 bytes as base64url without padding, in the one spelling they have. */
export const Bytes32 = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
export const AppId = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/);

/** What the user calls this computer: one plain line, with nothing that does not show. */
export const ComputerLabel = z
  .string()
  .min(1)
  .max(MAX_APP_NAME)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._()+-]*$/u)
  .refine((name) => name === name.trim() && !/\p{Default_Ignorable_Code_Point}/u.test(name));

/**
 * A name an app gives itself. The user goes by it, so it is Latin letters and digits only: other
 * scripts hold letters that look the same, and some reorder the text around them.
 */
export const AppName = z
  .string()
  .min(1)
  .max(MAX_APP_NAME)
  .regex(/^[\p{Script=Latin}0-9][\p{Script=Latin}0-9 ._()+-]*$/u)
  .refine((name) => name === name.trim() && name === name.normalize('NFKC'));

export const PairCommit = z.strictObject({
  type: z.literal('pair.commit'),
  link: z.literal(APP_LINK),
  app: AppName,
  commit: Bytes32,
});
export const PairOpen = z.strictObject({
  type: z.literal('pair.open'),
  pub: Bytes32,
  nonce: Bytes32,
});
export const PairOk = z.strictObject({ type: z.literal('pair.ok'), mac: Bytes32 });

export const AppHello = z.strictObject({
  type: z.literal('hello'),
  links: z.array(z.number().int().min(1).max(1000)).min(1).max(20),
  name: AppName,
  version: z.string().min(1).max(40),
});
/** One line of what apps did or tried, for the user. */
export const ActsLogLine = z.object({
  at: z.number(),
  app: z.string(),
  /** What it was, in words. */
  text: z.string(),
  /** For an answer by voice (#712): what the app was given to read out, and what it heard. */
  read: z.string().optional(),
  heard: z.string().optional(),
  /** Whether the app knew the voice: the user's, unsure, or it does not look at voices. */
  voice: z.enum(['user', 'unsure', 'off']).optional(),
  /** Why it was not done; absent when it was. */
  refused: z.string().optional(),
});
export type ActsLogLine = z.infer<typeof ActsLogLine>;

// The user's spoken answer to one card (docs/SPEC.md, Connected apps, Answering by voice; #712).
// The app makes it in code from the words it heard, never with a model.
const spokenAnswer = {
  type: z.literal('answer'),
  /** The wait it answers, by its id on the board. */
  card: z.string().min(1).max(64),
  /** The user's words as the app heard them, for the list in Settings. */
  heard: z.string().max(4000),
  voice: z.enum(['user', 'unsure', 'off']),
};
export const AppAnswer = z.discriminatedUnion('do', [
  z.strictObject({ ...spokenAnswer, do: z.literal('allow') }),
  // The note is told to the flight. Longer than 1000 characters it is `unfit`.
  z.strictObject({ ...spokenAnswer, do: z.literal('deny'), note: z.string().max(4000).optional() }),
  z.strictObject({
    ...spokenAnswer,
    do: z.literal('pick'),
    /** One for each question, in order: options by their place from 0, or the user's own words. */
    answers: z
      .array(
        z.union([
          z.strictObject({ picks: z.array(z.number().int().min(0).max(100)).min(1).max(100) }),
          z.strictObject({ other: z.string().min(1).max(4000) }),
        ]),
      )
      .min(1)
      .max(20),
  }),
]);
export type AppAnswer = z.infer<typeof AppAnswer>;
/**
 * What became of an answer: done; the card no longer waits; the switch is off; only a click in
 * FlightDirector answers that; or it does not fit the card.
 */
export type AppAnswerResult = 'done' | 'gone' | 'off' | 'click' | 'unfit';

// What the user asks for by voice (docs/SPEC.md, Connected apps, Flights by voice; #716). Made in
// code from the words the app heard, as an answer is, never with a model.
const spokenAsk = {
  type: z.literal('steer'),
  /** The app's own, new for each: the same one sent again is not done twice. */
  id: z.string().min(1).max(64),
  heard: z.string().max(4000),
  voice: z.enum(['user', 'unsure', 'off']),
};
export const AppSteer = z.discriminatedUnion('do', [
  /** Type the user's words into a flight, or hold them until its turn ends. */
  z.strictObject({
    ...spokenAsk,
    do: z.literal('tell'),
    flight: FlightId,
    text: z.string().min(1).max(4000),
  }),
  /** Start a flight in a folder of the board's list, with a first prompt or without. */
  z.strictObject({
    ...spokenAsk,
    do: z.literal('start'),
    folder: z.string().min(1).max(64),
    text: z.string().min(1).max(4000).optional(),
  }),
  /** Stop what it is doing, as Esc does. It stays open. */
  z.strictObject({ ...spokenAsk, do: z.literal('stop'), flight: FlightId }),
  /** End the flight, as Stop on its row does. */
  z.strictObject({ ...spokenAsk, do: z.literal('end'), flight: FlightId }),
  /** "Never mind": take back this app's last message or start. */
  z.strictObject({ ...spokenAsk, do: z.literal('undo'), of: z.string().min(1).max(64) }),
]);
export type AppSteer = z.infer<typeof AppSteer>;
/**
 * What became of it: done; held until the flight's turn ends; the flight or what it was about is
 * gone or over; the switch is off; not done, for a reason that is said; or it was done and Claude
 * has not shown that it took it.
 */
export type AppSteerResult = 'done' | 'held' | 'gone' | 'off' | 'refused' | 'unsure';

/** What an app may send once it said hello. */
export const AppMessage = z.discriminatedUnion('type', [
  AppAnswer,
  AppSteer,
  z.strictObject({ type: z.literal('ping') }),
  z.strictObject({ type: z.literal('pong') }),
  z.strictObject({ type: z.literal('bye') }),
  /** The start of Claude's last message in a flight. */
  z.strictObject({
    type: z.literal('detail'),
    id: z.string().min(1).max(64),
    flight: FlightId,
  }),
  /** Bring FlightDirector to the front, at a flight or as it is. */
  z.strictObject({ type: z.literal('show'), flight: FlightId.optional() }),
]);
export type AppMessage = z.infer<typeof AppMessage>;

export const APP_CLOSING = ['quit', 'update', 'off', 'removed', 'version'] as const;
export type AppClosing = (typeof APP_CLOSING)[number];

/** Connected apps as Settings shows them. No key is ever in here. */
export const AppsState = z.object({
  on: z.boolean(),
  /** Whether it listens now, and why not when it should. */
  listening: z.boolean(),
  error: z.string().nullable(),
  /** What an app is told this computer is called. The user's words, never the device name. */
  label: z.string(),
  apps: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      pairedAt: z.number(),
      lastSeenAt: z.number().nullable(),
      connected: z.boolean(),
      /** The user lets it answer cards by voice (#712). */
      answers: z.boolean(),
      /** The user lets it message, start, and stop flights by voice (#716). */
      steers: z.boolean(),
    }),
  ),
  /** While pairing: `app` once one asked, and then the digits it shows are to be entered. */
  pairing: z
    .object({ endsAt: z.number(), app: z.string().nullable(), triesLeft: z.number() })
    .nullable(),
  /** How the last pairing ended, when it did not pair. */
  ended: z.string().nullable(),
  /** Something the user should know, such as another program that tried to be an app. */
  notice: z.string().nullable(),
});
export type AppsState = z.infer<typeof AppsState>;
export const AppsOnRequest = z.object({ on: z.boolean() });
/** One of the user's switches for one app. */
export const AppSwitchRequest = z.object({ on: z.boolean() });
export const AppsLabelRequest = z.object({ label: ComputerLabel });
export const AppDigitsRequest = z.object({ digits: z.string().regex(/^\d{6}$/) });

// Between the daemon and Electron main, on the daemon's own stdio: main keeps the keys in Windows'
// protected storage.
export const AppHostRequest = z.discriminatedUnion('do', [
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('keys') }),
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('keep'),
    app: AppId,
    key: Bytes32,
  }),
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('forget'),
    app: AppId,
  }),
  /** Bring the board to the front, at a flight or as it is. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('show'),
    flight: FlightId.nullable(),
  }),
]);
export type AppHostRequest = z.infer<typeof AppHostRequest>;
export const AppHostAnswer = z.object({
  type: z.literal('app-host-answer'),
  id: z.number().int(),
  ok: z.boolean(),
  keys: z.record(AppId, Bytes32).optional(),
});
export type AppHostAnswer = z.infer<typeof AppHostAnswer>;
/** Main says whether one of FlightDirector's windows has the focus. */
export const AppHostFront = z.object({ type: z.literal('front'), front: z.boolean() });
/** Windows is about to sign the user out, and ends the programs in an order of its own (#713). */
export const AppHostSessionEnding = z.object({ type: z.literal('session-ending') });
/** The PC is about to sleep, or is awake again (#721). */
export const AppHostPower = z.object({ type: z.literal('power'), asleep: z.boolean() });
/** Main says why the daemon is about to stop: the daemon cannot tell a quit from an update. */
export const AppHostStopping = z.object({
  type: z.literal('stopping'),
  why: z.enum(['quit', 'update']),
});
