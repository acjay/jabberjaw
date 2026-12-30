/**
 * Gathers "what's around me" from free, keyless sources:
 *   - Nominatim (OpenStreetMap) reverse geocoding: the road, neighborhood, town, county, state.
 *   - Wikipedia geosearch: articles with coordinates near the traveler.
 *   - Wikipedia's lists of notable people for the town and neighborhood (people.ts).
 *   - OpenStreetMap's Overpass API: the rivers, lakes and landforms being passed (geography.ts).
 *
 * Both services have usage policies (identify yourself, Nominatim ≤ 1 req/s). Fine for a
 * prototype; a real deployment would want its own geocoder or a paid provider.
 */
import { bearingDeg, distanceM, type LatLon } from '../shared/geo.ts';
import type { Candidate, Spot } from '../shared/types.ts';
import { naturalFeatures, wikipediaTitleFor } from './geography.ts';
import { notablePeople } from './people.ts';
import { withExamples } from '../src/regex.ts';

export const USER_AGENT = 'Jabberjaw/0.1 (location-aware narration prototype)';
const WIKI_API = 'https://en.wikipedia.org/w/api.php';

/** Where the traveler is, from reverse geocoding: the road they're on and the areas around it. */
export type Place = {
  /** e.g. "Lincoln Highway, Metuchen, Middlesex County, New Jersey" */
  line: string;
  road?: { name: string; ref?: string; isMajor: boolean; wikipedia?: string };
  neighborhood?: string;
  town?: string;
  county?: string;
  state?: string;
  country?: string;
};

/** Everything a story could be about, at one point. */
export type Surroundings = {
  place: Place;
  candidates: Candidate[];
};

/**
 * The entry point: what's around a point, as the place and every candidate subject (the road,
 * the town, the county, nearby Wikipedia articles), not yet scored.
 *
 * Asks Nominatim, Wikipedia and Overpass at once, then, once it knows the town, Wikipedia for the
 * people connected to it. None failing is fatal: without a geocode the place is just the
 * coordinates, and without Wikipedia there are only the place's own candidates. `radiusM` limits
 * the Wikipedia search, up to its 10 km maximum, and the search for geography, up to
 * GEOGRAPHY_RADIUS_M.
 */
export async function gatherSurroundings(pos: LatLon, radiusM: number): Promise<Surroundings> {
  const articlesNearby = nearbyArticles(pos, radiusM).catch((error) => {
    console.warn('Wikipedia geosearch failed:', error);
    return [] as Candidate[];
  });
  const place = await reverseGeocode(pos).catch((error) => {
    console.warn('Reverse geocoding failed:', error);
    return { line: `${pos.lat.toFixed(4)}, ${pos.lon.toFixed(4)}` } as Place;
  });
  const featuresNearby = naturalFeatures(pos, Math.min(radiusM, GEOGRAPHY_RADIUS_M));
  const [articles, people, features] = await Promise.all([articlesNearby, peopleOf(place), featuresNearby]);
  const others = mergeFeatures(features, articles);

  return { place, candidates: [...mergeCandidates(place, others), ...features, ...people] };
}

/** A geography subject's id that is a Wikidata item, e.g. "geo:Q1365063". */
const WIKIDATA_ID = withExamples(/^geo:(?<item>Q\d+)$/, {
  matches: { 'geo:Q1365063': { item: 'Q1365063' } },
  rejects: ['geo:river:Mill Brook', 'wiki:12345'],
});

/** How far to look for geography: rivers and lakes matter when they are passed, not on the horizon. */
const GEOGRAPHY_RADIUS_M = 4000;

/**
 * Folds the Wikipedia articles about the rivers, lakes and landforms found in OpenStreetMap into
 * those features: an article about one becomes its background, and its size its weight, rather than
 * a second subject placed at the article's single point. Returns the articles left over, and fills
 * in the features it matched.
 */
