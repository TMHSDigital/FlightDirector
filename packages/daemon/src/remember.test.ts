import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FlightInfo, HookPayload } from '@fd/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_RULES, PermissionDesk, type PermissionRule } from './permissions.js';
import { rememberable, rememberText } from './remember.js';
import { RealPathTimeout } from './touched.js';

const win = process.platform === 'win32';
let base = '';
let root = '';
beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), 'fd remember '));
  root = path.join(base, 'my repo');
  const outside = path.join(base, 'outside');
  for (const dir of ['src', '.git', '.claude', 'sub/.git']) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'secret.txt'), 'x');
  // Junctions on Windows, which need no rights: out of the folder, and to its .git and .claude.
  symlinkSync(outside, path.join(root, 'link'), 'junction');
  symlinkSync(outside, path.join(root, 'my link'), 'junction');
  symlinkSync(path.join(root, '.git'), path.join(root, 'gitlink'), 'junction');
  symlinkSync(path.join(root, '.claude'), path.join(root, 'cfg'), 'junction');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const flight = (over: Partial<FlightInfo> = {}): FlightInfo =>
  ({ id: 'f1', name: 'web', cwd: root, worktree: null, ...over }) as FlightInfo;
const call = (tool: string, input: object, over: object = {}): HookPayload =>
  ({
    hook_event_name: 'PermissionRequest',
    tool_name: tool,
    tool_input: input,
    permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }],
    cwd: root,
    ...over,
  }) as HookPayload;
const bash = (command: string, over: object = {}) => call('Bash', { command }, over);

/** Everything that could cover something: an answer for each tool and program used below. */
const everything: PermissionRule[] = [
  ...['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map(
    (tool): PermissionRule => ({ tool, scope: 'worktree' }),
  ),
  ...[
    'ls,cat,touch,mkdir,echo,cd,rm,rmdir,chmod,patch,claude,env,bash,git,grep,make',
    'git status,git commit,git add,git clean,git rm,git apply,git config,npm install,npx rimraf',
  ].flatMap((list) =>
    list.split(',').flatMap((words): PermissionRule[] => [
      { tool: 'Bash', words: words.split(' ') },
      { tool: 'PowerShell', words: words.split(' ') },
    ]),
  ),
  ...[
    'WebFetch,WebSearch,Skill,Agent,Read,Glob,Grep,LS,NotebookRead,ExitPlanMode,EnterPlanMode',
    'AskUserQuestion,Monitor,Config,mcp__fs__write,mcp__db__query',
  ].flatMap((list) => list.split(',').map((tool): PermissionRule => ({ tool }))),
];

/** Never offered on the card, and not covered even with every earlier answer in force. */
async function never(payload: HookPayload, who = flight()) {
  const own = await rememberable(who, payload);
  const desk = new PermissionDesk();
  const asked = desk.ask(null, who, payload, everything, undefined, undefined, own);
  const like = desk.flightCards()[0]?.like;
  const answered = asked.id && desk.answer(asked.id, { decision: 'allow-flight' });
  desk.dispose();
  const what = JSON.stringify(payload.tool_input);
  expect(own, what).toBeNull();
  expect(asked.auto, what).toBe(false);
  expect(like, what).toBeUndefined();
  expect(answered, what).toBeNull();
}

