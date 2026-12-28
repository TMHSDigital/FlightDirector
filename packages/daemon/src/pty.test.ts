import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type pty from 'node-pty';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSISTANT_INSTRUCTIONS } from './assistant-tools.js';
import { FlightRegistry } from './flights.js';
import { assistantNotes, boardMcpConfig, hookSettings } from './hook-settings.js';
import { createClaudeSpawner } from './pty.js';

const TOKEN = 'secret-token-0123456789abcdef';
const URL = 'http://127.0.0.1:51234';

let base: string;
let hooksDir: string;
beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'fd pty '));
  hooksDir = path.join(base, 'hook settings');
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A fake node-pty spawn: records each call and lets the test end the process. */
function fakeSpawn() {
  const calls: { file: string; args: string[] | string; env: Record<string, string> }[] = [];
  // Every listener, as node-pty keeps them: the spawner and its tree kill (#552) both listen.
  const exits: (() => void)[] = [];
  const spawn = ((file: string, args: string[] | string, options: pty.IPtyForkOptions) => {
    calls.push({ file, args, env: options.env as Record<string, string> });
    return {
      pid: 1,
      onData: () => ({ dispose: () => {} }),
      onExit: (fn: () => void) => {
        exits.push(fn);
        return { dispose: () => {} };
      },
      write: () => {},
      resize: () => {},
      kill: () => {},
    };
  }) as unknown as typeof pty.spawn;
  return {
    spawn,
    calls,
    exit: () => {
      for (const fn of exits) fn();
    },
  };
}

