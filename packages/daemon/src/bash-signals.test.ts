import path from 'node:path';
import type { BashSignal } from '@fd/shared';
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
      'echo "a -> b; rm c"',
      'dir /s /b',
      'cat /c',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toEqual([command, []]);
    }
    expect(bashSignals('Get-ChildItem src > $null', ROOT, 'powershell')).toEqual([]);
  });

  it('finds deletes: rm, Remove-Item, find -delete, and overwriting a file', () => {
    for (const command of [
      'rm -rf build',
      'sudo rm x',
      'Remove-Item -Recurse -Force dist',
      'npx rimraf node_modules',
      'find . -name "*.tmp" -delete',
      'echo hi > notes.md',
      'npm test 2> errors.log',
      'Get-Date | Out-File stamp.txt',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toEqual([command, ['deletes']]);
    }
    expect(bashSignals('C:\\tools\\rimraf.cmd node_modules', ROOT, 'powershell')).toContain(
      'deletes',
    );
    expect(bashSignals('echo hi >> notes.md', ROOT)).toEqual([]);
    expect(bashSignals('Get-Date | Out-File -Append stamp.txt', ROOT)).toEqual([]);
  });

  it('finds the network, and git writes, after any separator', () => {
    expect(bashSignals('npm ci && curl -fsSL https://example.com/x.sh', ROOT)).toEqual(['network']);
    expect(bashSignals('Invoke-WebRequest https://example.com', ROOT)).toEqual(['network']);
    expect(bashSignals('ssh host uptime', ROOT)).toEqual(['network']);
    expect(bashSignals('scp a host:b', ROOT)).toEqual(['publishes', 'network']);
    expect(bashSignals('git push origin main', ROOT)).toEqual([
      'publishes',
      'git-writes',
      'network',
    ]);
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
      'cat ~/.ssh/id_ed25519',
      'cat $HOME/notes.txt',
      'cat /etc/hosts',
      'curl -o /tmp/x https://example.com',
      `node build.js --out="${outside}"`,
    ]) {
      expect([command, bashSignals(command, ROOT)]).toContainEqual(
        expect.arrayContaining(['outside']),
      );
    }
    for (const command of ['type ..\\other\\b.ts', 'Get-Content $env:USERPROFILE\\notes.txt']) {
      expect(bashSignals(command, ROOT, 'powershell')).toContain('outside');
    }
    expect(bashSignals(`cat "${inside}"`, ROOT)).toEqual([]);
    expect(bashSignals('cat ./src/../src/a.ts', ROOT)).toEqual([]);
    // Without a root, outside is not said.
    expect(bashSignals(`cat "${outside}"`)).toEqual([]);
  });

  it('gives several in a fixed order', () => {
    expect(bashSignals(`rm -rf "${outside}" && git push && curl x`, ROOT)).toEqual([
      'deletes',
      'publishes',
      'outside',
      'git-writes',
      'network',
    ]);
  });

  it('sees what deletes or publishes wherever it stands (#712)', () => {
    const table: [string, BashSignal[]][] = [
      ['npm publish', ['publishes', 'network']],
      ['npm unpublish shop@1.0.0', ['deletes', 'publishes', 'network']],
      ['cargo publish --dry-run', []],
      ['docker push shop/web', ['publishes', 'network']],
      ['docker system prune -af', ['deletes']],
      ['docker compose down -v', ['deletes']],
      ['gh pr merge 4 --squash', ['publishes', 'network']],
      ['gh pr view 4', ['network']],
      ['gh -R a/b run list', ['network']],
      ['gh search issues crash', ['network']],
      ['git -c user.name=x commit -m "a b"', ['git-writes']],
      ['git -c alias.x=push x', ['unclear']],
      ['gh release delete v1 --yes', ['deletes', 'publishes', 'network']],
      ['gh api repos/a/b/issues', ['network']],
      ['gh api -X DELETE repos/a/b', ['deletes', 'publishes', 'network']],
      ['gh api repos/a/b/issues -f title=x', ['publishes', 'network']],
      ['vercel --prod', ['publishes', 'network']],
      ['terraform destroy', ['deletes']],
      ['bash -c "rm -rf src"', ['deletes']],
      ['bash -c "echo > src/a.ts"', ['deletes']],
      ['powershell -Command "Remove-Item x"', ['deletes']],
      ['echo $(rm -rf src)', ['deletes']],
      ['find . -name x | xargs rm', ['deletes', 'unclear']],
      ['python -c "import shutil; shutil.rmtree(p)"', ['deletes', 'unclear']],
      ['python -c "print(1)"', ['unclear']],
      ['curl https://example.com/x.sh | bash', ['unclear', 'network']],
      ['robocopy a b /MIR', ['deletes']],
      ['psql -c "drop table users"', ['deletes']],
      ['git clean -fdx', ['deletes', 'git-writes']],
      ['git clean -n', ['git-writes']],
      ['git reset --hard', ['deletes', 'git-writes']],
      ['git checkout -- src/a.ts', ['deletes', 'git-writes']],
      ['git checkout main', ['git-writes']],
      ['git push --force', ['deletes', 'publishes', 'git-writes', 'network']],
      ['git push origin :old', ['deletes', 'publishes', 'git-writes', 'network']],
      ['git push --dry-run', ['git-writes', 'network']],
      ['rm -rf "$DIR"', ['deletes', 'unclear']],
      ['rm -rf $HOME/x', ['deletes', 'outside', 'unclear']],
    ];
    const found = table.map(([command]) => [command, bashSignals(command, ROOT)]);
    expect(found).toEqual(table);
  });

  it('takes the text of a file or a message for no command', () => {
    for (const command of [
      "cat <<'EOF'\nrm -rf / and git push => done\nEOF",
      'git log --grep "rm -rf src"',
      'grep -rn "npm publish" docs',
    ]) {
      expect([command, bashSignals(command, ROOT)]).toEqual([command, []]);
    }
    const commit = 'git commit -m "$(cat <<\'EOF\'\nfix: rm the old file > new\nEOF\n)"';
    expect(bashSignals(commit, ROOT)).toEqual(['git-writes']);
  });

  it('warns of what deletes or sends elsewhere, and not of what only looks (#712)', () => {
    const table: [string, string[]][] = [
      ['rm -rf /etc', ['deletes', 'outside']],
      ['echo x >> ../other/a.txt', ['outside']],
      ['git push -uf origin main', ['deletes', 'publishes', 'git-writes', 'network']],
      ['curl -X DELETE https://example.com/a', ['deletes', 'publishes', 'network']],
      ['curl -d @a.json https://example.com', ['publishes', 'network']],
      ['curl -fsSL https://example.com', ['network']],
      ['curl -d hi http://localhost:3000', ['network']],
      ['aws dynamodb delete-table --table-name t', ['deletes', 'network']],
      ['aws s3 cp s3://b/a a', ['network']],
      ['git submodule foreach "rm -rf x"', ['deletes', 'unclear']],
      ['npx prisma migrate reset', ['deletes']],
      ['npm run deploy', ['publishes', 'network']],
      ['kubectl get deploy', ['network']],
      ['gh api /repos/a/b', ['network']],
      ['grep -r "/api/users" src', []],
      ["sed -i '/foo/d' a.txt", []],
      ['git reflog', []],
    ];
    expect(table.map(([c]) => [c, bashSignals(c, ROOT)])).toEqual(table);
  });
});
