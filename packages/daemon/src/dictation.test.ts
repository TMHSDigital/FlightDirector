// Talking to the Assistant with Claude Code's own dictation (#698): it starts and sends with a tap
// of Space, so no Enter tells the daemon that the user wrote, or that they still do.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FlightRegistry, type PtyLike, SPOKEN_MAX_MS, SPOKEN_SILENCE_MS } from './flights.js';

const RULE = '─'.repeat(60);

async function setup(voice = true) {
  let now = 1_000;
  let show: (d: string) => void = () => {};
  const writes: string[] = [];
  const pty: PtyLike = {
    pid: 1,
    onData: (fn) => {
      show = fn;
      return { dispose: () => {} };
    },
    onExit: () => ({ dispose: () => {} }),
    write: (d) => void writes.push(String(d)),
    resize: () => {},
    kill: () => {},
  };
  const registry = new FlightRegistry(() => pty, { isDirectory: () => true, now: () => now });
  const { id } = registry.create(path.resolve('repo'), { role: 'assistant', voice });
  const sent: string[] = [];
  registry.onSpoken((flightId) => sent.push(flightId));
  /** Claude Code's box with this text in it, and its footer. */
  const box = async (text: string, footer = '') => {
    show(`\x1b[2J\x1b[H${RULE}\r\n❯ ${text}\r\n${RULE}\r\n  ${footer}\x1b[2;${3 + text.length}H`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  await box('');
  registry.hook(id, { hook_event_name: 'SessionStart' });
  registry.hook(id, { hook_event_name: 'Stop' });
  const wait = (ms: number) => {
    now += ms;
  };
  return { registry, id, sent, writes, box, wait };
}

describe('dictation to the Assistant (#698)', () => {
  it('counts the tap that sends as the user sending it, and holds notes back until then', async () => {
    const { registry, id, sent, writes, box, wait } = await setup();
    expect(registry.info(id).voice).toBe(true);
    registry.input(id, ' ');
    expect(sent).toEqual([]);
    expect(registry.hasDraft(id)).toBe(true);
    // Longer than typing counts as a draft: the words, or what Claude Code says, still show it.
    await box('what needs me', '● REC · tap to send');
    registry.input(id, '\x1b[I');
    wait(5 * 60_000);
    expect(registry.hasDraft(id)).toBe(true);
    registry.input(id, ' ');
    expect(sent).toEqual([id]);
    expect(writes).toEqual([' ', '\x1b[I', ' ']);
    await box('');
    registry.hook(id, { hook_event_name: 'UserPromptSubmit', prompt: 'what needs me' });
    expect(registry.hasDraft(id)).toBe(false);
    // The next tap starts again.
    registry.input(id, ' ');
    expect(sent).toEqual([id]);
  });

  it('lets go once Claude Code must have stopped listening', async () => {
    const { registry, id, sent, box, wait } = await setup();
    registry.input(id, ' ');
    wait(SPOKEN_SILENCE_MS - 1);
    expect(registry.hasDraft(id)).toBe(true);
    wait(1);
    // Nothing was said: its box is empty and its footer gone.
    expect(registry.hasDraft(id)).toBe(false);
    // So the next tap starts anew, and sends nothing.
    registry.input(id, ' ');
    expect(sent).toEqual([]);
    wait(SPOKEN_SILENCE_MS);
    await box('half a thought');
    expect(registry.hasDraft(id)).toBe(true);
    wait(SPOKEN_MAX_MS);
    expect(registry.hasDraft(id)).toBe(false);
  });

  it('takes a space in typed text, or after another key, as typing', async () => {
    const { registry, id, sent, box } = await setup();
    await box('fix the');
    registry.input(id, ' ');
    registry.input(id, ' ');
    expect(sent).toEqual([]);
    await box('');
    registry.input(id, ' ');
    registry.input(id, '\x1b');
    expect(registry.hasDraft(id)).toBe(false);
    registry.input(id, ' ');
    registry.input(id, 'a');
    await box('a');
    registry.input(id, ' ');
    expect(sent).toEqual([]);
  });

  it('never starts or sends from another device: the microphone is this PC', async () => {
    const { registry, id, sent, writes, box } = await setup();
    registry.input(id, ' ', true);
    expect(writes).toEqual([]);
    registry.input(id, ' ');
    registry.input(id, ' ', true);
    expect([writes, sent]).toEqual([[' '], []]);
    registry.input(id, '\x1b');
    await box('two');
    registry.input(id, ' ', true);
    expect(writes).toEqual([' ', '\x1b', ' ']);
  });

  it('changes nothing for a session without it', async () => {
    const { registry, id, sent, writes } = await setup(false);
    expect(registry.info(id)).not.toHaveProperty('voice');
    registry.input(id, ' ', true);
    registry.input(id, ' ');
    registry.input(id, ' ');
    expect([writes, sent]).toEqual([[' ', ' ', ' '], []]);
  });
});
