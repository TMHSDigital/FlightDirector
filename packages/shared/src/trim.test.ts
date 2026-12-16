import { describe, expect, it } from 'vitest';
import { cutText, trimChars } from './trim.js';

describe('cutText (#616)', () => {
  it('cuts at max, one unit short where that would split a surrogate pair', () => {
    expect(cutText('abc', 5)).toBe('abc');
    expect(cutText('abcdef', 3)).toBe('abc');
    expect(cutText('ab😀cd', 3)).toBe('ab');
    expect(cutText('ab😀cd', 4)).toBe('ab😀');
    expect(cutText('😀', 1)).toBe('');
    expect(cutText('abc', 0)).toBe('');
  });
});

describe('trimChars', () => {
  it('trims the given characters from both ends only', () => {
    expect(trimChars('//a/b//', '/')).toBe('a/b');
    expect(trimChars('-.x-y.-', '-.')).toBe('x-y');
    expect(trimChars('----', '-')).toBe('');
    expect(trimChars('', '-')).toBe('');
    expect(trimChars('abc', '/')).toBe('abc');
  });

  it('stays fast on a long run that is not at the end', () => {
    const text = `a${'/'.repeat(200_000)}b`;
    const start = performance.now();
    expect(trimChars(text, '/')).toBe(text);
    expect(performance.now() - start).toBeLessThan(100);
  });
});
