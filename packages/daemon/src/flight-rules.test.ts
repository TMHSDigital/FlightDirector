import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightRule, HookPayload } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { flightRuleError, ruleRefusal, ruleVerdict, startsCommand } from './flight-rules.js';
import { ruleWords } from './permissions.js';
import { RealPathTimeout } from './touched.js';

const rule = (match: string, more: Partial<FlightRule> = {}): FlightRule => ({
  tool: 'Bash',
  match,
  action: 'deny',
  ...more,
});
const call = (tool: string, input: object) =>
  ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }) as HookPayload;

describe('matching a command (#519)', () => {
  it('matches from the start, word by word', () => {
    for (const [match, command] of [
      ['git push', 'git push'],
      ['git push', '  git   push\torigin main '],
      ['git push', 'GIT.exe Push origin'],
      ['git push origin', 'git push origin main'],
      ['rm -rf /', 'rm -rf /'],
      ['npm publish', 'npm publish --tag next'],
    ] as const) {
      expect([match, command, startsCommand(match, command)]).toEqual([match, command, true]);
    }
    for (const [match, command] of [
      ['git push', 'git pushy'],
      ['git push', 'git status'],
      ['git push', 'echo git push'],
      ['git push origin', 'git push'],
      ['rm -rf /', 'rm -rf /tmp/build'],
      ['rm -rf /', 'rm -rf build'],
    ] as const) {
      expect([match, command, startsCommand(match, command)]).toEqual([match, command, false]);
    }
  });

  it('matches nothing where Allow like this makes no rule, rather than too much', () => {
    for (const command of [
      'git add . && git push',
      'git push; ls',
      'git push | cat',
      'git push > out.txt',
      'git push $(cat remote)',
      'git "push"',
      'git p\\ush',
      'git push --receive-pack=x',
      'sudo git push',
      'bash -c "git push"',
      'env git push',
      'xargs git push',
      'GIT_DIR=x git push',
      'git',
      'git push\nls',
      'node -e "x"',
    ]) {
      expect([command, ruleWords(command)]).toEqual([command, null]);
      expect([command, startsCommand('git push', command)]).toEqual([command, false]);
      // Nor can such a command be a rule itself.
      expect([command, flightRuleError(rule(command)) !== null]).toEqual([command, true]);
    }
  });
});

