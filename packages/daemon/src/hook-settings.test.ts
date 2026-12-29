import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HTTP_HOOK_EVENTS, hookSettings } from './hook-settings.js';
import { USAGE_LINE_FILE, UsageStore } from './usage.js';

/** Git Bash, which Claude Code runs a status line's command with. */
const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

describe('hookSettings', () => {
  const url = 'http://127.0.0.1:51234/hooks/0b0e-flight';
  const settings = hookSettings(url);
  const USAGE = "C:\\it's here\\usage-line.txt";

  it('sends every status event to the flight URL over http, token from the environment', () => {
    for (const event of HTTP_HOOK_EVENTS.filter((e) => e !== 'PermissionRequest')) {
      expect(settings.hooks[event]).toEqual([
        {
          hooks: [
            {
              type: 'http',
              url,
              headers: { Authorization: 'Bearer $FD_TOKEN' },
              allowedEnvVars: ['FD_TOKEN'],
              timeout: 2,
            },
          ],
        },
      ]);
    }
    expect(HTTP_HOOK_EVENTS).toEqual(
      expect.arrayContaining(['UserPromptSubmit', 'Notification', 'Stop', 'PostToolUse']),
    );
  });

  it('hears every flight ask for a permission, and what ends the wait', () => {
    // needs-you comes from PermissionRequest and goes with that call's PostToolUse (#174).
    expect(HTTP_HOOK_EVENTS).toEqual(
      expect.arrayContaining([
        'PermissionRequest',
        'PostToolUseFailure',
        'PostToolBatch',
        // A background agent that stopped ends its waiting calls (#681).
        'SubagentStop',
      ]),
    );
    // Held while the user answers its card in the app (#193): the one hook that may wait, for a
    // plain flight as for a mission's, with the token still read from the environment.
    const held = (timeout: number) => ({
      type: 'http',
      url,
      headers: { Authorization: 'Bearer $FD_TOKEN' },
      allowedEnvVars: ['FD_TOKEN'],
      timeout,
    });
    // A question menu waits a day (#678), and so does every other tool since a background agent's
    // prompt can wait for hours (#681): still one entry each.
    expect(settings.hooks.PermissionRequest).toEqual([
      { matcher: 'AskUserQuestion', hooks: [held(86_400)] },
      { matcher: '^(?!AskUserQuestion$)', hooks: [held(86_400)] },
    ]);
  });

  it('sends each call to exactly one PermissionRequest entry (#678)', () => {
    // Claude Code reads a matcher of plain letters as the exact tool name, and any other as an
    // unanchored JavaScript regular expression.
    const entries = settings.hooks.PermissionRequest ?? [];
    const matches = (matcher: string, tool: string) =>
      /^[\w\s,|-]*$/.test(matcher) ? matcher === tool : new RegExp(matcher).test(tool);
    for (const tool of ['AskUserQuestion', 'Bash', 'Edit', 'AskUserQuestions', 'mcp__x__ask']) {
      const hit = entries.filter((e) => matches(e.matcher ?? '', tool));
      expect(hit, tool).toHaveLength(1);
    }
    expect(
      entries.find((e) => matches(e.matcher ?? '', 'AskUserQuestion'))?.hooks[0],
    ).toMatchObject({ timeout: 86_400 });
  });

  it('posts SessionStart with curl from Git Bash, always exiting 0', () => {
    const [entry] = settings.hooks.SessionStart ?? [];
    const command = entry?.hooks[0];
    expect(command?.type).toBe('command');
    const text = command?.type === 'command' ? command.command : '';
    expect(text).toContain('curl');
    // Straight to the daemon on this machine, never through a proxy.
    expect(text).toContain("--noproxy '*'");
    expect(text).toContain('$FD_DAEMON_URL/hooks/$FD_FLIGHT_ID');
    expect(text).toContain('Bearer $FD_TOKEN');
    expect(text).toMatch(/exit 0$/);
  });

  it('gives a constellation member its board, and no one else', () => {
    expect(settings.permissions).toBeUndefined();
    const mission = hookSettings(url, true);
    expect(mission.hooks.PermissionRequest?.[1]?.hooks[0]).toMatchObject({
      type: 'http',
      url,
      timeout: 86_400,
    });
    expect(mission.permissions).toEqual({ allow: ['mcp__flightdirector'] });
  });

  it("turns Claude Code's dictation on only when asked, and says nothing of it otherwise (#698)", () => {
    expect(settings).not.toHaveProperty('voice');
    expect(hookSettings(url, true, USAGE)).not.toHaveProperty('voice');
    const { voice, ...rest } = hookSettings(url, true, USAGE, true);
    expect(voice).toEqual({ enabled: true, mode: 'tap' });
    expect(rest).toEqual(hookSettings(url, true, USAGE));
  });

  it("adds the status line that reports the plan's usage only when asked (#640)", () => {
    expect(settings.statusLine).toBeUndefined();
    const line = hookSettings(url, false, USAGE).statusLine;
    expect(line?.type).toBe('command');
    expect(line?.command).toContain('"$FD_DAEMON_URL/status-line/$FD_FLIGHT_ID"');
    expect(line?.command).toContain('--data-binary @-');
    expect(line?.command).toMatch(/; exit 0$/);
  });

  describe.runIf(existsSync(BASH))('a status line of the last minute (#779)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "it's a "));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, USAGE_LINE_FILE);
    const command = hookSettings(url, false, file).statusLine?.command ?? '';
    /** What the command prints when no daemon answers, so only what it finds in the file. */
    const printed = () => {
      const env = { ...process.env, FD_DAEMON_URL: 'http://127.0.0.1:9', FD_FLIGHT_ID: 'x' };
      return spawnSync(BASH, ['-c', command], { input: '{}', env, encoding: 'utf8' }).stdout;
    };
    const LINE = 'Plan usage: Weekly 41%, 5-hour 24%';

    it('is printed from the file, and an older, missing, or broken one is not', async () => {
      expect(printed()).toBe('');
      await new UsageStore(file).keepLine(LINE, Date.now());
      expect(printed()).toBe(`${LINE}\n`);
      await new UsageStore(file).keepLine(LINE, Date.now() - 61_000);
      expect(printed()).toBe('');
      writeFileSync(file, 'not a time\nand a line\n');
      expect(printed()).toBe('');
    });
  });

  it('never writes the token into the file', () => {
    expect(JSON.stringify(settings)).not.toMatch(/Bearer [^$]/);
    expect(JSON.stringify(hookSettings(url, true))).not.toMatch(/Bearer [^$]/);
    expect(JSON.stringify(hookSettings(url, true, USAGE))).not.toMatch(/Bearer [^$]/);
  });
});
