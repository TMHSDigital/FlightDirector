import { MAX_FLIGHT_PROMPTS } from '@fd/shared';
import { describe, expect, it } from 'vitest';
import { filledWith, withFlightPrompt } from './flightPrompts';

describe('withFlightPrompt (#607)', () => {
  const own = [
    { name: 'Tests', text: 'Run the tests.' },
    { name: 'Commit', text: 'Commit it.' },
  ];

  it('adds one at the end, trimmed, and changes one in its place', () => {
    expect(withFlightPrompt(own, { name: ' Review ', text: ' /review ' })).toEqual([
      ...own,
      { name: 'Review', text: '/review' },
    ]);
    expect(withFlightPrompt(own, { name: 'Tests', text: 'Run them all.' }, 0)).toEqual([
      { name: 'Tests', text: 'Run them all.' },
      own[1],
    ]);
  });

  it('keeps a name once, in any case', () => {
    expect(withFlightPrompt(own, { name: 'tests', text: 'Again.' })).toEqual([
      own[1],
      { name: 'tests', text: 'Again.' },
    ]);
  });

  it('says what is wrong instead', () => {
    expect(withFlightPrompt(own, { name: ' ', text: 'x' })).toBe('Give the prompt a name.');
    expect(withFlightPrompt(own, { name: 'x', text: ' ' })).toBe('Write the prompt.');
    const full = Array.from({ length: MAX_FLIGHT_PROMPTS }, (_, i) => ({
      name: `p${i}`,
      text: 't',
    }));
    expect(withFlightPrompt(full, { name: 'one more', text: 't' })).toMatch(/Delete one first/);
  });
});

describe('filledWith (#607)', () => {
  it('puts the prompt alone in an empty box, or on a line after what is there', () => {
    expect(filledWith('', 'Run the tests.')).toBe('Run the tests.');
    expect(filledWith('  \n', 'Run the tests.')).toBe('Run the tests.');
    expect(filledWith('Fix the build.\n', 'Run the tests.')).toBe('Fix the build.\nRun the tests.');
  });
});