describe('what the rules say of a call (#519)', () => {
  let dir: string;
  let root: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'fd rules '));
    root = path.join(dir, 'My Repo');
    mkdirSync(path.join(root, 'src'), { recursive: true });
  });
  afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

  const verdict = (rules: FlightRule[], tool: string, input: object) =>
    ruleVerdict(rules, { cwd: root, worktree: null }, call(tool, input));
  const action = async (rules: FlightRule[], tool: string, input: object) =>
    (await verdict(rules, tool, input))?.action ?? null;

  it('is null when nothing matches, and a deny comes before an ask in any order', async () => {
    const deny = rule('git push --force');
    const ask = rule('git push', { action: 'ask' });
    const push = { command: 'git push --force' };
    expect(await action([], 'Bash', push)).toBeNull();
    expect(await action([deny, ask], 'Bash', push)).toBe('deny');
    expect(await action([ask, deny], 'Bash', push)).toBe('deny');
    expect(await action([ask, deny], 'Bash', { command: 'git push' })).toBe('ask');
    expect(await action([ask, deny], 'Bash', { command: 'git status' })).toBeNull();
    expect(await action([ask], 'Bash', {})).toBeNull();
    expect(await action([ask], 'WebFetch', { url: 'git push' })).toBeNull();
  });

  it("holds PowerShell to a command's rule too, and a command never to a file's", async () => {
    expect(await action([rule('git push')], 'PowerShell', { command: 'git push' })).toBe('deny');
    expect(await action([rule('git push', { tool: 'any' })], 'Bash', { command: 'git push' })).toBe(
      'deny',
    );
    expect(await action([rule('git*', { tool: 'Edit' })], 'Bash', { command: 'git push' })).toBe(
      null,
    );
  });

  it('looks at the files each kind of rule is for', async () => {
    const env = { file_path: path.join(root, '.env') };
    const on = async (tool: FlightRule['tool']) => {
      const out: string[] = [];
      for (const t of ['Read', 'Edit', 'MultiEdit', 'Write']) {
        if (await verdict([rule('.env', { tool })], t, env)) out.push(t);
      }
      return out;
    };
    expect(await on('any')).toEqual(['Read', 'Edit', 'MultiEdit', 'Write']);
    expect(await on('Edit')).toEqual(['Edit', 'MultiEdit', 'Write']);
    expect(await on('Write')).toEqual(['Write']);
    expect(await on('Bash')).toEqual([]);
    const any = [rule('.env', { tool: 'any' })];
    expect(await action(any, 'Grep', { pattern: 'KEY', path: '.env' })).toBe('deny');
    expect(await action(any, 'Grep', { pattern: '.env', path: 'src' })).toBeNull();
    const cell = { notebook_path: 'a.ipynb' };
    expect(await action([rule('*.ipynb', { tool: 'Edit' })], 'NotebookEdit', cell)).toBe('deny');
  });

  it("matches a path in the flight's folder, a name at any depth, and a path in full", async () => {
    const edit = (match: string, file: string) =>
      action([rule(match, { tool: 'Edit' })], 'Edit', { file_path: file });
    expect(await edit('.env', path.join(root, 'packages', 'api', '.env'))).toBe('deny');
    // A name with no slash is that name wherever the file is, and what a folder of it holds.
    expect(await edit('.env', path.join(dir, 'elsewhere', '.env'))).toBe('deny');
    expect(await edit('secrets', path.join(root, 'a', 'secrets', 'key.txt'))).toBe('deny');
    expect(await edit('.env', path.join(root, '.env.example'))).toBeNull();
    expect(await edit('src/**', path.join(root, 'src', 'a', 'b.ts'))).toBe('deny');
    expect(await edit('src', path.join(root, 'src', 'b.ts'))).toBe('deny');
    // With a slash it is from the flight's folder, not from any other.
    expect(await edit('src/**', path.join(root, 'lib', 'src', 'b.ts'))).toBeNull();
    expect(await edit('src/**', path.join(dir, 'src', 'b.ts'))).toBeNull();
    expect(await edit('src/**', path.join('src', 'b.ts'))).toBe('deny');
    expect(await edit(`${dir}/elsewhere/**`, path.join(dir, 'elsewhere', 'x'))).toBe('deny');
  });

  it('follows links, so a file is not reached under another name', async () => {
    const real = path.join(root, 'migrations');
    mkdirSync(real);
    writeFileSync(path.join(real, '1.sql'), '');
    symlinkSync(real, path.join(root, 'm'), process.platform === 'win32' ? 'junction' : 'dir');
    const file = { file_path: path.join(root, 'm', '1.sql') };
    expect(await action([rule('migrations/**', { tool: 'Edit' })], 'Edit', file)).toBe('deny');
    expect(await action([rule('m/**', { tool: 'Edit' })], 'Edit', file)).toBe('deny');
  });

  it.runIf(process.platform === 'win32')('knows a file however Windows spells it', async () => {
    const long = `\\\\?\\${path.join(root, '.env')}`;
    const bash = `/${root[0]?.toLowerCase()}${root.slice(2).replace(/\\/g, '/')}/.env`;
    for (const file_path of [
      path.join(root, '.ENV'),
      `${path.join(root, '.env')}.`,
      `${path.join(root, '.env')}::$DATA`,
      long,
      bash,
    ]) {
      const got = await action([rule('.env', { tool: 'any' })], 'Write', { file_path });
      expect([file_path, got]).toEqual([file_path, 'deny']);
    }
  });

  it('asks when it cannot tell in time where the file is, and still refuses what is plain', async () => {
    const slow = async () => {
      throw new RealPathTimeout('slow');
    };
    const at = (match: string, file: string) =>
      ruleVerdict(
        [rule(match, { tool: 'Edit' })],
        { cwd: root, worktree: null },
        call('Edit', { file_path: path.join(root, file) }),
        slow,
      );
    expect(await at('.env', '.env')).toMatchObject({ action: 'deny' });
    expect(await at('.env', 'a.ts')).toMatchObject({ action: 'ask', unsure: true });
  });

  it('answers well inside the hook timeout with the most rules there can be', async () => {
    const rules = Array.from({ length: 50 }, (_, i) =>
      rule(`**/a*b*c*${i}/{x,y,z}/**/*.{ts,tsx,js}`, { tool: 'any' }),
    );
    const file = path.join(root, ...Array.from({ length: 30 }, () => 'aabbcc'), 'x.ts');
    const started = performance.now();
    expect(await action(rules, 'Edit', { file_path: file })).toBeNull();
    const long = { command: `git commit -m "${'word '.repeat(20_000)}"` };
    const commands = Array.from({ length: 50 }, (_, i) => rule(`git push r${i}`));
    expect(await action(commands, 'Bash', long)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('a rule as the user writes it (#519)', () => {
  it('refuses one that would match nothing', () => {
    const why = (tool: FlightRule['tool'], match: string) => flightRuleError(rule(match, { tool }));
    expect(why('Bash', 'git push')).toBeNull();
    expect(why('Bash', 'git')).toMatch(/subcommand/);
    expect(why('any', 'git')).toMatch(/No rule can match/);
    expect(why('any', 'sudo rm -rf /')).toMatch(/No rule can match/);
    expect(why('any', '.env')).toBeNull();
    expect(why('any', 'src/**')).toBeNull();
    expect(why('Edit', '..')).toMatch(/names no file/);
    expect(why('Edit', '**')).toBeNull();
  });

  it('tells Claude the reason, as a sentence', () => {
    expect(ruleRefusal(rule('rm', { reason: 'Use trash' }))).toContain('(rm): Use trash. Do not');
    expect(ruleRefusal(rule('rm', { reason: 'No!' }))).toContain('(rm): No! Do not');
    expect(ruleRefusal(rule('rm'))).toContain('(rm). Do not');
  });
});
