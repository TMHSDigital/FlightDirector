import path from 'node:path';
import { type FlightInfo, type HookPayload, MAX_CARD_CHANGE } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { flightRoot } from './flights.js';
import {
  addRule,
  allowAnswer,
  COUNTDOWN_MS,
  cutSummary,
  denyPermission,
  editsInside,
  editsInsideWithin,
  type Lapse,
  MAX_RULES,
  matchesRule,
  PermissionDesk,
  PermissionRule,
  permissionSummary,
  ruleFor,
  ruleText,
  runsInlineCode,
  salvageRules,
} from './permissions.js';
import { settlePermissions, watchCountdown } from './routes/hooks.js';
import { nextWaiting } from './status.js';
import { RealPathTimeout } from './touched.js';
import { trace } from './trace.js';

const M = 'mission-1';
const flight = (id: string, name: string): FlightInfo =>
  ({ id, name, constellation: { id: M, name: 'Refunds' } }) as unknown as FlightInfo;
const bash = (command: string): HookPayload => ({
  hook_event_name: 'PermissionRequest',
  tool_name: 'Bash',
  tool_input: { command, description: 'Install packages' },
});

describe('what a permission is for', () => {
  it('sums up the command, file, or URL, with Claude’s description', () => {
    expect(permissionSummary(bash('  npm  install\t left-pad '))).toEqual({
      tool: 'Bash',
      summary: 'npm install left-pad',
      description: 'Install packages',
    });
    expect(
      permissionSummary({
        hook_event_name: 'PermissionRequest',
        tool_name: 'WebFetch',
        tool_input: { url: 'https://example.com' },
      }).summary,
    ).toBe('https://example.com');
  });

  it('carries what an edit would change, cut and with hidden characters shown (#439)', () => {
    const call = (tool_name: string, tool_input: Record<string, unknown>) =>
      permissionSummary({ hook_event_name: 'PermissionRequest', tool_name, tool_input });
    expect(
      call('Edit', { file_path: 'C:\\a.ts', old_string: 'a = 1', new_string: 'a = 2' }),
    ).toEqual({
      tool: 'Edit',
      summary: 'C:\\a.ts',
      change: { before: 'a = 1', after: 'a = 2' },
    });
    expect(
      call('MultiEdit', {
        file_path: 'C:\\a.ts',
        edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'q' }, 'junk'],
      }).change,
    ).toEqual({ before: 'x\n...\np\n...\n', after: 'y\n...\nq\n...\n' });
    expect(call('Write', { file_path: 'C:\\b.ts', content: 'new file' }).change).toEqual({
      before: '',
      after: 'new file',
    });
    expect(
      call('NotebookEdit', { notebook_path: 'n.ipynb', new_source: 'print(1)' }).change,
    ).toEqual({
      before: '',
      after: 'print(1)',
    });
    expect(call('Bash', { command: 'ls' }).change).toBeUndefined();
    const big = call('Write', { file_path: 'C:\\b.ts', content: 'x'.repeat(MAX_CARD_CHANGE + 5) });
    expect(big.change?.after).toHaveLength(MAX_CARD_CHANGE);
    expect(big.change?.cut).toBe(true);
    expect(call('Edit', { old_string: 'ok', new_string: 'rm\u202e -rf' }).change?.after).toBe(
      'rm[U+202E] -rf',
    );
  });

  it('marks every line break, so a second command never reads as arguments of the first', () => {
    expect(permissionSummary(bash('echo hi\nrm -rf src')).summary).toBe(
      'echo hi [new line] rm -rf src',
    );
    expect(permissionSummary(bash('echo hi  \r\n\r\n  rm -rf src\n')).summary).toBe(
      'echo hi [new line] rm -rf src',
    );
  });

  it('shows bidi, zero-width, and control characters by their code (#309)', () => {
    const tricky = permissionSummary({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: {
        command: 'echo ‮fdsa‬; rm​ -rf ⁦x⁩ \u001b[2K',
        description: 'Say ‮hi',
      },
    });
    expect(tricky.summary).toBe(
      'echo [U+202E]fdsa[U+202C]; rm[U+200B] -rf [U+2066]x[U+2069] [U+001B][2K',
    );
    expect(tricky.description).toBe('Say [U+202E]hi');
    // Ordinary text, accents and all, is left as it is.
    expect(permissionSummary(bash('echo café ünïcode')).summary).toBe('echo café ünïcode');
  });

  it('allows like this by tool, and for Bash by the command’s first word', () => {
    const rule = ruleFor('Bash', { command: '  LS -la src' });
    if (!rule) throw new Error('no rule');
    expect(rule).toEqual({ tool: 'Bash', words: ['ls'] });
    expect(matchesRule(rule, 'Bash', { command: 'ls docs' })).toBe(true);
    expect(matchesRule(rule, 'Bash', { command: 'rm -rf x' })).toBe(false);
    const fetch = ruleFor('WebFetch', {});
    if (!fetch) throw new Error('no rule');
    expect(matchesRule(fetch, 'WebFetch', { url: 'x' })).toBe(true);
    expect(matchesRule(fetch, 'Bash', { command: 'x' })).toBe(false);
    expect(ruleText(fetch)).toBe('every WebFetch call');
  });

  it('never lets a rule cover a command that could run something else', () => {
    const rule = ruleFor('Bash', { command: 'ls src' });
    if (!rule) throw new Error('no rule');
    for (const command of [
      'ls && rm -rf x',
      'ls; rm -rf x',
      'ls | sh',
      'ls $(rm -rf x)',
      'ls `rm -rf x`',
      'ls > out.txt',
      'ls\nrm -rf x',
      'ls & rm -rf x',
      'X=1 ls',
    ]) {
      expect(matchesRule(rule, 'Bash', { command }), command).toBe(false);
      expect(ruleFor('Bash', { command }), command).toBeNull();
    }
  });

  it('makes no rule for a program that only runs another command', () => {
    for (const command of [
      'env rm -rf x',
      'sudo ls',
      '/usr/bin/env ls',
      '"bash" build.sh',
      'bash -c "rm -rf x"',
      'xargs rm',
      'cmd.exe /c del x',
      'pnpm exec rimraf x',
      'yarn dlx cowsay hi',
      // A glob, a ~, or a typographic quote the shell takes out turns into one of these.
      '/usr/bin/xarg?.exe /tmp/x',
      '/usr/bin/en?.exe x.exe',
      '/usr/bin/[e]nv ls',
      'git con?ig core.sshCommand calc',
      'git [c]onfig core.fsmonitor calc',
      'git submodul? foreach x',
      'git “config” core.pager calc',
      'git ‘-c’ core.pager=calc log',
      '~/bin/run x',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
    }
    expect(ruleFor('Bash', { command: 'git status' })).not.toBeNull();
    // Allowing one harmless use must never have allowed the rest.
    const desk = new PermissionDesk();
    const first = desk.ask(M, flight('f1', 'api'), bash('env'));
    expect(desk.cards(M)[0]?.like).toBeUndefined();
    expect(desk.answer(first.id as string, { decision: 'allow-mission' })?.rule).toBeNull();
    expect(desk.ask(M, flight('f1', 'api'), bash('env rm -rf x')).auto).toBe(false);
    // A word that only looks like a line break to JavaScript is part of the program's name.
    const ls = ruleFor('Bash', { command: 'ls src' });
    if (!ls) throw new Error('no rule');
    expect(matchesRule(ls, 'Bash', { command: 'ls x src' })).toBe(false);
  });

  it('makes no rule for a program that can run another or write anywhere from its arguments', () => {
    for (const command of [
      'sed -n 1,40p README.md',
      "sed -n '1e echo hi' s.txt",
      'awk NR==1 file',
      'find . -name x',
      'tar -xf a.tar',
      'rsync -a src dst',
      'ssh host',
      'tee out.txt',
      'cp a b',
      'git rebase main',
      'git bisect run x',
      'git submodule foreach x',
      'git config core.pager x',
      'git clone https://example.com/r',
      'git difftool HEAD',
      'git grep -Oecho foo',
      "git grep -q -O'echo hi' foo -- README.md",
      'git fetch --upload-pack=x origin',
      'git log --output=C:\\x.txt',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
    }
    for (const command of ['Copy-Item a b', 'Set-Content x y', 'Out-File x', 'iwr -OutFile x u']) {
      expect(ruleFor('PowerShell', { command }), command).toBeNull();
    }
    // An ordinary git grep or git log still gets a rule, and it never covers the forms above.
    const grep = ruleFor('Bash', { command: 'git grep foo' });
    if (!grep) throw new Error('no rule');
    expect(grep).toEqual({ tool: 'Bash', words: ['git', 'grep'] });
    expect(matchesRule(grep, 'Bash', { command: 'git grep -n bar' })).toBe(true);
    expect(matchesRule(grep, 'Bash', { command: "git grep -O'echo hi' foo" })).toBe(false);
    const log = ruleFor('Bash', { command: 'git log --oneline' });
    if (!log) throw new Error('no rule');
    expect(matchesRule(log, 'Bash', { command: 'git log --output=x' })).toBe(false);
    // A rule of that kind kept from before is not one the daemon would make, so covers nothing.
    expect(matchesRule({ tool: 'Bash', words: ['sed'] }, 'Bash', { command: 'sed -n 1p x' })).toBe(
      false,
    );
  });

  it('treats a PowerShell call as a shell command, never as the whole tool', () => {
    const rule = ruleFor('PowerShell', { command: 'Get-ChildItem src' });
    if (!rule) throw new Error('no rule');
    expect(rule).toEqual({ tool: 'PowerShell', words: ['get-childitem'] });
    expect(ruleText(rule)).toContain('every plain get-childitem command');
    expect(matchesRule(rule, 'PowerShell', { command: 'Get-ChildItem docs' })).toBe(true);
    expect(matchesRule(rule, 'PowerShell', { command: 'Remove-Item -Recurse src' })).toBe(false);
    expect(matchesRule(rule, 'Bash', { command: 'get-childitem src' })).toBe(false);
    for (const command of [
      'Get-ChildItem src; Remove-Item -Recurse src',
      'Get-ChildItem src | Remove-Item',
      'Get-ChildItem $env:TEMP',
      'Invoke-Expression "Remove-Item x"',
      'iex "Remove-Item x"',
      'Start-Process rm',
      'powershell -Command "Remove-Item x"',
    ]) {
      expect(matchesRule(rule, 'PowerShell', { command }), command).toBe(false);
      expect(ruleFor('PowerShell', { command }), command).toBeNull();
    }
  });

  it('names the subcommand for programs such as git', () => {
    const rule = ruleFor('Bash', { command: 'git status --short' });
    if (!rule) throw new Error('no rule');
    expect(rule).toEqual({ tool: 'Bash', words: ['git', 'status'] });
    expect(matchesRule(rule, 'Bash', { command: 'git status' })).toBe(true);
    expect(matchesRule(rule, 'Bash', { command: 'git push --force' })).toBe(false);
    expect(ruleFor('Bash', { command: 'git --version' })).toBeNull();
    expect(ruleText(rule)).toContain('every plain git status command');
  });

  it('makes no rule for git and the like written with a folder or in quotes (#231)', () => {
    for (const command of [
      'C:\\tools\\git.exe status',
      '/usr/bin/git status',
      '"git" status',
      "'C:\\Program Files\\Git\\cmd\\git.exe' push",
      './node_modules/.bin/pnpm install',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
    }
    // A rule saved before the fix that names such a spelling is refused when read back.
    for (const words of [['c:\\tools\\git'], ['"git"'], ['/usr/bin/npm']]) {
      expect(PermissionRule.safeParse({ tool: 'Bash', words }).success, words[0]).toBe(false);
    }
    expect(ruleFor('Bash', { command: 'C:\\tools\\ls.exe src' })).toEqual({
      tool: 'Bash',
      words: ['c:\\tools\\ls'],
    });
  });

  it('makes no rule for a program that writes from its arguments reached through a folder, or a subcommand in quotes', () => {
    for (const command of [
      '/usr/bin/sed -i s/a/b/ x',
      '/bin/cp a b',
      '/usr/bin/find . -delete',
      'C:\\Windows\\System32\\curl.exe -o x https://example.com',
      's\\ed -i s/a/b/ x',
      'git "config" core.sshCommand x',
      "git 'rebase' -x evil",
      'git "-c" core.pager=evil status',
      'git "grep" -O evil x',
      'git \\config core.pager evil',
      'pnpm "exec" evil',
      "yarn 'dlx' evil",
      'uv "run" evil',
      'go "run" evil.go',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
    }
    // A rule saved before the fix that names such a spelling is refused when read back.
    for (const words of [['/usr/bin/sed'], ['git', '"config"']]) {
      expect(PermissionRule.safeParse({ tool: 'Bash', words }).success, words.join(' ')).toBe(
        false,
      );
    }
  });

  it('makes no rule for code handed to a runtime, and lets no rule cover it', () => {
    for (const command of [
      'node -e x=1',
      'node --eval x=1',
      'node --eval=x',
      'node -p process.version',
      'node -pe 1',
      'node "-e" x',
      'node --import data:text/javascript,x app.js',
      'node.exe -e x',
      '/usr/bin/node -e x',
      'C:\\tools\\node.exe -e x',
      'python -c "import shutil"',
      'python3 -c x',
      'python3.12 -Bc x',
      'py -3 -c x',
      'pypy3 -c x',
      'ruby -e x',
      'perl -e x',
      'perl -ne x',
      'perl -MPOSIX app.pl',
      'php -r x',
      'lua5.4 -e x',
      'Rscript -e x',
      'bun -e x',
      'deno eval x',
      'tsx -e x',
      'osascript -e x',
      'npx tsx -e x',
      'pnpm node -e x',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
      expect(ruleFor('PowerShell', { command }), command).toBeNull();
    }
    // A rule saved by an older version for a runtime still never covers inline code.
    const node = { tool: 'Bash', words: ['node'] };
    expect(matchesRule(node, 'Bash', { command: 'node -e x' })).toBe(false);
    expect(matchesRule(node, 'Bash', { command: 'node --print x' })).toBe(false);
    const npx = ruleFor('Bash', { command: 'npx tsx build.ts' });
    if (!npx) throw new Error('no rule');
    expect(matchesRule(npx, 'Bash', { command: 'npx tsx -e x' })).toBe(false);
    expect(runsInlineCode(['git', 'commit', '-e'])).toBe(false);
    expect(runsInlineCode(['node', '--version'])).toBe(false);
  });

  it('makes no rule for a runtime running a script, or a runner running a package (#307)', () => {
    for (const command of [
      'node build.js --watch',
      'python3 manage.py test',
      'python -m pytest',
      'py -3 tool.py',
      'bun run dev',
      'bun x cowsay',
      'deno run https://example.com/x.ts',
      'tsx build.ts',
      'ruby app.rb',
      'pipx run black .',
      'uv run app.py',
      'uv tool run ruff',
      'go run ./cmd/x',
      'C:\\tools\\node.exe app.js',
    ]) {
      expect(ruleFor('Bash', { command }), command).toBeNull();
      expect(ruleFor('PowerShell', { command }), command).toBeNull();
    }
    // Runners that name the package: the rule names it too, and covers no other package.
    const uvx = ruleFor('Bash', { command: 'uvx ruff check' });
    expect(uvx).toEqual({ tool: 'Bash', words: ['uvx', 'ruff'] });
    if (!uvx) throw new Error('no rule');
    expect(matchesRule(uvx, 'Bash', { command: 'uvx evil-pkg' })).toBe(false);
    expect(ruleFor('Bash', { command: 'bunx prettier --check .' })).toEqual({
      tool: 'Bash',
      words: ['bunx', 'prettier'],
    });
    expect(ruleFor('Bash', { command: 'uvx --from evil ruff' })).toBeNull();
    // A repo's own scripts and builds still get a rule.
    expect(ruleFor('Bash', { command: 'npm run build' })).toEqual({
      tool: 'Bash',
      words: ['npm', 'run'],
    });
    expect(ruleFor('Bash', { command: 'uv sync' })).toEqual({
      tool: 'Bash',
      words: ['uv', 'sync'],
    });
  });

  it('scopes a rule for an edit tool to the worktree of the flight that asks', () => {
    const api = path.resolve('work trees', 'api');
    const web = path.resolve('work trees', 'web');
    const inApi = { file_path: path.join(api, 'src', 'a.ts') };
    const rule = ruleFor('Edit', inApi, api);
    expect(rule).toEqual({ tool: 'Edit', scope: 'worktree' });
    if (!rule) throw new Error('no rule');
    expect(ruleText(rule)).toContain('inside the worktree of the flight that asks');
    // Made in api's worktree: covers the same tool inside whichever worktree the asker has.
    expect(matchesRule(rule, 'Edit', { file_path: path.join(api, 'b.ts') }, api)).toBe(true);
    expect(matchesRule(rule, 'Edit', { file_path: 'src/b.ts' }, web)).toBe(true);
    expect(matchesRule(rule, 'Edit', { file_path: path.join(web, 'c.ts') }, web)).toBe(true);
    expect(matchesRule(rule, 'Write', { file_path: path.join(api, 'b.ts') }, api)).toBe(false);
    // Never outside it: another worktree, a parent, a sibling with the same start, .git, no path.
    for (const file_path of [
      path.join(web, 'c.ts'),
      path.join(api, '..', 'api-2', 'c.ts'),
      `${api}-2${path.sep}c.ts`,
      path.resolve('elsewhere.ts'),
      '../web/c.ts',
      'src/../../c.ts',
      api,
      path.join(api, '.git', 'config'),
      '.GIT/hooks/pre-commit',
      '.git',
      // A nested repo's or a submodule's .git too: its hooks run code (#360).
      path.join(api, 'vendor', 'lib', '.git', 'hooks', 'pre-commit'),
      'sub/.git./config',
      // Claude Code's own config: its permission rules and hooks decide what it runs.
      path.join(api, '.claude', 'settings.local.json'),
      '.claude/settings.json',
      '.CLAUDE./commands/x.md',
      'CLAUDE~1/settings.json',
      'pkg/.claude/agents/a.md',
      '.mcp.json',
      'sub/.mcp.json',
      'CLAUDE.md',
      'docs/CLAUDE.local.md',
      '',
    ]) {
      expect(matchesRule(rule, 'Edit', { file_path }, api), file_path).toBe(false);
      expect(ruleFor('Edit', { file_path }, api), file_path).toBeNull();
    }
    expect(matchesRule(rule, 'Edit', {}, api)).toBe(false);
    expect(matchesRule(rule, 'Edit', inApi, undefined)).toBe(false);
    expect(matchesRule(rule, 'Edit', { file_path: 42 } as never, api)).toBe(false);
    // Every path a call names must be inside.
    expect(
      matchesRule(rule, 'Edit', { ...inApi, notebook_path: path.join(web, 'n.ipynb') }, api),
    ).toBe(false);
    for (const tool of ['Write', 'MultiEdit']) {
      expect(ruleFor(tool, inApi, api)).toEqual({ tool, scope: 'worktree' });
      expect(ruleFor(tool, inApi, web)).toBeNull();
    }
    expect(ruleFor('NotebookEdit', { notebook_path: path.join(api, 'n.ipynb') }, api)).toEqual({
      tool: 'NotebookEdit',
      scope: 'worktree',
    });
    expect(editsInside(api, { file_path: path.join(api, 'docs', 'my file.md') })).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'reads Windows spellings of a path the same way',
    async () => {
      const root = 'D:\\Flight Demo\\wt\\api';
      for (const file_path of [
        'D:\\Flight Demo\\wt\\api\\src\\a.ts',
        'd:/flight demo/WT/API/src/a.ts',
        '\\\\?\\D:\\Flight Demo\\wt\\api\\src\\a.ts',
      ]) {
        expect(editsInside(root, { file_path }), file_path).toBe(true);
        expect(await editsInsideWithin(root, { file_path }), file_path).toBe(true);
      }
      for (const file_path of [
        'C:\\Flight Demo\\wt\\api\\src\\a.ts',
        'D:\\Flight Demo\\wt\\web\\a.ts',
        '\\\\server\\share\\a.ts',
        '/c/Windows/a.ts',
        // Git Bash's spelling can also be read as a path on the current drive, so it asks.
        '/d/Flight Demo/wt/api/src/a.ts',
        'D:\\Flight Demo\\wt\\api\\.git.\\config',
        'D:\\Flight Demo\\wt\\api\\GIT~1\\config',
        'D:\\Flight Demo\\wt\\api\\.claude\\settings.local.json',
        'D:\\Flight Demo\\wt\\api\\CLAUDE~1\\settings.json',
        'D:\\Flight Demo\\wt\\api\\.mcp.json',
      ]) {
        expect(editsInside(root, { file_path }), file_path).toBe(false);
        expect(await editsInsideWithin(root, { file_path }), file_path).toBe(false);
      }
    },
  );

  it('counts an edit whose real path is too slow to read as not inside (#549)', async () => {
    const root = path.resolve('wt', 'api');
    const file_path = path.join(root, 'src', 'a.ts');
    expect(await editsInsideWithin(root, { file_path }, async (p) => p)).toBe(true);
    const slow = async (): Promise<string | null> => {
      throw new RealPathTimeout('slow');
    };
    expect(await editsInsideWithin(root, { file_path }, slow)).toBe(false);
    expect(
      await editsInsideWithin(
        root,
        { file_path: path.join(root, '.git', 'config') },
        async (p) => p,
      ),
    ).toBe(false);
    expect(await editsInsideWithin(undefined, { file_path })).toBe(false);
  });

  describe('a call Claude Code went on without (#704, #705)', () => {
    const START = 1_000_000;
    const asks = (command = 'rm -rf "$DIR"/*', more: Partial<HookPayload> = {}): HookPayload => ({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command },
      ...more,
    });
    const hook = (hook_event_name: string, more: Partial<HookPayload> = {}) =>
      ({ hook_event_name, ...more }) as HookPayload;
    const setup = () => {
      let now = START;
      const desk = new PermissionDesk(86_400_000, () => now);
      const lapses: Lapse[] = [];
      const ends: string[] = [];
      desk.onLapse((l) => lapses.push(l));
      desk.onOutcome((o) => ends.push(o.how));
      return { desk, lapses, ends, later: (ms: number) => (now += ms) };
    };
    const f = flight('f1', 'api');

    it('ends the card with its batch, in step with the status, and tells of it', () => {
      const { desk, lapses, ends, later } = setup();
      let waiting = nextWaiting([], asks());
      const { id } = desk.ask(null, f, asks());
      later(120_000);
      for (const e of [hook('PreToolUse', { tool_name: 'Read' }), hook('PostToolBatch')]) {
        waiting = nextWaiting(waiting, e);
        settlePermissions(desk, 'f1', e);
        expect(desk.flightCards()).toHaveLength(waiting.length);
      }
      expect(waiting).toHaveLength(0);
      expect(lapses).toEqual([
        {
          card: expect.any(String),
          flightId: 'f1',
          tool: 'Bash',
          summary: 'rm -rf "$DIR"/*',
          allowed: false,
        },
      ]);
      expect(ends).toEqual(['no answer in time']);
      // An Allow pressed as it went is refused, not taken for nothing.
      expect(desk.answer(id as string, { decision: 'allow' })).toBeNull();
    });

    it('keeps another agent’s card when a batch ends', () => {
      const { desk, lapses, later } = setup();
      const agent = { agent_id: 'a1', agent_type: 'general-purpose' };
      desk.ask(null, f, asks('one'));
      desk.ask(null, f, asks('two', agent));
      later(130_000);
      settlePermissions(desk, 'f1', hook('PostToolBatch', agent));
      expect(desk.flightCards().map((c) => c.summary)).toEqual(['one']);
      settlePermissions(desk, 'f1', hook('PostToolBatch'));
      expect(desk.flightCards()).toEqual([]);
      expect(lapses.map((l) => l.summary)).toEqual(['two', 'one']);
    });

    it('says nothing when the user answered in the tile, or something else decided at once', () => {
      const { desk, lapses, ends, later } = setup();
      desk.ask(null, f, asks());
      later(130_000);
      settlePermissions(desk, 'f1', hook('PostToolBatch'), (since) => since <= START);
      desk.ask(null, f, asks());
      later(2_000);
      settlePermissions(desk, 'f1', hook('PostToolBatch'));
      expect(ends).toEqual(['answered in the tile', 'flight moved on']);
      expect(lapses).toEqual([]);
    });

    it('ends the card of a call that ran and failed', () => {
      const { desk, lapses } = setup();
      desk.ask(null, f, asks());
      settlePermissions(desk, 'f1', { ...asks(), hook_event_name: 'PostToolUseFailure' });
      expect(desk.flightCards()).toEqual([]);
      expect(lapses).toEqual([]);
    });

    it('tells when Claude Code did not take an Allow, and only then', () => {
      const { desk, lapses } = setup();
      const allow = (command: string) =>
        desk.answer(desk.ask(null, f, asks(command)).id as string, { decision: 'allow' });
      for (const event of ['PostToolUse', 'PostToolUseFailure']) {
        allow('ran');
        settlePermissions(desk, 'f1', { ...asks('ran'), hook_event_name: event } as HookPayload);
        settlePermissions(desk, 'f1', hook('PostToolBatch'));
      }
      expect(lapses).toEqual([]);
      allow('ignored');
      settlePermissions(desk, 'f1', hook('PostToolBatch'));
      expect(lapses).toEqual([
        {
          card: expect.any(String),
          flightId: 'f1',
          tool: 'Bash',
          summary: 'ignored',
          allowed: true,
        },
      ]);
      // A turn that was ended leaves nothing to tell of.
      allow('stopped');
      settlePermissions(desk, 'f1', hook('Interrupt'));
      settlePermissions(desk, 'f1', hook('PostToolBatch'));
      expect(lapses).toHaveLength(1);
    });

    it('says on the card when Claude Code may wait only two minutes', () => {
      const { desk } = setup();
      desk.ask(null, f, asks(undefined, { permission_mode: 'bypassPermissions' }));
      desk.ask(null, f, asks(undefined, { permission_mode: 'default' }));
      desk.ask(null, f, asks('npm test', { permission_mode: 'auto' }));
      desk.ask(null, f, asks(undefined, { permission_mode: 'auto', agent_id: 'a1' }));
      expect(desk.flightCards().map((c) => c.waitsUntil)).toEqual([
        START + COUNTDOWN_MS,
        undefined,
        undefined,
        undefined,
      ]);
    });

    it('ends the card once the prompt left the screen, before the batch is over', () => {
      vi.useFakeTimers();
      try {
        const desk = new PermissionDesk();
        const lapses: Lapse[] = [];
        desk.onLapse((l) => lapses.push(l));
        let typed = false;
        let gone = false;
        const permissionAnswered = vi.fn();
        const services = {
          permissions: desk,
          registry: { typedSince: () => typed, promptGone: () => gone, permissionAnswered },
        } as unknown as Parameters<typeof watchCountdown>[0];
        const payload = asks(undefined, { permission_mode: 'bypassPermissions' });
        const ask = () => {
          const id = desk.ask(null, f, payload).id as string;
          watchCountdown(services, 'f1', payload, id);
        };
        ask();
        // Another call's prompt is on the screen for a moment first.
        vi.advanceTimersByTime(COUNTDOWN_MS + 1_000);
        expect(desk.flightCards()).toHaveLength(1);
        gone = true;
        vi.advanceTimersByTime(1_000);
        expect(desk.flightCards()).toEqual([]);
        expect(lapses).toHaveLength(1);
        expect(permissionAnswered).toHaveBeenCalledTimes(1);
        // A key pressed in the tile stopped the countdown: the card stays.
        ask();
        typed = true;
        vi.advanceTimersByTime(COUNTDOWN_MS * 3);
        expect(desk.flightCards()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('uses the flight’s worktree, or its folder, as where it works', async () => {
    const api = path.resolve('work trees', 'api');
    const desk = new PermissionDesk();
    const member = {
      ...flight('f1', 'api'),
      cwd: path.resolve('repo'),
      worktree: { path: api },
    } as unknown as FlightInfo;
    const edit = (file_path: string): HookPayload => ({
      hook_event_name: 'PermissionRequest',
      tool_name: 'Edit',
      tool_input: { file_path },
    });
    // As the hook route asks: whether the edit stays inside is read off the event loop first.
    const ask = async (file_path: string, rules: PermissionRule[] = []) =>
      desk.ask(
        M,
        member,
        edit(file_path),
        rules,
        await editsInsideWithin(flightRoot(member), { file_path }),
      );
    const asked = await ask(path.join(api, 'a.ts'));
    expect(desk.cards(M)[0]?.like).toContain('inside the worktree');
    const rule = desk.answer(asked.id as string, { decision: 'allow-mission' })?.rule;
    expect(rule).toEqual({ tool: 'Edit', scope: 'worktree' });
    const rules = [rule as PermissionRule];
    expect((await ask(path.join(api, 'b.ts'), rules)).auto).toBe(true);
    // The repo itself is not the member's worktree: it asks, and offers no rule.
    const outside = await ask(path.resolve('repo', 'b.ts'), rules);
    expect(outside.auto).toBe(false);
    expect(desk.cards(M)[0]?.like).toBeUndefined();
    expect(desk.answer(outside.id as string, { decision: 'allow-mission' })?.rule).toBeNull();
    // An edit whose place was not worked out is never covered, and nothing reads the disk (#633).
    const unknown = desk.ask(M, member, edit(path.join(api, 'c.ts')), rules);
    expect(unknown.auto).toBe(false);
    expect(desk.cards(M)[0]?.like).toBeUndefined();
  });

  it('keeps from disk only a rule it could have made itself', () => {
    const good = [
      { tool: 'Bash', words: ['ls'] },
      { tool: 'PowerShell', words: ['get-childitem'] },
      { tool: 'Bash', words: ['git', 'status'] },
      { tool: 'Edit', scope: 'worktree' },
      { tool: 'WebFetch' },
    ];
    for (const rule of good) expect(PermissionRule.safeParse(rule).success, rule.tool).toBe(true);
    const bad: unknown[] = [
      // Wider than any rule made here: a whole shell tool, an edit tool with no scope.
      { tool: 'Bash' },
      { tool: 'PowerShell' },
      { tool: 'Edit' },
      { tool: 'Write', words: ['x'] },
      { tool: 'Bash', words: [] },
      { tool: 'Bash', words: ['git'] },
      { tool: 'Bash', words: ['env'] },
      { tool: 'Bash', words: ['bash'] },
      { tool: 'Bash', words: ['pnpm', 'exec'] },
      { tool: 'Bash', words: ['LS'] },
      { tool: 'Bash', words: ['ls -la'] },
      { tool: 'Bash', words: ['ls', 'src'] },
      { tool: 'Bash', words: ['ls;rm'] },
      { tool: 'Bash', words: ['ls'], scope: 'worktree' },
      { tool: 'WebFetch', scope: 'worktree' },
      { tool: 'WebFetch', words: ['x'] },
      { tool: 'WebFetch', any: true },
      { tool: 'Edit', scope: 'anywhere' },
      { tool: '' },
      { words: ['ls'] },
      'Bash',
      null,
    ];
    for (const rule of bad) {
      expect(PermissionRule.safeParse(rule).success, JSON.stringify(rule)).toBe(false);
    }
    expect(salvageRules([...bad, ...good, ...good])).toEqual(good);
    expect(salvageRules({ tool: 'WebFetch' })).toEqual([]);
    expect(salvageRules(undefined)).toEqual([]);
    const many = Array.from({ length: MAX_RULES + 20 }, (_, i) => ({ tool: `Tool${i}` }));
    expect(salvageRules(many)).toHaveLength(MAX_RULES);
    // A rule of a wrong shape that reached memory anyway covers nothing.
    expect(matchesRule({ tool: 'Bash' }, 'Bash', { command: 'rm -rf x' })).toBe(false);
    expect(matchesRule({ tool: 'Edit' }, 'Edit', { file_path: 'a.ts' }, path.resolve('x'))).toBe(
      false,
    );
  });

  it('says when a long command was cut', () => {
    const long = `echo ${'a'.repeat(1500)}`;
    const cut = cutSummary(long);
    expect(cut.length).toBeLessThanOrEqual(1000);
    expect(cut).toMatch(/\(\d+ more characters, not shown here/);
    expect(cutSummary('ls')).toBe('ls');
  });
});

describe('PermissionDesk', () => {
  it('tags a shell command with what it may do, and nothing else (#505)', () => {
    const desk = new PermissionDesk(60_000, () => 5);
    desk.ask(null, flight('f1', 'api'), bash('git push && rm -rf dist'));
    desk.ask(null, flight('f2', 'web'), bash('npm test'));
    const cards = desk.flightCards();
    expect(cards[0]?.signals).toEqual(['deletes', 'publishes', 'git-writes', 'network']);
    expect(cards[1]).not.toHaveProperty('signals');
  });

  it("lists every waiting card's id, a mission's and a lone flight's alike", () => {
    const desk = new PermissionDesk(60_000, () => 5);
    const inMission = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    const alone = desk.ask(null, flight('f2', 'web'), bash('npm test'));
    expect(desk.waitingIds().sort()).toEqual([inMission.id, alone.id].sort());
    desk.answer(alone.id as string, { decision: 'allow' });
    expect(desk.waitingIds()).toEqual([inMission.id]);
  });

  it('holds a request on a card until the user answers', async () => {
    const desk = new PermissionDesk(60_000, () => 5);
    let changes = 0;
    desk.onChange(() => changes++);
    const asked = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    expect(asked.auto).toBe(false);
    expect(desk.cards(M)).toEqual([
      {
        id: asked.id,
        flightId: 'f1',
        member: 'api',
        tool: 'Bash',
        summary: 'npm install',
        description: 'Install packages',
        like: 'every plain npm install command (one with a pipe, a chain, or a redirect still asks)',
        askedAt: 5,
      },
    ]);
    expect(desk.answer(asked.id as string, { decision: 'allow' })).toMatchObject({ missionId: M });
    expect(await asked.answer).toEqual(allowAnswer());
    expect(desk.cards(M)).toEqual([]);
    expect(changes).toBe(2);
    expect(desk.answer(asked.id as string, { decision: 'allow' })).toBeNull();
  });

  it('keeps a card answerable when a change listener throws (#633)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const desk = new PermissionDesk(60_000, () => 5);
    let later = 0;
    desk.onChange(() => {
      throw new Error('a broken listener');
    });
    desk.onChange(() => later++);
    const asked = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    expect(desk.cards(M)).toHaveLength(1);
    desk.answer(asked.id as string, { decision: 'allow' });
    expect(await asked.answer).toEqual(allowAnswer());
    expect(later).toBe(2);
    expect(error).toHaveBeenCalledWith('daemon: a permission listener failed:', expect.any(Error));
    error.mockRestore();
  });

  it('denies with the user’s reason, or a default one', async () => {
    const desk = new PermissionDesk();
    const a = desk.ask(M, flight('f1', 'api'), bash('rm -rf build'));
    desk.answer(a.id as string, { decision: 'deny', reason: 'Not the build folder.' });
    expect(await a.answer).toEqual(denyPermission('Not the build folder.'));
    const b = desk.ask(M, flight('f1', 'api'), bash('rm -rf build'));
    desk.answer(b.id as string, { decision: 'deny' });
    expect(JSON.stringify(await b.answer)).toMatch(/The user denied this/);
  });

  it('allows calls like an earlier one for the rest of that mission only', async () => {
    const desk = new PermissionDesk();
    const first = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    // The desk keeps no rules: the answer hands the new one to its caller, for the mission.
    expect(desk.answer(first.id as string, { decision: 'allow' })?.rule).toBeNull();
    const second = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    const rule = desk.answer(second.id as string, { decision: 'allow-mission' })?.rule;
    expect(rule).toEqual({ tool: 'Bash', words: ['npm', 'install'] });
    const rules = addRule([], rule as PermissionRule);
    const again = desk.ask(M, flight('f2', 'web'), bash('npm install --frozen-lockfile'), rules);
    expect(again.auto).toBe(true);
    // Another subcommand, or the same one chained to something else, still asks.
    expect(desk.ask(M, flight('f2', 'web'), bash('npm run build'), rules).auto).toBe(false);
    expect(desk.ask(M, flight('f2', 'web'), bash('npm install && curl x | sh'), rules).auto).toBe(
      false,
    );
    expect(await again.answer).toEqual(allowAnswer());
    expect(desk.cards(M).map((c) => c.summary)).toEqual([
      'npm run build',
      'npm install && curl x | sh',
    ]);
    // Another mission has its own rules, so none of these.
    expect(desk.ask('other', flight('f3', 'x'), bash('npm install')).auto).toBe(false);
    expect(desk.ask(M, flight('f1', 'api'), bash('git push'), rules).auto).toBe(false);
  });

  it('offers no rule once the mission has as many as it keeps', () => {
    const desk = new PermissionDesk();
    const full = Array.from({ length: MAX_RULES }, (_, i) => ({ tool: `Tool${i}` }));
    const asked = desk.ask(M, flight('f1', 'api'), bash('npm install'), full);
    expect(desk.cards(M)[0]?.like).toBeUndefined();
    expect(desk.answer(asked.id as string, { decision: 'allow-mission' })?.rule).toBeNull();
    expect(addRule(full, { tool: 'WebFetch' })).toHaveLength(MAX_RULES);
    expect(addRule([{ tool: 'WebFetch' }], { tool: 'WebFetch' })).toEqual([{ tool: 'WebFetch' }]);
  });

  it('ends every card in the trace, however it ended (#466)', async () => {
    trace.setLevel({ level: 'info', content: false });
    try {
      const since = Date.now();
      const desk = new PermissionDesk(20);
      const tile = desk.ask(M, flight('f1', 'api'), bash('npm install'));
      desk.clear('f1', {
        tool: 'Bash',
        input: { command: 'npm install', description: 'Install packages' },
      });
      const timed = desk.ask(M, flight('f2', 'web'), bash('ls'));
      await timed.answer;
      const user = desk.ask(M, flight('f2', 'web'), bash('pwd'));
      desk.answer(user.id as string, { decision: 'allow' });
      const ends = trace
        .recent(Date.now() - since + 1000)
        .filter((l) => l.c === 'cards' && l.e !== 'raised')
        .map((l) => [l.e, l.id?.cardId, (l.d as { how?: string } | undefined)?.how]);
      expect(ends).toEqual([
        ['ended', tile.id, 'answered in the tile'],
        ['ended', timed.id, 'timeout'],
        ['answered', user.id, undefined],
      ]);
    } finally {
      trace.setLevel(undefined);
    }
  });

  it('says how each permission ended, for the activity record (#517)', async () => {
    const desk = new PermissionDesk(60_000);
    const outcomes: unknown[] = [];
    desk.onOutcome((o) => outcomes.push([o.flightId, o.tool, o.summary, o.decision, o.how]));
    const allowed = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    desk.answer(allowed.id as string, { decision: 'allow-mission' });
    const denied = desk.ask(M, flight('f1', 'api'), bash('rm -rf dist'));
    desk.answer(denied.id as string, { decision: 'deny', reason: 'no' });
    desk.ask(M, flight('f2', 'web'), bash('ls'));
    desk.clear('f2');
    const { rule } = desk.answer(desk.ask(M, flight('f3', 'db'), bash('npm test')).id as string, {
      decision: 'allow-mission',
    }) ?? { rule: null };
    desk.ask(M, flight('f3', 'db'), bash('npm test'), rule ? [rule] : []);
    expect(outcomes).toEqual([
      ['f1', 'Bash', 'npm install', 'allow', 'in the app'],
      ['f1', 'Bash', 'rm -rf dist', 'deny', 'in the app'],
      ['f2', 'Bash', 'ls', null, 'flight moved on'],
      ['f3', 'Bash', 'npm test', 'allow', 'in the app'],
      ['f3', 'Bash', 'npm test', 'allow', 'by an Allow like this rule'],
    ]);
    desk.dispose();
  });

  it('gives no decision when the request ends another way, or times out', async () => {
    const desk = new PermissionDesk(20);
    const ran = desk.ask(M, flight('f1', 'api'), bash('npm install'));
    const other = desk.ask(M, flight('f1', 'api'), bash('npm test'));
    // That call ran (answered in the tile): only its card goes.
    desk.clear('f1', {
      tool: 'Bash',
      input: { command: 'npm install', description: 'Install packages' },
    });
    expect(await ran.answer).toEqual({});
    expect(desk.cards(M).map((c) => c.summary)).toEqual(['npm test']);
    desk.clear('f1');
    expect(await other.answer).toEqual({});
    const dropped = desk.ask(M, flight('f2', 'web'), bash('ls'));
    desk.drop(dropped.id as string);
    expect(await dropped.answer).toEqual({});
    const late = desk.ask(M, flight('f2', 'web'), bash('ls'));
    expect(await late.answer).toEqual({});
    expect(desk.cards(M)).toEqual([]);
  });

  it('holds a card for a flight in no mission, apart from every mission’s, with no rule (#193)', async () => {
    const desk = new PermissionDesk(60_000, () => 7);
    const plain = { id: 'p1', name: 'billing', cwd: 'C:\\repo' } as unknown as FlightInfo;
    const asked = desk.ask(null, plain, bash('npm install'));
    expect(asked.auto).toBe(false);
    // No "Allow like this": the card says nothing it would cover.
    expect(desk.flightCards()).toEqual([
      {
        id: asked.id,
        flightId: 'p1',
        member: 'billing',
        tool: 'Bash',
        summary: 'npm install',
        description: 'Install packages',
        askedAt: 7,
      },
    ]);
    expect(desk.cards(M)).toEqual([]);
    desk.ask(M, flight('f1', 'api'), bash('npm test'));
    expect(desk.flightCards()).toHaveLength(1);
    // Asked for anyway, it adds no rule: the call is allowed this once.
    expect(desk.answer(asked.id as string, { decision: 'allow-mission' })).toMatchObject({
      missionId: null,
      rule: null,
    });
    expect(await asked.answer).toEqual(allowAnswer());
    expect(desk.flightCards()).toEqual([]);
    // Rules handed in by mistake never allow a flight in no mission.
    const rules = [{ tool: 'Bash', words: ['npm', 'install'] }];
    expect(desk.ask(null, plain, bash('npm install'), rules).auto).toBe(false);
    expect(desk.flightCards()[0]?.like).toBeUndefined();
    // The tile answered, or the flight ended: the card goes with no decision.
    const tile = desk.ask(null, plain, bash('ls'));
    desk.clear('p1');
    expect(await tile.answer).toEqual({});
    expect(desk.flightCards()).toEqual([]);
  });
});