export function mergeFeatures(features: Candidate[], articles: Candidate[]): Candidate[] {
  return articles.filter((article) => {
    const feature = features.find(
      (candidate) => candidate.wikiTitles?.includes(article.name) || candidate.name === article.name,
    );
    if (!feature) return true;

    feature.isMajor = true;
    feature.articleBytes = article.articleBytes;
    feature.wikiTitles = [article.name];
    feature.url ??= article.url;
    feature.description ??= article.description;
    return false;
  });
}

/** How long to wait for a place's people: they're a garnish, and shouldn't hold up a story. */
const PEOPLE_WAIT_MS = 2500;

/** The notable contemporary people connected to the town and neighborhood, each person once. */
async function peopleOf(place: Place): Promise<Candidate[]> {
  const lists = [
    place.town && notablePeople([`${place.town}, ${place.state}`, place.town], place.town),
    place.neighborhood &&
      notablePeople(
        [`${place.neighborhood}, ${place.town}`, `${place.neighborhood}, ${place.state}`],
        place.neighborhood,
      ),
  ].filter((list): list is Promise<Candidate[]> => !!list);
  const timeout = new Promise<Candidate[][]>((resolve) => setTimeout(() => resolve([]), PEOPLE_WAIT_MS));

  try {
    const found = (await Promise.race([Promise.all(lists), timeout])).flat();
    return found.filter((person, index) => found.findIndex((other) => other.id === person.id) === index);
  } catch (error) {
    console.warn('Finding notable people failed:', error);
    return [];
  }
}

/** Turn the place hierarchy into candidates, folding in matching Wikipedia articles. */
export function mergeCandidates(place: Place, articles: Candidate[]): Candidate[] {
  const areas: Candidate[] = [];
  const state = place.state;
  const add = (kind: Candidate['kind'], name: string | undefined, wikiTitles: string[]) => {
    if (!name) return;

    // If geosearch already found this place's own article, promote it rather than duplicate it.
    const index = articles.findIndex((candidate) => wikiTitles.includes(candidate.name));
    const article = index >= 0 ? articles.splice(index, 1)[0] : undefined;
    areas.push({
      ...article,
      id: `place:${kind}:${name}`,
      kind,
      name,
      wikiTitles: article ? [article.name] : wikiTitles,
    });
  };

  if (place.road?.isMajor) {
    const label =
      place.road.ref && place.road.ref !== place.road.name ? `${place.road.name} (${place.road.ref})` : place.road.name;
    add('road', label, place.road.wikipedia ? [place.road.wikipedia] : []);
  }

  add('neighborhood', place.neighborhood, [`${place.neighborhood}, ${place.town}`, `${place.neighborhood}, ${state}`]);
  add('town', place.town, [`${place.town}, ${state}`, `${place.town}`]);
  add('county', place.county, [`${place.county}, ${state}`]);
  add('state', state, [`${state}`, `${state} (U.S. state)`]);

  return [...areas, ...articles];
}

// ---------------------------------------------------------------------------------------------
// Nominatim

let lastNominatimCall = 0;

/** Waits until another Nominatim request is allowed: its policy is at most one a second. */
export async function nominatimTurn() {
  const wait = lastNominatimCall + 1100 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastNominatimCall = Date.now();
}

const placeCache = new Map<string, Place>();

const MAJOR_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'motorway_link', 'trunk_link']);

async function reverseGeocode(pos: LatLon): Promise<Place> {
  // ~10 m grid: plenty for "which road am I on", and avoids re-asking when parked.
  const key = `${pos.lat.toFixed(4)},${pos.lon.toFixed(4)}`;
  const cached = placeCache.get(key);
  if (cached) return cached;

  await nominatimTurn();

  // Nominatim's reverse geocoding (https://nominatim.org/release-docs/latest/api/Reverse/): the
  // nearest OpenStreetMap object to a point, with its address broken into parts (road, suburb,
  // town, county, ...). zoom=17 stops at streets, so the answer is the road rather than a building.
  const url = new URL('https://nominatim.openstreetmap.org/reverse');
  url.search = new URLSearchParams({
    format: 'jsonv2',
    lat: String(pos.lat),
    lon: String(pos.lon),
    zoom: '17', // major and minor streets
    addressdetails: '1',
    extratags: '1',
    namedetails: '1',
  }).toString();
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(6000),
  });

  if (!res.ok) throw new Error(`Nominatim ${res.status}`);

  const place = parseNominatim(await res.json());
  placeCache.set(key, place);
  return place;
}

