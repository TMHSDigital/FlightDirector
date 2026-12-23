import { z } from 'zod';
import { showHidden } from './move.js';

// Device access over Tailscale (docs/SPEC.md, Device access): the messages between the app's
// Settings and the daemon, and between a phone and the daemon's phone listener.

/** The header Tailscale Serve adds to a request from the tailnet; Funnel never does. */
export const TAILSCALE_LOGIN_HEADER = 'tailscale-user-login';

/** The https port Serve answers on, on the PC's tailnet name. */
export const PHONE_SERVE_PORT = 8443;

/** The most phones paired at once. */
export const MAX_PHONES = 5;
/** How long a pairing code is good for. */
export const PAIRING_MS = 5 * 60 * 1000;
/** Wrong codes that cancel a pairing. */
export const PAIRING_TRIES = 5;

/** A tailnet login as Serve reports it: an address, or a tagged node's name. */
export const TailnetLogin = z
  .string()
  .min(1)
  .max(254)
  .regex(/^[\x21-\x7e]+$/, 'not a tailnet login');

/** What the user calls a phone: shown in Settings and written to the log. */
export const PhoneName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}]+$/u, 'no control characters');

/** A pairing code: 128 bits as 32 hex digits, from the QR code. */
export const PairingCode = z.string().regex(/^[0-9a-f]{32}$/);

/** A phone's own token: 256 bits as 64 hex digits. The daemon keeps only its SHA-256. */
export const DeviceToken = z.string().regex(/^[0-9a-f]{64}$/);

/** A paired phone, as Settings lists it. Never its token. */
export const PhoneDevice = z.object({
  id: z.uuid(),
  name: PhoneName,
  login: TailnetLogin,
  pairedAt: z.number().int(),
  lastSeenAt: z.number().int().nullable(),
  /** How many connections it has open now. */
  connected: z.number().int().min(0),
});
export type PhoneDevice = z.infer<typeof PhoneDevice>;

/** devices.json: whether device access is on, the listener's port, and each phone's token hash. */
export const PhoneFile = z.object({
  enabled: z.boolean(),
  /** The phone listener's port, kept so Tailscale Serve keeps pointing at it. */
  port: z.number().int().min(1024).max(65535).nullable(),
  devices: z
    .array(
      z.object({
        id: z.uuid(),
        name: PhoneName,
        login: TailnetLogin,
        /** SHA-256 of its token, hex. */
        tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
        pairedAt: z.number().int(),
        lastSeenAt: z.number().int().nullable(),
      }),
    )
    .max(MAX_PHONES),
});
export type PhoneFile = z.infer<typeof PhoneFile>;

/** Device access as Settings shows it (GET /phone, the app's token only). */
export const PhoneState = z.object({
  enabled: z.boolean(),
  /** The phone listener's port on 127.0.0.1 while it listens. */
  port: z.number().int().nullable(),
  /** Why the listener is not up though device access is on. */
  error: z.string().max(500).nullable(),
  /** Whether the built phone page was found to serve. */
  page: z.boolean(),
  devices: z.array(PhoneDevice).max(MAX_PHONES),
  /** The pairing under way, with the code for the QR; null when there is none. */
  pairing: z
    .object({
      code: PairingCode,
      expiresAt: z.number().int(),
      /** A phone gave the code and waits for the user to confirm it here. */
      waiting: z.object({ name: PhoneName, login: TailnetLogin }).nullable(),
    })
    .nullable(),
  /** Why the last pairing ended without a phone (too many wrong codes, it ran out), until the next. */
  pairingEnded: z.string().max(200).optional(),
});
export type PhoneState = z.infer<typeof PhoneState>;

export const PhoneEnabledRequest = z.object({ enabled: z.boolean() });
export const PhoneConfirmRequest = z.object({ allow: z.boolean() });

/** A phone trading its pairing code for a token (the phone listener's POST /phone/pair). */
/** What a new device asks. A name with characters nobody sees could mislead on the card. */
export const PhonePairRequest = z.object({
  code: PairingCode,
  name: PhoneName.refine((n) => showHidden(n) === n, 'has characters that cannot be seen'),
});
export type PhonePairRequest = z.infer<typeof PhonePairRequest>;

export const PhonePairResponse = z.object({ token: DeviceToken, name: PhoneName });
export type PhonePairResponse = z.infer<typeof PhonePairResponse>;

/**
 * Tailscale Serve as Electron main found it: whether `tailscale` is installed, whether Serve
 * sends the phone port's https to the phone listener, and the address a phone opens.
 */
export const PhoneServeStatus = z.object({
  installed: z.boolean(),
  /** Serve answers on PHONE_SERVE_PORT and sends it to the phone listener's port. */
  serving: z.boolean(),
  /** `https://<this PC's tailnet name>:8443`, when Serve says. */
  url: z
    .string()
    .max(300)
    .regex(/^https:\/\/[a-z0-9.-]+(?::\d+)?$/)
    .nullable(),
  /** Funnel is on for that port: the phone listener refuses what comes through it. */
  funnel: z.boolean(),
  /** Why the last command failed, in tailscale's words. */
  error: z.string().max(500).nullable(),
});
export type PhoneServeStatus = z.infer<typeof PhoneServeStatus>;

/** The command the user runs themselves under "I will run it". */
export function serveCommand(port: number): string {
  return `tailscale serve --bg --https=${PHONE_SERVE_PORT} http://127.0.0.1:${port}`;
}
