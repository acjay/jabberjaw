/**
 * Endpoints for trying the server's steps by hand, from a browser: each takes its inputs in the
 * URL and answers with readable JSON, so a test is a link you can edit, bookmark or share.
 * /api/inspect is a page of forms and examples for them.
 */
import type { LatLon } from '../shared/geo.ts';
import type { Candidate, TravelMode } from '../shared/types.ts';
import { enrich, gatherSurroundings } from './context.ts';
import { scoreCandidates, TUNING } from './select.ts';

const DEFAULT_RADIUS_M = 2000;

/** Wikipedia's geosearch goes no farther. */
const MAX_RADIUS_M = 10_000;

/** Meters per second assumed when none is given, so a heading counts as moving. */
const TYPICAL_SPEED: Record<TravelMode, number> = { driving: 25, walking: 1.4 };

/**
 * The entry point, for any path under /api/inspect. Bad inputs answer 400 with what was wrong;
 * an unknown path answers 404.
 */
export async function handleInspect(url: URL): Promise<Response> {
  try {
    switch (url.pathname) {
      case '/api/inspect':
        return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      case '/api/inspect/surroundings':
        return json(await surroundings(url));
      case '/api/inspect/background':
        return json(await background(url));
      case '/api/inspect/scores':
        return json(await scores(url));
    }

    return json({ error: 'No such endpoint. See /api/inspect.' }, 404);
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message, help: '/api/inspect' }, 400);

    throw error;
  }
}

/** What's around a point: the place (road, town, …) and every candidate, before scoring. */
async function surroundings(url: URL) {
  const at = parseAt(url.searchParams);
  const radiusM = parseRadius(url.searchParams.get('radius'));
  const started = Date.now();
  const { place, candidates } = await gatherSurroundings(at, radiusM);

  return {
    input: { at, radiusM },
    tookMs: Date.now() - started,
    place,
    candidates: candidates.map((candidate) => ({ ...candidate, background: backgroundLink(url, at, candidate) })),
  };
}

/** The background a story would be grounded in: one candidate's Wikipedia intro. */
async function background(url: URL) {
  const title = url.searchParams.get('title');
  if (title) return enrich({ id: `title:${title}`, kind: 'wikipedia', name: title });

  const id = url.searchParams.get('id');
  if (!id) throw new InputError('Give either title=<Wikipedia title>, or at=<lat>,<lon> and id=<candidate id>.');

  const at = parseAt(url.searchParams);
  const { candidates } = await gatherSurroundings(at, parseRadius(url.searchParams.get('radius')));
  const candidate = candidates.find((candidate) => candidate.id === id);
  if (!candidate) throw new InputError(`Nothing with id "${id}" near ${at.lat}, ${at.lon}.`);

  return enrich(candidate);
}

/** How the candidates around a point score for a traveler, best first: what would be picked, and why. */
async function scores(url: URL) {
  const params = url.searchParams;
  const at = parseAt(params);
  const mode = parseMode(params.get('mode'));
  const heading = parseNumber(params, 'heading');
  const speed = parseNumber(params, 'speed') ?? TYPICAL_SPEED[mode];
  const radiusM = params.get('radius') ? parseRadius(params.get('radius')) : TUNING.searchRadiusM[mode];
  const told = (params.get('told') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((subjectId) => ({ subjectId, subjectName: subjectId, title: '', at: 0 }));

  // Off unless asked for, so the same link gives the same scores.
  const jitter = params.get('jitter') === 'on';

  const { place, candidates } = await gatherSurroundings(at, radiusM);
  const scored = scoreCandidates(candidates, { heading, speed, mode, told }, jitter ? Math.random : () => 0.5);

  return {
    input: {
      at,
      mode,
      heading: heading ?? null,
      speedMps: speed,
      radiusM,
      told: told.map((entry) => entry.subjectId),
      jitter,
    },
    place: place.line,
    picked: scored[0]?.name ?? null,
    candidates: scored.map((candidate) => ({ ...candidate, background: backgroundLink(url, at, candidate) })),
  };
}

function backgroundLink(url: URL, at: LatLon, candidate: Candidate): string {
  const link = new URL('/api/inspect/background', url);
  link.search = new URLSearchParams({ at: `${at.lat},${at.lon}`, id: candidate.id }).toString();
  return link.toString();
}

class InputError extends Error {}

/** A point, from `at=<lat>,<lon>` (as maps copy coordinates) or from `lat` and `lon`. */
export function parseAt(params: URLSearchParams): LatLon {
  const [lat, lon] = params.has('at')
    ? params
        .get('at')!
        .split(',')
        .map((part) => Number(part.trim()))
    : [Number(params.get('lat') ?? NaN), Number(params.get('lon') ?? NaN)];

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new InputError('Give a point as at=<lat>,<lon>, e.g. at=36.3715,-121.9018.');
  }

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new InputError(`${lat}, ${lon} isn't on the globe.`);

  return { lat, lon };
}

