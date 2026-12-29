import { handsOffFlight } from './launchForm';
import { useBoard } from './store';
import type { QueueItem } from './waitingQueue';

/**
 * Whether only the user may answer one of the things that wait, so window control refuses it: what
 * the Assistant asks, its own flight's cards, a hands-off flight's (#538), and one the user's own
 * rule sent to them (#519). The same as on each card in the flight list and the ask window.
 */
export function useUsersAlone(): (item: QueueItem) => boolean {
  const flights = useBoard((s) => s.flights);
  const folders = useBoard((s) => s.settings.assistant?.handsOff);
  return (item) => {
    if (item.kind === 'ask') return true;
    if (item.kind === 'permission' && item.card.rule !== undefined) return true;
    const flight = flights.find((f) => f.id === item.flightId);
    return flight !== undefined && (flight.role === 'assistant' || handsOffFlight(flight, folders));
  };
}
