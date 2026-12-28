/**
 * Finding a route between two places for Test mode: each typed as coordinates or a place's name,
 * looked up by the Worker. Throws with a sentence to show when either can't be found, or there's
 * no route between them.
 */
import type { Route, TravelMode } from '../shared/types.ts';
import { RouteSchema } from '../shared/schemas.ts';
import { errorMessage, readResponse } from './responses.ts';
import { findSpot, type Place } from './spot.ts';

export async function fetchRoute(
  from: Place | null,
  to: Place | null,
  mode: TravelMode,
  signal?: AbortSignal,
): Promise<Route> {
  const start = await findSpot(from);
  const end = await findSpot(to);
  const query = new URLSearchParams({ from: `${start.lat},${start.lon}`, to: `${end.lat},${end.lon}`, mode });
  const response = await fetch(`/api/route?${query}`, { signal });
  if (!response.ok) throw new Error((await errorMessage(response)) ?? `Couldn't find a route (${response.status}).`);

  return readResponse(response, RouteSchema, 'The route');
}
