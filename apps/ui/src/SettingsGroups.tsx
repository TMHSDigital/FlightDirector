import { type KeyboardEvent, useRef } from 'react';
import { driving } from './assistantDrive';
import { SETTINGS_GROUPS, type SettingsPage, settingsSection } from './settingsSearch';

/**
 * Settings' groups down its left (#769), each with what is in it. A click, or Up and Down between
 * them, opens the group's first page; its others are the tabs above the page.
 */
export function SettingsGroups({
  current,
  onPick,
}: {
  current: (typeof SETTINGS_GROUPS)[number];
  onPick: (page: SettingsPage) => void;
}) {
  const list = useRef<HTMLElement>(null);
  // A group opens its first page, so it is the user's alone when that page is.
  const alone = (group: (typeof SETTINGS_GROUPS)[number]) =>
    settingsSection(group.pages[0]).protect;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const at = SETTINGS_GROUPS.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1);
    const next = SETTINGS_GROUPS[at];
    if (!next) return;
    e.preventDefault();
    if (alone(next) && driving()) return;
    onPick(next.pages[0]);
    list.current?.querySelectorAll('button')[at]?.focus();
  };
  return (
    <nav className="settings-groups" aria-label="Settings groups" ref={list} onKeyDown={onKeyDown}>
      {SETTINGS_GROUPS.map((group) => (
        <button
          key={group.label}
          type="button"
          className="settings-group"
          aria-current={group === current ? 'true' : undefined}
          {...(alone(group) ? { 'data-assistant-protected': '' } : {})}
          onClick={() => {
            // The group that shows stays on its page.
            if (group !== current) onPick(group.pages[0]);
          }}
        >
          <strong>{group.label}</strong>
          <span>{group.about}</span>
        </button>
      ))}
    </nav>
  );
}
