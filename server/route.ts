/**
 * Turn-by-turn routes between two points, for previewing the stories along a trip without taking
 * it. The routes come from OSRM servers that the OpenStreetMap community (FOSSGIS) runs for free,
 * for light use only: https://routing.openstreetmap.de/about.html.
 *
 * `findRoute` is the entry point. It answers undefined when there's no route between the points,
 * and throws when the router can't be reached or answers with an error.
 */
import type { LatLon } from '../shared/geo.ts';
import type { Route, RouteStep, TravelMode } from '../shared/types.ts';
import { USER_AGENT } from './context.ts';

const ROUTER = 'https://routing.openstreetmap.de';

/** Each mode has its own server there, with its own road network and speeds. */
const PROFILES: Record<TravelMode, string> = { driving: 'routed-car', walking: 'routed-foot' };

/** The fastest route from one point to another, timed for the given mode. */
export async function findRoute(from: LatLon, to: LatLon, mode: TravelMode): Promise<Route | undefined> {
  // OSRM's route service (https://project-osrm.org/docs/v5.24.0/api/#route-service): the whole
  // line of the route, its turns, and the time and distance of each stretch between its points.
  // The "driving" in the path is a placeholder: the server, not the path, picks the profile.
  const points = `${from.lon},${from.lat};${to.lon},${to.lat}`;
  const url = new URL(`${ROUTER}/${PROFILES[mode]}/route/v1/driving/${points}`);
  url.search = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'true',
    annotations: 'duration,distance',
  }).toString();

  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) });
  const data: any = await response.json().catch(() => undefined);
  if (data?.code === 'NoRoute') return undefined;

  if (!response.ok || data?.code !== 'Ok') throw new Error(`OSRM ${response.status} ${data?.code ?? ''}`.trim());

  return parseRoute(data, mode);
}

/**
 * Reads an OSRM route response into the route's points and turns, each with the seconds and meters
 * from the start to it.
 */
export function parseRoute(data: any, mode: TravelMode): Route | undefined {
  const route = data?.routes?.[0];
  if (!route) return undefined;

  const coordinates: [number, number][] = route.geometry.coordinates;
  const leg = route.legs[0];

  // With one leg, each annotation entry is the stretch between two consecutive points of the line.
  const stretchSeconds: number[] = leg.annotation.duration;
  const stretchMeters: number[] = leg.annotation.distance;

  let seconds = 0;
  let meters = 0;
  const points = coordinates.map(([lon, lat], index) => {
    if (index > 0) {
      seconds += stretchSeconds[index - 1] ?? 0;
      meters += stretchMeters[index - 1] ?? 0;
    }

    return { lat, lon, t: round(seconds), d: round(meters) };
  });

  let stepSeconds = 0;
  let stepMeters = 0;
  const steps: RouteStep[] = leg.steps.map((step: any) => {
    const [lon, lat] = step.maneuver.location;
    const road = [step.ref, step.name].filter(Boolean).join(' ') || 'an unnamed road';
    const routeStep = {
      instruction: describeManeuver(step.maneuver, road),
      road,
      location: { lat, lon },
      t: round(stepSeconds),
      d: round(stepMeters),
    };
    stepSeconds += step.duration;
    stepMeters += step.distance;
    return routeStep;
  });

  return { mode, distanceM: round(route.distance), durationS: round(route.duration), points, steps };
}

/** A maneuver in words, e.g. "Turn left onto Main Street", "Take the ramp onto I 95". */
export function describeManeuver(maneuver: { type: string; modifier?: string }, road: string): string {
  const direction = maneuver.modifier ?? 'straight';
  switch (maneuver.type) {
    case 'depart':
      return `Start on ${road}`;
    case 'arrive':
      return 'Arrive';
    case 'merge':
      return `Merge onto ${road}`;
    case 'on ramp':
    case 'off ramp':
      return `Take the ramp onto ${road}`;
    case 'fork':
      return `Keep ${direction.replace('slight ', '')} at the fork onto ${road}`;
    case 'roundabout':
    case 'rotary':
    case 'exit roundabout':
    case 'exit rotary':
      return `At the roundabout, take ${road}`;
    case 'new name':
    case 'continue':
      return `Continue onto ${road}`;
    default:
      if (direction === 'straight') return `Continue onto ${road}`;

      if (direction === 'uturn') return `Make a U-turn onto ${road}`;

      if (direction.startsWith('slight ')) return `Bear ${direction.replace('slight ', '')} onto ${road}`;

      return `Turn ${direction} onto ${road}`;
  }
}

const round = (value: number) => Math.round(value * 10) / 10;
