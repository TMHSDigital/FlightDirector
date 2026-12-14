// Every way to jump to a tile leaves the list view first, or the tile opens hidden behind it
// (#497). The board's handlers need the whole dock to run, so each one is pinned here, in the
// source, by the code it starts with.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const board = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'Board.tsx'),
  'utf8',
);
/** The source from `start` up to the end of the statement or handler (`end`). */
const from = (start: string, end: string): string => {
  const at = board.indexOf(start);
  return at < 0 ? '' : board.slice(at, board.indexOf(end, at + start.length) + end.length);
};

describe('jumping to a tile from the list view (#497)', () => {
  it.each([
    ['opening a diff', 'const onOpenDiff = useCallback(', '[api, showTiles],'],
    ['opening a file', 'const onOpenFile = useCallback(', '[api, showTiles],'],
    ['opening a review', 'const onReview = useCallback(', '[api, showTiles],'],
  ])('%s leaves it', (_what, start, end) => {
    expect(from(start, end)).toContain('showTiles();');
  });

  it.each([
    ['a permission card’s Go to tile', 'showFlight: (flightId) => {', 'revealFlight('],
    ['the mission view', 'const openMissionView = (id: string, name: string) => {', 'openMission('],
    ['the sign-in', 'openSignIn: () => {', 'revealFlight('],
    ['a switcher pick', 'onPick={(flight) => {', 'revealFlight('],
    ['a switcher search hit', 'onFind={(flight, query) => {', 'revealFlight('],
  ])('%s leaves it', (_what, start, end) => {
    expect(from(start, end)).toContain('setListView(false);');
  });

  it('hands the jumps from Electron main a way to leave it', () => {
    expect(board).toContain('useFlightJumps(api, showTiles);');
  });
});
