/**
 * Every /api route, declared with its inputs and outputs, so requests are validated before they
 * reach a handler and the whole API is described in an OpenAPI spec (/api/openapi.json). The
 * playground at /api/playground is Swagger UI on that spec: it lists every route, with forms to try it.
 */
import { swaggerUI } from '@hono/swagger-ui';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { HTTPException } from 'hono/http-exception';
import type { StoredTrip, StoryEvent, StoryRequest } from '../shared/types.ts';
import { addAndroidRoutes } from './android.ts';
import { enrich, gatherSurroundings, geocode } from './context.ts';
import { findArea } from './area.ts';
import { tripsAsMarkdown } from './export.ts';
import {
  getTrip,
  getTrips,
  historyAvailable,
  listTrips,
  recordSpeech,
  saveFeedback,
  startTrip,
  updateTrip,
} from './history.ts';
import { addPlaygroundRoutes } from './playground.ts';
import { findRoute } from './route.ts';
import {
  Id,
  StoredTripSchema,
  FeedbackInputSchema,
  FeedbackSchema,
  TripStartSchema,
  TripSummarySchema,
  TripUpdateSchema,
  AreaKindSchema,
  AreaSchema,
  At,
  CapabilitiesSchema,
  describeIssues,
  ErrorSchema,
  Mode,
  RouteSchema,
  SpotSchema,
  StoryRequestSchema,
} from './schemas.ts';
import { scoreCandidates, TUNING } from './select.ts';
import { defaultStoryConfig, tellStory } from './story.ts';
import { EFFORTS, STORY_MODELS } from '../shared/models.ts';
import { speak } from './speech-cache.ts';
import { speechCostUsd, TTS_VOICES, ttsAvailable } from './tts.ts';

const TAG = 'The app';

/** Where to look when a request isn't right. */
const HELP = '/api/playground';

/**
 * The entry point: the Worker hands it every /api request. A request that fails its schema
 * answers 400 with what was wrong, as does a handler's `badInput`; an unknown path answers 404.
 */
export const api = new OpenAPIHono({
  defaultHook: (result, context) => {
    if (!result.success) return context.json({ error: describeIssues(result.error), help: HELP }, 400);
  },
});

api.onError((error, context) => {
  if (error instanceof HTTPException && error.status < 500) {
    return context.json({ error: error.message, help: HELP }, error.status);
  }

  console.error('[api]', error);
  return context.json({ error: 'Something went wrong on the server.', help: HELP }, 500);
});

api.notFound((context) => context.json({ error: 'No such endpoint.', help: HELP }, 404));

// ---------------------------------------------------------------------------------------------
// The app's own routes

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/health',
    tags: [TAG],
    summary: 'Whether a deployment is up and its Worker is answering',
    responses: {
      200: { description: 'Up', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } },
    },
  }),
  (context) => context.json({ ok: true as const }, 200),
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/capabilities',
    tags: [TAG],
    summary: 'What this deployment can do',
    description:
      'Which optional features work here, which depends on its keys and settings. The app asks once at start, to ' +
      'offer only what works: the models and effort levels a story can be told with, and whether it can speak in ' +
      'OpenAI voices.',
    responses: {
      200: { description: 'What it can do', content: { 'application/json': { schema: CapabilitiesSchema } } },
    },
  }),
  (context) => {
    const { model, effort } = defaultStoryConfig();
    const story = {
      models: STORY_MODELS.map(({ id, label }) => ({ id, label })),
      efforts: [...EFFORTS],
      defaultModel: model,
      defaultEffort: effort,
    };
    return context.json(
      { story, voice: { server: ttsAvailable(), serverVoices: TTS_VOICES }, history: historyAvailable() },
      200,
    );
  },
);