describe('what a flight in no mission may have remembered (#609)', () => {
  it('remembers a plain command, an edit in the folder, and a whole tool', async () => {
    expect(await rememberable(flight(), bash('npm install left-pad'))).toEqual({
      tool: 'Bash',
      words: ['npm', 'install'],
    });
    for (const command of [
      'git commit -m "fix: the thing"',
      'git add .',
      'git add src/a.ts "src/b c.ts"',
      'git push origin feature/x',
      'ls -la src',
      'touch src/new.ts',
      'npm install https://example.com/a.tgz',
      'npm test',
      'npm run lint',
      'npm run migrate -- --env=local',
      'pnpm test src/a.test.ts',
      'npx eslint src --fix',
      `touch "${path.join(root, 'src', 'x.ts')}"`,
    ]) {
      expect(await rememberable(flight(), bash(command)), command).not.toBeNull();
    }
    const edit = { tool: 'Edit', scope: 'worktree' };
    for (const file of [path.join(root, 'src', 'a.ts'), path.join(root, 'new', 'b.ts')]) {
      expect(await rememberable(flight(), call('Edit', { file_path: file }))).toEqual(edit);
    }
    expect(await rememberable(flight(), call('WebFetch', { url: 'https://x.dev' }))).toEqual({
      tool: 'WebFetch',
    });
    // From a folder below, a path is read from there.
    const below = { cwd: path.join(root, 'src') };
    expect(await rememberable(flight(), bash('touch ../a.ts', below))).not.toBeNull();
    await never(bash('touch ../../a.ts', below));
  });

  it('covers only a call like the one remembered', async () => {
    const rule = await rememberable(flight(), bash('npm install a'));
    const covered = async (payload: HookPayload) => {
      const desk = new PermissionDesk();
      const own = await rememberable(flight(), payload);
      const asked = desk.ask(
        null,
        flight(),
        payload,
        rule ? [rule] : [],
        undefined,
        undefined,
        own,
      );
      desk.dispose();
      return asked.auto;
    };
    expect(await covered(bash('npm install b --save-dev'))).toBe(true);
    for (const other of ['npm run build', 'npm publish', 'pnpm install', 'ls']) {
      expect(await covered(bash(other)), other).toBe(false);
    }
    expect(await covered(call('PowerShell', { command: 'npm install b' }))).toBe(false);
  });

  it('never a chain, a pipe, a redirect, or a substitution that starts like one', async () => {
    for (const command of [
      'npm install a && rm -rf src',
      'npm install a; rm -rf src',
      'npm install a | sh',
      'npm install a > out.txt',
      'npm install a & calc',
      'npm install $(cat x)',
      'npm install `cat x`',
      'npm install a\nrm -rf src',
      'X=1 npm install a',
      'ls $HOME',
      'touch *.ts',
      'cat .g?t/config',
      'cat .gi[t]/config',
    ]) {
      await never(bash(command));
      await never(call('PowerShell', { command }));
    }
  });

  it('never a program that runs, deletes, or opens up anything, or Claude Code itself', async () => {
    for (const command of [
      'env ls',
      'bash build.sh',
      'git',
      'git --version',
      'git -C src status',
      'git config user.name x',
      'git clean -fdx',
      'git rm -r src',
      'git apply x.diff',
      'node a.js',
      './build.sh',
      '/usr/bin/ls',
      'rm -r sub',
      'rm src/a.ts',
      'rmdir src',
      'chmod -R 777 .',
      'patch -i x.diff',
      'npx rimraf sub',
      'npm run rm',
      'npx tsx a.ts',
      'npx bash x',
      'npx env ls',
      'npx git config a b',
      'npx eslint ../other',
      'npm run build -- --out=../other',
      'claude mcp add x',
      'npx @anthropic-ai/claude-code',
    ]) {
      await never(bash(command));
    }
    await never(call('PowerShell', { command: 'Remove-Item sub' }));
  });

  it('never a file outside the folder, by .., an absolute path, a link, or a junction', async () => {
    const files = [
      path.join(base, 'outside', 'a.ts'),
      `${root}${path.sep}..${path.sep}outside${path.sep}a.ts`,
      '../outside/a.ts',
      `${root}2${path.sep}a.ts`,
      path.join(root, 'link', 'a.ts'),
      path.join(root, 'link', 'secret.txt'),
      path.join(root, 'link', 'new', 'a.ts'),
      '~/a.ts',
      root,
    ].filter((f) => f !== '~/a.ts');
    for (const file of files) {
      await never(call('Edit', { file_path: file }));
      await never(call('Write', { file_path: file, content: 'x' }));
      await never(call('NotebookEdit', { notebook_path: file }));
    }
    // One of two paths is enough.
    await never(
      call('Edit', { file_path: path.join(root, 'a.ts'), notebook_path: path.join(base, 'b') }),
    );
    for (const command of [
      'touch ../x',
      'touch src/../../x',
      'touch ".."/x',
      "touch '../x'",
      'touch "a b/../../../x"',
      'touch ~/x',
      'touch /etc/x',
      'touch link/x',
      'touch "my link/x"',
      'touch link/../x',
      'ls link',
      'ls ..',
      'cd ..',
      'npm install --prefix=../other',
      'npm install --prefix ../other',
      'npm install file:../other',
      'make -C../other',
      'make -f/etc/x',
      `touch "${path.join(base, 'outside', 'x').replaceAll('\\', '/')}"`,
      ...(win
        ? ['touch C:/Windows/x', 'touch /c/Windows/x', 'touch "..\\x"', 'touch //server/share/x']
        : []),
    ]) {
      await never(bash(command));
    }
    // A shell that has moved out of the folder, or through a link.
    await never(bash('touch x', { cwd: path.join(base, 'outside') }));
    await never(bash('touch x', { cwd: path.join(root, 'link') }));
    await never(bash('touch x', { cwd: 7 }));
  });

  it("never .git or Claude Code's own files, by any spelling", async () => {
    for (const rel of [
      '.git/hooks/pre-commit',
      'sub/.git/config',
      'gitlink/config',
      '.claude/settings.json',
      '.claude/settings.local.json',
      'cfg/settings.json',
      'src/.claude/agents/x.md',
      '.mcp.json',
      'CLAUDE.md',
      'src/claude.local.md',
      '.claude.json',
      ...(win ? ['.GIT/config', 'GIT~1/config', '.git./config', 'CLAUDE~1/settings.json'] : []),
    ]) {
      await never(call('Edit', { file_path: path.join(root, rel) }));
      await never(call('Write', { file_path: `${root}/${rel}`, content: '' }));
      await never(bash(`touch ${rel}`));
      await never(bash(`touch "${rel}"`));
    }
    await never(bash('touch config', { cwd: path.join(root, '.git') }));
    await never(call('Edit', { file_path: 'config' }, { cwd: path.join(root, '.git') }));
    await never(bash('touch x'), flight({ cwd: path.join(root, '.claude') }));
    await never(bash('touch x'), flight({ cwd: path.join(root, '.git') }));
  });

  it('never questions, plans, reading tools, or a tool whose call names a place or a command', async () => {
    for (const [tool, input] of [
      ['AskUserQuestion', { questions: [] }],
      ['ExitPlanMode', { plan: 'x' }],
      ['EnterPlanMode', {}],
      ['Read', { file_path: path.join(base, 'outside', 'secret.txt') }],
      ['Read', { file_path: path.join(root, 'src', 'a.ts') }],
      ['Glob', { pattern: '../**' }],
      ['Grep', { pattern: 'x', path: '..' }],
      ['LS', { path: '..' }],
      ['Monitor', { command: 'ls' }],
      ['Config', { setting: 'x' }],
      ['mcp__fs__write', { path: 'a.ts', content: 'x' }],
      ['mcp__fs__write', { targetPath: 'a.ts' }],
      ['mcp__fs__write', { where: '../a.ts' }],
      ['mcp__fs__write', { items: [{ to: '/etc/x' }] }],
      ['mcp__db__query', { shell_command: 'ls' }],
    ] as const) {
      await never(call(tool, input));
    }
    await never(call('mcp__db__query', {}, { tool_input: undefined }));
  });

  it("never a project hook's ask, an agent's call, or the Assistant's, a Director's, or the sign-in flight", async () => {
    const plain = 'npm install a';
    await never(bash(plain, { permission_suggestions: undefined }));
    await never(bash(plain, { permission_suggestions: [] }));
    await never(bash(plain, { permission_suggestions: 'x' }));
    await never(bash(plain, { agent_id: 'a1', agent_type: 'general-purpose' }));
    await never(bash(plain, { agent_id: '' }));
    await never(bash(plain, { agent_type: 'general-purpose' }));
    await never(bash(plain), flight({ role: 'assistant' }));
    await never(bash(plain), flight({ role: 'director' }));
    await never(bash(plain), flight({ signIn: true }));
  });

  it('asks when where a path really is cannot be read, or not in time', async () => {
    const slow = async () => {
      throw new RealPathTimeout('slow');
    };
    const edit = call('Edit', { file_path: path.join(root, 'a.ts') });
    for (const payload of [edit, bash('touch a.ts')]) {
      expect(await rememberable(flight(), payload, slow)).toBeNull();
      expect(await rememberable(flight(), payload, async () => null)).toBeNull();
      const broken = async () => {
        throw new Error('broken');
      };
      expect(await rememberable(flight(), payload, broken)).toBeNull();
    }
  });

  it("asks for a call the user's own rule asks about, whatever was remembered", async () => {
    const desk = new PermissionDesk();
    const payload = bash('npm install a');
    const own = await rememberable(flight(), payload);
    const asked = desk.ask(null, flight(), payload, everything, undefined, 'Your rule', own);
    expect(asked.auto).toBe(false);
    expect(desk.flightCards()[0]).toMatchObject({ rule: 'Your rule' });
    expect(desk.flightCards()[0]?.like).toBeUndefined();
    expect(desk.answer(asked.id as string, { decision: 'allow-flight' })).toBeNull();
    desk.dispose();
  });

  it('offers no more once a flight has its full hundred', async () => {
    const desk = new PermissionDesk();
    const full = Array.from({ length: MAX_RULES }, (_, i) => ({ tool: `mcp__x__${i}` }));
    const payload = bash('npm install a');
    desk.ask(null, flight(), payload, full, undefined, undefined, {
      tool: 'Bash',
      words: ['npm', 'install'],
    });
    expect(desk.flightCards()[0]?.like).toBeUndefined();
    desk.dispose();
  });

  it('says in words how much an answer covers', () => {
    expect(rememberText({ tool: 'WebFetch' })).toBe(
      'the whole WebFetch tool: every call of it, not only this one',
    );
    expect(rememberText({ tool: 'Bash', words: ['git', 'push'] })).toContain(
      'every git push command, whatever follows',
    );
    expect(rememberText({ tool: 'Edit', scope: 'worktree' })).toContain(
      "every Edit of any file in this flight's folder",
    );
  });

  it('never a call whose reach the card could not show whole', async () => {
    await never(call('a'.repeat(400), {}));
    await never(call('mcp__x‮__y', {}));
  });
});
