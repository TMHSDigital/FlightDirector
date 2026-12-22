// @vitest-environment jsdom
import type { FlightInfo } from '@fd/shared';
import { expect, it } from 'vitest';
import { SetupNotes } from './SetupNotes';
import { render } from './testDom';

const text = (flight: Partial<FlightInfo>) =>
  render(<SetupNotes flight={{ exit: null, ...flight } as FlightInfo} />).host;

it('says a flight is setting up, and names what its worktree did not get (#639)', () => {
  expect(text({}).textContent).toBe('');
  expect(text({ settingUp: true }).textContent).toBe('setting up');
  const left = text({
    notCopied: [
      { path: '.env', why: 'it is not there' },
      { path: 'x', why: 'git tracks it' },
    ],
  });
  expect(left.textContent).toBe('.env and 1 more not copied');
  expect(left.querySelector('span')?.title).toContain('x: git tracks it');
  // Nothing to say of a flight that has ended.
  expect(text({ settingUp: true, exit: { exitCode: 0 } }).textContent).toBe('');
});

it('says to choose a past conversation while Claude Code lists them (#645)', () => {
  expect(text({ choosing: true }).textContent).toBe('choose a conversation in its tile');
  expect(text({ choosing: true, exit: { exitCode: 1 } }).textContent).toBe('');
});
