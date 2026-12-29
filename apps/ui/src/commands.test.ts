import { DEFAULT_HOTKEYS } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { type Command, commandQuery, paletteCommands, rankCommands } from './commands';

const command = (label: string): Command => ({ id: label, label, run: () => undefined });
const labels = (commands: Command[]) => commands.map((c) => c.label);

describe('commandQuery', () => {
  it('is the text after ">", or null while finding flights', () => {
    expect(commandQuery('> stop api')).toBe('stop api');
    expect(commandQuery('  >layout')).toBe('layout');
    expect(commandQuery('>')).toBe('');
    expect(commandQuery('api')).toBeNull();
  });
});

describe('rankCommands', () => {
  const all = [
    command('Layout: 4 tiles'),
    command('Stop api'),
    command('Stop and close api'),
    command('Settings'),
  ];

  it('lists every command in its own order for no query', () => {
    expect(labels(rankCommands(all, ''))).toEqual(labels(all));
  });

  it('matches each word on its own, best first', () => {
    expect(labels(rankCommands(all, 'stop api'))).toEqual(['Stop api', 'Stop and close api']);
    expect(labels(rankCommands(all, 'lay 4'))).toEqual(['Layout: 4 tiles']);
    expect(rankCommands(all, 'zzz')).toEqual([]);
  });
});

describe("the palette's settings (#769)", () => {
  const build = (over: Partial<Parameters<typeof paletteCommands>[0]> = {}) => {
    const opened: unknown[] = [];
    const commands = paletteCommands({
      appActions: {},
      hotkeys: DEFAULT_HOTKEYS,
      assistant: {
        on: false,
        goTo: () => {},
        popOut: undefined,
        flight: null,
        onStop: () => {},
        onEnd: () => {},
        runQuickAction: () => {},
      },
      quickActions: [],
      openSettings: (...at) => opened.push(at),
      openFeedback: () => {},
      openActivity: () => {},
      continuePast: undefined,
      finished: 0,
      askFinished: () => {},
      exited: 0,
      clearExited: () => {},
      limited: 0,
      continueLimited: () => {},
      listed: [],
      missions: [],
      poppedOut: [],
      runOnRow: () => {},
      assistantDriving: false,
      ...over,
    });
    return { commands, opened };
  };

  it('finds every page and setting by name, and opens it there', () => {
    const { commands, opened } = build();
    rankCommands(commands, 'claude in chrome')[0]?.run();
    commands.find((c) => c.label === 'Settings: Flights, Repos')?.run();
    commands.find((c) => c.id === 'app:settings')?.run();
    expect(opened).toEqual([
      ['assistant', 'Let it use Claude in Chrome'],
      ['repos', undefined],
      ['last'],
    ]);
    expect(new Set(commands.map((c) => c.id)).size).toBe(commands.length);
  });

  it("leaves the user's own pages out while the Assistant drives, and all of it on a phone", () => {
    const own = (list: Command[]) =>
      list.filter((c) => /^settings:(rules|phone|apps|logs)\b/.test(c.id));
    expect(own(build().commands).every((c) => c.protected)).toBe(true);
    expect(own(build({ assistantDriving: true }).commands)).toEqual([]);
    expect(build({ onPhone: true }).commands.filter((c) => c.id.startsWith('settings:'))).toEqual(
      [],
    );
  });
});
