// The flight list's order (#633): its sort, which is remembered, its status and text filters,
// which last until cleared (#203), and the rows held in place while the pointer is over the list,
// arranged into the list's entries, as one hook, so the board hands the list one object for it.
import type { FlightInfo, MissionInfo } from '@fd/shared';
import { useState } from 'react';
import { useHeldBuckets } from './FlightListHead';
import {
  arrangeFlights,
  type FlightBucket,
  type FlightListing,
  isFiltered,
  type ListChoice,
} from './flightList';
import { useBoard } from './store';

export interface FlightListView {
  /** The sort, the text, and the status the list shows. */
  choice: ListChoice;
  /** Whether a filter is on, so the list shows only some flights. */
  filtered: boolean;
  /** The flights arranged into the list's entries (missions with their members) and ended ones. */
  listing: FlightListing;
  setStatus: (status: FlightBucket | null) => void;
  setQuery: (query: string) => void;
  /** The pointer came into the list, or left it: while it is in, no change of status moves a row. */
  setPointerIn: (inList: boolean) => void;
}

export function useFlightListing(
  flights: readonly FlightInfo[],
  missions: readonly MissionInfo[],
): FlightListView {
  const sort = useBoard((s) => s.layouts.flightSort ?? 'start');
  const [status, setStatus] = useState<FlightBucket | null>(null);
  const [query, setQuery] = useState('');
  const [pointerIn, setPointerIn] = useState(false);
  const choice: ListChoice = { sort, query, status };
  // The order the rows were dragged into, used while the list is sorted by start (#208).
  const flightOrder = useBoard((s) => s.layouts.flightOrder);
  const listing = arrangeFlights(
    flights,
    choice,
    useHeldBuckets(flights, pointerIn, `${sort}\n${status}\n${query}`),
    flightOrder,
    new Set(missions.filter((m) => m.phase === 'approval').map((m) => m.id)),
  );
  return {
    choice,
    filtered: isFiltered(choice),
    listing,
    setStatus,
    setQuery,
    setPointerIn,
  };
}
