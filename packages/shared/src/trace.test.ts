import { describe, expect, it } from 'vitest';
import { Settings } from './settings.js';
import { redactTraceData, TraceBatch, traceLevelOn } from './trace.js';

describe('trace levels', () => {
  it('is off unless turned on, and each level includes the ones above it', () => {
    expect(traceLevelOn(undefined, 'info')).toBe(false);
    expect(traceLevelOn('off', 'info')).toBe(false);
    expect(traceLevelOn('info', 'info')).toBe(true);
    expect(traceLevelOn('info', 'debug')).toBe(false);
    expect(traceLevelOn('debug', 'info')).toBe(true);
    expect(traceLevelOn('trace', 'debug')).toBe(true);
    expect(traceLevelOn('debug', 'trace')).toBe(false);
  });

  it('is a setting, with Include content apart', () => {
    expect(Settings.safeParse({ logging: { level: 'debug', content: true } }).success).toBe(true);
    expect(Settings.safeParse({ logging: { level: 'loud' } }).success).toBe(false);
  });
});

describe('what a trace line may hold', () => {
  it('never a token, a pairing code, or a secret-looking value', () => {
    const out = redactTraceData(
      {
        token: 'abc',
        hookToken: 'def',
        authorization: 'Bearer x',
        code: '0123456789abcdef0123456789abcdef',
        note: `key ${'a'.repeat(64)} end`,
        nested: { deviceToken: 'x', fine: 'kept' },
        count: 3,
      },
      false,
    );
    expect(out).toEqual({
      token: '[redacted]',
      hookToken: '[redacted]',
      authorization: '[redacted]',
      code: '[redacted]',
      note: 'key [hex] end',
      nested: { deviceToken: '[redacted]', fine: 'kept' },
      count: 3,
    });
  });

  it('gives what the user or Claude wrote as its length, unless content is on', () => {
    const data = {
      text: 'my secret prompt',
      prompt: 'p',
      data: 'typed',
      output: 'out',
      kind: 'input',
    };
    expect(redactTraceData(data, false)).toEqual({
      text: '[16 chars]',
      prompt: '[1 chars]',
      data: '[5 chars]',
      output: '[3 chars]',
      kind: 'input',
    });
    expect(redactTraceData(data, true)).toEqual(data);
    // A token is never content.
    expect(redactTraceData({ token: 't' }, true)).toEqual({ token: '[redacted]' });
  });

  it("writes a tool call's arguments as lengths, whatever they are called (#431)", () => {
    const call = {
      role: 'assistant',
      args: {
        changes: 'add a docs member',
        what: 'open the repo',
        query: 'refund',
        reason: 'not now',
        newTool: { note: 'free text' },
        list: ['one', 'two'],
        flight: 'f1',
        limit: 5,
      },
    };
    expect(redactTraceData(call, false)).toEqual({
      role: 'assistant',
      args: {
        changes: '[17 chars]',
        what: '[13 chars]',
        query: '[6 chars]',
        reason: '[7 chars]',
        newTool: { note: '[9 chars]' },
        list: ['[3 chars]', '[3 chars]'],
        flight: '[2 chars]',
        limit: 5,
      },
    });
    expect(redactTraceData(call, true)).toEqual(call);
    // A card's rule text quotes the command, and a tile's typing is its length.
    expect(redactTraceData({ like: 'every plain sed command' }, false)).toEqual({
      like: '[23 chars]',
    });
    expect(redactTraceData({ type: 'input', flightId: 'f1', data: 'ls\r' }, false)).toEqual({
      type: 'input',
      flightId: 'f1',
      data: '[3 chars]',
    });
  });

  it('keeps it small: long strings and deep or wide values are cut', () => {
    const out = redactTraceData(
      { long: 'x'.repeat(1000), deep: { a: { b: { c: { d: 1 } } } }, list: Array(100).fill(1) },
      false,
    ) as Record<string, unknown>;
    expect((out.long as string).length).toBeLessThanOrEqual(310);
    expect(JSON.stringify(out.deep)).toContain('[...]');
    expect((out.list as unknown[]).length).toBeLessThanOrEqual(21);
  });
});

describe('a batch from a window', () => {
  it('takes main, renderer, and pop-out events, at most 500, and nothing claiming to be the daemon', () => {
    const event = { t: 1, proc: 'renderer', c: 'board', e: 'preset', d: { n: 4 } };
    expect(TraceBatch.safeParse({ events: [event] }).success).toBe(true);
    expect(TraceBatch.safeParse({ events: [{ ...event, proc: 'daemon' }] }).success).toBe(false);
    expect(TraceBatch.safeParse({ events: Array(501).fill(event) }).success).toBe(false);
  });
});
