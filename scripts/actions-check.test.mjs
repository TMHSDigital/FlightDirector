import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  coveringAdvisories,
  inRange,
  parseVersion,
  pinnedActions,
  unpinnedUses,
} from './actions-check.mjs';

const SHA = 'a'.repeat(40);

describe('pinned actions check (#647)', () => {
  it('reads each pinned action with its version comment and line', () => {
    const text = [
      'steps:',
      `  - uses: actions/checkout@${SHA} # v7.0.1`,
      '    with:',
      `      uses: not/this@${SHA}`,
      `  - uses: github/codeql-action/init@${SHA} # v3`,
    ].join('\r\n');
    expect(pinnedActions(text, 'ci.yml')).toEqual([
      { owner: 'actions', repo: 'checkout', sha: SHA, tag: 'v7.0.1', file: 'ci.yml', line: 2 },
      { owner: 'github', repo: 'codeql-action', sha: SHA, tag: 'v3', file: 'ci.yml', line: 5 },
    ]);
  });

  it('names a uses: pinned by tag, or by SHA with no version comment', () => {
    const text = [
      '  - uses: actions/checkout@v4',
      `  - uses: actions/setup-node@${SHA}`,
      `  - uses: actions/cache@${SHA} # v4.1.0`,
    ].join('\n');
    expect(unpinnedUses(text, 'ci.yml')).toEqual([
      'ci.yml:1: - uses: actions/checkout@v4',
      `ci.yml:2: - uses: actions/setup-node@${SHA}`,
    ]);
  });

  it('reads and compares versions', () => {
    expect(parseVersion('v4')).toEqual([4, 0, 0]);
    expect(parseVersion('4.2')).toEqual([4, 2, 0]);
    expect(parseVersion('v4.2.2')).toEqual([4, 2, 2]);
    expect(parseVersion('main')).toBeNull();
    expect(compareVersions([4, 10, 0], [4, 9, 9])).toBeGreaterThan(0);
  });

  it('reads the Advisory Database ranges, and counts one it cannot read as covering', () => {
    const v = parseVersion('v45.0.7');
    expect(inRange(v, '<= 45.0.7')).toBe(true);
    expect(inRange(v, '< 45.0.7')).toBe(false);
    expect(inRange(v, '>= 45.0.0, < 46.0.0')).toBe(true);
    expect(inRange(v, '>= 46.0.0, < 47')).toBe(false);
    expect(inRange(v, '= 45.0.7')).toBe(true);
    expect(inRange(v, '~> 45')).toBe(true);
  });

  it('finds the advisories that cover a pin, for that action only', () => {
    const advisory = (name, range) => ({
      ghsa_id: `GHSA-${range}`,
      vulnerabilities: [
        { package: { ecosystem: 'actions', name }, vulnerable_version_range: range },
      ],
    });
    const list = [
      advisory('tj-actions/changed-files', '<= 45.0.7'),
      advisory('tj-actions/changed-files', '< 41'),
      advisory('tj-actions/other', '<= 99'),
    ];
    const pin = (tag) => ({ owner: 'tj-actions', repo: 'changed-files', tag });
    expect(coveringAdvisories(pin('v41.0.0'), list).map((a) => a.ghsa_id)).toEqual([
      'GHSA-<= 45.0.7',
    ]);
    expect(coveringAdvisories(pin('v46.0.1'), list)).toEqual([]);
  });
});
