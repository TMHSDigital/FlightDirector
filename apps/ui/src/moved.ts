import type { MovedMark } from '@fd/shared';

/** What a row says of a flight whose work was packed for another computer (#687). */
export function movedText(moved: MovedMark): string {
  const when = new Date(moved.at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `Moved to another computer, ${when}`;
}

/**
 * Ask before such a flight goes on here: the same work would then go on in two places. True for
 * one that was not moved.
 */
export function confirmMoved(flight: { moved?: MovedMark | undefined }): boolean {
  return (
    !flight.moved ||
    window.confirm(
      `This flight's work was packed for another computer (${flight.moved.file}). If you go on here too, the two copies will differ. Start it here anyway?`,
    )
  );
}
