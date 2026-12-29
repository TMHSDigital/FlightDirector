import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { scrubSecrets } from './diagnostics.js';
import {
  FlightRecords,
  lastDid,
  MAX_RECORD_BYTES,
  RECORD_KEEP_MS,
  recordLine,
} from './flight-record.js';

let dir: string | null = null;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

const HOOK_TOKEN = 'a'.repeat(64);
const flight = { id: 'f1', cwd: 'D:\\repos\\api', worktree: null } as unknown as FlightInfo;
const hook = (hook_event_name: string, more: Partial<HookPayload> = {}): HookPayload => ({
  hook_event_name,
  ...more,
});

async function setup(on = true) {
  dir = await mkdtemp(path.join(os.tmpdir(), 'fd activity '));
  const state = { on };
  const records = new FlightRecords({
    dir,
    on: async () => state.on,
    secrets: () => [HOOK_TOKEN],
    now: () => 5,
  });
  const lines = async (id = 'f1') =>
    (await readFile(path.join(dir as string, `${id}.jsonl`), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { records, state, lines, dir };
}

describe('scrubSecrets (#517)', () => {
  it('takes out secrets and keeps paths, names, and a commit', () => {
    const text = scrubSecrets(
      `curl -H "Authorization: Bearer x9" https://me:ghp_${'A'.repeat(36)}@github.com/a/b token=abc123 ${HOOK_TOKEN} D:\\repos\\api git show 3f2a1b4c5d6e7f8091a2b3c4d5e6f708192a3b4c`,
      [HOOK_TOKEN],
    );
    expect(text).toBe(
      'curl -H "Authorization: Bearer <token>" https://<token>@github.com/a/b token=<token> <token> D:\\repos\\api git show 3f2a1b4c5d6e7f8091a2b3c4d5e6f708192a3b4c',
    );
  });
});

describe("a flight's activity record (#517)", () => {
  it('maps hooks to commands, edits, and turns, and nothing else', () => {
    const scrub = (t: string) => t;
    const cmd = { tool_name: 'Bash', tool_input: { command: 'pnpm test' } } as Partial<HookPayload>;
    expect(recordLine(flight, hook('PostToolUse', cmd), 1, scrub)).toEqual({
      at: 1,
      kind: 'command',
      tool: 'Bash',
      command: 'pnpm test',
      ok: true,
    });
    expect(recordLine(flight, hook('PostToolUseFailure', cmd), 1, scrub)).toMatchObject({
      ok: false,
    });
    expect(
      recordLine(
        flight,
        hook('PostToolUse', {
          tool_name: 'Edit',
          tool_input: { file_path: 'D:\\repos\\api\\src\\a.ts' },
        }),
        1,
        scrub,
      ),
    ).toEqual({ at: 1, kind: 'edit', tool: 'Edit', path: path.join('src', 'a.ts') });
    expect(
      recordLine(flight, hook('UserPromptSubmit', { prompt: 'secret plans' } as never), 1, scrub),
    ).toEqual({
      at: 1,
      kind: 'turn',
      event: 'start',
    });
    expect(recordLine(flight, hook('Interrupt'), 1, scrub)).toMatchObject({ event: 'interrupted' });
    // No prompt, message, or reading tool is kept.
    expect(recordLine(flight, hook('PreToolUse', cmd), 1, scrub)).toBeNull();
    expect(recordLine(flight, hook('PostToolUse', { tool_name: 'Read' }), 1, scrub)).toBeNull();
    expect(recordLine(flight, hook('Notification', { message: 'hi' }), 1, scrub)).toBeNull();
  });

  it('never writes a token of a command, nor anything while it is off', async () => {
    const t = await setup();
    t.records.hook(
      flight,
      hook('PostToolUse', {
        tool_name: 'Bash',
        tool_input: { command: `echo ${HOOK_TOKEN}` },
      } as never),
    );
    t.records.permission({
      flightId: 'f1',
      tool: 'Bash',
      summary: `curl ${HOOK_TOKEN}`,
      decision: 'deny',
      how: 'in the app',
    });
    await t.records.settled();
    const text = await readFile(path.join(t.dir, 'f1.jsonl'), 'utf8');
    expect(text).not.toContain(HOOK_TOKEN);
    expect(await t.lines()).toEqual([
      { at: 5, kind: 'command', tool: 'Bash', command: 'echo <token>', ok: true },
      {
        at: 5,
        kind: 'permission',
        tool: 'Bash',
        about: 'curl <token>',
        decision: 'deny',
        how: 'in the app',
      },
    ]);
    t.state.on = false;
    t.records.hook(flight, hook('Stop'));
    await t.records.settled();
    expect(await t.lines()).toHaveLength(2);
  });

  it('keeps its newest half past the cap, and goes when the flight is closed', async () => {
    const t = await setup();
    const file = path.join(t.dir, 'f1.jsonl');
    await writeFile(file, `${'{"x":1}\n'.repeat(MAX_RECORD_BYTES / 8 + 10)}`);
    t.records.hook(flight, hook('Stop'));
    await t.records.settled();
    const { size } = await stat(file);
    expect(size).toBeLessThanOrEqual(MAX_RECORD_BYTES / 2);
    expect((await t.lines()).at(-1)).toEqual({ at: 5, kind: 'turn', event: 'end' });
    await t.records.remove('f1');
    expect(await t.lines()).toEqual([]);
  });

  it("carries a resumed flight's record over to its new id, before its new lines (#663)", async () => {
    const t = await setup();
    await writeFile(path.join(t.dir, 'old.jsonl'), '{"at":1,"kind":"turn","event":"end"}\n');
    const resumed = { ...flight, id: 'new' } as FlightInfo;
    // A line of the new flight can come before the carry runs, or after it is queued.
    t.records.hook(resumed, hook('UserPromptSubmit'));
    await t.records.settled();
    const carried = t.records.carry('old', 'new');
    t.records.hook(resumed, hook('Stop'));
    await carried;
    await t.records.settled();
    expect(await t.lines('new')).toEqual([
      { at: 1, kind: 'turn', event: 'end' },
      { at: 5, kind: 'turn', event: 'start' },
      { at: 5, kind: 'turn', event: 'end' },
    ]);
    expect(await t.lines('old')).toEqual([]);
    // Nothing to carry, or a name that is not a flight id: nothing changes.
    await t.records.carry('none', 'new');
    await t.records.carry('../x', 'new');
    expect(await t.lines('new')).toHaveLength(3);
  });

  it('drops records left by earlier runs once they are old, and keeps the rest', async () => {
    const t = await setup();
    const old = path.join(t.dir, 'gone.jsonl');
    await writeFile(old, '{}\n');
    await writeFile(path.join(t.dir, 'kept.jsonl'), '{}\n');
    await writeFile(path.join(t.dir, 'fresh.jsonl'), '{}\n');
    const past = (Date.now() - RECORD_KEEP_MS - 60_000) / 1000;
    await utimes(old, past, past);
    await utimes(path.join(t.dir, 'kept.jsonl'), past, past);
    const records = new FlightRecords({ dir: t.dir, on: async () => true, secrets: () => [] });
    await records.prune(new Set(['kept']));
    expect([await t.lines('gone'), await t.lines('kept'), await t.lines('fresh')]).toEqual([
      [],
      [{}],
      [{}],
    ]);
  });
});

describe('what a flight did last (#770)', () => {
  const run = (command: string, event = 'PostToolUse') =>
    hook(event, { tool_name: 'Bash', tool_input: { command } } as Partial<HookPayload>);

  it('is its last commands and edits, oldest first, with secrets out and turns left out', async () => {
    const t = await setup();
    for (let i = 1; i <= 6; i++) t.records.hook(flight, run(`step ${i} ${HOOK_TOKEN}`));
    t.records.hook(flight, run('pnpm test', 'PostToolUseFailure'));
    t.records.hook(flight, hook('Stop'));
    const did = await t.records.last('f1');
    expect(did.kept).toBe(true);
    expect(did.lines.map((l) => [l.text, l.failed])).toEqual([
      ['step 3 <token>', false],
      ['step 4 <token>', false],
      ['step 5 <token>', false],
      ['step 6 <token>', false],
      ['pnpm test', true],
    ]);
  });

  it('is empty for a flight with no record, and says so when the user keeps none', async () => {
    const t = await setup();
    expect(await t.records.last('f1')).toEqual({ kept: true, lines: [] });
    t.state.on = false;
    expect(await t.records.last('f1')).toEqual({ kept: false, lines: [] });
    expect(await t.records.last('../f1')).toEqual({ kept: false, lines: [] });
  });

  it('skips a line that was cut off', () => {
    expect(lastDid('{"at":1,"kind":"edit","tool":"Edit","path":"a.ts"}\n{"at":2,"ki')).toEqual([
      { at: 1, tool: 'Edit', text: 'a.ts', failed: false },
    ]);
  });
});
