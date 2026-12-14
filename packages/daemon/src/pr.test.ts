import { describe, expect, it } from 'vitest';
import { checkState, PrCache, parsePr } from './pr.js';

const sample = {
  number: 42,
  title: 'feat: git panel',
  url: 'https://github.com/acme/app/pull/42',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: 'REVIEW_REQUIRED',
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
    { __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS', conclusion: '' },
    { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
    { __typename: 'StatusContext', context: 'ci/legacy', state: 'PENDING' },
  ],
};

describe('parsePr', () => {
  it('keeps what the panel shows and reduces checks to four states', () => {
    expect(parsePr(JSON.stringify(sample))).toEqual({
      number: 42,
      title: 'feat: git panel',
      url: 'https://github.com/acme/app/pull/42',
      state: 'OPEN',
      isDraft: false,
      reviewDecision: 'REVIEW_REQUIRED',
      checks: [
        { name: 'test', state: 'pass' },
        { name: 'lint', state: 'fail' },
        { name: 'build', state: 'pending' },
        { name: 'docs', state: 'skipped' },
        { name: 'ci/legacy', state: 'pending' },
      ],
    });
  });

  it('accepts a PR without checks or review decision', () => {
    const bare = { ...sample, reviewDecision: '', statusCheckRollup: [] };
    expect(parsePr(JSON.stringify(bare))).toMatchObject({ reviewDecision: null, checks: [] });
  });
});

describe('checkState', () => {
  it('maps check run conclusions and status contexts', () => {
    expect(checkState({ status: 'COMPLETED', conclusion: 'NEUTRAL' })).toBe('skipped');
    expect(checkState({ status: 'COMPLETED', conclusion: 'TIMED_OUT' })).toBe('fail');
    expect(checkState({ status: 'QUEUED', conclusion: '' })).toBe('pending');
    expect(checkState({ state: 'SUCCESS' })).toBe('pass');
    expect(checkState({ state: 'ERROR' })).toBe('fail');
  });
});

describe('PrCache', () => {
  it('reuses a result for 30 seconds per repo', async () => {
    let now = 0;
    let calls = 0;
    const cache = new PrCache(
      async () => {
        calls++;
        return null;
      },
      () => now,
    );
    await cache.get('C:\\repo');
    await cache.get('C:\\repo');
    expect(calls).toBe(1);
    now = 31_000;
    await cache.get('C:\\repo');
    expect(calls).toBe(2);
  });

  it('asks again for another branch, and forgets old answers (#490)', async () => {
    let now = 0;
    const asked: string[] = [];
    const cache = new PrCache(
      async (root) => {
        asked.push(root);
        return null;
      },
      () => now,
    );
    await cache.get('C:\\repo', 'feature-a');
    await cache.get('C:\\repo', 'feature-b');
    await cache.get('C:\\repo', 'feature-a');
    expect(asked).toHaveLength(2);
    now = 31_000;
    await cache.get('C:\\other', 'main');
    await cache.get('C:\\repo', 'feature-b');
    expect(asked).toHaveLength(4);
  });
});
