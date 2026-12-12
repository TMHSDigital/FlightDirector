// Limits and rules the schemas share, with no dependencies, so protocol.ts and settings.ts can
// both use them without importing each other.

/**
 * The permission modes a flight or a mission may start with: those the dialogs offer. The modes
 * that skip prompts entirely (bypassPermissions, dontAsk) are refused, for a mission's whole crew
 * as for one flight.
 */
export const PERMISSION_MODES = ['manual', 'acceptEdits', 'auto', 'plan'] as const;

/**
 * Drive-letter (C:\ or C:/), UNC (\\server), or POSIX root. Not node:path, because the renderer
 * validates with these schemas too. One rule for every absolute path the schemas accept.
 */
export const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

/** How many members a mission may run, by default and at most. */
export const DEFAULT_MEMBER_CAP = 6;
export const MAX_MEMBER_CAP = 12;