describe('createClaudeSpawner', () => {
  it('writes the hook settings without the token and passes them with --settings', () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    spawnClaude({
      flightId: 'f-1',
      cwd: base,
      args: ['--model', 'opus'],
      cols: 80,
      rows: 24,
      hookToken: TOKEN,
    });

    const file = path.join(hooksDir, 'f-1.json');
    const text = readFileSync(file, 'utf8');
    expect(JSON.parse(text)).toEqual(hookSettings(`${URL}/hooks/f-1`));
    expect(text).not.toContain(TOKEN);

    const [call] = fake.calls;
    expect(call?.args).toEqual(['--settings', file, '--model', 'opus']);
    expect(call?.env).toMatchObject({
      FD_TOKEN: TOKEN,
      FD_FLIGHT_ID: 'f-1',
      FD_DAEMON_URL: URL,
      // cmd.exe (which runs an npm claude.cmd) must not look for programs in the flight folder.
      NoDefaultCurrentDirectoryInExePath: '1',
    });

    fake.exit();
    expect(existsSync(file)).toBe(false);
  });

  it('connects a constellation member to its board without the token on disk', () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    spawnClaude({
      flightId: 'f-2',
      cwd: base,
      args: [],
      cols: 80,
      rows: 24,
      hookToken: TOKEN,
      board: true,
    });
    const settingsFile = path.join(hooksDir, 'f-2.json');
    const mcpFile = path.join(hooksDir, 'f-2.mcp.json');
    const mcp = readFileSync(mcpFile, 'utf8');
    expect(JSON.parse(mcp)).toEqual(boardMcpConfig(`${URL}/mcp/f-2`));
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal text Claude Code expands
    expect(mcp).toContain('Bearer ${FD_TOKEN}');
    expect(mcp).not.toContain(TOKEN);
    expect(JSON.parse(readFileSync(settingsFile, 'utf8')).permissions).toEqual({
      allow: ['mcp__flightdirector'],
    });
    expect(fake.calls[0]?.args).toEqual(['--settings', settingsFile, '--mcp-config', mcpFile]);
    fake.exit();
    expect(existsSync(mcpFile)).toBe(false);
  });

  it("gives the Assistant the user's notes whole, beside its built-in instructions (#697)", () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    const notes = `"acme" means D:\\work\\acme-api & more\n${'n'.repeat(1950)} the end`;
    const start = { cwd: base, args: [], cols: 80, rows: 24, hookToken: TOKEN, board: true };
    spawnClaude({ ...start, flightId: 'f-3', notes });

    const args = fake.calls[0]?.args as string[];
    const file = path.join(hooksDir, 'f-3.notes.md');
    // Without `off`, a resumed conversation sends the prompt it recorded, not these notes.
    expect(args.slice(4)).toEqual([
      '--system-prompt-snapshot',
      'off',
      '--append-system-prompt-file',
      file,
    ]);
    expect(args.join(' ')).not.toContain('acme');
    expect(readFileSync(file, 'utf8')).toBe(assistantNotes(notes));
    expect(readFileSync(file, 'utf8')).toContain(notes);
    // The built-in ones come from its MCP server, of which Claude Code reads 4,096 characters.
    expect(args.slice(2, 4)).toEqual(['--mcp-config', path.join(hooksDir, 'f-3.mcp.json')]);
    expect(ASSISTANT_INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
    fake.exit();
    expect(existsSync(file)).toBe(false);

    // None: started as ever.
    spawnClaude({ ...start, flightId: 'f-4' });
    expect(fake.calls[1]?.args).toHaveLength(4);
    expect(existsSync(path.join(hooksDir, 'f-4.notes.md'))).toBe(false);
  });

  it("turns dictation on in the Assistant's own settings file, and no other (#698)", () => {
    const fake = fakeSpawn();
    const registry = new FlightRegistry(
      createClaudeSpawner({
        daemonUrl: () => URL,
        hooksDir,
        spawn: fake.spawn,
        resolve: (args) => ({ file: 'claude.exe', args }),
      }),
    );
    const settingsOf = (id: string) =>
      JSON.parse(readFileSync(path.join(hooksDir, `${id}.json`), 'utf8'));
    const me = registry.create(base, { role: 'assistant', voice: true });
    const other = registry.create(base, { voice: true });
    expect(settingsOf(me.id).voice).toEqual({ enabled: true, mode: 'tap' });
    expect(settingsOf(other.id)).not.toHaveProperty('voice');
    expect(other).not.toHaveProperty('voice');
    expect(fake.calls.flatMap((call) => call.args).join(' ')).not.toContain('voice');
  });

  it('runs only claude auth login for the sign-in flight, with no settings or token (#335)', () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    spawnClaude({
      flightId: 'f-3',
      cwd: base,
      args: ['--model', 'opus'],
      cols: 80,
      rows: 24,
      hookToken: TOKEN,
      signIn: true,
    });
    const [call] = fake.calls;
    expect(call?.args).toEqual(['auth', 'login']);
    expect(call?.env).toMatchObject({ NoDefaultCurrentDirectoryInExePath: '1' });
    expect(call?.env).not.toHaveProperty('FD_TOKEN');
    expect(call?.env).not.toHaveProperty('FD_FLIGHT_ID');
    expect(existsSync(path.join(hooksDir, 'f-3.json'))).toBe(false);
  });

  it('writes no settings file when claude is not found', () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: () => {
        throw new Error('claude was not found on PATH');
      },
    });
    const start = () =>
      spawnClaude({ flightId: 'f-1', cwd: base, args: [], cols: 80, rows: 24, hookToken: TOKEN });
    expect(start).toThrow(/not found on PATH/);
    expect(existsSync(path.join(hooksDir, 'f-1.json'))).toBe(false);
    expect(fake.calls).toEqual([]);
  });

  it('never throws from the exit cleanup, and still removes what it can', () => {
    const fake = fakeSpawn();
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: fake.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    spawnClaude({
      flightId: 'f-3',
      cwd: base,
      args: [],
      cols: 80,
      rows: 24,
      hookToken: TOKEN,
      board: true,
    });
    // Stands in for a settings file Windows will not delete yet (a scanner still has it open):
    // a folder in its place fails the same call. A throw here would be uncaught in the daemon,
    // inside node-pty's exit event, and would end every flight.
    const settingsFile = path.join(hooksDir, 'f-3.json');
    rmSync(settingsFile);
    mkdirSync(settingsFile);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => fake.exit()).not.toThrow();
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
    expect(existsSync(path.join(hooksDir, 'f-3.mcp.json'))).toBe(false);
  });

  it('leaves no settings files behind when the PTY fails to start', () => {
    const spawnClaude = createClaudeSpawner({
      daemonUrl: () => URL,
      hooksDir,
      spawn: (() => {
        throw new Error('File not found: ');
      }) as unknown as typeof pty.spawn,
      resolve: (args) => ({ file: 'claude.exe', args }),
    });
    const start = () =>
      spawnClaude({
        flightId: 'f-4',
        cwd: base,
        args: [],
        cols: 80,
        rows: 24,
        hookToken: TOKEN,
        board: true,
      });
    expect(start).toThrow(/File not found/);
    expect(existsSync(path.join(hooksDir, 'f-4.json'))).toBe(false);
    expect(existsSync(path.join(hooksDir, 'f-4.mcp.json'))).toBe(false);
  });

  it('still starts when the settings folder of an earlier run cannot be cleared', async () => {
    // Windows will not remove a folder another program is using; here, one running in it.
    mkdirSync(hooksDir, { recursive: true });
    const holder = spawn(
      process.execPath,
      ['-e', "console.log('up'); setInterval(() => {}, 1000)"],
      {
        cwd: hooksDir,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.once('data', () => resolve());
        holder.once('error', reject);
      });
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
      const fake = fakeSpawn();
      const spawnClaude = createClaudeSpawner({
        daemonUrl: () => URL,
        hooksDir,
        spawn: fake.spawn,
        resolve: (args) => ({ file: 'claude.exe', args }),
      });
      logged.mockRestore();
      spawnClaude({ flightId: 'f-5', cwd: base, args: [], cols: 80, rows: 24, hookToken: TOKEN });
      expect(existsSync(path.join(hooksDir, 'f-5.json'))).toBe(true);
    } finally {
      const gone = new Promise((resolve) => holder.once('exit', resolve));
      holder.kill();
      await gone;
    }
  });

  it('clears settings files left by an earlier run', () => {
    mkdirSync(hooksDir, { recursive: true });
    const stale = path.join(hooksDir, 'old-flight.json');
    writeFileSync(stale, '{}');
    createClaudeSpawner({ daemonUrl: () => URL, hooksDir });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(hooksDir)).toBe(true);
  });
});
