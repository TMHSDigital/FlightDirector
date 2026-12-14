// @vitest-environment jsdom
import type { DaemonErrors } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonErrorsList } from './DaemonErrorsList';
import { useBoard } from './store';
import { render } from './testDom';

const ERRORS: DaemonErrors = {
  unseen: 0,
  errors: [
    { at: 2, level: 'warn', text: 'daemon: slow' },
    { at: 1, level: 'error', text: 'daemon: could not save <path>' },
  ],
};

afterEach(() => useBoard.setState({ daemonErrors: 0 }));

describe('Settings, Logs: the daemon errors (#524)', () => {
  it('reads them only while the page shows, which clears the count in the foot', async () => {
    useBoard.setState({ daemonErrors: 3 });
    const read = vi.fn(async () => ERRORS);
    const { host, rerender } = render(<DaemonErrorsList shown={false} read={read} />);
    await act(async () => {});
    expect(read).not.toHaveBeenCalled();
    rerender(<DaemonErrorsList shown read={read} />);
    await act(async () => {});
    expect(read).toHaveBeenCalledOnce();
    expect(useBoard.getState().daemonErrors).toBe(0);
    const items = [...host.querySelectorAll('li')].map((li) => li.textContent);
    expect(items[0]).toMatch(/warning\s*daemon: slow/);
    expect(items[1]).toMatch(/error\s*daemon: could not save <path>/);
  });

  it('reads again when more arrive while it shows', async () => {
    const read = vi.fn(async () => ERRORS);
    render(<DaemonErrorsList shown read={read} />);
    await act(async () => {});
    expect(read).toHaveBeenCalledOnce();
    await act(async () => useBoard.setState({ daemonErrors: 1 }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(useBoard.getState().daemonErrors).toBe(0);
  });

  it('says when there are none, and when they could not be read', async () => {
    const none = render(<DaemonErrorsList shown read={async () => ({ unseen: 0, errors: [] })} />);
    await act(async () => {});
    expect(none.host.textContent).toMatch(/None since the daemon started/);
    const failed = render(
      <DaemonErrorsList
        shown
        read={async () => {
          throw new Error('daemon unreachable');
        }}
      />,
    );
    await act(async () => {});
    expect(failed.host.textContent).toMatch(/Could not read them: daemon unreachable/);
  });
});
