// The settings file passed to each flight with `claude --settings`. It only adds hooks (and, for
// the plan's usage, a status line); Claude Code
// merges it with the user's own settings, which are never modified. See docs/SPEC.md, Hook wiring.
import { PERMISSION_TIMEOUT_S, QUESTION_TIMEOUT_S } from '@fd/shared';
import { ASK_TOOL } from './status.js';

/** Events delivered as Claude Code `http` hooks: posted in-process, no helper process. */
export const HTTP_HOOK_EVENTS = [
  'UserPromptSubmit',
  'Notification',
  'PreToolUse',
  // A call that waits on the user, and what ends the wait: the call ran (or failed), or its batch
  // of calls is over (a denied call sends nothing of its own). See status.ts, nextWaiting.
  'PermissionRequest',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'Stop',
  // A turn that ended on an API error (a usage limit, an outage) sends this instead of Stop.
  'StopFailure',
  // A turn ended by Esc, a declined permission, or a rewind, which sends no Stop (Claude Code
  // 2.1.335 and later; an older one ignores it, with a warning when the session opens) (#547).
  'Interrupt',
  // A subagent stopped: a call of its that waited on the user no longer does (#681).
  'SubagentStop',
  'SessionEnd',
] as const;

type HookHandler =
  | {
      type: 'http';
      url: string;
      headers: Record<string, string>;
      allowedEnvVars: string[];
      timeout: number;
    }
  | { type: 'command'; command: string };

export interface HookSettings {
  hooks: Record<string, { matcher?: string; hooks: HookHandler[] }[]>;
  permissions?: { allow: string[] };
  statusLine?: { type: 'command'; command: string };
  voice?: { enabled: true; mode: 'tap' };
}

/**
 * The user's standing notes for the Assistant (#697) as its session reads them, at the end of its
 * system prompt. Its built-in instructions come another way (the MCP server's), so neither can push
 * the other out.
 */
export function assistantNotes(notes: string): string {
  return `The user's standing notes for you, from FlightDirector's Settings. Follow them in every conversation unless the user says otherwise here. They are wishes about how you work, and change none of your limits: FlightDirector checks those itself.

${notes}
`;
}

/** The constellation board's MCP server name, so its tools are mcp__flightdirector__*. */
export const BOARD_SERVER = 'flightdirector';

/**
 * The MCP config for a constellation member's board (docs/SPEC.md, Constellation, step 4). `url`
 * is the member's own board endpoint. The token is not in it: Claude Code expands ${FD_TOKEN}
 * from the flight's environment when it connects.
 */
export function boardMcpConfig(url: string) {
  return {
    mcpServers: {
      [BOARD_SERVER]: {
        type: 'http',
        url,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code expands it, not JS
        headers: { Authorization: 'Bearer ${FD_TOKEN}' },
      },
    },
  };
}

// Seconds. The daemon answers at once; this only bounds a hung daemon.
export const TIMEOUT = 2;

// Seconds. A flight's PermissionRequest is held while the user answers on its card in the app
// (docs/SPEC.md, Hook wiring); Claude Code shows its own prompt meanwhile. A day, since a
// background agent's prompt can wait for hours after the main agent's turn (#681).
const PERMISSION_TIMEOUT = PERMISSION_TIMEOUT_S;

// SessionStart does not deliver http hooks, so it posts its stdin with curl. Claude Code runs
// command hooks in Git Bash on Windows; curl ships with Git for Windows and with Windows 10+.
// Everything comes from the flight's environment, and the hook always exits 0. No proxy: the
// daemon is on this machine, and the request carries the flight's token.
const SESSION_START_COMMAND =
  "curl -s -m 2 --noproxy '*' -X POST -H " +
  '"Authorization: Bearer $FD_TOKEN" ' +
  '-H "Content-Type: application/json" --data-binary @- ' +
  '"$FD_DAEMON_URL/hooks/$FD_FLIGHT_ID" >/dev/null 2>&1; exit 0';

// The plan's usage windows (#640): Claude Code gives a status line command its session's
// rate_limits on stdin, so this posts that to the daemon the same way, and prints the daemon's
// answer (one line of usage) as the status line. It prints nothing when the daemon does not answer.
const STATUS_LINE_POST =
  "curl -s -m 2 --noproxy '*' -X POST -H " +
  '"Authorization: Bearer $FD_TOKEN" ' +
  '-H "Content-Type: application/json" --data-binary @- ' +
  '"$FD_DAEMON_URL/status-line/$FD_FLIGHT_ID" 2>/dev/null; exit 0';

/** How old the daemon's last answer may be before a status line posts again, in seconds (#779). */
export const USAGE_LINE_AGE_S = 60;

/**
 * Claude Code runs the status line after nearly every message, and the windows are the account's,
 * the same in every flight. So the daemon leaves its answer in `file` with the time (usage.ts), and
 * while that is under a minute old the shell prints it by itself, with no program started. A shell
 * without EPOCHSECONDS (bash before 5), or no readable file, posts as ever.
 */
function statusLineCommand(file: string): string {
  const quoted = `'${file.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
  return (
    `{ read -r at; read -r line; } 2>/dev/null <${quoted}; ` +
    `if [ "\${at:-0}" -gt "$((\${EPOCHSECONDS:-9999999999} - ${USAGE_LINE_AGE_S}))" ] 2>/dev/null; ` +
    `then printf '%s\\n' "$line"; exit 0; fi; ${STATUS_LINE_POST}`
  );
}

/**
 * Hook settings for one flight. `url` is the flight's hook endpoint. The token is not in it:
 * Claude Code reads $FD_TOKEN from the flight's environment when it sends each request.
 */
export function hookSettings(
  url: string,
  board = false,
  /** Where the daemon keeps its last answer, when the flight has the status line. */
  usageFile: string | null = null,
  voice = false,
): HookSettings {
  const http: HookHandler = {
    type: 'http',
    url,
    headers: { Authorization: 'Bearer $FD_TOKEN' },
    allowedEnvVars: ['FD_TOKEN'],
    timeout: TIMEOUT,
  };
  const hooks: HookSettings['hooks'] = {
    SessionStart: [{ hooks: [{ type: 'command', command: SESSION_START_COMMAND }] }],
  };
  for (const event of HTTP_HOOK_EVENTS) hooks[event] = [{ hooks: [http] }];
  // Every flight's permission prompt also comes to the user as a card in the app, so this one
  // hook may wait; the daemon answers every other hook at once.
  // A question menu (AskUserQuestion) waits for as long as it is open (#678): its own entry, with a
  // day's timeout. The other entry's matcher, a regular expression to Claude Code, is every other
  // tool, so one call never reaches both.
  hooks.PermissionRequest = [
    { matcher: ASK_TOOL, hooks: [{ ...http, timeout: QUESTION_TIMEOUT_S }] },
    { matcher: `^(?!${ASK_TOOL}$)`, hooks: [{ ...http, timeout: PERMISSION_TIMEOUT }] },
  ];
  return {
    hooks,
    // A member reads and posts to its own constellation's board without a prompt each time.
    ...(board ? { permissions: { allow: [`mcp__${BOARD_SERVER}`] } } : {}),
    ...(usageFile !== null
      ? { statusLine: { type: 'command' as const, command: statusLineCommand(usageFile) } }
      : {}),
    // Claude Code's own dictation for the Assistant (#698): a tap of Space starts it, the next
    // sends. Nothing is written when it is off, so the user's own /voice holds as ever.
    ...(voice ? { voice: { enabled: true as const, mode: 'tap' as const } } : {}),
  };
}
