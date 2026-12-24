// Stopping what the Assistant does without ending its session, and a message sent into the turn
// that runs (#694). The stand-in does what Claude Code 2.1.358 did in real sessions.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FlightRegistry, type PtyLike } from './flights.js';

const CWD = path.resolve('repo');
const RULE = '─'.repeat(60);
const ESC = '\x1b';

/** Claude Code's prompt box, its queue, and what an Esc does in each state. */
class Claude implements PtyLike {
  pid = 1;
  writes: string[] = [];
  text = '';
  busy = false;
  queue: string[] = [];
  /** A dialog takes this many Esc before one reaches the turn. */
  dialogs = 0;
  /** The same, from the turn a queued message starts. */
  dialogsNext = 0;
  /** A PC at its limit: a turn that runs does not show yet. */
  slow = false;
  /** Esc ended the turn before it wrote anything: its prompt goes back in the box. */
  restores = '';
  rewinds = 0;
  escs = 0;
  hook: (event: string) => void = () => {};
  #data: ((d: string) => void)[] = [];
  onData = (fn: (d: string) => void) => {
    this.#data.push(fn);
    return { dispose: () => {} };
  };
  onExit = () => ({ dispose: () => {} });
  resize() {}
  kill() {}
  draw() {
    const foot = this.busy && !this.slow && this.text === '' ? ' · esc to interrupt' : '';
    const screen = `${RULE}\r\n❯ ${this.text}\r\n${RULE}\r\n  manual mode on${foot}${ESC}[2;${3 + this.text.length}H`;
    for (const fn of this.#data) fn(`${ESC}[2J${ESC}[H${screen}`);
  }
  write(d: string) {
    this.writes.push(d);
    if (d === ESC) this.#esc();
    else if (d === '\r') {
      const text = this.text;
      this.text = '';
      if (this.busy) this.queue.push(text);
      this.busy = true;
      this.hook('UserPromptSubmit');
    } else {
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the marks around a paste
      this.text += d.replace(/\x1b\[20[01]~/g, '');
    }
    this.draw();
  }
  #esc() {
    if (this.dialogs > 0) {
      this.dialogs--;
      return;
    }
    if (!this.busy) {
      // Two on text clear it; two on an empty box open the rewind menu.
      this.escs++;
      if (this.escs < 2) return;
      this.escs = 0;
      if (this.text === '') this.rewinds++;
      this.text = '';
      return;
    }
    this.busy = false;
    this.escs = 0;
    this.text += this.restores;
    this.restores = '';
    this.hook('Interrupt');
    // What was queued starts a turn of its own, and no hook says so.
    if (this.queue.length) {
      this.busy = true;
      this.dialogs = this.dialogsNext;
      this.restores = this.queue.splice(0).join('\n');
    }
  }
}

async function setup(role: 'assistant' | null = 'assistant') {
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
  const { id } = registry.create(CWD, role ? { role } : {});
  claude.hook = (event) =>
    registry.hook(id, {
      hook_event_name: event,
      ...(event === 'Interrupt' ? { source: 'user', reason: 'stop' } : {}),
    });
  claude.draw();
  claude.hook('SessionStart');
  claude.hook('Stop');
  await wait(1000);
  const send = (text: string) => registry.promptFlights([id], text);
  const stop = async () => {
    claude.writes = [];
    const stopped = registry.interruptTurn(id);
    await wait(12_000);
    return stopped;
  };
  const escs = () => claude.writes.filter((w) => w === ESC).length;
  const status = () => registry.info(id).status;
  return { registry, claude, id, wait, send, stop, escs, status };
}

describe("a message sent into the Assistant's turn", () => {
  it('is typed at once while it works, and not into any other flight', async () => {
    const { claude, wait, send, status, id } = await setup();
    send('first');
    await wait(1000);
    expect(status()).toBe('working');
    expect(send('only the api repo').sent).toEqual([id]);
    await wait(1000);
    expect(claude.queue).toEqual(['only the api repo']);
    const other = await setup(null);
    other.send('first');
    await other.wait(1000);
    expect(other.send('second').sent).toEqual([]);
    expect(other.claude.queue).toEqual([]);
  });

  it('shows working again when Claude Code goes on with it after the turn, which no hook says', async () => {
    const { registry, claude, id, wait, send, stop, status } = await setup();
    send('first');
    await wait(1000);
    send('second');
    await wait(1000);
    // Its answer was written already: the turn ends, and the next one starts by itself.
    claude.queue = [];
    claude.hook('Stop');
    claude.draw();
    expect(status()).toBe('done');
    await wait(500);
    expect(status()).toBe('working');
    expect(registry.info(id).turnSince).toBeDefined();
    expect(await stop()).toBe(true);
    expect(claude.busy).toBe(false);
    // Read as the turn ended instead: it is at rest, and stays so.
    send('third');
    await wait(1000);
    send('fourth');
    await wait(1000);
    claude.queue = [];
    claude.busy = false;
    claude.hook('Stop');
    claude.draw();
    await wait(3000);
    expect(status()).toBe('done');
  });

  it('is not typed for the app itself, nor while it waits on the user', async () => {
    const { registry, claude, id, wait, send, status } = await setup();
    send('first');
    await wait(1000);
    expect(registry.typeFor(id, 'a note').sent).toEqual([]);
    registry.hook(id, { hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    expect(status()).toBe('needs-you');
    expect(send('second').skipped).toMatchObject([{ id, status: 'needs-you' }]);
    await wait(1000);
    expect(claude.queue).toEqual([]);
  });
});

describe('interruptTurn', () => {
  it('ends the turn with one Esc, keeps the session, and takes the next message', async () => {
    const { registry, claude, id, wait, send, stop, escs, status } = await setup();
    send('first');
    await wait(1000);
    expect(await stop()).toBe(true);
    expect(escs()).toBe(1);
    expect(registry.info(id).exit).toBeNull();
    expect(status()).toBe('idle');
    expect(send('next').sent).toEqual([id]);
    await wait(1000);
    expect(claude.busy).toBe(true);
    expect(claude.rewinds).toBe(0);
  });

  it('stops the turn a queued message starts too, and leaves none of it in the box', async () => {
    const { claude, wait, send, stop, escs } = await setup();
    send('first');
    await wait(1000);
    send('second');
    await wait(1000);
    expect(await stop()).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: '', rewinds: 0 });
    expect(escs()).toBe(4);
  });

  it('takes a prompt it had not begun on out of the box', async () => {
    const { claude, wait, send, stop } = await setup();
    send('first');
    await wait(1000);
    claude.restores = 'first';
    expect(await stop()).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: '', rewinds: 0 });
  });

