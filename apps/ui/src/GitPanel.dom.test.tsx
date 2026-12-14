// @vitest-environment jsdom
import type { GitSummary, PrInfo } from '@fd/shared';
import { describe, expect, it, vi } from 'vitest';
import { type GitApi, GitPanel } from './GitPanel';
import { render } from './testDom';

const summary = (branch: string): GitSummary => ({
  root: `C:\\repos\\${branch}`,
  status: {
    branch,
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
  },
  base: null,
  commits: [],
  ahead: false,
  mergeBase: null,
  branchFiles: [],
  totals: { staged: 0, unstaged: 0, branchFiles: 0 },
});

const pr = (title: string): PrInfo =>
  ({
    number: 7,
    title,
    url: 'https://github.com/x/y/pull/7',
    state: 'OPEN',
    isDraft: false,
    checks: [],
  }) as unknown as PrInfo;

describe('GitPanel (#479)', () => {
  it("shows nothing of the last flight's repo while the next one's is read", async () => {
    const never = new Promise<never>(() => {});
    const git = {
      summary: vi.fn(async (id: string) => (id === 'a' ? summary('feature-a') : never)),
      pr: vi.fn(async (id: string) => (id === 'a' ? pr('PR of a') : never)),
    } as unknown as GitApi;
    const view = render(<GitPanel flightId="a" git={git} onOpenDiff={() => {}} />);
    await vi.waitFor(() => expect(view.host.textContent).toContain('PR of a'));
    expect(view.host.textContent).toContain('feature-a');
    view.rerender(<GitPanel flightId="b" git={git} onOpenDiff={() => {}} />);
    expect(view.host.textContent).toContain('Reading the repository...');
    expect(view.host.textContent).not.toContain('feature-a');
    expect(view.host.textContent).not.toContain('PR of a');
  });
});
