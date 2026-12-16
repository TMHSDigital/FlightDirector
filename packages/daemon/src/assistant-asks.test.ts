import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_ASSISTANT_ASKS } from '@fd/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantAsks } from './assistant-asks.js';
import { AssistantLog, MAX_ASSISTANT_LOG_BYTES, MAX_LOG_TEXT, oldLog } from './assistant-log.js';

afterEach(() => vi.useRealTimers());

describe('AssistantAsks', () => {
  it('holds a card until the user allows or denies it, once', async () => {
    const asks = new AssistantAsks(() => 42);
    const changes = vi.fn();
    asks.onChange(changes);
    const first = asks.ask('Close the flight api', 'It finished.');
    const second = asks.ask('Remove a worktree', 'It is merged.');
    const [a, b] = asks.cards();
    expect(a).toMatchObject({ what: 'Close the flight api', why: 'It finished.', askedAt: 42 });
    expect(asks.answer(a?.id as string, true)).toBe(true);
    expect(await first).toBe('allow');
    expect(asks.cards()).toEqual([b]);
    // Answered already: a second answer does nothing.
    expect(asks.answer(a?.id as string, false)).toBe(false);
    expect(asks.answer(b?.id as string, false)).toBe(true);
    expect(await second).toBe('deny');
    expect(asks.answer('nope', true)).toBe(false);
    expect(changes).toHaveBeenCalledTimes(4);
  });

  it('gives up after its time, and when the Assistant is gone', async () => {
    vi.useFakeTimers();
    const asks = new AssistantAsks(Date.now, 1000);
    const slow = asks.ask('a', 'b');
    const [card] = asks.cards();
    vi.advanceTimersByTime(1000);
    expect(await slow).toBe('timeout');
    expect(asks.cards()).toEqual([]);
    expect(asks.answer(card?.id as string, true)).toBe(false);
    const left = asks.ask('c', 'd');
    asks.clear();
    expect(await left).toBe('gone');
  });

  it('takes a card down when the call that asked goes away (#554)', async () => {
    const asks = new AssistantAsks();
    const hangUp = new AbortController();
    const asked = asks.ask('Close the flight api', 'It finished.', [], hangUp.signal);
    expect(asks.cards()).toHaveLength(1);
    const id = asks.cards()[0]?.id as string;
    hangUp.abort();
    expect(await asked).toBe('gone');
    expect(asks.cards()).toEqual([]);
    // A later Allow finds nothing to act on.
    expect(asks.answer(id, true)).toBe(false);
    // One asked by a call already gone is never shown.
    expect(await asks.ask('x', 'y', [], hangUp.signal)).toBe('gone');
    expect(asks.cards()).toEqual([]);
  });

  it('shows no more than its cap, and cuts text to the size of a card', async () => {
    const asks = new AssistantAsks();
    for (let i = 0; i < MAX_ASSISTANT_ASKS; i++) void asks.ask(`ask ${i}`, 'why');
    expect(await asks.ask('one too many', 'why')).toBe('gone');
    expect(asks.cards()).toHaveLength(MAX_ASSISTANT_ASKS);
    asks.dispose();
    void asks.ask('x'.repeat(400), 'y'.repeat(1200));
    expect(asks.cards()[0]?.what).toHaveLength(300);
    expect(asks.cards()[0]?.why).toHaveLength(1000);
    expect(asks.cards()[0]?.details).toBeUndefined();
    asks.dispose();
    void asks.ask('Start 1 flight', 'why', ['It asks because C:\\ is a whole drive.', 'Flight 1']);
    expect(asks.cards()[0]?.details).toEqual([
      'It asks because C:\\ is a whole drive.',
      'Flight 1',
    ]);
    asks.dispose();
  });
});

