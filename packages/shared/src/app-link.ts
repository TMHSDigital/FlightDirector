// Connected apps (docs/SPEC.md, Connected apps; #691): what an app on this PC and FlightDirector
// say to each other, one JSON object on each line, and what Settings shows. There is on purpose no
// message here that answers a permission, approves a plan, or answers what the Assistant asks.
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
/** What an app may send once it said hello. */
export const AppMessage = z.discriminatedUnion('type', [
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
    }),
  ),
  /** While pairing: `app` once one asked, and then the digits it shows are to be typed. */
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
export const AppsLabelRequest = z.object({ label: ComputerLabel });
export const AppsFieldRequest = z.object({ focused: z.boolean() });
export const AppDigitsRequest = z.object({ digits: z.string().regex(/^\d{6}$/) });

// Between the daemon and Electron main, on the daemon's own stdio: main keeps the keys in Windows'
// protected storage, and says which digits real keys typed.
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
  /** Watch the keyboard while the digits are asked for, and stop. */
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
]);
export type AppHostRequest = z.infer<typeof AppHostRequest>;
export const AppHostAnswer = z.object({
  type: z.literal('app-host-answer'),
  id: z.number().int(),
  ok: z.boolean(),
  keys: z.record(AppId, Bytes32).optional(),
  typed: z.object({ digits: z.string().max(64), madeUp: z.boolean() }).optional(),
});
export type AppHostAnswer = z.infer<typeof AppHostAnswer>;
/** Main says whether one of FlightDirector's windows has the focus. */
export const AppHostFront = z.object({ type: z.literal('front'), front: z.boolean() });
/** Main says why the daemon is about to stop: the daemon cannot tell a quit from an update. */
export const AppHostStopping = z.object({
  type: z.literal('stopping'),
  why: z.enum(['quit', 'update']),
});
