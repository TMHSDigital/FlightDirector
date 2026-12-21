// Each gh the daemon runs, by its exact argument array (#425): fixed read-only queries, a label
// only as --label=<label>, through runGh.
import { MAX_ISSUES } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { readGitHubRepos } from './clone.js';
import type { GhResult, RunGh } from './gh.js';
import { IssuesUnreadable, readIssueDetail, readIssues } from './issues.js';
import { readPr } from './pr.js';

function fakeGh(stdout: string, err: GhResult['err'] = null) {
  const calls: { args: readonly string[]; cwd: string | undefined }[] = [];
  const run: RunGh = async (args, options) => {
    calls.push({ args, cwd: options.cwd });
    return { err, stdout, stderr: '' };
  };
  return { run, calls };
}

describe('the gh the daemon runs', () => {
  it('lists issues, with a label passed as one --label= word', async () => {
    const { run, calls } = fakeGh('[{"number":3,"title":"Refunds"}]');
    expect(await readIssues('C:\\repo', undefined, run)).toEqual([{ number: 3, title: 'Refunds' }]);
    await readIssues('C:\\repo', { label: '--web', limit: 5 }, run);
    expect(calls.map((c) => [c.cwd, c.args])).toEqual([
      [
        'C:\\repo',
        [
          'issue',
          'list',
          '--state',
          'open',
          '--json',
          'number,title',
          '--limit',
          String(MAX_ISSUES),
        ],
      ],
      [
        'C:\\repo',
        [
          'issue',
          'list',
          '--state',
          'open',
          '--json',
          'number,title,labels',
          '--limit',
          '5',
          '--label=--web',
        ],
      ],
    ]);
  });

  it('keeps a label with a space as one word, caps the limit, and says when gh could not be read', async () => {
    const { run, calls } = fakeGh('not json');
    // The Assistant's list is told gh failed, never "no open issues" (#590); the picker gets none.
    await expect(readIssues('C:\\repo', { label: 'bug fix', limit: 10_000 }, run)).rejects.toThrow(
      IssuesUnreadable,
    );
    expect(await readIssues('C:\\repo', undefined, run)).toEqual([]);
    const args = calls[0]?.args ?? [];
    expect(args).toContain('--label=bug fix');
    expect(Number(args[args.indexOf('--limit') + 1])).toBeLessThan(10_000);
    expect(await readIssueDetail('C:\\repo', 42, run)).toBeNull();
  });

  it('reads one issue, and the PR of the branch', async () => {
    const issue = fakeGh('{"number":3,"title":"Refunds","state":"OPEN"}');
    expect((await readIssueDetail('C:\\repo', 3, issue.run))?.number).toBe(3);
    expect(issue.calls[0]?.args).toEqual([
      'issue',
      'view',
      '3',
      '--json',
      'number,title,state,labels,assignees,body',
    ]);
    const pr = fakeGh('', Object.assign(new Error('no pr'), { code: 1 }));
    expect(await readPr('C:\\repo', pr.run)).toEqual({ failed: 'other' });
    expect(pr.calls[0]?.args.slice(0, 3)).toEqual(['pr', 'view', '--json']);
  });

  it('lists the GitHub repositories with one fixed api call, and says when gh is missing', async () => {
    const { run, calls } = fakeGh('[]');
    expect(await readGitHubRepos(run)).toEqual({ repos: [], error: null });
    expect(calls[0]?.args).toEqual([
      'api',
      expect.stringMatching(/^user\/repos\?per_page=\d+&sort=pushed&affiliation=/),
    ]);
    const missing = fakeGh('', Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    expect((await readGitHubRepos(missing.run)).error).toMatch(/was not found/);
  });
});
