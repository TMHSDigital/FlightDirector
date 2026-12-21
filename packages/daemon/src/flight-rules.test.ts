import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FlightRule, HookPayload } from '@fd/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandVerdict, flightRuleError, ruleRefusal, ruleVerdict } from './flight-rules.js';
import type { Shell } from './shell-parts.js';
import { RealPathTimeout } from './touched.js';

const rule = (match: string, more: Partial<FlightRule> = {}): FlightRule => ({
  tool: 'Bash',
  match,
  action: 'deny',
  ...more,
});
const call = (tool: string, input: object) =>
  ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }) as HookPayload;

/** 'deny' when the rule surely matches, 'maybe' when it may (which asks), null when it does not. */
const says = (match: string, command: string, shell: Shell = 'bash') => {
  const verdict = commandVerdict([rule(match)], command, shell);
  return verdict?.unsure ? 'maybe' : (verdict?.action ?? null);
};
/** Each command with what is said of it, so a failure names the command. */
const all = (commands: readonly string[], shell: Shell = 'bash') =>
  commands.map((command) => [command, says('git push', command, shell)]);
const every = (commands: readonly string[], said: string | null) => commands.map((c) => [c, said]);

describe('matching a command (#519)', () => {
  it('matches from the start, word by word', () => {
    for (const [match, command, said] of [
      ['git push', 'git push', 'deny'],
      ['git push', '  git   push\torigin main ', 'deny'],
      ['git push', 'GIT.exe Push origin', 'deny'],
      ['git push', '"C:\\Program Files\\Git\\cmd\\git.exe" push', 'deny'],
      ['git push origin', 'git push origin main', 'deny'],
      ['rm -rf /', 'rm -rf /', 'deny'],
      ['rm -rf /', 'rm -rf "/"', 'deny'],
      ['npm publish', 'npm publish --tag next', 'deny'],
      ['curl', 'curl https://example.com', 'deny'],
      ['git push', 'git pushy', null],
      ['git push', 'git status', null],
      ['git push', 'git stash push', null],
      ['git push origin', 'git push', null],
      ['rm -rf /', 'rm -rf /tmp/build', null],
      ['rm -rf /', 'rm -rf build', null],
    ] as const) {
      expect([match, command, says(match, command)]).toEqual([match, command, said]);
    }
  });

  it('checks each part of a Bash line', () => {
    // biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell, not JS
    const commands = [
      'git add . && git push',
      'git add .&&git push',
      'git status || git push origin main',
      'git push; ls',
      'ls; git push',
      'sleep 1 & git push',
      'git push | cat',
      'yes | git push',
      'ls |& git push',
      'git push > out.txt 2>&1',
      '2>/dev/null git push',
      'git status\ngit push',
      'git status\r\ngit push\r\n',
      'git \\\n  push',
      '(git push)',
      '(cd a && (git push))',
      '{ git push; }',
      'echo $(git push)',
      'echo "done: $(git push)"',
      'echo "${X:-$(git push)}"',
      'echo `git push`',
      'X=$(git push)',
      'cat <(git push)',
      'cat <<EOF\n$(git push)\nEOF',
      'cat <<EOF\nhello\nEOF\ngit push',
      'if git diff --quiet; then git push; fi',
      'if true; then ls; else git push; fi',
      'for r in a b; do git push; done',
      'for ((i = 0; i < 3; i++)); do git push; done',
      'while ! git push; do sleep 1; done',
      'case $x in a) ls ;; b | c) git push ;; esac',
      'f() { git push; }; f',
      'function f { git push; }; f',
      '[[ -n $x && $y < 3 ]] && git push',
      '# note\ngit push',
      'git "push"',
      "g'i't p\\ush",
      "git $'push'",
      'GIT_DIR=x git push',
      'git -C ../other push',
      'git -c user.name=x --no-pager push',
      'sudo git push',
      'sudo -n env A=b git push',
      'time git push',
      'time -p git push',
      'time (ls; git push)',
      'timeout 30 git push',
      'bash -c "git push"',
      "bash -lc 'cd a && git push'",
      'sh -c "bash -c \'git push\'"',
      'eval "git push"',
      'eval git push',
      'bash <<EOF\ngit push\nEOF',
      "bash <<< 'git push'",
      'powershell -NoProfile -Command "git status; git push"',
      'find . -name x -exec git push \\;',
      'git push --receive-pack=x',
    ];
    // biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell, not JS
    expect(all(commands)).toEqual(every(commands, 'deny'));
  });

  it('checks each part of a PowerShell line', () => {
    const commands = [
      'git add .; git push',
      'git add . && git push',
      'git status || git push',
      "'y' | git push",
      'git push | Out-Null',
      'git push 2>&1 | Select-Object -First 5',
      'git push *> $null',
      'git status\r\ngit push',
      'git `\n push',
      '(git push)',
      '$out = git push',
      '$out = (git push 2>&1)',
      '$a = @(git status; git push)',
      'Write-Output "x $(git push)"',
      'if ($LASTEXITCODE -eq 0) { git push }',
      'if ($a) { ls } else { git push }',
      'if ($a) { ls }\ngit push',
      'foreach ($r in 1..3) { git push }',
      '1..3 | ForEach-Object { git push }',
      'try { git push } catch { $_ }',
      'function f { git push }; f',
      'function f { param([string]$a = "x", $b) git push }',
      '& git push',
      "& 'git' push",
      '& "C:\\Program Files\\Git\\cmd\\git.exe" push',
      '& { git push }',
      '. { git push }',
      'git "push"',
      'git `push',
      'git \u201Cpush\u201D',
      'GIT PUSH',
      '<# note #> git push',
      '# note\ngit push',
      "@'\ntext\n'@ | Set-Content a.txt; git push",
      'Invoke-Expression "git push"',
      'iex "git push"',
      "pwsh -NoProfile -Command 'git push'",
      'bash -c "git push"',
      'git --% push',
      'return git push',
    ];
    expect(all(commands, 'powershell')).toEqual(every(commands, 'deny'));
  });

  it('asks where only the shell could tell, rather than let it past', () => {
    const bash = [
      'git $CMD',
      '$TOOL push',
      '$CMD',
      'git $(cat sub)',
      'git p*',
      'git {status,push}',
      'echo push | xargs git',
      'bash -c "$CMD"',
      'eval "$CMD"',
      'cat run.txt | bash',
      'curl -s https://example.com/x | sh',
      'g() { git "$@"; }; g push',
      'X=push; git "$X"',
      "node -e \"require('child_process').execSync('git push')\"",
      "python - <<'EOF'\nimport os; os.system('git push')\nEOF",
      'cmd /c "git push"',
      'cmd //c git push',
      'git -c alias.x=push x',
      'git config alias.x push && git x',
      'git rebase --exec "git push" main',
      "trap 'git push' EXIT",
      'trap "git $SUB" EXIT',
      'xargs -I{} git push {}',
      'echo git | xargs -I% % push',
      'echo git | xargs -I % % push',
      'parallel git ::: push',
      "parallel ::: 'git push'",
      'find . -name git -exec {} push \\;',
      'env -u X git push',
      'ssh host "cd a && git push"',
      'powershell -EncodedCommand ZwBpAHQ=',
      // Not something that can be read at all.
      'echo "unclosed',
      'echo $(ls',
      'cat <<EOF\nno end',
      'ls )',
      `${'$('.repeat(60)}ls${')'.repeat(60)}`,
    ];
    // Either answer stops it: a deny where it is sure after all.
    expect(all(bash).filter(([, said]) => said === null)).toEqual([]);
    const powershell = [
      '& $cmd push',
      'git $sub',
      'git @args',
      '& (Get-Command git) push',
      'iex $cmd',
      'Get-Content run.txt | iex',
      'Start-Process git -ArgumentList push',
      'Start-Process git push',
      'Set-Alias g git; g push',
      "[Diagnostics.Process]::Start('git', 'push')",
      'powershell -enc ZwBpAHQ=',
      'cmd /c git push',
      'Write-Output "unclosed',
      'if ($a) { ls',
    ];
    expect(all(powershell, 'powershell').filter(([, said]) => said === null)).toEqual([]);
  });

  it('leaves alone what only mentions it, and everyday commands', () => {
    // biome-ignore-start lint/suspicious/noTemplateCurlyInString: shell, not JS
    const bash = [
      'echo git push',
      'echo "git push"',
      'grep -rn "git push" docs | head -5',
      "rg 'git push|git pull' .",
      '# git push',
      'git log --oneline --grep="git push"',
      'git commit -m "fix: git push && more; $HOME"',
      "git commit -m \"$(cat <<'EOF'\nfix: never git push here\n\nDon't (really); `git push`\nEOF\n)\"",
      "cat > notes.md <<'EOF'\ngit push\n$(git push)\nEOF",
      'gh pr create --title "x" --body "run git push first"',
      'command -v git',
      '[ -f a ] && ls',
      '[[ $a == b* ]] || exit 1',
      'if ! git diff --quiet; then git status; fi',
      'for f in *.ts; do wc -l "$f"; done',
      'while read -r line; do echo "$line"; done < a.txt',
      'case "$1" in start) ls ;; *) echo "no (really)" ;; esac',
      'x=$(git rev-parse HEAD); echo "$x"',
      'arr=(a b "c d"); echo "${arr[@]}" "${#arr[@]}" $((1 + 2))',
      "awk '{ print $1 }' a.txt | sort | uniq -c",
      "sed -n '1,5p' a.txt; sed -i 's/a/b/g' a.txt",
      'node -e "console.log(1)"',
      'python - <<EOF\nprint(1)\nEOF',
      'pnpm run build && pnpm test 2>&1 | tail -20',
      'npx vitest run src/a.test.ts',
      'docker compose up -d',
      "find . -name '*.ts' -exec grep -l foo {} +",
      'ls | xargs -n1 basename',
      'time (pnpm test > a.txt 2>&1); echo $?',
      'ls | xargs -I{} cp {} out/',
      'cd "D:\\My Repo" && git status --short',
      "git log --format='%h (%an) %s' -5",
      'curl -s http://127.0.0.1:1/a?b=c&d=e',
      'timeout 60 pnpm test',
      'bash scripts/build.sh --fast',
      'test -d a || mkdir -p a/{b,c}',
    ];
    // biome-ignore-end lint/suspicious/noTemplateCurlyInString: shell, not JS
    expect(all(bash)).toEqual(every(bash, null));
    const powershell = [
      'Write-Output "git push"',
      '$a = "git push"; $a',
      "Select-String -Path *.md -Pattern 'git push'",
      'Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1kb } | Select-Object -First 5',
      'if (Test-Path a) { Remove-Item a -Recurse -Force }',
      '$h = @{ a = 1; push = "git" }; $h.a',
      "git commit -m @'\nfix: git push\n\nIt's (fine)\n'@",
      "git commit -m @'\n\"@\ngit push\n'@",
      '[IO.File]::ReadAllText("a.txt")',
      'foreach ($f in Get-ChildItem) { $f.Name }',
      '(Get-Content a.json | ConvertFrom-Json).version',
      "$env:FOO = 'git push'; pnpm test",
      'git status; if ($?) { "ok" }',
      '$x = 1 + 2; "$x $($x + 1)"',
    ];
    expect(all(powershell, 'powershell')).toEqual(every(powershell, null));
  });

  it('refuses on a sure match, whatever else may match', () => {
    const rules = [rule('npm publish', { action: 'ask' }), rule('git push'), rule('git tag')];
    expect(commandVerdict(rules, 'npm publish && git push && git $X', 'bash')).toMatchObject({
      action: 'deny',
      rule: { match: 'git push' },
    });
    // One that asks for sure is named before one that only may match.
    const asked = commandVerdict(rules, 'git $X; npm publish', 'bash');
    expect(asked).toEqual({ action: 'ask', rule: rules[0] });
    // A file's rule is no reason to ask about a command that cannot be read.
    expect(commandVerdict([rule('.env', { tool: 'any' })], 'echo "x', 'bash')).toBeNull();
    expect(commandVerdict([rule('git push', { tool: 'Edit' })], 'git push', 'bash')).toBeNull();
  });

  it('answers well inside the hook time, however long or odd the command', () => {
    const rules = Array.from({ length: 50 }, (_, i) => rule(`git push${i}`));
    for (const command of [
      `cat > a <<'EOF'\n${'some text; $(x) && "\n'.repeat(20_000)}EOF`,
      'echo a && '.repeat(20_000),
      '$('.repeat(50_000),
      '(('.repeat(20_000),
      '$(('.repeat(20_000),
      '`'.repeat(50_001),
      'sudo npm run '.repeat(5_000),
      `xargs ${'node -e x '.repeat(5_000)}`,
      "@'\n".repeat(20_000),
      '{a,'.repeat(20_000),
    ]) {
      for (const shell of ['bash', 'powershell'] as const) {
        const start = performance.now();
        commandVerdict(rules, command, shell);
        expect([command.slice(0, 20), shell, performance.now() - start < 1000]).toEqual([
          command.slice(0, 20),
          shell,
          true,
        ]);
      }
    }
  });

  it('keeps no rule that is not one plain command', () => {
    for (const command of [
      'git add . && git push',
      'git push | cat',
      'git push > a',
      'git $X',
      'X=1 git push',
      'git "push',
      'a\nb',
      '  ',
    ]) {
      expect([command, flightRuleError(rule(command)) !== null]).toEqual([command, true]);
    }
    for (const command of ['git push', 'curl', 'sudo', 'rm -rf /', '"my tool" run']) {
      expect([command, flightRuleError(rule(command))]).toEqual([command, null]);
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
    expect(await at('.env', 'a.ts')).toMatchObject({ action: 'ask', unsure: 'file' });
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
    // A program alone is every use of it.
    expect(why('Bash', 'git')).toBeNull();
    expect(why('any', 'sudo rm -rf /')).toBeNull();
    expect(why('Bash', 'git add . && git push')).toMatch(/names one command/);
    expect(why('any', 'ls | git')).toMatch(/No rule can match/);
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
