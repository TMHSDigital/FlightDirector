import { expect, it } from 'vitest';
import { createKeyWatch, type Native } from './real-keys.js';

it('tells a press of Enter or Space on a keyboard, for three seconds and for one use', () => {
  let at = 0;
  let press: Parameters<Native['watch']>[0]['raw'] = () => {};
  const native: Native = {
    watch: (on) => {
      press = on.raw;
      return () => {};
    },
  };
  const watch = createKeyWatch(
    () => true,
    native,
    () => at,
  );
  watch.start();
  expect(watch.take()?.confirmed).toBe(false);
  press(13, true);
  at = 3000;
  expect(watch.take()?.confirmed).toBe(true);
  expect(watch.take()?.confirmed).toBe(false);
  // Made up by a program: no keyboard sent it.
  press(13, false);
  expect(watch.take()?.confirmed).toBe(false);
  press(32, true);
  at = 6001;
  expect(watch.take()?.confirmed).toBe(false);
});
