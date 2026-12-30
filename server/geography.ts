/**
 * The geography the traveler is passing, as story subjects: the rivers and canals they cross, the
 * lakes, bays and wetlands beside the road, and the peaks, ridges and valleys around them. They come
 * from OpenStreetMap, through the Overpass API, measured by how close the traveler comes to the
 * feature itself.
 *
 * Wikipedia's geosearch alone rarely offers these: a river's or lake's article is placed at one
 * point, often its mouth or middle, kilometers from where the road crosses it, so it fades with
 * distance however close the traveler really is.
 *
 * `naturalFeatures` is the entry point. It returns nothing when Overpass fails or is slow:
 * geography is welcome, but never needed for a story.
 *
 * ## Design
 *
 * - Each feature's distance is to its nearest point (the place where the road crosses a river, the
 *   shore nearest the road), and its bearing points there, so "ahead" and "beside" mean what the
 *   traveler sees.
 * - A river is mapped as many pieces; they become one candidate per river, at its nearest piece.
 * - A feature with a Wikipedia or Wikidata link in OpenStreetMap counts as major: it has a story
 *   to tell, and its article grounds it.
 */
import { bearingDeg, distanceM, type LatLon } from '../shared/geo.ts';
import type { Candidate } from '../shared/types.ts';
import { USER_AGENT } from './context.ts';

/** The Overpass API's public instance (https://wiki.openstreetmap.org/wiki/Overpass_API). */
const OVERPASS_API = 'https://overpass-api.de/api/interpreter';

/** Wikidata's API, for the Wikipedia article of a feature that OpenStreetMap links only to Wikidata. */
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';

/** How long to wait for Overpass: the story waits on it, so it gives up early. */
const OVERPASS_WAIT_MS = 4000;

/** The kinds of feature looked for, each with the word a story uses for it. */
export type FeatureClass =
  'river' | 'canal' | 'lake' | 'bay' | 'wetland' | 'beach' | 'peak' | 'ridge' | 'valley' | 'cliff' | 'mountain range';

/** One OpenStreetMap element from Overpass, with `out tags geom`: a node's point, or a way's or relation's line. */
type OverpassElement = {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  geometry?: (LatLon | null)[];
  members?: { geometry?: (LatLon | null)[] }[];
  tags?: Record<string, string>;
};

const cache = new Map<string, Candidate[]>();

/**
 * The named natural features within `radiusM` of `pos`, nearest point first, each as a candidate
 * of kind 'geography' with its distance and bearing from `pos` filled in.
 */