/** Finds a place by name, e.g. "Bixby Creek Bridge" or "Times Square, New York". */
export async function geocode(query: string): Promise<Spot | undefined> {
  await nominatimTurn();

  // Nominatim's search (https://nominatim.org/release-docs/latest/api/Search/): free-form text to
  // the OpenStreetMap objects that match it, best first. Only the best match is wanted.
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ format: 'jsonv2', q: query, limit: '1' }).toString();
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(6000),
  });

  if (!res.ok) throw new Error(`Nominatim ${res.status}`);

  return parseSearch(await res.json());
}

/** Read a Nominatim `search` response into its best match, or nothing if there's no match. */
export function parseSearch(data: any): Spot | undefined {
  const first = Array.isArray(data) ? data[0] : undefined;
  if (!first) return undefined;

  // The full name runs down to the country and postcode; the first few parts say where it is.
  const label = String(first.display_name ?? first.name ?? '')
    .split(', ')
    .slice(0, 3)
    .join(', ');
  return { lat: Number(first.lat), lon: Number(first.lon), label };
}

/** Read a Nominatim `reverse` response (jsonv2, with address, extra tags and name details) into a Place. */
export function parseNominatim(data: any): Place {
  const address = data.address ?? {};
  const town = address.city ?? address.town ?? address.village ?? address.hamlet ?? address.municipality;
  const neighborhood = address.neighbourhood ?? address.suburb ?? address.quarter ?? address.city_district;

  let road: Place['road'];
  if (address.road) {
    const isTheRoad = data.category === 'highway' || data.class === 'highway';
    const wiki: string | undefined = isTheRoad ? data.extratags?.wikipedia : undefined;
    road = {
      name: address.road,
      ref: isTheRoad ? data.namedetails?.ref : undefined,
      isMajor: isTheRoad && (MAJOR_ROADS.has(data.type) || !!wiki),
      wikipedia: wiki?.startsWith('en:') ? wiki.slice(3) : undefined,
    };
  }

  const line = [address.road, neighborhood, town, address.county, address.state, address.country]
    .filter(Boolean)
    .join(', ');
  return {
    line,
    road,
    neighborhood: neighborhood !== town ? neighborhood : undefined,
    town,
    county: address.county,
    state: address.state,
    country: address.country,
  };
}

// ---------------------------------------------------------------------------------------------
// Wikipedia

/**
 * One call to the MediaWiki Action API's `query` module on English Wikipedia
 * (https://www.mediawiki.org/wiki/API:Query). It's free and needs no key, only a descriptive
 * User-Agent. formatversion=2 returns `pages` as an array rather than an object keyed by id.
 * Another module can be asked for with `action`, as `wikiParse` does.
 */
export async function wikiQuery(params: Record<string, string>): Promise<any> {
  const url = new URL(WIKI_API);
  url.search = new URLSearchParams({
    action: 'query',
    format: 'json',
    formatversion: '2',
    ...params,
  }).toString();
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(6000),
  });

  if (!res.ok) throw new Error(`Wikipedia ${res.status}`);

  return res.json();
}

/**
 * One call to the MediaWiki Action API's `parse` module on English Wikipedia
 * (https://www.mediawiki.org/wiki/API:Parsing_wikitext), for an article's sections or wikitext.
 * Undefined when there's no such article.
 */
