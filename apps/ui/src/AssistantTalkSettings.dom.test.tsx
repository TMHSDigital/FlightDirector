// @vitest-environment jsdom
import { type FlightInfo, SIGN_IN_UNKNOWN } from '@fd/shared';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantTalkSettings, TalkLine } from './AssistantTalkSettings';
import { useBoard } from './store';
import { click, find, render } from './testDom';

const initial = useBoard.getState();
afterEach(() => useBoard.setState(initial, true));

const assistant = (more = {}) =>
  ({ id: 'a', role: 'assistant', exit: null, ...more }) as FlightInfo;
const API_KEY = { ...SIGN_IN_UNKNOWN, known: true, loggedIn: true, method: 'api_key' };

function show(settings = {}) {
  const onSave = vi.fn();
  const view = render(
    <AssistantTalkSettings settings={settings} onSave={onSave} onRestart={async () => {}} />,
  );
  return { ...view, onSave };
}

describe('AssistantTalkSettings (#698)', () => {
  it("is off by default and the user's alone, and says where the voice goes and what it needs", () => {
    const { host, onSave } = show();
    const box = find<HTMLInputElement>('input', host);
    expect(box.checked).toBe(false);
    expect(box.hasAttribute('data-assistant-protected')).toBe(true);
    expect(host.textContent).toContain('sent to Anthropic');
    expect(host.textContent).toContain('claude.ai account');
    expect(host.querySelector('.talk-problem')).toBeNull();
    click(box);
    expect(onSave).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('says before it is turned on when the sign-in cannot dictate, and what to do', () => {
    useBoard.setState({ signIn: API_KEY });
    const { host } = show();
    expect(find('.talk-problem', host).textContent).toBe(
      'Claude Code is signed in with api_key, so dictation does not work: sign in with a claude.ai account in Settings, Claude Code.',
    );
    act(() => useBoard.setState({ signIn: { ...SIGN_IN_UNKNOWN, known: true } }));
    expect(find('.talk-problem', host).textContent).toContain('is not signed in');
  });

  it('says when the running Assistant has yet to follow the switch', () => {
    useBoard.setState({ flights: [assistant()] });
    const { host } = show({ assistant: { voice: true } });
    expect(host.textContent).toContain('Privacy & security, Microphone');
    expect(host.textContent).toContain('Restart it to talk to it now.');
    act(() => useBoard.setState({ flights: [assistant({ voice: true })] }));
    expect(host.textContent).toContain('Running with dictation on.');
  });
});

describe('TalkLine (#698)', () => {
  it('says how under the tile, only while the session takes dictation', () => {
    useBoard.setState({ flights: [assistant()] });
    const { host } = render(<TalkLine flightId="a" />);
    expect(host.textContent).toBe('');
    act(() => useBoard.setState({ flights: [assistant({ voice: true })] }));
    expect(host.textContent).toMatch(/^Space in the empty box to talk, Space again to send/);
    act(() => useBoard.setState({ signIn: API_KEY }));
    expect(host.textContent).toContain('sign in with a claude.ai account');
  });
});
