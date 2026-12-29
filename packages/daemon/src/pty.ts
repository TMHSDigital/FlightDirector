import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pty from 'node-pty';
import { flightEnv } from './flight-env.js';
import type { SpawnPty } from './flights.js';
import { assistantNotes, boardMcpConfig, hookSettings } from './hook-settings.js';
import { resolveClaudeSpawn } from './resolve-claude.js';
import { AUTH_LOGIN_ARGS } from './sign-in.js';
import { withTreeKill } from './tree-kill.js';
import { USAGE_LINE_FILE } from './usage.js';

export interface ClaudeSpawnerOptions {
  /** The daemon's base URL, e.g. http://127.0.0.1:51234. Known once the server listens. */
  daemonUrl: () => string;
  /** Where per-flight hook settings files go. Cleared when the spawner is created. */
  hooksDir: string;
  /** Whether a flight's settings add the status line that reports the plan's usage (#640). */
  statusLine?: () => boolean;
  /** For tests: node-pty's spawn, and how `claude` is found on PATH. */
  spawn?: typeof pty.spawn;
  resolve?: typeof resolveClaudeSpawn;
}

/**
 * Spawns `claude` in a PTY with this daemon's hooks: writes the flight's settings file, passes it
 * with --settings, and sets FD_FLIGHT_ID, FD_DAEMON_URL, and FD_TOKEN for the hooks to use. The
 * settings file is removed when the flight exits.
 */
export function createClaudeSpawner({
  daemonUrl,
  hooksDir,
  statusLine = () => false,
  spawn = pty.spawn,
  resolve = resolveClaudeSpawn,
}: ClaudeSpawnerOptions): SpawnPty {
  // Leftovers can only come from a crashed earlier run: the daemon never outlives its flights.
  // What cannot be removed (Windows refuses while another program has it open) is left: the files
  // hold no secret, and failing here would keep the daemon, and so the app, from starting.
  try {
    rmSync(hooksDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 });
  } catch (err) {
    console.error(`daemon: could not clear ${hooksDir}:`, err);
  }
  mkdirSync(hooksDir, { recursive: true });

  return ({ flightId, cwd, args, cols, rows, hookToken, board, notes, voice, signIn }) => {
    // The sign-in flight runs Claude Code's own sign-in: no session, so no hooks, settings, or token.
    if (signIn) {
      const { file, args: loginArgs } = resolve([...AUTH_LOGIN_ARGS], cwd);
      return withTreeKill(
        spawn(file, loginArgs, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env: { ...flightEnv(process.env), NoDefaultCurrentDirectoryInExePath: '1' },
        }),
        { label: `flight ${flightId}` },
      );
    }
    const base = daemonUrl();
    const settingsFile = path.join(hooksDir, `${flightId}.json`);
    const mcpFile = path.join(hooksDir, `${flightId}.mcp.json`);
    const notesFile = path.join(hooksDir, `${flightId}.notes.md`);
    // Find claude first, so a missing one leaves no settings file behind.
    const { file, args: spawnArgs } = resolve(
      [
        '--settings',
        settingsFile,
        ...(board ? ['--mcp-config', mcpFile] : []),
        // A file, so the user's text is never on a command line. Claude Code records a
        // conversation's system prompt and sends the record again on every resume: without
        // `off`, notes written or changed later would not reach the Assistant's conversation (#697).
        ...(notes
          ? ['--system-prompt-snapshot', 'off', '--append-system-prompt-file', notesFile]
          : []),
        ...args,
      ],
      cwd,
    );
    writeFileSync(
      settingsFile,
      JSON.stringify(
        hookSettings(
          `${base}/hooks/${flightId}`,
          board,
          statusLine() ? path.join(hooksDir, USAGE_LINE_FILE) : null,
          voice,
        ),
        null,
        2,
      ),
    );
    if (board) {
      writeFileSync(mcpFile, JSON.stringify(boardMcpConfig(`${base}/mcp/${flightId}`), null, 2));
    }
    if (notes) writeFileSync(notesFile, assistantNotes(notes));
    // Never throws: it runs inside node-pty's exit event, where a throw would be uncaught, end the
    // daemon, and keep the registry from ever hearing of the exit. Windows refuses to delete a
    // file another program (antivirus, an indexer) still has open; one left behind holds no
    // secret and goes when the daemon next starts.
    const removeFiles = () => {
      for (const generated of [settingsFile, mcpFile, notesFile]) {
        try {
          rmSync(generated, { force: true });
        } catch (err) {
          console.error(`daemon: could not remove ${generated}:`, err);
        }
      }
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, spawnArgs, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: {
          ...flightEnv(process.env),
          // An npm or pnpm claude.cmd shim runs a bare `node` through cmd.exe, which would look in
          // the flight folder (an untrusted repo) before PATH. This makes cmd.exe search PATH only.
          NoDefaultCurrentDirectoryInExePath: '1',
          FD_FLIGHT_ID: flightId,
          FD_DAEMON_URL: base,
          // The flight's own hook token, never the daemon's API token: everything Claude runs
          // inherits this environment.
          FD_TOKEN: hookToken,
        },
      });
    } catch (err) {
      // No flight will exit to remove them.
      removeFiles();
      throw err;
    }
    child.onExit(removeFiles);
    // Stop, close, Quit, and mission cleanup end what the flight started too, not only claude (#552).
    return withTreeKill(child, { label: `flight ${flightId}` });
  };
}
