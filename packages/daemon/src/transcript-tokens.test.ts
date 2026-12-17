import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { lineUsage, projectsFolders, TranscriptTokens } from './transcript-tokens.js';

const base = mkdtempSync(path.join(os.tmpdir(), 'fd tokens '));
const projects = path.join(base, '.claude', 'projects');
const folder = path.join(projects, 'D--work-shop');
mkdirSync(folder, { recursive: true });
afterAll(() => rmSync(base, { recursive: true, force: true }));

const reply = (id: string, usage: Record<string, number>, text = 'secret words') =>
  `${JSON.stringify({ type: 'assistant', requestId: `req-${id}`, message: { id, content: [{ type: 'text', text }], usage } })}\n`;
const prompt = (text: string) =>
  `${JSON.stringify({ type: 'user', message: { content: text, usage: 'not a reply' } })}\n`;

describe('lineUsage (#611)', () => {
  it("reads a reply's usage and id, and nothing else", () => {
    expect(
      lineUsage(
        reply('m1', {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 20,
        }).trim(),
      ),
    ).toEqual({ id: 'm1', tokens: { input: 10, output: 5, cacheRead: 100, cacheWrite: 20 } });
    expect(lineUsage(prompt('hi').trim())).toBeNull();
    expect(lineUsage('{"type":"assistant","message":{"usage":{}')).toBeNull();
    expect(lineUsage('no usage here')).toBeNull();
  });
});

describe('TranscriptTokens (#611)', () => {
  it('counts from where it first saw the transcript, each reply once, after each turn', async () => {
    const file = path.join(folder, 'session-1.jsonl');
    // An earlier run of a resumed session: never counted.
    writeFileSync(file, reply('old', { input_tokens: 999, output_tokens: 999 }));
    const tokens = new TranscriptTokens(() => [projects]);
    expect(await tokens.see('f1', file, 'UserPromptSubmit')).toBeNull();
    appendFileSync(
      file,
      prompt('please') +
        reply('m1', { input_tokens: 10, output_tokens: 5 }) +
        // The same reply written again, with its next content block.
        reply('m1', { input_tokens: 10, output_tokens: 5 }) +
        reply('m2', { input_tokens: 3, output_tokens: 7, cache_read_input_tokens: 40 }),
    );
    expect(await tokens.see('f1', file, 'PreToolUse')).toBeNull();
    expect(await tokens.see('f1', file, 'Stop')).toEqual({
      input: 13,
      output: 12,
      cacheRead: 40,
      cacheWrite: 0,
    });
    // A line still being written waits for the next turn.
    appendFileSync(file, reply('m3', { output_tokens: 1 }).slice(0, 20));
    expect(await tokens.see('f1', file, 'Stop')).toBeNull();
    appendFileSync(file, reply('m3', { output_tokens: 1 }).slice(20));
    expect(await tokens.see('f1', file, 'Stop')).toMatchObject({ output: 13 });
  });

  it('keeps the totals across a new transcript (/clear), counting it from its start', async () => {
    const one = path.join(folder, 'a.jsonl');
    const two = path.join(folder, 'b.jsonl');
    writeFileSync(one, '');
    const tokens = new TranscriptTokens(() => [projects]);
    await tokens.see('f2', one, 'SessionStart');
    appendFileSync(one, reply('x1', { output_tokens: 4 }));
    await tokens.see('f2', one, 'Stop');
    writeFileSync(two, '');
    expect(await tokens.see('f2', two, 'SessionStart')).toBeNull();
    appendFileSync(two, reply('x2', { output_tokens: 6 }));
    expect(await tokens.see('f2', two, 'Stop')).toMatchObject({ output: 10 });
  });

  it("reads only a .jsonl inside Claude Code's projects folder", async () => {
    const outside = path.join(base, 'elsewhere.jsonl');
    writeFileSync(outside, reply('o', { output_tokens: 1 }));
    const tokens = new TranscriptTokens(() => [projects]);
    await tokens.see('f3', outside, 'SessionStart');
    appendFileSync(outside, reply('o2', { output_tokens: 1 }));
    expect(await tokens.see('f3', outside, 'Stop')).toBeNull();
    const notJsonl = path.join(folder, 'notes.txt');
    writeFileSync(notJsonl, '');
    expect(await tokens.see('f3', notJsonl, 'Stop')).toBeNull();
    expect(await tokens.see('f3', path.join(folder, 'missing.jsonl'), 'Stop')).toBeNull();
  });

  it("finds Claude Code's projects folder in its config folder too", () => {
    expect(projectsFolders({ CLAUDE_CONFIG_DIR: 'D:\\cc' }, 'C:\\Users\\me')).toEqual([
      path.join('D:\\cc', 'projects'),
      path.join('C:\\Users\\me', '.claude', 'projects'),
    ]);
    expect(projectsFolders({}, 'C:\\Users\\me')).toEqual([
      path.join('C:\\Users\\me', '.claude', 'projects'),
    ]);
  });
});
