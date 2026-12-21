// @vitest-environment jsdom
import type { Settings } from '@fd/shared';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { PermissionCards } from './PermissionCards';
import { RulesSettings } from './RulesSettings';
import { click, find, render } from './testDom';

const button = (text: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLElement;
const type = (label: string, value: string) =>
  act(() => {
    const el = find<HTMLInputElement>(`[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });

it("adds a rule, keeps the form with the daemon's reason when it is refused, and removes one (#519)", async () => {
  const save = vi.fn(async (_next: Settings) => {});
  const settings: Settings = {
    toastOnDone: true,
    rules: [{ tool: 'any', match: '.env', action: 'deny', reason: 'Secrets' }],
  };
  render(<RulesSettings settings={settings} onSaveSettings={save} />);
  expect(find('li').textContent).toContain('Never allow: any call, reads included .env (Secrets)');
  click(button('Add rule'));
  type('What it matches', ' git ');
  save.mockRejectedValueOnce(new Error('No rule can match the command "git"'));
  await act(async () => click(button('Save rule')));
  expect(find('.error').textContent).toContain('No rule can match');
  type('What it matches', 'git push');
  await act(async () => click(button('Save rule')));
  expect(save).toHaveBeenLastCalledWith({
    toastOnDone: true,
    rules: [settings.rules?.[0], { tool: 'Bash', match: 'git push', action: 'ask' }],
  });
  expect(button('Add rule')).toBeTruthy();
  await act(async () => click(button('Remove')));
  // With none left the section is left out.
  expect(save).toHaveBeenLastCalledWith({ toastOnDone: true });
});

it('shows the rule on its card, which window control may not click (#519)', () => {
  const card = {
    id: 'c',
    flightId: 'f',
    member: 'api',
    tool: 'Bash',
    summary: 'git push',
    askedAt: 1,
  };
  render(
    <PermissionCards
      name="Flights"
      cards={[
        { ...card, rule: 'Your rule asks before this (git push).' },
        { ...card, id: 'd' },
      ]}
      onAnswer={async () => {}}
    />,
  );
  const [ruled, plain] = [...document.querySelectorAll('.permission-card')];
  expect(ruled?.textContent).toContain('Your rule asks before this (git push).');
  expect(ruled?.hasAttribute('data-assistant-protected')).toBe(true);
  expect(plain?.hasAttribute('data-assistant-protected')).toBe(false);
});
