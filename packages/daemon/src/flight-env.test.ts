import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { flightEnv } from './flight-env.js';

describe('flightEnv', () => {
  it('strips Electron and parent Claude session markers, keeping everything else', () => {
    const env = flightEnv({
      Path: 'C:\\Windows',
      ELECTRON_RUN_AS_NODE: '1',
      CLAUDECODE: '1',
      claude_code_child_session: '1',
      CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
      ANTHROPIC_MODEL: 'x',
      EMPTY: undefined,
    });
    expect(env).toEqual({
      Path: 'C:\\Windows',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
      ANTHROPIC_MODEL: 'x',
      NO_PROXY: '127.0.0.1,localhost',
    });
  });

  it("strips an outer flight's FlightDirector variables, so its hook token never passes on", () => {
    const env = flightEnv({
      Path: 'C:\\Windows',
      FD_TOKEN: 'outer',
      fd_flight_id: 'f-1',
      FD_DAEMON_URL: 'u',
    });
    expect(env).toEqual({ Path: 'C:\\Windows', NO_PROXY: '127.0.0.1,localhost' });
  });

  it('keeps what Electron main tells the daemon out of every flight', () => {
    const env = flightEnv({
      Path: 'C:\\Windows',
      FD_DATA_DIR: 'C:\\Users\\Jane\\AppData\\Roaming\\FlightDirector',
      FD_APP_VERSION: '1.0.0',
      FD_UI_DIR: 'C:\\app\\ui',
      FD_PREVIOUS_RUN: 'last lines',
      FD_PROFILE: 'dev',
      FD_DEV_CWD: 'D:\\a',
      FD_UI_URL: 'http://127.0.0.1:5173',
      FD_DEV_NONCE: 'n',
      FD_DEMO_ROOT: 'D:\\demo',
    });
    // The demo's stand-in claude reads its own FD_DEMO_ variables.
    expect(env).toEqual({
      Path: 'C:\\Windows',
      FD_DEMO_ROOT: 'D:\\demo',
      NO_PROXY: '127.0.0.1,localhost',
    });
  });

  it("keeps the daemon's thread pool out of flights, and gives them the user's own (#717)", () => {
    // Electron main sets 32 for the daemon, and passes on what the user had.
    expect(flightEnv({ Path: 'p', UV_THREADPOOL_SIZE: '32' })).toEqual({
      Path: 'p',
      NO_PROXY: '127.0.0.1,localhost',
    });
    expect(
      flightEnv({ Path: 'p', UV_THREADPOOL_SIZE: '32', FD_USER_THREADPOOL_SIZE: '8' }),
    ).toEqual({ Path: 'p', UV_THREADPOOL_SIZE: '8', NO_PROXY: '127.0.0.1,localhost' });
  });

  it("never sends the daemon's loopback through a proxy, keeping the user's own exceptions", () => {
    expect(
      flightEnv({ HTTP_PROXY: 'http://proxy:8080', no_proxy: 'corp.example, LOCALHOST' }),
    ).toEqual({
      HTTP_PROXY: 'http://proxy:8080',
      no_proxy: 'corp.example,LOCALHOST,127.0.0.1',
    });
  });
});

// Every other claude process, and every gh, starts from the same environment as a flight, so a
// hook token the daemon inherited reaches none of them (#357).
describe('the claude and gh the daemon runs', () => {
  it.each(['sign-in.ts', 'gh.ts'])('%s starts them with flightEnv', (file) => {
    const source = readFileSync(path.join(import.meta.dirname, file), 'utf8');
    expect(source).toContain('...flightEnv(process.env)');
    expect(source).not.toMatch(/env: \{ \.\.\.process\.env/);
  });

  it.each(['issues.ts', 'pr.ts', 'clone.ts', 'diagnostics.ts'])(
    '%s starts gh only through runGh (#425)',
    (file) => {
      const source = readFileSync(path.join(import.meta.dirname, file), 'utf8');
      expect(source).toContain('runGh');
      expect(source).not.toMatch(/execFile\(\s*'gh'/);
    },
  );
});
