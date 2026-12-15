// Whether the user keeps a flight to themselves (Hands off, #538), for window control: the
// daemon refuses every act tool on such a flight, and its row, tile, tab, pop-out, and cards are
// marked so window control refuses them too.
import { handsOffFlight } from './launchForm';
import { useBoard } from './store';

/** The attribute that makes window control refuse an element and all inside it. */
export const PROTECTED_MARK = { 'data-assistant-protected': '' } as const;

/** Whether this flight is hands off, by its own flag or a hands-off folder in Settings. */
export function useHandsOff(flightId: string | undefined): boolean {
  return useBoard((s) => {
    const flight = s.flights.find((f) => f.id === flightId);
    return flight !== undefined && handsOffFlight(flight, s.settings.assistant?.handsOff);
  });
}