api.openapi(
  createRoute({
    method: 'post',
    path: '/api/story',
    tags: [TAG],
    summary: 'Pick a subject near the traveler and tell a story about it',
    description:
      'Streams newline-delimited JSON events: the scored candidates, the chosen subject, the title, the text as it ' +
      'arrives, then what it took and cost. Asks Claude, so it costs a little each time: `model` and `effort` choose ' +
      "how, and default to the deployment's settings.",
    request: { body: { required: true, content: { 'application/json': { schema: StoryRequestSchema } } } },
    responses: {
      // The media type goes in the description: the library treats any media type with "json" in
      // its name as one JSON document, which the stream isn't.
      200: { description: 'The story, as application/x-ndjson: one JSON event a line' },
      400: { description: 'Not a valid story request', content: { 'application/json': { schema: ErrorSchema } } },
    },
  }),
  (context) =>
    context.body(storyStream(context.req.valid('json')), 200, {
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-store',
    }),
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/geocode',
    tags: [TAG],
    summary: 'Where a place is, by name',
    description: "For trying the app at a spot of the listener's choosing.",
    request: { query: z.object({ q: z.string().trim().min(1).openapi({ example: 'Bixby Creek Bridge' }) }) },
    responses: {
      200: { description: 'The best match', content: { 'application/json': { schema: SpotSchema } } },
      400: { description: 'No place given', content: { 'application/json': { schema: ErrorSchema } } },
      404: { description: 'No match', content: { 'application/json': { schema: ErrorSchema } } },
      502: { description: 'The geocoder failed', content: { 'application/json': { schema: ErrorSchema } } },
    },
  }),
  async (context) => {
    const { q: query } = context.req.valid('query');

    try {
      const spot = await geocode(query);
      if (!spot) return context.json({ error: `Couldn't find "${query}".`, help: HELP }, 404);

      return context.json(spot, 200);
    } catch (error) {
      console.error('[geocode]', error);
      return context.json({ error: 'Geocoding failed.', help: HELP }, 502);
    }
  },
);

// ---------------------------------------------------------------------------------------------
// Past trips: the app starts a trip and adds to it as it goes; the server keeps its stories.

const NO_HISTORY = { error: 'This deployment has no database for past trips.', help: HELP };
const Unavailable = { description: 'No database here', content: { 'application/json': { schema: ErrorSchema } } };