export async function wikiParse(params: Record<string, string>): Promise<any> {
  const data = await wikiQuery({ action: 'parse', ...params });
  if (data?.error?.code === 'missingtitle') return undefined;

  if (data?.error) throw new Error(`Wikipedia: ${data.error.info ?? data.error.code}`);

  return data.parse;
}

const articleCache = new Map<string, Candidate[]>();

async function nearbyArticles(pos: LatLon, radiusM: number): Promise<Candidate[]> {
  // ~100 m grid; results are re-scored against the exact position anyway.
  const key = `${pos.lat.toFixed(3)},${pos.lon.toFixed(3)},${radiusM}`;
  let articles = articleCache.get(key);
  if (!articles) {
    // Geosearch (https://www.mediawiki.org/wiki/API:Geosearch), used as a generator: it finds the
    // articles with coordinates within the radius, nearest first, and `prop` then fetches each one's
    // coordinates, short description, size (from `info`) and whether it's a disambiguation page.
    const data = await wikiQuery({
      generator: 'geosearch',
      ggscoord: `${pos.lat}|${pos.lon}`,
      ggsradius: String(Math.min(10_000, Math.round(radiusM))), // API maximum is 10 km
      ggslimit: '50',
      prop: 'coordinates|description|info|pageprops',
      ppprop: 'disambiguation',
    });

    articles = parseGeosearch(data);
    articleCache.set(key, articles);
  }

  return articles.map((article) => ({
    ...article,
    distanceM: distanceM(pos, article.location!),
    bearing: bearingDeg(pos, article.location!),
  }));
}

/**
 * Read a Wikipedia geosearch response into candidates, skipping disambiguation pages and articles
 * without coordinates.
 * Distance and bearing are filled in later, against the traveler's exact position.
 */
export function parseGeosearch(data: any): Candidate[] {
  const pages: any[] = data?.query?.pages ?? [];
  return pages
    .filter((page) => page.coordinates?.[0] && !(page.pageprops && 'disambiguation' in page.pageprops))
    .map((page) => ({
      id: `wiki:${page.pageid}`,
      kind: 'wikipedia' as const,
      name: page.title,
      description: page.description,
      location: { lat: page.coordinates[0].lat, lon: page.coordinates[0].lon },
      articleBytes: page.length,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`,
    }));
}

/**
 * Fill in background facts for the chosen subject: its Wikipedia intro, if we can find one.
 * Area subjects (town, county, ...) carry guesses at their article titles.
 */
export async function enrich(subject: Candidate): Promise<Candidate> {
  if (subject.extract) return subject;

  // A river, lake or landform linked only to Wikidata: find its article there.
  const wikidataId =
    subject.kind === 'geography' && !subject.wikiTitles?.length && subject.id.match(WIKIDATA_ID)?.groups?.item;
  const linked = wikidataId ? await wikipediaTitleFor(wikidataId) : undefined;

  const titles = subject.kind === 'wikipedia' ? [subject.name] : linked ? [linked] : (subject.wikiTitles ?? []);

  for (const title of titles) {
    try {
      // The article's text as plain text, from the TextExtracts extension
      // (https://www.mediawiki.org/wiki/Extension:TextExtracts), following redirects so a guessed
      // title like "Metuchen, New Jersey" still finds its article.
      const data = await wikiQuery({
        titles: title,
        redirects: '1',
        prop: 'extracts|description|info|pageprops',
        ppprop: 'disambiguation',
        explaintext: '1',
        exsectionformat: 'plain',
        exchars: '6000', // intro plus some history is plenty to ground a few minutes of talk
      });

      const page = data?.query?.pages?.[0];
      if (!page || page.missing || (page.pageprops && 'disambiguation' in page.pageprops) || !page.extract) continue;

      return {
        ...subject,
        description: subject.description ?? page.description,
        extract: page.extract,
        articleBytes: subject.articleBytes ?? page.length,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replaceAll(' ', '_'))}`,
      };
    } catch (error) {
      console.warn(`Couldn't fetch Wikipedia extract for "${title}":`, error);
    }
  }

  return subject;
}
