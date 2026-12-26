// Variables a running Claude Code session sets for its own children. If FlightDirector is started
// from inside a Claude Code terminal, these would make every flight think it is a child session
// (for example, transcript saving turns off). User configuration such as
// CLAUDE_CODE_GIT_BASH_PATH is kept. FlightDirector's own flight variables go too: started from
// inside a flight, the sign-in tile (which sets none of its own) would otherwise carry that
// flight's hook token. What Electron main tells the daemon goes too: the data folder's path, the
// UI's, the last lines of the previous run's log, and the dev switches are the daemon's alone.
const STRIP = new Set(
  [
    'ELECTRON_RUN_AS_NODE',
    'FD_TOKEN',
    'FD_FLIGHT_ID',
    'FD_DAEMON_URL',
    'FD_DATA_DIR',
    'FD_APP_VERSION',
    'FD_UI_DIR',
    'FD_PREVIOUS_RUN',
    'FD_USER_THREADPOOL_SIZE',
    'UV_THREADPOOL_SIZE',
    'FD_PROFILE',
    'FD_DEV_CWD',
    'FD_UI_URL',
    'FD_DEV_NONCE',
    'CLAUDECODE',
    'CLAUDE_PID',
    'CLAUDE_EFFORT',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_EXECPATH',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_CHILD_NOTES_DIR',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
  ].map((k) => k.toUpperCase()),
);

/** Hosts a flight reaches the daemon on: never through a proxy the user's environment names. */
const LOOPBACK = ['127.0.0.1', 'localhost'];

/**
 * The environment a flight's claude process starts with. Keys compare case-insensitively. Its
 * NO_PROXY (whatever its case, the user's entries kept) also names the loopback hosts, so the
 * hooks and the board reach the daemon directly, with the flight's token, even behind a proxy.
 */
export function flightEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !STRIP.has(key.toUpperCase())) out[key] = value;
  }
  // The daemon's own pool is large (#584). In a flight it would make every Node program reserve
  // 8 MB for each of its threads (#717), so a flight gets what the user had set, if anything.
  if (env.FD_USER_THREADPOOL_SIZE) out.UV_THREADPOOL_SIZE = env.FD_USER_THREADPOOL_SIZE;
  const keys = Object.keys(out).filter((k) => k.toUpperCase() === 'NO_PROXY');
  for (const key of keys.length ? keys : ['NO_PROXY']) {
    const have = (out[key] ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const missing = LOOPBACK.filter((h) => !have.some((x) => x.toLowerCase() === h));
    out[key] = [...have, ...missing].join(',');
  }
  return out;
}
