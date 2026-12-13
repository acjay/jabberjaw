/**
 * An area's outline, for showing on a map what a story about a town, county, neighborhood, state or
 * road was about. `findArea` takes a point inside the area, its kind and its name, and answers with
 * the outline OpenStreetMap has for it, simplified; or nothing, when none of the areas around the
 * point has that name. It throws when Nominatim fails.
 */
import type { LatLon } from '../shared/geo.ts';
import type { Area, AreaKind } from '../shared/types.ts';
import { nominatimTurn, USER_AGENT } from './context.ts';

/**
 * Nominatim's zoom levels to try for each kind, in order: 5 is a state, 8 a county, 10 a city,
 * 12 a town or borough, 13 a village or suburb, 14 a neighborhood, 16 and 17 roads.
 */
const ZOOMS: Record<AreaKind, number[]> = {
  state: [5],
  county: [8],
  town: [10, 12, 13],
  neighborhood: [14, 13, 15],
  road: [17, 16],
};

/** How much outlines are simplified, in degrees: about 50 m, plenty for a map of a trip. */
const SIMPLIFY_DEGREES = 0.0005;

const cache = new Map<string, Area | undefined>();

export async function findArea(at: LatLon, kind: AreaKind, name: string): Promise<Area | undefined> {
  const key = `${kind}:${name}:${at.lat.toFixed(3)},${at.lon.toFixed(3)}`;
  if (cache.has(key)) return cache.get(key);

  let fallback: Area | undefined;
  for (const zoom of ZOOMS[kind]) {
    const found = await reverseOutline(at, zoom);
    if (!found) continue;

    if (isSameName(found.name, name)) {
      cache.set(key, { ...found, kind });
      return { ...found, kind };
    }

    fallback ??= { ...found, kind };
  }

  // None had the name: a road's name often differs from its route number, so take its outline anyway.
  const area = kind === 'road' ? fallback : undefined;
  cache.set(key, area);
  return area;
}

async function reverseOutline(at: LatLon, zoom: number): Promise<Omit<Area, 'kind'> | undefined> {
  await nominatimTurn();

  // Nominatim's reverse geocoding (https://nominatim.org/release-docs/latest/api/Reverse/): the
  // OpenStreetMap object around a point at a given zoom (a county, a town, a road...), here with
  // its outline as GeoJSON, simplified.
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.search = new URLSearchParams({
    format: 'jsonv2',
    lat: String(at.lat),
    lon: String(at.lon),
    zoom: String(zoom),
    polygon_geojson: '1',
    polygon_threshold: String(SIMPLIFY_DEGREES),
  }).toString();
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Nominatim ${response.status}`);

  return parseOutline(await response.json());
}

/** Reads a Nominatim reverse answer with `polygon_geojson`: the object's name and outline. */
export function parseOutline(data: any): Omit<Area, 'kind'> | undefined {
  const geometry = data?.geojson;
  if (!geometry?.type || !Array.isArray(geometry.coordinates)) return undefined;

  return { name: String(data.name || data.display_name || ''), geometry };
}

/** Names match ignoring case and the words places are often called by, e.g. "Borough of Metuchen". */
function isSameName(first: string, second: string): boolean {
  const plain = (name: string) =>
    name
      .toLowerCase()
      .replace(/\b(?:borough|township|city|town|village|county|of|the)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  return plain(first) === plain(second);
}