describe('AssistantLog', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it('writes one line for each action, marked by Assistant', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd assistant log '));
    const file = path.join(dir, 'sub', 'assistant-log.jsonl');
    const log = new AssistantLog(file, () => 7);
    await log.add({ tool: 'prompt_flight', text: 'Typed to api: Run the tests.' });
    await log.add({ tool: 'close_flight', text: 'Asked to close api', outcome: 'denied' });
    const lines = (await readFile(file, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(await log.read()).toEqual(lines);
    expect(await log.read(1)).toEqual(lines.slice(1));
    expect(lines).toEqual([
      { at: 7, by: 'Assistant', tool: 'prompt_flight', text: 'Typed to api: Run the tests.' },
      {
        at: 7,
        by: 'Assistant',
        tool: 'close_flight',
        text: 'Asked to close api',
        outcome: 'denied',
      },
    ]);
  });

  it('takes secrets out of what it keeps, as the activity record does (#622)', async () => {
    const log = new AssistantLog(null, () => 1);
    const key = `ghp_${'A1b2'.repeat(9)}`;
    await log.add({
      tool: 'prompt_flight',
      text: `Typed to api: use GITHUB_TOKEN=${key} for the release`,
      outcome: `failed: https://jane:hunter2secret@example.com refused`,
    });
    const [line] = log.memory();
    expect(line?.text).not.toContain(key);
    expect(line?.text).toMatch(/^Typed to api: use GITHUB_TOKEN=/);
    expect(line?.outcome).not.toContain('hunter2secret');
  });

  it('marks each line with the turn it was in and who started it (#542)', async () => {
    const log = new AssistantLog(null, () => 1);
    await log.add({ tool: 't', text: 'between turns' });
    log.setTurnSource(() => ({ turn: 40, startedBy: 'repeat' }));
    await log.add({ tool: 't', text: 'in a turn' });
    log.setTurnSource(() => {
      throw new Error('no board');
    });
    await log.add({ tool: 't', text: 'source failed' });
    expect(log.memory().map((l) => [l.text, l.turn, l.startedBy])).toEqual([
      ['between turns', undefined, undefined],
      ['in a turn', 40, 'repeat'],
      ['source failed', undefined, undefined],
    ]);
  });

  it('finds lines before a time, of some tools, or by outcome, in the file and in memory (#442)', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd assistant log '));
    const file = path.join(dir, 'assistant-log.jsonl');
    let now = 0;
    for (const log of [new AssistantLog(file, () => ++now), new AssistantLog(null, () => ++now)]) {
      now = 0;
      await log.add({ tool: 'prompt_flight', text: 'a' });
      await log.add({ tool: 'answer_card', text: 'b', outcome: 'refused: hands off' });
      await log.add({ tool: 'approve_plan', text: 'c' });
      await log.add({ tool: 'stop_flight', text: 'd', outcome: 'failed: gone' });
      const texts = async (q: Parameters<typeof log.find>[0], keep?: number) =>
        (await log.find(q, keep)).map((l) => l.text);
      expect(await texts({ before: 3 })).toEqual(['a', 'b']);
      expect(await texts({ tools: ['answer_card', 'approve_plan'] })).toEqual(['b', 'c']);
      expect(await texts({ outcome: 'refused' })).toEqual(['b']);
      expect(await texts({ outcome: 'failed', before: 4 })).toEqual([]);
      expect(await texts({}, 2)).toEqual(['c', 'd']);
    }
  });

  it('starts again once it is large, keeping the one before', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd assistant log '));
    const file = path.join(dir, 'assistant-log.jsonl');
    await writeFile(file, 'x'.repeat(MAX_ASSISTANT_LOG_BYTES + 1));
    const log = new AssistantLog(file);
    await log.add({ tool: 'stop_flight', text: 'Stopped api' });
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(1);
    expect((await readFile(oldLog(file), 'utf8')).length).toBe(MAX_ASSISTANT_LOG_BYTES + 1);
    expect(path.basename(oldLog(file))).toBe('assistant-log.old.jsonl');
  });

  it('keeps lines in memory without a file, and never throws', async () => {
    const log = new AssistantLog(null, () => 1);
    await log.add({ tool: 't', text: 'x'.repeat(5000) });
    await log.add({ tool: 't', text: 'x'.repeat(30_000) });
    // A prompt is kept whole: the longest one is 20,000 characters.
    expect(log.memory()[0]?.text).toHaveLength(5000);
    expect(log.memory()[1]?.text).toHaveLength(MAX_LOG_TEXT);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A folder where the file should be: the write fails, and add still resolves.
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd assistant log '));
    await new AssistantLog(dir).add({ tool: 't', text: 'x' });
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});
