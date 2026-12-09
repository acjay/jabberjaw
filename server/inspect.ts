/**
 * Routes for trying the server's steps by hand: each takes its inputs in the URL and answers with
 * JSON (or the prompt as plain text), so a test is a link you can edit, bookmark or share. They're
 * described in the OpenAPI spec, so the explorer at /api/inspect lists them with forms to try them.
 */
import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import type { LatLon } from '../shared/geo.ts';
import type { Candidate, StoryRequest, TravelMode } from '../shared/types.ts';
import { enrich, gatherSurroundings } from './context.ts';
import { buildStoryPrompt, SYSTEM_PROMPT } from './prompts.ts';
import {
  At,
  CandidateSchema,
  ErrorSchema,
  Length,
  LatLonSchema,
  Mode,
  PlaceSchema,
  Radius,
  ScoredCandidateSchema,
  ToldIds,
} from './schemas.ts';
import { scoreCandidates, TUNING } from './select.ts';

const TAG = 'Try the steps';

const DEFAULT_RADIUS_M = 2000;

/** Meters per second assumed when none is given, so a heading counts as moving. */
const TYPICAL_SPEED: Record<TravelMode, number> = { driving: 25, walking: 1.4 };

/** Places worth trying, offered as examples of the `at` parameter. */
const EXAMPLE_POINTS = {
  bixby: { summary: 'Bixby Creek Bridge, Highway 1', value: '36.3715,-121.9018' },
  timesSquare: { summary: 'Times Square, New York', value: '40.758,-73.9855' },
  metuchen: { summary: 'Downtown Metuchen, NJ', value: '40.5432,-74.3632' },
  williams: { summary: 'Route 66 in Williams, AZ', value: '35.2495,-112.191' },
};

const AtParameter = At.openapi({ param: { name: 'at', in: 'query', examples: EXAMPLE_POINTS } });

/** A traveler at a point: where, how they're moving, and what they've heard. */
const TravelerQuery = z.object({
  at: AtParameter,
  mode: Mode.default('driving'),
  heading: z.coerce.number().min(0).max(360).optional().openapi({ description: 'Degrees from north.', example: 180 }),
  speed: z.coerce
    .number()
    .min(0)
    .optional()
    .openapi({ description: 'Meters a second. Defaults to 25 driving or 1.4 walking.' }),
  radius: Radius.optional().openapi({ description: 'Meters to search. Defaults to 8 km driving or 600 m walking.' }),
  told: ToldIds.optional(),
  jitter: z
    .enum(['on', 'off'])
    .default('off')
    .openapi({ description: 'Random spread in the scores. Off, so the same link gives the same scores.' }),
});

type Traveler = z.infer<typeof TravelerQuery>;

const badRequest = {
  description: "Something in the request wasn't valid",
  content: { 'application/json': { schema: ErrorSchema } },
};

// ---------------------------------------------------------------------------------------------
// Routes

const surroundingsRoute = createRoute({
  method: 'get',
  path: '/api/inspect/surroundings',
  tags: [TAG],
  summary: "What's around a point",
  description: 'The place (road, town, …) and every candidate subject, before scoring.',
  request: { query: z.object({ at: AtParameter, radius: Radius.default(DEFAULT_RADIUS_M) }) },
  responses: {
    200: {
      description: 'The place and its candidates',
      content: {
        'application/json': {
          schema: z.object({
            input: z.object({ at: LatLonSchema, radiusM: z.number() }),
            tookMs: z.number(),
            place: PlaceSchema,
            candidates: z.array(CandidateSchema.extend({ background: z.string() })),
          }),
        },
      },
    },
    400: badRequest,
  },
});

const backgroundRoute = createRoute({
  method: 'get',
  path: '/api/inspect/background',
  tags: [TAG],
  summary: 'The background a story would be grounded in',
  description: "One candidate's Wikipedia intro: give a Wikipedia `title`, or a point and a candidate's `id` there.",
  request: {
    query: z.object({
      title: z.string().optional().openapi({ example: 'Bixby Creek Bridge' }),
      at: AtParameter.optional(),
      id: z
        .string()
        .optional()
        .openapi({ description: 'A candidate id from the surroundings, e.g. place:town:Metuchen.' }),
      radius: Radius.default(DEFAULT_RADIUS_M),
    }),
  },
  responses: {
    200: {
      description: 'The candidate, with its background',
      content: { 'application/json': { schema: CandidateSchema } },
    },
    400: badRequest,
  },
});

const scoresRoute = createRoute({
  method: 'get',
  path: '/api/inspect/scores',
  tags: [TAG],
  summary: 'How the candidates score for a traveler',
  description: 'Best first: what would be picked, and why.',
  request: { query: TravelerQuery },
  responses: {
    200: {
      description: 'The scored candidates',
      content: {
        'application/json': {
          schema: z.object({
            input: z.object({
              at: LatLonSchema,
              mode: Mode,
              heading: z.number().nullable(),
              speedMps: z.number(),
              radiusM: z.number(),
              told: z.array(z.string()),
              jitter: z.boolean(),
            }),
            place: z.string(),
            picked: z.string().nullable(),
            candidates: z.array(ScoredCandidateSchema.extend({ background: z.string(), prompt: z.string() })),
          }),
        },
      },
    },
    400: badRequest,
  },
});