  it('keeps what the user has typed in the tile and not sent', async () => {
    const { registry, claude, id, wait, send, stop } = await setup();
    send('first');
    await wait(1000);
    registry.input(id, 'my draft');
    await wait(400);
    expect(await stop()).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: 'my draft' });
  });

  it('keeps a draft typed long ago, and takes out a paste it cut off before its Enter', async () => {
    const { registry, claude, id, wait, send, stop } = await setup();
    send('first');
    await wait(1000);
    registry.input(id, 'my draft');
    await wait(120_000);
    expect(await stop()).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: 'my draft' });
    registry.input(id, '\r');
    await wait(1000);
    claude.writes = [];
    send('delete the old ones');
    expect(claude.text).toBe('delete the old ones');
    expect(await stop()).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: '', queue: [], rewinds: 0 });
  });

  it('waits for the turn of a queued message to show, and says when that one runs on', async () => {
    const { claude, wait, send, stop, registry, id, status } = await setup();
    send('first');
    await wait(1000);
    send('second');
    await wait(1000);
    claude.slow = true;
    claude.writes = [];
    const stopped = registry.interruptTurn(id);
    await wait(900);
    claude.slow = false;
    claude.draw();
    await wait(8000);
    expect(await stopped).toBe(true);
    expect(claude).toMatchObject({ busy: false, text: '' });
    send('third');
    await wait(1000);
    send('fourth');
    await wait(1000);
    claude.dialogsNext = 99;
    expect(await stop()).toBe(false);
    expect(status()).toBe('working');
  });

  it('presses Esc again when a dialog took it, and says when it did not stop', async () => {
    const { claude, wait, send, stop, escs } = await setup();
    send('first');
    await wait(1000);
    claude.dialogs = 1;
    expect(await stop()).toBe(true);
    expect(escs()).toBe(2);
    send('again');
    await wait(1000);
    claude.dialogs = 99;
    expect(await stop()).toBe(false);
    expect(escs()).toBe(3);
  });

  it('types nothing at rest, and holds off messages while it stops', async () => {
    const { registry, claude, id, wait, send, stop, escs } = await setup();
    expect(await stop()).toBe(true);
    expect(escs()).toBe(0);
    send('first');
    await wait(1000);
    const stopped = registry.interruptTurn(id);
    expect(send('too soon').sent).toEqual([]);
    await wait(5000);
    expect(await stopped).toBe(true);
    expect(claude.queue).toEqual([]);
    expect(send('now').sent).toEqual([id]);
  });
});
