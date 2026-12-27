import { EventEmitter } from 'node:events';
import { AppHostPower } from '@fd/shared';
import { expect, it, vi } from 'vitest';
import { type PowerEvents, watchPower } from './power.js';

it('tells the daemon of sleep and waking, and the windows of waking (#720, #721)', () => {
  const monitor = new EventEmitter();
  const lines: unknown[] = [];
  const awake = vi.fn();
  watchPower(monitor as PowerEvents, {
    tell: (line) => lines.push(AppHostPower.parse(JSON.parse(line))),
    awake,
  });
  monitor.emit('suspend');
  expect(awake).not.toHaveBeenCalled();
  monitor.emit('resume');
  expect(awake).toHaveBeenCalledOnce();
  expect(lines).toEqual([
    { type: 'power', asleep: true },
    { type: 'power', asleep: false },
  ]);
});