const promptRoute = createRoute({
  method: 'get',
  path: '/api/inspect/prompt',
  tags: [TAG],
  summary: 'What Claude would be asked, without asking it',
  description: 'The system prompt and the story prompt, for the top-scoring subject or the one given as `id`.',
  request: {
    query: TravelerQuery.extend({
      id: z.string().optional().openapi({ description: 'A candidate id. Defaults to the top-scoring one.' }),
      length: Length.default('medium'),
      style: z.string().optional().openapi({ description: 'Style notes, as the listener would give them.' }),
    }),
  },
  responses: {
    200: { description: 'The prompts, to read', content: { 'text/plain': { schema: z.string() } } },
    400: badRequest,
  },
});

/** The entry point: adds the inspect routes to the app. */
export function addInspectRoutes(app: OpenAPIHono) {
  app.openapi(surroundingsRoute, async (context) => {
    const { at, radius } = context.req.valid('query');
    const started = Date.now();
    const { place, candidates } = await gatherSurroundings(at, radius);

    return context.json(
      {
        input: { at, radiusM: radius },
        tookMs: Date.now() - started,
        place,
        candidates: candidates.map((candidate) => ({
          ...candidate,
          background: backgroundLink(context.req.url, at, candidate),
        })),
      },
      200,
    );
  });

  app.openapi(backgroundRoute, async (context) => {
    const { title, at, id, radius } = context.req.valid('query');
    if (title) return context.json(await enrich({ id: `title:${title}`, kind: 'wikipedia', name: title }), 200);

    if (!at || !id) throw badInput('Give either title=<Wikipedia title>, or at=<lat>,<lon> and id=<candidate id>.');

    const { candidates } = await gatherSurroundings(at, radius);
    const candidate = candidates.find((candidate) => candidate.id === id);
    if (!candidate) throw badInput(`Nothing with id "${id}" near ${at.lat}, ${at.lon}.`);

    return context.json(await enrich(candidate), 200);
  });

  app.openapi(scoresRoute, async (context) => {
    const traveler = context.req.valid('query');
    const { radius, place, scored } = await scoreAround(traveler);

    return context.json(
      {
        input: {
          at: traveler.at,
          mode: traveler.mode,
          heading: traveler.heading ?? null,
          speedMps: speedOf(traveler),
          radiusM: radius,
          told: (traveler.told ?? []).map((told) => told.subjectId),
          jitter: traveler.jitter === 'on',
        },
        place: place.line,
        picked: scored[0]?.name ?? null,
        candidates: scored.map((candidate) => ({
          ...candidate,
          background: backgroundLink(context.req.url, traveler.at, candidate),
          prompt: promptLink(context.req.url, candidate),
        })),
      },
      200,
    );
  });

  app.openapi(promptRoute, async (context) => {
    const query = context.req.valid('query');
    const { place, scored } = await scoreAround(query);

    const chosen = query.id ? scored.find((candidate) => candidate.id === query.id) : scored[0];
    if (!chosen) throw badInput(query.id ? `Nothing with id "${query.id}" here.` : 'Nothing nearby to talk about.');

    const subject = await enrich(chosen);

    const request: StoryRequest = {
      position: query.at,
      heading: query.heading,
      speed: speedOf(query),
      mode: query.mode,
      length: query.length,
      styleNotes: query.style,
      told: query.told ?? [],
    };

    const grounding = subject.extract
      ? `${subject.extract.length} characters from ${subject.url}`
      : 'no Wikipedia intro found';

    return context.text(
      [
        `Subject: ${subject.name} (${subject.id}), score ${chosen.score.toFixed(2)}: ${chosen.why}`,
        `Grounded in: ${grounding}`,
        '',
        '━━━━ System prompt ━━━━',
        '',
        SYSTEM_PROMPT,
        '',
        '━━━━ Story prompt ━━━━',
        '',
        buildStoryPrompt(request, place, subject),
      ].join('\n'),
      200,
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** A 400 that says what was wrong: the app's error handler turns it into JSON. */
export function badInput(message: string) {
  return new HTTPException(400, { message });
}

function speedOf(traveler: Traveler): number {
  return traveler.speed ?? TYPICAL_SPEED[traveler.mode];
}

/** Scores the candidates around a traveler, with jitter only if they asked for it. */
async function scoreAround(traveler: Traveler) {
  const radius = traveler.radius ?? TUNING.searchRadiusM[traveler.mode];
  const { place, candidates } = await gatherSurroundings(traveler.at, radius);

  const random = traveler.jitter === 'on' ? Math.random : () => 0.5;
  const request = {
    mode: traveler.mode,
    heading: traveler.heading,
    speed: speedOf(traveler),
    told: traveler.told ?? [],
  };
  const scored = scoreCandidates(candidates, request, random);

  return { radius, place, scored };
}

/** The prompt for this candidate, with the same traveler as the current URL. */
function promptLink(requestUrl: string, candidate: Candidate): string {
  const link = new URL('/api/inspect/prompt', requestUrl);
  link.search = new URL(requestUrl).search;
  link.searchParams.set('id', candidate.id);
  return link.toString();
}

/** The background for this candidate, around the same point. */
function backgroundLink(requestUrl: string, at: LatLon, candidate: Candidate): string {
  const link = new URL('/api/inspect/background', requestUrl);
  link.search = new URLSearchParams({ at: `${at.lat},${at.lon}`, id: candidate.id }).toString();
  return link.toString();
}
