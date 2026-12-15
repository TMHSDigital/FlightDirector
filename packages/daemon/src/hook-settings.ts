// The settings file passed to each flight with `claude --settings`. It only adds hooks; Claude Code
// merges it with the user's own settings, which are never modified. See docs/SPEC.md, Hook wiring.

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
  hooks: Record<string, { hooks: HookHandler[] }[]>;
  permissions?: { allow: string[] };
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
/** Milliseconds after a hook arrives past which Claude Code may have gone on without its answer. */
export const LATE_HOOK_MS = TIMEOUT * 1000 - 200;

// Seconds. A flight's PermissionRequest is held while the user answers on its card in the app
// (docs/SPEC.md, Hook wiring); Claude Code shows its own prompt meanwhile.
const PERMISSION_TIMEOUT = 600;

// SessionStart does not deliver http hooks, so it posts its stdin with curl. Claude Code runs
// command hooks in Git Bash on Windows; curl ships with Git for Windows and with Windows 10+.
// Everything comes from the flight's environment, and the hook always exits 0. No proxy: the
// daemon is on this machine, and the request carries the flight's token.
const SESSION_START_COMMAND =
  "curl -s -m 2 --noproxy '*' -X POST -H " +
  '"Authorization: Bearer $FD_TOKEN" ' +
  '-H "Content-Type: application/json" --data-binary @- ' +
  '"$FD_DAEMON_URL/hooks/$FD_FLIGHT_ID" >/dev/null 2>&1; exit 0';

/**
 * Hook settings for one flight. `url` is the flight's hook endpoint. The token is not in it:
 * Claude Code reads $FD_TOKEN from the flight's environment when it sends each request.
 */
export function hookSettings(url: string, board = false): HookSettings {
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
  hooks.PermissionRequest = [{ hooks: [{ ...http, timeout: PERMISSION_TIMEOUT }] }];
  if (!board) return { hooks };
  // A member reads and posts to its own constellation's board without a prompt each time.
  return { hooks, permissions: { allow: [`mcp__${BOARD_SERVER}`] } };
}
