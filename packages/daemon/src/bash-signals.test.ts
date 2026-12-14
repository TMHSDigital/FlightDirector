import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bashSignals } from './bash-signals.js';

// A root with a drive and spaces, as on Windows (absolute on every platform).
const ROOT = path.resolve('/work/Jane Doe/shop');
const inside = path.join(ROOT, 'src', 'a.ts');
const outside = path.resolve('/work/Jane Doe/other/b.ts');

describe('bashSignals (#505)', () => {
  it('says nothing of a command that only reads in its folder', () => {
    for (const command of [
      'npm test',
      'git status --porcelain',
      'git log --oneline -5',
      `cat "${inside}"`,
      'ls src > /dev/null 2>&1',
      'pnpm build 2>&1 | tee -a build.log',
      'Get-ChildItem src > $null',
      'echo "a -> b; rm c"',
      'dir /s /b',
      'cat /c',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toEqual([command, []]);
    }
  });

  it('finds deletes: rm, Remove-Item, find -delete, and overwriting a file', () => {
    for (const command of [
      'rm -rf build',
      'sudo rm x',
      'Remove-Item -Recurse -Force dist',
      'C:\\tools\\rimraf.cmd node_modules',
      'find . -name "*.tmp" -delete',
      'echo hi > notes.md',
      'npm test 2> errors.log',
      'Get-Date | Out-File stamp.txt',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toEqual([command, ['deletes']]);
    }
    expect(bashSignals('echo hi >> notes.md', ROOT)).toEqual([]);
    expect(bashSignals('Get-Date | Out-File -Append stamp.txt', ROOT)).toEqual([]);
  });

  it('finds the network, and git writes, after any separator', () => {
    expect(bashSignals('npm ci && curl -fsSL https://example.com/x.sh', ROOT)).toEqual(['network']);
    expect(bashSignals('Invoke-WebRequest https://example.com', ROOT)).toEqual(['network']);
    expect(bashSignals('ssh host uptime; scp a host:b', ROOT)).toEqual(['network']);
    expect(bashSignals('git push origin main', ROOT)).toEqual(['git-writes', 'network']);
    expect(bashSignals('git fetch --all', ROOT)).toEqual(['network']);
    for (const command of [
      'git reset --hard HEAD~1',
      'git -C ../x checkout main',
      'git clean -fdx',
      'git rebase -i main',
      'git commit -m "wip"',
      'git branch -D old',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toContainEqual(
        expect.arrayContaining(['git-writes']),
      );
    }
    expect(bashSignals('git branch --list', ROOT)).toEqual([]);
  });

  it('finds a path outside the root, however it is written', () => {
    for (const command of [
      `cat "${outside}"`,
      `cp src/a.ts '${outside}'`,
      'cat ../other/b.ts',
      'type ..\\other\\b.ts',
      'cat ~/.ssh/id_ed25519',
      'Get-Content $env:USERPROFILE\\notes.txt',
      'cat /etc/hosts',
      'curl -o /tmp/x https://example.com',
      `node build.js --out=${outside}`,
    ]) {
      expect([command, bashSignals(command, ROOT)]).toContainEqual(
        expect.arrayContaining(['outside']),
      );
    }
    expect(bashSignals(`cat "${inside}"`, ROOT)).toEqual([]);
    expect(bashSignals('cat ./src/../src/a.ts', ROOT)).toEqual([]);
    // Without a root, outside is not said.
    expect(bashSignals(`cat "${outside}"`)).toEqual([]);
  });

  it('gives several in a fixed order', () => {
    expect(bashSignals(`rm -rf "${outside}" && git push && curl x`, ROOT)).toEqual([
      'deletes',
      'outside',
      'git-writes',
      'network',
    ]);
  });
});