api.openapi(
  createRoute({
    method: 'post',
    path: '/api/trips',
    tags: [TAG],
    summary: 'Start keeping a trip',
    description: 'The app calls this when a trip starts. Stories asked for with its id (tripId) are kept with it.',
    request: { body: { required: true, content: { 'application/json': { schema: TripStartSchema } } } },
    responses: {
      201: { description: 'Kept', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } },
      400: { description: 'Not a valid trip', content: { 'application/json': { schema: ErrorSchema } } },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    await startTrip(context.req.valid('json'));
    return context.json({ ok: true as const }, 201);
  },
);

api.openapi(
  createRoute({
    method: 'patch',
    path: '/api/trips/{id}',
    tags: [TAG],
    summary: 'Add to a trip',
    description: "Where it's been (the whole trail so far), where each story was told, and when it ended.",
    request: {
      params: z.object({ id: Id }),
      body: { required: true, content: { 'application/json': { schema: TripUpdateSchema } } },
    },
    responses: {
      200: { description: 'Kept', content: { 'application/json': { schema: z.object({ ok: z.literal(true) }) } } },
      400: { description: 'Not a valid update', content: { 'application/json': { schema: ErrorSchema } } },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    await updateTrip(context.req.valid('param').id, context.req.valid('json'));
    return context.json({ ok: true as const }, 200);
  },
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/trips',
    tags: [TAG],
    summary: 'Past trips, newest first',
    responses: {
      200: { description: 'The trips', content: { 'application/json': { schema: z.array(TripSummarySchema) } } },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    return context.json(await listTrips(), 200);
  },
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/trips/{id}',
    tags: [TAG],
    summary: 'A past trip, with its trail and every story asked for on it',
    description:
      'Each story has what was asked for, the prompt Claude was sent, its text, what it took and cost, and where it ' +
      'was told. Stories asked for ahead of time and then dropped are there too, marked as not played.',
    request: { params: z.object({ id: Id }) },
    responses: {
      200: { description: 'The trip', content: { 'application/json': { schema: StoredTripSchema } } },
      404: { description: 'No such trip', content: { 'application/json': { schema: ErrorSchema } } },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    const trip = await getTrip(context.req.valid('param').id);
    if (!trip) return context.json({ error: 'No such trip.', help: HELP }, 404);

    return context.json(trip, 200);
  },
);

for (const kind of ['story', 'trip'] as const) {
  api.openapi(
    createRoute({
      method: 'put',
      path: kind === 'story' ? '/api/stories/{id}/feedback' : '/api/trips/{id}/feedback',
      tags: [TAG],
      summary: `What you thought of a ${kind}`,
      description: 'A thumbs up or down, and a note. Replaces what was said before: a missing field is cleared.',
      request: {
        params: z.object({ id: Id }),
        body: { required: true, content: { 'application/json': { schema: FeedbackInputSchema } } },
      },
      responses: {
        200: { description: 'Kept', content: { 'application/json': { schema: FeedbackSchema } } },
        400: { description: 'Not valid feedback', content: { 'application/json': { schema: ErrorSchema } } },
        404: { description: `No such ${kind}`, content: { 'application/json': { schema: ErrorSchema } } },
        503: Unavailable,
      },
    }),
    async (context) => {
      if (!historyAvailable()) return context.json(NO_HISTORY, 503);

      const saved = await saveFeedback(kind, context.req.valid('param').id, context.req.valid('json'));
      if (!saved) return context.json({ error: `No such ${kind}.`, help: HELP }, 404);

      return context.json(saved, 200);
    },
  );
}

const ExportFormat = z.object({
  format: z
    .enum(['json', 'markdown'])
    .default('json')
    .openapi({ description: 'JSON, everything as kept; or Markdown, to read or paste into a conversation.' }),
});

/** An export, as a file to download. */
function download(trips: StoredTrip[], format: 'json' | 'markdown', name: string): Response {
  const markdown = format === 'markdown';
  return new Response(markdown ? tripsAsMarkdown(trips) : JSON.stringify(trips, null, 2), {
    headers: {
      'Content-Type': markdown ? 'text/markdown; charset=utf-8' : 'application/json',
      'Content-Disposition': `attachment; filename="${name}.${markdown ? 'md' : 'json'}"`,
    },
  });
}

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/trips/{id}/export',
    tags: [TAG],
    summary: 'A past trip, as a file to download',
    description: 'Everything kept about the trip and its stories, with your feedback.',
    request: { params: z.object({ id: Id }), query: ExportFormat },
    responses: {
      200: { description: 'The trip, as JSON (an array of one trip) or Markdown' },
      404: { description: 'No such trip', content: { 'application/json': { schema: ErrorSchema } } },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    const { id } = context.req.valid('param');
    const trip = await getTrip(id);
    if (!trip) return context.json({ error: 'No such trip.', help: HELP }, 404);

    return download([trip], context.req.valid('query').format, `jabberjaw-trip-${id.slice(0, 8)}`);
  },
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/export',
    tags: [TAG],
    summary: 'Every past trip, as a file to download',
    description: 'The latest 500 trips in full, newest first, with your feedback.',
    request: { query: ExportFormat },
    responses: {
      200: { description: 'The trips, as JSON or Markdown' },
      503: Unavailable,
    },
  }),
  async (context) => {
    if (!historyAvailable()) return context.json(NO_HISTORY, 503);

    const day = new Date().toISOString().slice(0, 10);
    return download(await getTrips(), context.req.valid('query').format, `jabberjaw-trips-${day}`);
  },
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/area',
    tags: [TAG],
    summary: "An area's outline",
    description:
      'For showing on a map what a story about a town, county, neighborhood, state or road was about: the outline ' +
      'OpenStreetMap has for the area of that kind and name around a point.',
    request: {
      query: z.object({
        at: At.openapi({ param: { name: 'at', in: 'query' }, example: '40.5435,-74.3632' }),
        kind: AreaKindSchema.openapi({ example: 'town' }),
        name: z.string().trim().min(1).openapi({ example: 'Metuchen' }),
      }),
    },
    responses: {
      200: { description: 'The outline', content: { 'application/json': { schema: AreaSchema } } },
      400: { description: 'Not a valid point or kind', content: { 'application/json': { schema: ErrorSchema } } },
      404: { description: 'No such area there', content: { 'application/json': { schema: ErrorSchema } } },
      502: { description: 'The geocoder failed', content: { 'application/json': { schema: ErrorSchema } } },
    },
  }),
  async (context) => {
    const { at, kind, name } = context.req.valid('query');

    try {
      const area = await findArea(at, kind, name);
      if (!area) return context.json({ error: `No ${kind} called ${name} there.`, help: HELP }, 404);

      return context.json(area, 200);
    } catch (error) {
      console.error('[area]', error);
      return context.json({ error: 'Finding the area failed.', help: HELP }, 502);
    }
  },
);

api.openapi(
  createRoute({
    method: 'get',
    path: '/api/route',
    tags: [TAG],
    summary: 'A turn-by-turn route between two points',
    description:
      "For previewing the stories along a trip without taking it. From the OpenStreetMap community's free router, " +
      'timed for driving (without traffic) or walking.',
    request: {
      query: z.object({
        from: At.openapi({ param: { name: 'from', in: 'query' }, example: '40.5435,-74.3632' }),
        to: At.openapi({ param: { name: 'to', in: 'query' }, example: '40.4862,-74.4518' }),
        mode: Mode.default('driving'),
      }),
    },
    responses: {
      200: { description: 'The route', content: { 'application/json': { schema: RouteSchema } } },
      400: { description: 'Not valid points', content: { 'application/json': { schema: ErrorSchema } } },
      404: { description: 'No route between them', content: { 'application/json': { schema: ErrorSchema } } },
      502: { description: 'The router failed', content: { 'application/json': { schema: ErrorSchema } } },
    },
  }),
  async (context) => {
    const { from, to, mode } = context.req.valid('query');

    try {
      const route = await findRoute(from, to, mode);
      if (!route) return context.json({ error: `No ${mode} route between those points.`, help: HELP }, 404);

      return context.json(route, 200);
    } catch (error) {
      console.error('[route]', error);
      return context.json({ error: 'Routing failed.', help: HELP }, 502);
    }
  },
);

