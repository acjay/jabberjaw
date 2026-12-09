/**
 * Endpoints for trying the server's steps by hand, from a browser: each takes its inputs in the
 * URL and answers with readable JSON, so a test is a link you can edit, bookmark or share.
 * /api/inspect is a page of forms and examples for them.
 */
import type { LatLon } from '../shared/geo.ts';
import type { Candidate, ScoredCandidate, StoryEvent, StoryLength, StoryRequest, TravelMode } from '../shared/types.ts';
import { enrich, gatherSurroundings, type Place } from './context.ts';
import { buildStoryPrompt, SYSTEM_PROMPT } from './prompts.ts';
import { scoreCandidates, TUNING } from './select.ts';

const DEFAULT_RADIUS_M = 2000;

/** Wikipedia's geosearch goes no farther. */
const MAX_RADIUS_M = 10_000;

/** Meters per second assumed when none is given, so a heading counts as moving. */
const TYPICAL_SPEED: Record<TravelMode, number> = { driving: 25, walking: 1.4 };

/**
 * Asks Claude for a story: `tellStory` from story.ts. The Worker passes it in, since it needs the
 * Worker's runtime, so this module stays testable in Node.
 */
export type TellStory = (
  request: StoryRequest,
  place: Place,
  subject: Candidate,
  signal: AbortSignal,
) => AsyncIterable<StoryEvent>;

/**
 * The entry point, for any path under /api/inspect. Bad inputs answer 400 with what was wrong;
 * an unknown path answers 404.
 */
export async function handleInspect(url: URL, tellStory: TellStory): Promise<Response> {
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
      case '/api/inspect/prompt':
        return text(await prompt(url));
      case '/api/inspect/story':
        return await story(url, tellStory);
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
  const traveler = parseTraveler(url.searchParams);
  const { at, mode, heading, speed, radiusM, told, jitter } = traveler;
  const { place, scored } = await scoreAround(traveler);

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
    candidates: scored.map((candidate) => ({
      ...candidate,
      background: backgroundLink(url, at, candidate),
      prompt: inspectLink('prompt', url, candidate),
      story: inspectLink('story', url, candidate),
    })),
  };
}

/**
 * Exactly what Claude would be asked for a story here, without asking it: the system prompt and
 * the story prompt, for the top-scoring subject or the one given as id. Plain text, to read.
 */
async function prompt(url: URL): Promise<string> {
  const { place, chosen, subject, request } = await chooseSubject(url.searchParams);

  return [
    describeChoice(chosen, subject),
    '',
    '━━━━ System prompt ━━━━',
    '',
    SYSTEM_PROMPT,
    '',
    '━━━━ Story prompt ━━━━',
    '',
    buildStoryPrompt(request, place, subject),
  ].join('\n');
}

/**
 * The story itself: asks Claude, as the app would, about the top-scoring subject or the one given
 * as id, and streams the answer as plain text as it's written. Takes the same inputs as the
 * prompt. Unlike the other steps it costs a call to Claude, and needs the Worker's key.
 */
