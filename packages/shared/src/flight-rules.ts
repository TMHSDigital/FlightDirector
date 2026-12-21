// The user's standing rules for every flight (docs/SPEC.md, Rules for every flight; #519): calls
// that are always refused, and calls that always come to them as a card. The user's alone: no
// tool of the Assistant's changes them.
import { z } from 'zod';

/** The most rules a user keeps. */
export const MAX_FLIGHT_RULES = 50;
/** The longest match (a command's start, or a path or glob) and reason. */
export const MAX_RULE_MATCH = 200;
export const MAX_RULE_REASON = 300;

/**
 * Which calls a rule looks at: `Bash` a shell command (PowerShell's too), `Edit` a change to a file
 * (NotebookEdit too), `Write` a file written whole, `any` every call that runs a command or names a
 * file, reads included.
 */
export const RULE_TOOLS = ['Bash', 'Edit', 'Write', 'any'] as const;
export type RuleTool = (typeof RULE_TOOLS)[number];

export const FlightRule = z.object({
  tool: z.enum(RULE_TOOLS),
  /** The start of a command (`git push`), or a path or glob (`.env`, `migrations/**`). */
  match: z.string().trim().min(1).max(MAX_RULE_MATCH),
  /** `deny` refuses the call; `ask` raises a card, whatever the flight's permission mode. */
  action: z.enum(['deny', 'ask']),
  /** Told to Claude when the call is refused, and shown on the card. */
  reason: z.string().trim().min(1).max(MAX_RULE_REASON).optional(),
});
export type FlightRule = z.infer<typeof FlightRule>;