/** How the traveler is getting around, `driving` (the default) or `walking`. */
export function parseMode(mode: string | null): TravelMode {
  if (mode == null || mode === '' || mode === 'driving') return 'driving';

  if (mode === 'walking') return 'walking';

  throw new InputError(`mode=${mode}: use driving or walking.`);
}

/** An optional number parameter, e.g. heading=180 (degrees from north) or speed=25 (meters a second). */
export function parseNumber(params: URLSearchParams, name: string): number | undefined {
  const value = params.get(name);
  if (value == null || value === '') return undefined;

  const number = Number(value);
  if (!Number.isFinite(number)) throw new InputError(`${name}=${value} isn't a number.`);

  return number;
}

/** Meters, defaulting to 2 km and capped at Wikipedia's 10 km. */
export function parseRadius(radius: string | null): number {
  if (radius == null || radius === '') return DEFAULT_RADIUS_M;

  const meters = Number(radius);
  if (!Number.isFinite(meters) || meters <= 0) throw new InputError(`radius=${radius} isn't a distance in meters.`);

  return Math.min(meters, MAX_RADIUS_M);
}

function json(data: unknown, status = 200): Response {
  // Indented, to read in a browser.
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

const EXAMPLES: [string, string][] = [
  ['Bixby Creek Bridge, Highway 1', '36.3715,-121.9018'],
  ['Times Square, New York', '40.758,-73.9855'],
  ['Downtown Metuchen, NJ', '40.5432,-74.3632'],
  ['Route 66 in Williams, AZ', '35.2495,-112.191'],
];

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Jabberjaw: inspect</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; color-scheme: light dark; }
  form { display: grid; gap: 0.5rem; margin: 1rem 0 2rem; }
  label { display: grid; gap: 0.2rem; }
  input, select, button { font: inherit; padding: 0.4rem; }
  code { font-size: 0.9em; }
</style>
</head>
<body>
<h1>Inspect</h1>
<p>Each form opens a JSON answer whose URL holds its inputs: edit the URL to try another, or keep it as a link.</p>

<h2>What's around a point</h2>
<p>The place (road, neighborhood, town, county, state) from OpenStreetMap, and the Wikipedia articles
nearby, merged into candidates: everything the narrator could talk about, before scoring. Each
candidate links to its background.</p>
<form action="/api/inspect/surroundings">
  <label>Coordinates (latitude, longitude, as maps copy them)
    <input name="at" required placeholder="36.3715, -121.9018"></label>
  <label>Radius in meters (Wikipedia's maximum is 10,000)
    <input name="radius" type="number" min="1" max="10000" value="${DEFAULT_RADIUS_M}"></label>
  <button>Look around</button>
</form>
<p>Or try:</p>
<ul>
${EXAMPLES.map(([name, at]) => `  <li><a href="/api/inspect/surroundings?at=${at}">${name}</a></li>`).join('\n')}
</ul>

<h2>How they score</h2>
<p>What would be picked for a traveler here, best first, with each score's breakdown (<code>why</code>).
The knobs are <code>TUNING</code> in <code>server/select.ts</code>.</p>
<form action="/api/inspect/scores">
  <label>Coordinates
    <input name="at" required placeholder="36.3715, -121.9018"></label>
  <label>Traveling
    <select name="mode"><option>driving</option><option>walking</option></select></label>
  <label>Heading (what's ahead scores higher)
    <select name="heading">
      <option value="">None</option>
${['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'].map((name, index) => `      <option value="${index * 45}">${name}</option>`).join('\n')}
    </select></label>
  <label>Speed in meters a second (blank for typical: 25 driving, 1.4 walking)
    <input name="speed" type="number" step="any" min="0"></label>
  <label>Already told (candidate ids, comma-separated)
    <input name="told" placeholder="wiki:12345, place:town:Carmel-by-the-Sea"></label>
  <label><span><input name="jitter" type="checkbox" value="on"> Random jitter, as in the app (off: the same link gives the same scores)</span></label>
  <button>Score</button>
</form>

<h2>Background for a subject</h2>
<p>The Wikipedia intro a story about it would be grounded in.</p>
<form action="/api/inspect/background">
  <label>Wikipedia title
    <input name="title" required placeholder="Bixby Creek Bridge"></label>
  <button>Fetch</button>
</form>
</body>
</html>
`;