async function story(url: URL, tellStory: TellStory): Promise<Response> {
  const { place, chosen, subject, request } = await chooseSubject(url.searchParams);

  // Cancelled when the browser stops loading the page, which stops the call to Claude.
  const abort = new AbortController();
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (line: string) => controller.enqueue(encoder.encode(line));
      write(describeChoice(chosen, subject) + '\n\n');

      try {
        for await (const event of tellStory(request, place, subject, abort.signal)) {
          if (event.type === 'title') write(`━━━━ ${event.title} ━━━━\n\n`);
          else if (event.type === 'text') write(event.delta);
          else if (event.type === 'error') write(`\n\n[${event.message}]`);
        }

        write('\n');
      } catch (error) {
        if (abort.signal.aborted) return;

        console.error('[inspect story]', error);
        write(`\n\n[The story failed: ${error instanceof Error ? error.message : String(error)}]\n`);
      }

      controller.close();
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(body, {
    // nosniff, so the browser shows the text as it arrives rather than waiting to guess its type.
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * What a story here would be about, and the request the app would send for it: the top-scoring
 * subject, or the one given as id, with its Wikipedia background. Throws an InputError when
 * there's nothing to talk about, or nothing with that id.
 */
async function chooseSubject(params: URLSearchParams) {
  const traveler = parseTraveler(params);
  const { place, scored } = await scoreAround(traveler);

  const id = params.get('id');
  const chosen = id ? scored.find((candidate) => candidate.id === id) : scored[0];
  if (!chosen) throw new InputError(id ? `Nothing with id "${id}" here.` : 'Nothing nearby to talk about.');

  const subject = { ...chosen, ...(await enrich(chosen)) };

  const request: StoryRequest = {
    position: traveler.at,
    heading: traveler.heading,
    speed: traveler.speed,
    mode: traveler.mode,
    length: parseLength(params.get('length')),
    styleNotes: params.get('style') ?? undefined,
    told: traveler.told,
  };

  return { place, chosen, subject, request };
}

/** Which subject was chosen, why, and what it's grounded in: the first lines of the prompt and story views. */
function describeChoice(chosen: ScoredCandidate, subject: Candidate): string {
  return [
    `Subject: ${subject.name} (${subject.id}), score ${chosen.score.toFixed(2)}: ${chosen.why}`,
    `Grounded in: ${subject.extract ? `${subject.extract.length} characters from ${subject.url}` : 'no Wikipedia intro found'}`,
  ].join('\n');
}

/** A traveler at a point, from the URL: where, how they're moving, and what they've heard. */
function parseTraveler(params: URLSearchParams) {
  const at = parseAt(params);
  const mode = parseMode(params.get('mode'));
  const told = (params.get('told') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((subjectId) => ({ subjectId, subjectName: subjectId, title: '', at: 0 }));

  return {
    at,
    mode,
    heading: parseNumber(params, 'heading'),
    speed: parseNumber(params, 'speed') ?? TYPICAL_SPEED[mode],
    radiusM: params.get('radius') ? parseRadius(params.get('radius')) : TUNING.searchRadiusM[mode],
    told,
    // Off unless asked for, so the same link gives the same scores.
    jitter: params.get('jitter') === 'on',
  };
}

async function scoreAround(traveler: ReturnType<typeof parseTraveler>) {
  const { place, candidates } = await gatherSurroundings(traveler.at, traveler.radiusM);
  const scored = scoreCandidates(candidates, traveler, traveler.jitter ? Math.random : () => 0.5);
  return { place, scored };
}

/** The prompt or story for this candidate, with the same traveler as the current URL. */
function inspectLink(step: 'prompt' | 'story', url: URL, candidate: Candidate): string {
  const link = new URL(`/api/inspect/${step}`, url);
  link.search = url.search;
  link.searchParams.set('id', candidate.id);
  return link.toString();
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

/** How long a story to ask for: `short`, `medium` (the default) or `long`. */
export function parseLength(length: string | null): StoryLength {
  if (length == null || length === '') return 'medium';

  if (length === 'short' || length === 'medium' || length === 'long') return length;

  throw new InputError(`length=${length}: use short, medium or long.`);
}

/** Meters, defaulting to 2 km and capped at Wikipedia's 10 km. */
export function parseRadius(radius: string | null): number {
  if (radius == null || radius === '') return DEFAULT_RADIUS_M;

  const meters = Number(radius);
  if (!Number.isFinite(meters) || meters <= 0) throw new InputError(`radius=${radius} isn't a distance in meters.`);

  return Math.min(meters, MAX_RADIUS_M);
}

function text(body: string): Response {
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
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

<h2>How they score, the prompt, and the story</h2>
<p><b>Score:</b> what would be picked for a traveler here, best first, with each score's breakdown
(<code>why</code>). The knobs are <code>TUNING</code> in <code>server/select.ts</code>.</p>
<p><b>Show the prompt:</b> exactly what Claude would be asked for a story about the top pick (or
the candidate id given), without asking it. The prompts are in <code>server/prompts.ts</code>.</p>
<p><b>Tell the story:</b> asks Claude for that story, as the app would, and shows it as it's
written. This one costs a call to Claude. Each scored candidate links to its own prompt and story too.</p>
<p><b>Read it aloud:</b> tells the same story on a page that speaks it as it's written, with the
app's narrator, in this browser's voice or an OpenAI voice.</p>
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
  <label>Story length (for the prompt and story)
    <select name="length"><option>short</option><option selected>medium</option><option>long</option></select></label>
  <label>Style notes (for the prompt and story)
    <input name="style" placeholder="more humor; my kids are listening"></label>
  <label>Subject (for the prompt and story; blank for the top pick)
    <input name="id" placeholder="wiki:12345"></label>
  <button>Score</button>
  <button formaction="/api/inspect/prompt">Show the prompt</button>
  <button formaction="/api/inspect/story">Tell the story</button>
  <button formaction="/listen">Read it aloud</button>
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
