// Connected apps (docs/SPEC.md, Connected apps; #691): what an app on this PC and FlightDirector
// say to each other, one JSON object on each line, and what Settings shows. An app may pass on the
// user's spoken answer to one card once its switch is on (#712). There is on purpose no message
// here that approves a plan, answers what the Assistant asks, or changes a setting.
import { z } from 'zod';
import { FlightId, FlightName } from './protocol.js';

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
// Acting (docs/SPEC.md, Connected apps, Acting). There is no act here, on purpose, that answers a
// permission, approves a plan, or changes a setting.
const ActId = z.string().min(1).max(64);
export const MAX_APP_PROMPT = 8000;
/** Long enough for an answer to every question, short enough for one line. */
const ActBody = z
  .string()
  .min(2)
  .max(48 * 1024);
export const AppAct = z.discriminatedUnion('do', [
  z.strictObject({
    id: ActId,
    do: z.literal('prompt'),
    flight: FlightId,
    rev: z.number().int(),
    text: z.string().min(1).max(MAX_APP_PROMPT),
  }),
  z.strictObject({ id: ActId, do: z.literal('stop'), flight: FlightId, startedAt: z.number() }),
  z.strictObject({
    id: ActId,
    do: z.literal('answer'),
    flight: FlightId,
    rev: z.number().int(),
    wait: z.string().min(1).max(64),
    answers: z
      .array(
        z.union([
          z.strictObject({ picks: z.array(z.number().int().min(0).max(100)).min(1).max(100) }),
          z.strictObject({ other: z.string().min(1).max(1000) }),
        ]),
      )
      .min(1)
      .max(20),
  }),
  z.strictObject({
    id: ActId,
    do: z.literal('start'),
    folder: z.string().min(1).max(64),
    name: FlightName.nullable(),
    text: z.string().min(1).max(MAX_APP_PROMPT).nullable(),
  }),
]);
export type AppAct = z.infer<typeof AppAct>;
export const AppActsMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('acts.ask'), commit: Bytes32 }),
  z.strictObject({ type: z.literal('acts.open'), nonce: Bytes32 }),
  z.strictObject({ type: z.literal('acts.resume'), mac: Bytes32 }),
  z.strictObject({ type: z.literal('acts.end') }),
  z.strictObject({ type: z.literal('act'), body: ActBody, mac: Bytes32 }),
  z.strictObject({ type: z.literal('act.look'), id: ActId }),
]);
export type AppActsMessage = z.infer<typeof AppActsMessage>;
/** Why an app may not act. */
export type ActsWhy =
  | 'refused'
  | 'ended'
  | 'time'
  | 'gone'
  | 'second'
  | 'wrong'
  | 'limit'
  | 'program'
  | 'press'
  | 'debugger';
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
  /** The words it sent, for a prompt, an answer, or a start. */
  said: z.string().optional(),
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

/** What an app may send once it said hello. */
export const AppMessage = z.discriminatedUnion('type', [
  AppAnswer,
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
export const AppAnswersRequest = z.object({ on: z.boolean() });
export const AppsLabelRequest = z.object({ label: ComputerLabel });
export const AppsFieldRequest = z.object({ focused: z.boolean() });
export const AppDigitsRequest = z.object({ digits: z.string().regex(/^\d{6}$/) });

// Between the daemon and Electron main, on the daemon's own stdio: main keeps the keys in Windows'
// protected storage, and for acting alone says which digits real keys typed.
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
  /** Watch the keyboard while the digits that let an app act are asked for, and stop. */
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('watch') }),
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('unwatch') }),
  /** Whether the digits field has the focus: digits typed anywhere else do not count. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('count'),
    on: z.boolean(),
  }),
  /** Bring the board to the front, at a flight or as it is. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('show'),
    flight: FlightId.nullable(),
  }),
  /** The digits real keys typed since the last time this was asked. */
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('typed') }),
  /** Watch for presses of a real mouse button, or stop. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('presses'),
    on: z.boolean(),
  }),
  /** Whether there was one just now that has not counted yet. */
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('press') }),
  /** The program that holds the other end of a connection: its port, and ours. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('program'),
    port: z.number().int(),
    ours: z.number().int(),
  }),
  z.object({ type: z.literal('app-host'), id: z.number().int(), do: z.literal('debugged') }),
  /** A silent Windows notification, while no window of FlightDirector's is in front. */
  z.object({
    type: z.literal('app-host'),
    id: z.number().int(),
    do: z.literal('tell'),
    text: z.string().max(300),
  }),
]);
export type AppHostRequest = z.infer<typeof AppHostRequest>;
/** A running program on this PC, as Windows knows it. */
export const AppProgram = z.object({
  pid: z.number().int(),
  startedAt: z.number(),
  file: z.string().min(1),
});
export type AppProgram = z.infer<typeof AppProgram>;
export const AppHostAnswer = z.object({
  type: z.literal('app-host-answer'),
  id: z.number().int(),
  ok: z.boolean(),
  keys: z.record(AppId, Bytes32).optional(),
  typed: z
    .object({ digits: z.string().max(64), madeUp: z.boolean(), confirmed: z.boolean() })
    .optional(),
  press: z.boolean().optional(),
  program: AppProgram.optional(),
  debugged: z.boolean().optional(),
});
export type AppHostAnswer = z.infer<typeof AppHostAnswer>;
/** Main says whether one of FlightDirector's windows has the focus. */
export const AppHostFront = z.object({ type: z.literal('front'), front: z.boolean() });
/** Main says why the daemon is about to stop: the daemon cannot tell a quit from an update. */
export const AppHostStopping = z.object({
  type: z.literal('stopping'),
  why: z.enum(['quit', 'update']),
});
