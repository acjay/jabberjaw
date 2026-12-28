/**
 * Picking a spot to try the app at, without going there: coordinates, or a place's name for the
 * Worker to look up.
 */
import type { Spot } from '../shared/types.ts';
import { withExamples } from './regex.ts';
import { SpotSchema } from '../shared/schemas.ts';
import { readResponse } from './responses.ts';

/** A place picked for Test mode: a point on the map, or a name for the Worker to look up. */
export type Place = { kind: 'point'; lat: number; lon: number } | { kind: 'named'; name: string };

/** A point as a place. */
export const pointPlace = (lat: number, lon: number): Place => ({ kind: 'point', lat, lon });

/** Whether two places are the same, as the settings would show them. */
export function isSamePlace(one: Place | null, other: Place | null): boolean {
  return one === other || (one != null && other != null && placeText(one) === placeText(other));
}

/** Typed text as a place: coordinates if that's what it is, else a name, or nothing when it's blank. */
export function placeFromText(text: string): Place | undefined {
  const point = parseCoordinates(text);
  if (point) return pointPlace(point.lat, point.lon);

  const name = text.trim();
  return name ? { kind: 'named', name } : undefined;
}

/** A place as text, e.g. "36.60020, -121.89470" or "Metuchen": for showing it, and for links. */
export function placeText(place: Place): string {
  return place.kind === 'point' ? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}` : place.name;
}

/** Decimal coordinates as most maps copy them: latitude, then longitude. */
const COORDINATES = withExamples(/^\s*(?<lat>[-+]?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(?<lon>[-+]?\d{1,3}(?:\.\d+)?)\s*$/, {
  matches: {
    '36.3715, -121.9018': { lat: '36.3715', lon: '-121.9018' },
    '40.758 -73.9855': { lat: '40.758', lon: '-73.9855' },
    ' -33.8568,151.2153 ': { lat: '-33.8568', lon: '151.2153' },
  },
  // A place name, a single number, and degrees-minutes-seconds aren't decimal coordinates.
  rejects: ['Bixby Creek Bridge', '36.3715', `36°22'17"N 121°54'06"W`, 'Route 66, 1926'],
});

/** Reads typed coordinates, if that's what the text is and they're on the globe. */
export function parseCoordinates(text: string): Spot | undefined {
  const groups = COORDINATES.exec(text)?.groups;
  if (!groups) return undefined;

  const lat = Number(groups.lat);
  const lon = Number(groups.lon);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;

  return { lat, lon, label: `${lat}, ${lon}` };
}

/**
 * Where a place is: a point as it is, or else the place the Worker finds by that name (via
 * /api/geocode). Fails, with a message to show, when there's no place or it can't be found.
 */
export async function findSpot(place: Place | null): Promise<Spot> {
  if (!place) throw new Error('Pick a place to try it at.');

  if (place.kind === 'point') return { lat: place.lat, lon: place.lon, label: `${place.lat}, ${place.lon}` };

  const response = await fetch(`/api/geocode?q=${encodeURIComponent(place.name)}`);
  if (response.status === 404) throw new Error(`Couldn't find “${place.name}” on the map.`);

  if (!response.ok) throw new Error(`Couldn't look up “${place.name}” (${response.status}).`);

  return readResponse(response, SpotSchema, `The place “${place.name}”`);
}
