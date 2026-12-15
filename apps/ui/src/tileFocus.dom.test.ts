// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('./dock', () => ({ showFlight: vi.fn(), applyPreset: vi.fn(), vacateFlightTile: vi.fn() }));

import type { FlightInfo } from '@fd/shared';
import type { DockviewApi } from 'dockview-react';
import { revealFlight } from './reveal';
import { onTileFocusRequest, requestTileFocus } from './tileFocus';

describe('asking a tile to focus its terminal (#558)', () => {
  it('reaches only the tile of that flight, until it stops listening', () => {
    const api = vi.fn();
    const web = vi.fn();
    const stop = onTileFocusRequest('api', api);
    onTileFocusRequest('web', web);
    requestTileFocus('api');
    expect(api).toHaveBeenCalledTimes(1);
    expect(web).not.toHaveBeenCalled();
    stop();
    requestTileFocus('api');
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('is asked for whenever a flight is revealed on the board, active tile or not', () => {
    const focus = vi.fn();
    const stop = onTileFocusRequest('api', focus);
    const flight = { id: 'api' } as FlightInfo;
    revealFlight({} as DockviewApi, flight);
    revealFlight({} as DockviewApi, flight);
    expect(focus).toHaveBeenCalledTimes(2);
    stop();
  });
});