export async function naturalFeatures(pos: LatLon, radiusM: number): Promise<Candidate[]> {
  // Nearby spots share an answer: about 100 m apart.
  const key = `${pos.lat.toFixed(3)},${pos.lon.toFixed(3)},${radiusM}`;
  const cached = cache.get(key);
  if (cached) return cached;

  try {
    // The Overpass API (https://wiki.openstreetmap.org/wiki/Overpass_API/Overpass_QL): every named
    // waterway, body of water and landform around the point, with its tags and its shape, clipped
    // to the area searched so a long river does not send its whole course.
    const response = await fetch(OVERPASS_API, {
      method: 'POST',
      headers: { 'User-Agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ data: overpassQuery(pos, radiusM) }),
      signal: AbortSignal.timeout(OVERPASS_WAIT_MS),
    });
    if (!response.ok) throw new Error(`Overpass ${response.status}`);

    const features = parseFeatures(await response.json(), pos);
    cache.set(key, features);
    return features;
  } catch (error) {
    console.warn('Finding natural features failed:', error);
    return [];
  }
}

/** The Overpass query for named natural features within `radiusM` of `pos`. */
export function overpassQuery(pos: LatLon, radiusM: number): string {
  const around = `(around:${Math.round(radiusM)},${pos.lat},${pos.lon})`;
  const degreesLat = radiusM / 111_320;
  const degreesLon = degreesLat / Math.max(0.1, Math.cos((pos.lat * Math.PI) / 180));
  const box = [pos.lat - degreesLat, pos.lon - degreesLon, pos.lat + degreesLat, pos.lon + degreesLon]
    .map((value) => value.toFixed(5))
    .join(',');

  return [
    `[out:json][timeout:${Math.ceil(OVERPASS_WAIT_MS / 1000)}];`,
    '(',
    `  way["waterway"~"^(river|canal)$"]["name"]${around};`,
    `  relation["waterway"="river"]["name"]${around};`,
    `  way["natural"="water"]["name"]${around};`,
    `  relation["natural"="water"]["name"]${around};`,
    `  node["natural"~"^(peak|volcano)$"]["name"]${around};`,
    `  way["natural"~"^(ridge|valley|cliff|bay|wetland|beach)$"]["name"]${around};`,
    `  relation["natural"~"^(bay|wetland|mountain_range)$"]["name"]${around};`,
    `  relation["place"="mountain_range"]["name"]${around};`,
    ');',
    `out tags geom(${box});`,
  ].join('\n');
}

/** Reads Overpass's answer: one candidate per named feature, at its nearest point to `pos`, nearest first. */
export function parseFeatures(data: any, pos: LatLon): Candidate[] {
  const elements: OverpassElement[] = Array.isArray(data?.elements) ? data.elements : [];
  const byId = new Map<string, Candidate>();

  for (const element of elements) {
    const tags = element.tags ?? {};
    const name = tags['name:en'] ?? tags.name;
    const featureClass = classify(tags);
    if (!name || !featureClass) continue;

    const nearest = nearestPoint(element, pos);
    if (!nearest) continue;

    const distance = distanceM(pos, nearest);
    const wikipedia = englishTitle(tags.wikipedia);
    const isMajor = !!(wikipedia || tags.wikidata);
    const id = tags.wikidata ? `geo:${tags.wikidata}` : `geo:${featureClass}:${name}`;
    const earlier = byId.get(id);

    // A river's other pieces: keep its nearest, and any link one of them had.
    if (earlier && (earlier.distanceM ?? Infinity) <= distance) {
      if (!earlier.wikiTitles?.length && wikipedia) earlier.wikiTitles = [wikipedia];
      continue;
    }

    byId.set(id, {
      id,
      kind: 'geography',
      name,
      description: describe(featureClass, tags),
      location: nearest,
      distanceM: distance,
      bearing: bearingDeg(pos, nearest),
      wikiTitles: wikipedia ? [wikipedia] : (earlier?.wikiTitles ?? []),
      isMajor: isMajor || !!earlier?.isMajor,
      ...(wikipedia && { url: `https://en.wikipedia.org/wiki/${encodeURIComponent(wikipedia.replaceAll(' ', '_'))}` }),
    });
  }

  return [...byId.values()].sort((first, second) => (first.distanceM ?? 0) - (second.distanceM ?? 0));
}

/** The kind of feature an element's tags describe, or none for features not looked for. */
function classify(tags: Record<string, string>): FeatureClass | undefined {
  if (tags.waterway === 'river') return 'river';

  if (tags.waterway === 'canal') return 'canal';

  if (tags.natural === 'water') return tags.water === 'river' ? 'river' : tags.water === 'canal' ? 'canal' : 'lake';

  if (tags.natural === 'peak' || tags.natural === 'volcano') return 'peak';

  if (tags.natural === 'mountain_range' || tags.place === 'mountain_range') return 'mountain range';

  const landforms: Record<string, FeatureClass> = {
    ridge: 'ridge',
    valley: 'valley',
    cliff: 'cliff',
    bay: 'bay',
    wetland: 'wetland',
    beach: 'beach',
  };
  return landforms[tags.natural ?? ''];
}

/** A short description for the story and the screen, e.g. "river", "reservoir", "peak, 1,234 m high". */
function describe(featureClass: FeatureClass, tags: Record<string, string>): string {
  if (featureClass === 'lake' && (tags.water === 'reservoir' || tags.water === 'pond')) return tags.water;

  const elevation = Number.parseFloat(tags.ele ?? '');
  if (featureClass === 'peak' && Number.isFinite(elevation)) {
    return `peak, ${Math.round(elevation).toLocaleString('en-US')} m high`;
  }

  return featureClass;
}

/** The article title in an OpenStreetMap `wikipedia` tag, when it is English Wikipedia's: "en:Raritan River". */
function englishTitle(tag: string | undefined): string | undefined {
  if (!tag?.startsWith('en:')) return undefined;

  return tag.slice(3).trim() || undefined;
}

/**
 * The English Wikipedia article for a Wikidata item, e.g. "Q1365063" → "Raritan River", for a
 * feature that OpenStreetMap links only to Wikidata. Nothing when it has none, or Wikidata fails.
 */
export async function wikipediaTitleFor(wikidataId: string): Promise<string | undefined> {
  try {
    // Wikidata's wbgetentities (https://www.wikidata.org/w/api.php?action=help&modules=wbgetentities):
    // the item's link to its English Wikipedia article, and nothing else.
    const url = new URL(WIKIDATA_API);
    url.search = new URLSearchParams({
      action: 'wbgetentities',
      ids: wikidataId,
      props: 'sitelinks',
      sitefilter: 'enwiki',
      format: 'json',
    }).toString();
    const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(4000) });
    if (!response.ok) throw new Error(`Wikidata ${response.status}`);

    const data: any = await response.json();
    const title = data?.entities?.[wikidataId]?.sitelinks?.enwiki?.title;
    return typeof title === 'string' && title ? title : undefined;
  } catch (error) {
    console.warn(`Couldn't find the Wikipedia article for ${wikidataId}:`, error);
    return undefined;
  }
}

/** The point of an element nearest `pos`: a node's own point, or the nearest point along a way's or relation's lines. */
function nearestPoint(element: OverpassElement, pos: LatLon): LatLon | undefined {
  if (element.lat != null && element.lon != null) return { lat: element.lat, lon: element.lon };

  const lines = element.geometry ? [element.geometry] : (element.members ?? []).map((member) => member.geometry ?? []);
  let best: LatLon | undefined;
  let bestDistance = Infinity;

  for (const line of lines) {
    // Clipping to the area searched leaves gaps in a line, as nulls; each run between them is a line.
    for (let index = 0; index < line.length; index++) {
      const start = line[index];
      if (!start) continue;

      const end = line[index + 1] ?? start;
      const candidate = nearestOnSegment(pos, start, end);
      const distance = distanceM(pos, candidate);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
  }

  return best;
}

/** The point on the segment from `start` to `end` nearest `pos`, on a flat projection: exact enough over a few kilometers. */
export function nearestOnSegment(pos: LatLon, start: LatLon, end: LatLon): LatLon {
  const lonScale = Math.cos((pos.lat * Math.PI) / 180);
  const segmentX = (end.lon - start.lon) * lonScale;
  const segmentY = end.lat - start.lat;
  const lengthSquared = segmentX ** 2 + segmentY ** 2;
  if (lengthSquared === 0) return start;

  const along = ((pos.lon - start.lon) * lonScale * segmentX + (pos.lat - start.lat) * segmentY) / lengthSquared;
  const fraction = Math.min(1, Math.max(0, along));
  return { lat: start.lat + segmentY * fraction, lon: start.lon + (end.lon - start.lon) * fraction };
}
