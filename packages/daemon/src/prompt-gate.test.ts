// Nothing is typed, Enter above all, unless Claude's prompt box is on the screen to take it (#682).
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ENTER_TRIES,
  FlightRegistry,
  HOOKS_MISSING_MS,
  MENU_NOTICE,
  MENU_OPEN,
  PROMPT_TAKEN_MS,
  type PtyLike,
  STARTUP_NOTICE,
} from './flights.js';

const CWD = path.resolve('repo');
const RULE = '─'.repeat(60);

/** A stand-in for Claude Code's screen: its prompt box, a menu, or a command that runs. */
class Claude implements PtyLike {
  pid = 1;
  writes: string[] = [];
  /** What it does with a paste: shows it in its box, or nothing (it hangs). */
  echoes = true;
  text = '';
  /** Options an Enter chose in the menu. */
  chosen = 0;
  shows: 'box' | 'menu' | 'busy' | 'trust' = 'box';
  onEnter: (text: string) => void = () => {};
  #data: ((d: string) => void)[] = [];
  onData = (fn: (d: string) => void) => {
    this.#data.push(fn);
    return { dispose: () => {} };
  };
  exit: (e: { exitCode: number }) => void = () => {};
  onExit = (fn: (e: { exitCode: number }) => void) => {
    this.exit = fn;
    return { dispose: () => {} };
  };
  resize() {}
  kill() {}
  draw(shows = this.shows) {
    this.shows = shows;
    const screen =
      shows === 'trust'
        ? `${RULE}\r\n Accessing workspace:\r\n Quick safety check: Is this a project you created or one you trust?\r\n ❯ 1. Yes, I trust this folder\r\n   2. No, exit\r\n Enter to confirm · Esc to cancel`
        : shows === 'menu'
          ? `${RULE}\r\n  Select model\r\n  ❯ 1. Opus\r\n    2. Haiku\r\n  enter to save · esc to cancel`
          : `${RULE}\r\n❯ ${this.text}\r\n${RULE}\r\n  manual mode on${shows === 'busy' ? ' · esc to interrupt' : ''}\x1b[2;${3 + this.text.length}H`;
    for (const fn of this.#data) fn(`\x1b[2J\x1b[H${screen}`);
  }
  write(d: string) {
    this.writes.push(d);
    if (this.shows === 'menu' || this.shows === 'trust') {
      if (d === '\r') this.chosen++;
      return;
    }
    if (d === '\r') {
      const text = this.text;
      this.text = '';
      this.draw();
      this.onEnter(text);
      return;
    }
    if (!this.echoes) return;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the marks around a paste
    this.text += d.replace(/\x1b\[20[01]~/g, '');
    this.draw();
  }
}

async function setup() {
  let now = 1_000;
  const timers: { at: number; fn: () => void }[] = [];
  const claude = new Claude();
  const registry = new FlightRegistry(() => claude, {
    isDirectory: () => true,
    now: () => now,
    noSessionStart: false,
    soon: (fn) => fn(),
    later: (fn, ms) => void timers.push({ at: now + ms, fn }),
  });
  /** xterm parses what is written on timers of its own. */
  const drawn = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  const wait = async (ms: number) => {
    const end = now + ms;
    await drawn();
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers[0] || timers[0].at > end) break;
      const next = timers.shift() as { at: number; fn: () => void };
      now = Math.max(now, next.at);
      next.fn();
      await drawn();
    }
    now = end;
  };
  const start = async (options: { prompt?: string; role?: 'assistant' } = {}) => {
    const { id } = registry.create(CWD, options);
    claude.onEnter = () => registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    return id;
  };
  const id = await start();
  claude.draw();
  registry.hook(id, { hook_event_name: 'SessionStart' });
  registry.hook(id, { hook_event_name: 'Stop' });
  await wait(1000);
  const status = () => registry.info(id).status;
  const enters = () => claude.writes.filter((w) => w === '\r').length;
  /** The user opens a menu in the tile: a slash command, for which no hook comes. */
  const openMenu = async () => {
    registry.input(id, '/model');
    await wait(400);
    claude.onEnter = () => {
      claude.shows = 'menu';
      claude.draw();
    };
    registry.input(id, '\r');
    await wait(1000);
    claude.writes = [];
  };
  const taken = () => {
    claude.onEnter = () => registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
  };
  return { registry, claude, id, wait, status, enters, openMenu, taken, start };
}

