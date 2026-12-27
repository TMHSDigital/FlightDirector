import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { lineUsage, modelId, projectsFolders, TranscriptTokens } from './transcript-tokens.js';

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

describe('what the user changed in the session (#641)', () => {
  const said = (text: string, at: string, type = 'user') =>
    `${JSON.stringify({ type, timestamp: at, message: { content: text } })}\n`;
  const SET = '<local-command-stdout>Set model to `Sonnet 5.6` for this session only';
  const since = Date.parse('2026-01-02T00:00:00Z');

  const none = { model: null, dirs: [], dropped: [] };
  const dir = path.join(base, 'my docs');
  const bold = `\x1b[1m${dir}\x1b[22m`;
  const added = `<local-command-stdout>Added ${bold} as a working directory for this session \x1b[2m· x\x1b[22m</local-command-stdout>`;

  it('is found once the user did it, in this run, and only then', async () => {
    const file = path.join(folder, 'model.jsonl');
    const tokens = new TranscriptTokens(() => [projects]);
    writeFileSync(
      file,
      said(SET, '2026-01-01T00:00:00Z') +
        prompt('x'.repeat(3_000_000)) +
        said('<local-command-stdout>Kept model as Haiku 5.5', '2026-01-03T00:00:00Z') +
        said(`what does ${SET} mean`, '2026-01-03T00:00:00Z') +
        said(SET, '2026-01-03T00:00:00Z', 'assistant'),
    );
    expect(await tokens.changes(file, since, none)).toEqual(none);
    appendFileSync(file, said(SET, '2026-01-03T00:00:00Z') + said(added, '2026-01-03T00:00:00Z'));
    expect(await tokens.changes(file, since, none)).toEqual({
      ...{ ...none, model: 'claude-sonnet-5-6', dirs: [dir] },
    });
    // What was found before stays, and a folder is there once.
    const before = { ...none, model: 'claude-sonnet-5-6', dirs: ['C:\\a', dir] };
    expect(await tokens.changes(file, since, before)).toEqual(before);
    const removed = `<local-command-stdout>Removed directory ${bold} from workspace`;
    appendFileSync(file, said(removed, '2026-01-03T00:00:00Z'));
    expect(await tokens.changes(file, since, none)).toEqual({
      ...{ model: 'claude-sonnet-5-6', dirs: [], dropped: [dir] },
    });
  });

  it('knows a model by the name Claude Code shows', () => {
    expect(modelId('Sonnet 5.6')).toBe('claude-sonnet-5-6');
    expect(modelId('Opus 5')).toBe('claude-opus-5');
    expect(modelId('Opus 4.6 (1M context)')).toBe('claude-opus-4-6[1m]');
    expect(modelId('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(modelId('My gateway model')).toBe('');
  });

  it('is not looked for outside of the transcripts', async () => {
    const other = path.join(base, 'other.jsonl');
    writeFileSync(other, said(SET, '2026-01-03T00:00:00Z'));
    const tokens = new TranscriptTokens(() => [projects]);
    expect(await tokens.changes(other, since, none)).toEqual(none);
    expect(await tokens.changes(path.join(folder, 'gone.jsonl'), since, none)).toEqual(none);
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
