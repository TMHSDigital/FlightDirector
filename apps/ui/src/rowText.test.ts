import { describe, expect, it } from 'vitest';
import { rowDetail, rowName, rowStatus } from './rowText';

const MIN = 60_000;

describe('rowName', () => {
  const now = 100 * MIN;
  const base = {
    name: null,
    cwd: 'C:\\Users\\Jane Doe\\work\\billing',
    status: 'needs-you' as const,
    statusSince: now - 12 * MIN,
    exit: null,
    stopped: false,
    muted: false,
    notice: 'Claude needs your permission to use Bash',
    worktree: null,
  };

  it('names the flight, then its status and the time in it, what it asks, and where it is', () => {
    expect(rowName(base, { now, placement: 'tab' })).toBe(
      'billing, needs you for 12 min, Claude needs your permission to use Bash, in a tab',
    );
  });

  it('adds the Director, muted, the notes, and the branch', () => {
    expect(
      rowName(
        {
          ...base,
          name: 'Lead',
          role: 'director',
          status: 'working',
          muted: true,
          worktree: { path: 'C:\\wt\\lead', branch: 'flight/lead', repo: 'C:\\repo' },
        },
        { now, placement: 'shown', notes: ['Shares api.ts with web'] },
      ),
    ).toBe(
      'Lead, Director, working for 12 min, muted, Shares api.ts with web, branch flight/lead, shown',
    );
  });

  it('says how an ended flight ended', () => {
    expect(
      rowName(
        { ...base, status: 'exited', exit: { exitCode: 0 }, stopped: true, notice: null },
        { now, placement: 'hidden' },
      ),
    ).toBe('billing, stopped for 12 min, hidden');
    expect(
      rowName(
        { ...base, status: 'error', exit: { exitCode: 1 }, notice: null },
        { now, placement: 'hidden' },
      ),
    ).toBe('billing, error (code 1) for 12 min, hidden');
  });
});

describe('rowStatus', () => {
  const now = 100 * MIN;

  it('gives the status and the time in it', () => {
    expect(
      rowStatus({ status: 'working', statusSince: now - 4 * MIN, exit: null, stopped: false }, now),
    ).toBe('working 4m');
    expect(
      rowStatus(
        { status: 'needs-you', statusSince: now - 12 * MIN, exit: null, stopped: false },
        now,
      ),
    ).toBe('needs you 12m');
    expect(
      rowStatus({ status: 'starting', statusSince: now, exit: null, stopped: false }, now),
    ).toBe('starting <1m');
  });

  it('says a flight is asleep, and waking up (#641)', () => {
    const asleep = { status: 'asleep' as const, statusSince: now - 90 * MIN };
    expect(rowStatus({ ...asleep, exit: null, stopped: false }, now)).toBe('asleep 1h 30m');
    expect(rowStatus({ ...asleep, exit: null, stopped: false, waking: true }, now)).toBe(
      'waking up',
    );
    expect(rowDetail({ status: 'asleep', exit: null, notice: null, summary: 'All done.' })).toBe(
      'All done.',
    );
  });

  it('says how an ended flight ended, and how long ago', () => {
    expect(
      rowStatus(
        { status: 'exited', statusSince: now - 90 * MIN, exit: { exitCode: 0 }, stopped: true },
        now,
      ),
    ).toBe('stopped 1h 30m');
    expect(
      rowStatus(
        { status: 'error', statusSince: now - 5 * MIN, exit: { exitCode: 1 }, stopped: false },
        now,
      ),
    ).toBe('error 5m (code 1)');
  });
});

describe('rowDetail', () => {
  it('names what still runs for a background flight (#544)', () => {
    const base = { status: 'background' as const, exit: null, notice: null, summary: 'Started' };
    expect(
      rowDetail({
        ...base,
        background: [
          { type: 'subagent', description: 'Sleep 20 and reply' },
          { type: 'shell', description: 'sleep 30' },
        ],
      }),
    ).toBe('Sleep 20 and reply, 1 shell');
    expect(
      rowDetail({
        ...base,
        background: [
          { type: 'subagent', description: '' },
          { type: 'shell', description: 'a' },
          { type: 'shell', description: 'b' },
        ],
      }),
    ).toBe('1 subagent, 2 shells');
    expect(rowDetail({ ...base, background: [] })).toBeNull();
  });

  it('says a scheduled flight starts again by itself (#546)', () => {
    const base = { status: 'scheduled' as const, exit: null, notice: null };
    expect(rowDetail({ ...base, summary: 'Checked the build' })).toBe(
      'Starts again by itself: Checked the build',
    );
    expect(rowDetail(base)).toBe('Starts again by itself');
  });

  it('gives why a finished turn ended on an API error before its last message (#300)', () => {
    expect(
      rowDetail({
        status: 'done',
        exit: null,
        notice: null,
        summary: 'Half done',
        turnError: 'Usage limit reached',
      }),
    ).toBe('Usage limit reached');
  });

  it('gives what a flight that needs you is asking', () => {
    expect(
      rowDetail({ status: 'needs-you', exit: null, notice: 'Claude needs your permission' }),
    ).toBe('Claude needs your permission');
    expect(rowDetail({ status: 'needs-you', exit: null, notice: null })).toBeNull();
  });

  it('gives the start of the last message of a finished run, on one line', () => {
    expect(
      rowDetail({
        status: 'done',
        exit: null,
        notice: null,
        summary: 'Fixed the tests.\n\n  Two were flaky.',
      }),
    ).toBe('Fixed the tests. Two were flaky.');
    expect(
      rowDetail({ status: 'idle', exit: null, notice: null, summary: 'x'.repeat(500) }),
    ).toHaveLength(140);
  });

  it('says nothing while a flight works, or once it has ended', () => {
    expect(rowDetail({ status: 'working', exit: null, notice: 'old', summary: 'old' })).toBeNull();
    expect(
      rowDetail({ status: 'exited', exit: { exitCode: 0 }, notice: null, summary: 'Done.' }),
    ).toBeNull();
    expect(rowDetail({ status: 'done', exit: null, notice: null, summary: '  ' })).toBeNull();
  });
});