describe('a flight with a menu open, or a local command running (#682)', () => {
  it('needs the user while a slash menu is open, and is idle again after it', async () => {
    const { registry, claude, id, wait, status, openMenu } = await setup();
    expect(status()).toBe('done');
    await openMenu();
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      local: 'menu',
      notice: MENU_NOTICE,
    });
    // The idle reminder, a background agent's tool, and a look at it change nothing.
    registry.hook(id, { hook_event_name: 'Notification', notification_type: 'idle_prompt' });
    registry.hook(id, { hook_event_name: 'PreToolUse', tool_name: 'Bash', agent_id: 'a' });
    registry.seen(id);
    expect(status()).toBe('needs-you');
    claude.draw('box');
    await wait(1000);
    expect(registry.info(id)).toMatchObject({ status: 'idle', notice: null });
    expect(registry.info(id).local).toBeUndefined();
  });

  it('types nothing into the menu, by any path', async () => {
    const { registry, claude, id, wait, openMenu } = await setup();
    await openMenu();
    expect(registry.promptFlights([id], 'go').skipped).toEqual([
      { id, status: 'needs-you', why: MENU_OPEN },
    ]);
    expect(registry.typeFor(id, 'a note').sent).toEqual([]);
    expect(registry.promptFlights([id], 'later', true).queued).toEqual([id]);
    registry.continueAt(id, 0);
    await wait(20_000);
    expect(claude.writes).toEqual([]);
    expect(claude.chosen).toBe(0);
  });

  it('types what was held once the menu is closed', async () => {
    const { registry, claude, id, wait, openMenu, taken } = await setup();
    await openMenu();
    registry.promptFlights([id], 'later', true);
    taken();
    claude.draw('box');
    await wait(3000);
    expect(claude.writes).toEqual(['\x1b[200~later\x1b[201~', '\r']);
    expect(registry.info(id).status).toBe('working');
  });

  it('refuses before the status has caught up with the screen', async () => {
    const { registry, claude, id, wait, status } = await setup();
    claude.draw('menu');
    await wait(0);
    claude.writes = [];
    expect(status()).toBe('done');
    expect(registry.promptFlights([id], 'go')).toMatchObject({
      sent: [],
      skipped: [{ why: MENU_OPEN }],
    });
    // Held for later instead, it goes in once the box is back.
    registry.promptFlights([id], 'held', true);
    await wait(3000);
    expect(claude.writes).toEqual([]);
    claude.draw('box');
    await wait(3000);
    expect(claude.writes[0]).toContain('held');
  });

  it('works while a local command runs, and takes no prompt', async () => {
    const { registry, claude, id, wait, status } = await setup();
    claude.onEnter = () => claude.draw('busy');
    registry.input(id, '/compact');
    registry.input(id, '\r');
    await wait(1000);
    expect(registry.info(id)).toMatchObject({ status: 'working', local: 'command' });
    claude.writes = [];
    expect(registry.promptFlights([id], 'go').sent).toEqual([]);
    expect(claude.writes).toEqual([]);
    claude.draw('box');
    await wait(1000);
    expect(status()).toBe('idle');
    expect(registry.promptFlights([id], 'go').sent).toEqual([id]);
  });

  it('does not take the end of a turn, with Stop hooks still running, for a command', async () => {
    const { registry, claude, id, wait, status } = await setup();
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    claude.draw('busy');
    registry.hook(id, { hook_event_name: 'Stop' });
    await wait(5000);
    expect(status()).toBe('done');
    expect(registry.typeFor(id, 'a note').sent).toEqual([id]);
  });

  it('keeps a background agent’s permission, and what it goes back to', async () => {
    const { registry, id, openMenu, status, claude, wait } = await setup();
    await openMenu();
    const ask = {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      agent_id: 'a',
    };
    registry.hook(id, ask);
    expect(registry.info(id).local).toBeUndefined();
    claude.draw('box');
    await wait(1000);
    expect(status()).toBe('needs-you');
    registry.permissionAnswered(id, ask);
    expect(status()).toBe('idle');
  });
});

