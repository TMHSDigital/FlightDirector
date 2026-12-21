// What the flight list closes and clears (#633): Close with Undo and Stop and close
// (useCloseWithUndo.ts), and Clear exited, Clear finished, and Close mission on top of them, as
// one hook, so the board hands the list one object for all of it.
import type { FlightInfo } from '@fd/shared';
import { useState } from 'react';
import { missionFlightsToClose } from './constellation';
import { finished } from './rowActions';
import { useBoard } from './store';
import { type CloseWithUndo, useCloseWithUndo } from './useCloseWithUndo';

export interface ListClearing extends CloseWithUndo {
  /** The flights that have exited, which Clear exited closes. */
  exited: FlightInfo[];
  /** Done or idle flights in no mission, which Clear finished stops and closes (#247). */
  finishedFlights: FlightInfo[];
  /** Whether Clear finished is asking first. */
  askingFinished: boolean;
  setAskingFinished: (asking: boolean) => void;
  /** Close every exited flight at once, with one Undo for all of them. */
  clearExited: () => void;
  /** Close mission: an ended mission's exited flights leave the list; its log stays. */
  closeMission: (missionId: string) => void;
}

export function useListClear(
  options: Parameters<typeof useCloseWithUndo>[0] & { flights: readonly FlightInfo[] },
): ListClearing {
  const close = useCloseWithUndo(options);
  const { flights } = options;
  const [askingFinished, setAskingFinished] = useState(false);
  const exited = flights.filter((f) => f.exit !== null);
  return {
    ...close,
    exited,
    finishedFlights: flights.filter((f) => finished(f) && !f.constellation),
    askingFinished,
    setAskingFinished,
    clearExited: () => close.closeAll(exited),
    closeMission: (missionId) =>
      close.closeAll(missionFlightsToClose(missionId, useBoard.getState().flights)),
  };
}
