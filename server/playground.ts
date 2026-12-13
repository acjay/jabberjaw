/**
 * Routes for trying the server's steps by hand: each takes its inputs in the URL and answers with
 * JSON (or the prompt as plain text), so a test is a link you can edit, bookmark or share. They're
 * described in the OpenAPI spec, so the playground at /api/playground lists them with forms to try them.
 */
import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { AppEnv } from './api.ts';
import { HTTPException } from 'hono/http-exception';
import type { LatLon } from '../shared/geo.ts';
import { describeConfig } from '../shared/models.ts';
import type { Candidate, ScoredCandidate, StoryRequest, StoryUsage, TravelMode } from '../shared/types.ts';
import { enrich, gatherSurroundings, type Place } from './context.ts';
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
  StoryEffort,
  StoryModel,
  ToldIds,
} from './schemas.ts';
import { scoreCandidates, TUNING } from './select.ts';
import type { Person } from './identity.ts';
import { charge, overLimit } from './limits.ts';
import { tellStory } from './story.ts';
import { speak } from './speech-cache.ts';
import { speechCostUsd, TTS_VOICES, isTtsAvailable } from './tts.ts';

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
  path: '/api/playground/surroundings',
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
  path: '/api/playground/background',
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
  path: '/api/playground/scores',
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
              isJittered: z.boolean(),
            }),
            place: z.string(),
            picked: z.string().nullable(),
            candidates: z.array(
              ScoredCandidateSchema.extend({ background: z.string(), prompt: z.string(), story: z.string() }),
            ),
          }),
        },
      },
    },
    400: badRequest,
  },
});

/** A traveler, and what to tell them a story about and how: the inputs to a story. */
const StoryQuery = TravelerQuery.extend({
  id: z.string().optional().openapi({ description: 'A candidate id. Defaults to the top-scoring one.' }),
  length: Length.default('medium'),
  style: z.string().optional().openapi({ description: 'Style notes, as the listener would give them.' }),
  model: StoryModel.optional(),
  effort: StoryEffort.optional(),
});

type StoryInputs = z.infer<typeof StoryQuery>;

const promptRoute = createRoute({
  method: 'get',
  path: '/api/playground/prompt',
  tags: [TAG],
  summary: 'What Claude would be asked, without asking it',
  description: 'The system prompt and the story prompt, for the top-scoring subject or the one given as `id`.',
  request: { query: StoryQuery },
  responses: {
    200: { description: 'The prompts, to read', content: { 'text/plain': { schema: z.string() } } },
    400: badRequest,
  },
});

const storyRoute = createRoute({
  method: 'get',
  path: '/api/playground/story',
  tags: [TAG],
  summary: 'The story itself, from Claude',
  description:
    'Asks Claude, as the app would, for a story about the top-scoring subject or the one given as `id`, and ' +
    'streams it as plain text as it is written. Takes the same inputs as the prompt. Unlike the other steps, ' +
    'it costs a call to Claude, and its last line says how much. `model` and `effort` choose how it is told. To hear it spoken as it is written, open the same inputs at `/listen`, e.g. ' +
    '[/listen?at=36.3715,-121.9018&heading=180&length=short](/listen?at=36.3715,-121.9018&heading=180&length=short).',
  request: { query: StoryQuery },
  responses: {
    // Declared without a schema, since the story streams: see the story route in api.ts.
    200: { description: 'The chosen subject, then the story as it is written, as plain text' },
    400: badRequest,
    429: { description: "Today's limit is used up", content: { 'application/json': { schema: ErrorSchema } } },
  },
});