describe('a question before the session starts (#706)', () => {
  const asked = async () => {
    const all = await setup();
    const id = await all.start({ prompt: 'fix it' });
    all.claude.writes = [];
    all.claude.draw('trust');
    await all.wait(3000);
    return { ...all, id };
  };

  it('needs the user, says why, and types the first prompt once after the answer', async () => {
    const { registry, claude, id, wait } = await asked();
    expect(registry.info(id)).toMatchObject({
      status: 'needs-you',
      local: 'menu',
      notice: STARTUP_NOTICE.trust,
    });
    // However long it takes: hooks are not missing, they cannot come yet.
    await wait(3 * HOOKS_MISSING_MS);
    expect(registry.info(id)).toMatchObject({ status: 'needs-you', hooksMissing: false });
    expect(claude.writes).toEqual([]);
    // The user answers it in the tile. The hook comes a moment before the box is drawn.
    registry.input(id, '\r');
    expect(claude.chosen).toBe(1);
    claude.writes = [];
    registry.hook(id, { hook_event_name: 'SessionStart' });
    claude.draw('box');
    await wait(3000);
    expect(claude.writes).toEqual(['\x1b[200~fix it\x1b[201~', '\r']);
    expect(registry.info(id)).toMatchObject({ status: 'working', notice: null });
  });

  it('is idle after the answer when there is no first prompt', async () => {
    const { registry, claude, start, wait } = await setup();
    const id = await start();
    claude.draw('trust');
    await wait(3000);
    registry.hook(id, { hook_event_name: 'SessionStart' });
    claude.draw('box');
    await wait(3000);
    expect(registry.info(id)).toMatchObject({ status: 'idle', notice: null });
  });

  it('is no crash when the user says No', async () => {
    const { registry, claude, id, wait } = await asked();
    claude.exit({ exitCode: 1 });
    await wait(0);
    expect(registry.info(id).status).toBe('exited');
  });

  it('leaves a flight that only starts slowly alone', async () => {
    const { registry, claude, start, wait } = await setup();
    const id = await start();
    claude.draw('box');
    await wait(5000);
    expect(registry.info(id).status).toBe('starting');
    await wait(HOOKS_MISSING_MS);
    expect(registry.info(id)).toMatchObject({ status: 'starting', hooksMissing: true });
  });
});