api.openapi(
  createRoute({
    method: 'post',
    path: '/api/tts',
    tags: [TAG],
    summary: 'Speak some text, via OpenAI',
    description:
      'Only when server speech is set up (see /api/capabilities). Costs a little, except for the same words in the same ' +
      'voice as before, which are kept (the `X-Speech-Cache` header says `hit`). With `storyId`, the cost is kept with ' +
      "that story. The playground can't play this answer; to hear it there, use `GET /api/playground/speech`.",
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              text: z.string().min(1).openapi({ example: 'Welcome to Jabberjaw!' }),
              voice: z.string().openapi({ example: 'ash' }),
              storyId: Id.optional().openapi({ description: 'The story this is part of, to keep its cost with it.' }),
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: 'The speech',
        content: { 'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      404: { description: "Server speech isn't set up", content: { 'application/json': { schema: ErrorSchema } } },
      502: { description: 'OpenAI failed', content: { 'application/json': { schema: ErrorSchema } } },
    },
  }),
  async (context) => {
    if (!ttsAvailable()) return context.json({ error: "Server speech isn't set up.", help: HELP }, 404);

    const { text, voice, storyId } = context.req.valid('json');
    const later = (work: Promise<unknown>) => context.executionCtx.waitUntil(work);
    const speech = await speak(text, voice, later);
    if (!speech) return context.json({ error: 'Speech failed.', help: HELP }, 502);

    if (storyId && historyAvailable()) {
      const record = { storyId, characters: text.length, costUsd: speechCostUsd(text), ...speech };
      later(recordSpeech(record).catch((error) => console.error('[history] speech', error)));
    }

    return new Response(speech.audio, {
      headers: { 'Content-Type': 'audio/mpeg', 'X-Speech-Cache': speech.cached ? 'hit' : 'miss' },
    });
  },
);

// ---------------------------------------------------------------------------------------------
// Trying the steps by hand, the spec, and the playground

addPlaygroundRoutes(api);
addAndroidRoutes(api);

api.doc('/api/openapi.json', {
  openapi: '3.0.0',
  info: {
    title: 'Jabberjaw',
    version: '0.1.0',
    description:
      'Podcast-style stories about the places you pass. "Try the steps" runs each step of picking and telling a ' +
      'story on its own, without calling Claude.',
  },
});

api.get('/api/playground', swaggerUI({ url: '/api/openapi.json' }));

// The playground used to be called "inspect": send old links and bookmarks to its new home.
api.get('/api/inspect/*', (context) => {
  const moved = new URL(context.req.url);
  moved.pathname = moved.pathname.replace(/^\/api\/inspect/, '/api/playground');
  return context.redirect(moved.toString(), 301);
});
api.get('/api/inspect', (context) => context.redirect('/api/playground', 301));

// ---------------------------------------------------------------------------------------------
// The story stream

/** Picks a subject near the traveler and streams a story about it as newline-delimited JSON. */
function storyStream(body: StoryRequest): ReadableStream<Uint8Array> {
  // Aborted when the listener skips or stops, which cancels the response stream.
  const abort = new AbortController();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: StoryEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));

      try {
        const { place, candidates } = await gatherSurroundings(body.position, TUNING.searchRadiusM[body.mode]);
        const scored = scoreCandidates(candidates, body);
        send({ type: 'context', placeLine: place.line, candidates: scored.slice(0, 15) });

        const chosen = scored.find((candidate) => candidate.id === body.subjectId) ?? scored[0];
        if (!chosen) throw new Error('Nothing nearby to talk about yet.');

        const subject = { ...chosen, ...(await enrich(chosen)) };
        send({ type: 'subject', subject: { ...subject, extract: undefined } });

        for await (const event of tellStory(body, place, subject, abort.signal)) send(event);
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error('[story]', error);
          send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }

      if (!abort.signal.aborted) controller.close();
    },
    cancel() {
      abort.abort();
    },
  });

  return stream;
}