const speechRoute = createRoute({
  method: 'get',
  path: '/api/playground/speech',
  tags: [TAG],
  summary: 'Hear some text in an OpenAI voice',
  description:
    'The same speech as `POST /api/tts`, with its inputs in the URL, so the playground can play it. Kept like the ' +
    "app's speech, so the same words in the same voice are paid for once. Only when server speech is set up.",
  request: {
    query: z.object({
      text: z.string().trim().min(1).max(4000).openapi({ example: 'Welcome to Jabberjaw!' }),
      voice: z.enum(TTS_VOICES).default('ash'),
    }),
  },
  responses: {
    200: { description: 'The speech', content: { 'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) } } },
    400: badRequest,
    404: { description: "Server speech isn't set up", content: { 'application/json': { schema: ErrorSchema } } },
    429: {
      description: "Today's limit is used up, and this wasn't spoken before",
      content: { 'application/json': { schema: ErrorSchema } },
    },
    502: { description: 'OpenAI failed', content: { 'application/json': { schema: ErrorSchema } } },
  },
});

/** The entry point: adds the playground routes to the app. */
export function addPlaygroundRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(speechRoute, async (context) => {
    if (!isTtsAvailable()) return context.json({ error: "Server speech isn't set up.", help: '/api/playground' }, 404);

    const { text, voice } = context.req.valid('query');
    const person = context.get('person');
    const keep = (work: Promise<unknown>) => context.executionCtx.waitUntil(work);
    const refusal = await overLimit(person);
    const speech = await speak(text, voice, keep, { onlySaved: !!refusal });
    if (!speech && refusal) return context.json({ error: refusal, help: '/api/playground' }, 429);
    if (!speech) return context.json({ error: 'Speech failed.', help: '/api/playground' }, 502);

    if (!speech.isCached) charge(keep, person, 'speech', speechCostUsd(text));

    // Cacheable for a while, so the player's second fetch of this URL needn't ask for it again.
    return new Response(speech.audio, {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'private, max-age=600',
        'X-Speech-Cache': speech.isCached ? 'hit' : 'miss',
      },
    });
  });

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
          isJittered: traveler.jitter === 'on',
        },
        place: place.line,
        picked: scored[0]?.name ?? null,
        candidates: scored.map((candidate) => ({
          ...candidate,
          background: backgroundLink(context.req.url, traveler.at, candidate),
          prompt: playgroundLink('prompt', context.req.url, candidate),
          story: playgroundLink('story', context.req.url, candidate),
        })),
      },
      200,
    );
  });

  app.openapi(promptRoute, async (context) => {
    const { place, chosen, subject, request } = await chooseSubject(context.req.valid('query'));

    return context.text(
      [
        describeChoice(chosen, subject),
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

  app.openapi(storyRoute, async (context) => {
    const person = context.get('person');
    const refusal = await overLimit(person);
    if (refusal) return context.json({ error: refusal, help: '/api/playground' }, 429);

    const { place, chosen, subject, request } = await chooseSubject(context.req.valid('query'));
    const keep = (work: Promise<unknown>) => context.executionCtx.waitUntil(work);

    // nosniff, so the browser shows the text as it arrives rather than waiting to guess its type.
    return context.body(storyText(request, place, chosen, subject, person, keep), 200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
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

/**
 * What a story here would be about, and the request the app would send for it: the top-scoring
 * subject, or the one given as id, with its Wikipedia background. Throws a 400 when there's
 * nothing to talk about, or nothing with that id.
 */
async function chooseSubject(query: StoryInputs) {
  const { place, scored } = await scoreAround(query);

  const chosen = query.id ? scored.find((candidate) => candidate.id === query.id) : scored[0];
  if (!chosen) throw badInput(query.id ? `Nothing with id "${query.id}" here.` : 'Nothing nearby to talk about.');

  const subject = { ...chosen, ...(await enrich(chosen)) };

  const request: StoryRequest = {
    position: query.at,
    heading: query.heading,
    speed: speedOf(query),
    mode: query.mode,
    length: query.length,
    styleNotes: query.style,
    told: query.told ?? [],
    model: query.model,
    effort: query.effort,
  };

  return { place, chosen, subject, request };
}

/** Which subject was chosen, why, and what it's grounded in: the first lines of the prompt and story. */
function describeChoice(chosen: ScoredCandidate, subject: Candidate): string {
  const grounding = subject.extract
    ? `${subject.extract.length} characters from ${subject.url}`
    : 'no Wikipedia intro found';

  return `Subject: ${subject.name} (${subject.id}), score ${chosen.score.toFixed(2)}: ${chosen.why}\nGrounded in: ${grounding}`;
}

/** The story as plain text, streamed as Claude writes it. Cancelling the stream stops the call to Claude. */
function storyText(
  request: StoryRequest,
  place: Place,
  chosen: ScoredCandidate,
  subject: Candidate,
  person: Person,
  keep: (work: Promise<unknown>) => void,
): ReadableStream<Uint8Array> {
  const abort = new AbortController();
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (line: string) => controller.enqueue(encoder.encode(line));
      let usage: StoryUsage | undefined;
      write(describeChoice(chosen, subject) + '\n\n');

      try {
        for await (const event of tellStory(request, place, subject, abort.signal)) {
          if (event.type === 'title') write(`━━━━ ${event.title} ━━━━\n\n`);
          else if (event.type === 'text') write(event.delta);
          else if (event.type === 'error') write(`\n\n[${event.message}]`);
          else if (event.type === 'usage') {
            usage = event.usage;
            charge(keep, person, 'story', usage.costUsd ?? 0);
          }
        }

        write('\n');
        if (usage) write(`\n${describeUsage(usage)}\n`);
      } catch (error) {
        if (abort.signal.aborted) return;

        console.error('[playground story]', error);
        write(`\n\n[The story failed: ${error instanceof Error ? error.message : String(error)}]\n`);
      }

      controller.close();
    },
    cancel() {
      abort.abort();
    },
  });
}

/** What a story took, as the last line of the playground's story, e.g. "[Cost: Opus 5.5, low effort: …]". */
export function describeUsage(usage: StoryUsage): string {
  const served = usage.servedBy !== usage.model ? `, answered by ${usage.servedBy}` : '';
  const cost = usage.costUsd === undefined ? 'cost unknown' : `about $${usage.costUsd.toFixed(4)}`;
  return `[Cost: ${describeConfig(usage)}${served}: ${usage.inputTokens} tokens in, ${usage.outputTokens} out, ${cost}]`;
}

/** The prompt or story for this candidate, with the same traveler as the current URL. */
function playgroundLink(step: 'prompt' | 'story', requestUrl: string, candidate: Candidate): string {
  const link = new URL(`/api/playground/${step}`, requestUrl);
  link.search = new URL(requestUrl).search;
  link.searchParams.set('id', candidate.id);
  return link.toString();
}

/** The background for this candidate, around the same point. */
function backgroundLink(requestUrl: string, at: LatLon, candidate: Candidate): string {
  const link = new URL('/api/playground/background', requestUrl);
  link.search = new URLSearchParams({ at: `${at.lat},${at.lon}`, id: candidate.id }).toString();
  return link.toString();
}