describe('a typed prompt and its Enter (#682)', () => {
  it('goes in as before, and settles when Claude takes it', async () => {
    const { registry, claude, id, wait, status } = await setup();
    claude.writes = [];
    expect(registry.promptFlights([id], 'go').sent).toEqual([id]);
    const settled = registry.promptSettled(id);
    await wait(500);
    expect(claude.writes).toEqual(['\x1b[200~go\x1b[201~', '\r']);
    expect(status()).toBe('working');
    await expect(settled).resolves.toBeNull();
    await wait(20_000);
    expect(registry.info(id).notTaken).toBeUndefined();
  });

  it('never presses Enter in a menu that opened after the paste', async () => {
    const { registry, claude, id, wait } = await setup();
    registry.promptFlights([id], 'go');
    const settled = registry.promptSettled(id);
    claude.draw('menu');
    await wait(100 * ENTER_TRIES + 1000);
    expect(claude.chosen).toBe(0);
    await expect(settled).resolves.toBe(MENU_OPEN);
    expect(registry.info(id).notTaken?.why).toBe(MENU_OPEN);
  });

  it('waits for a slow box, and says so when the text never shows', async () => {
    const { registry, claude, id, wait, enters } = await setup();
    const before = enters();
    claude.echoes = false;
    registry.promptFlights([id], 'go');
    await wait(3000);
    expect(enters()).toBe(before);
    claude.text = 'go';
    claude.draw();
    await wait(300);
    expect(enters()).toBe(before + 1);
    registry.hook(id, { hook_event_name: 'Stop' });
    registry.promptFlights([id], 'again');
    await wait(8000);
    expect(enters()).toBe(before + 1);
    expect(registry.info(id).notTaken?.why).toMatch(/never showed/);
  });

  it('still sends a prompt that shows late, but never the user’s own text', async () => {
    const { registry, claude, id, wait, enters } = await setup();
    const before = enters();
    claude.echoes = false;
    registry.promptFlights([id], 'go');
    await wait(8000);
    expect(registry.info(id).notTaken).toBeDefined();
    claude.text = 'go';
    claude.draw();
    await wait(2000);
    expect(enters()).toBe(before + 1);
    expect(registry.info(id).notTaken).toBeUndefined();
    registry.hook(id, { hook_event_name: 'Stop' });
    registry.promptFlights([id], 'again');
    await wait(8000);
    registry.input(id, 'mine');
    claude.text = 'mine';
    claude.draw();
    await wait(10_000);
    expect(enters()).toBe(before + 1);
  });

  it('is reported within ten seconds when Claude does not start on it', async () => {
    const { registry, claude, id, wait } = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    claude.onEnter = () => {};
    registry.promptFlights([id], 'go');
    await wait(PROMPT_TAKEN_MS);
    expect(registry.info(id).notTaken).toBeUndefined();
    await wait(5500);
    expect(registry.info(id).notTaken).toBeDefined();
    expect(String(warn.mock.calls)).not.toContain('go\x1b');
    warn.mockRestore();
    // Gone with the next prompt it does take.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit' });
    expect(registry.info(id).notTaken).toBeUndefined();
  });

  it('gives a slow Claude time, with its text still in the box (#728)', async () => {
    const { registry, claude, id, wait, enters } = await setup();
    const before = enters();
    claude.onEnter = (text) => {
      claude.text = text;
      claude.draw();
    };
    registry.promptFlights([id], 'run the tests');
    const settled = registry.promptSettled(id);
    await wait(PROMPT_TAKEN_MS + 1000);
    expect(registry.info(id).notTaken).toBeUndefined();
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'run the tests' });
    await expect(settled).resolves.toBeNull();
    await wait(20_000);
    expect(registry.info(id).notTaken).toBeUndefined();
    expect(enters()).toBe(before + 1);
  });

  it('tells when a prompt said not to be taken yet goes in, or never will (#728)', async () => {
    const { registry, claude, id, wait, enters } = await setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const late: unknown[] = [];
    registry.onLatePrompt((...args) => late.push(args));
    const before = enters();
    claude.onEnter = (text) => {
      claude.text = text;
      claude.draw();
    };
    const doubt = async () => {
      registry.promptFlights([id], 'go');
      const settled = registry.promptSettled(id);
      await wait(12_000);
      await expect(settled).resolves.toBe('its text is still in the prompt box');
    };
    await doubt();
    expect(late).toEqual([]);
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'go' });
    expect(late).toEqual([[id, 'go', true]]);
    expect(registry.info(id).notTaken).toBeUndefined();
    registry.hook(id, { hook_event_name: 'Stop' });
    await doubt();
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'something of the user' });
    expect(late.slice(1)).toEqual([[id, 'go', false]]);
    // Once each, and never a second Enter for one prompt.
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'go' });
    expect(late).toHaveLength(2);
    expect(enters()).toBe(before + 2);
  });

  it('does not report a slash command, which sends no UserPromptSubmit', async () => {
    const { registry, claude, id, wait } = await setup();
    claude.onEnter = () => {};
    registry.promptFlights([id], '/clear');
    await wait(20_000);
    expect(registry.info(id).notTaken).toBeUndefined();
  });

  it('goes to a background flight with only a shell running', async () => {
    const { registry, id, wait, status } = await setup();
    registry.hook(id, {
      hook_event_name: 'Stop',
      background_tasks: [{ type: 'shell', description: 'npm run dev' }],
    });
    expect(status()).toBe('background');
    expect(registry.promptFlights([id], 'go').sent).toEqual([id]);
    await wait(500);
    expect(status()).toBe('working');
  });

  it('holds a first prompt until the box is there, and flags a dialog that stays', async () => {
    const { registry, claude, wait } = await setup();
    claude.draw('menu');
    const { id } = registry.create(CWD, { prompt: 'begin' });
    claude.draw('menu');
    await wait(0);
    claude.writes = [];
    registry.hook(id, { hook_event_name: 'SessionStart' });
    await wait(5000);
    expect(claude.writes).toEqual([]);
    expect(registry.info(id)).toMatchObject({ status: 'idle', promptPending: true });
    await wait(8000);
    expect(registry.info(id).status).toBe('needs-you');
    claude.draw('box');
    await wait(1000);
    expect(claude.writes).toEqual(['\x1b[200~begin\x1b[201~', '\r']);
  });

  it('never answers the folder trust question with Send first prompt', async () => {
    const { registry, claude, wait } = await setup();
    const { id } = registry.create(CWD, { prompt: 'begin' });
    claude.draw('menu');
    await wait(0);
    claude.writes = [];
    expect(() => registry.sendPrompt(id)).toThrow(/not typed/);
    expect(claude.writes).toEqual([]);
    claude.draw('box');
    await wait(0);
    registry.sendPrompt(id);
    await wait(500);
    expect(claude.writes).toHaveLength(2);
  });
});
