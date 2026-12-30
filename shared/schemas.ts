/**
 * The shapes of the API's JSON bodies and answers, as Zod schemas shared by the Worker and the app.
 * The Worker validates requests with them and builds its OpenAPI spec from them (their `.meta()`
 * gives each its name, description and examples there); the app reads the Worker's answers with
 * them, so an answer that isn't what it expects fails with a message naming the field. They use
 * plain Zod, so the app doesn't load the OpenAPI library. Each `satisfies` keeps a schema in step
 * with its type in shared/types.ts.
 */
import { z } from 'zod';
import type { LatLon } from './geo.ts';
import { EFFORTS, STORY_MODEL_IDS } from './models.ts';
import {
  CANDIDATE_KINDS,
  type Area,
  type ListenerPreference,
  type Me,
  type PersonSpending,
  type PreferenceAnswer,
  type StoredStory,
  type StoredTrip,
  type StoryEvent,
  type StoryPlayback,
  type Feedback,
  type StorySpeech,
  type StoryUsage,
  type TripStart,
  type TripSummary,
  type TripUpdate,
  type Candidate,
  type Capabilities,
  type Route,
  type ScoredCandidate,
  type Spot,
  type StoryRequest,
  type Told,
} from './types.ts';

// ---------------------------------------------------------------------------------------------
// Choices.

export const Mode = z
  .enum(['driving', 'walking'], { message: 'Use driving or walking.' })
  .meta({ description: 'How the traveler is getting around.' });

export const Length = z
  .enum(['short', 'medium', 'long'], { message: 'Use short, medium or long.' })
  .meta({ description: 'How long a story to ask for.' });

export const StoryModel = z
  .enum(STORY_MODEL_IDS, { message: `Use one of ${STORY_MODEL_IDS.join(', ')}.` })
  .meta({ description: "Which Claude model tells the story. Defaults to the deployment's." });

export const StoryEffort = z.enum(EFFORTS, { message: `Use one of ${EFFORTS.join(', ')}.` }).meta({
  description: "How hard the model thinks: more costs more and starts later. Defaults to the deployment's.",
});

// ---------------------------------------------------------------------------------------------
// JSON bodies and responses.

export const LatLonSchema = z
  .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
  .meta({ id: 'LatLon' }) satisfies z.ZodType<LatLon>;

export const CandidateSchema = z
  .object({
    id: z.string().meta({ example: 'place:town:Metuchen' }),
    name: z.string(),
    kind: z.enum(CANDIDATE_KINDS),
    description: z.string().optional(),
    extract: z.string().optional(),
    location: LatLonSchema.optional(),
    distanceM: z.number().optional(),
    bearing: z.number().optional(),
    articleBytes: z.number().optional(),
    url: z.string().optional(),
    wikiTitles: z.array(z.string()).optional(),
    connectedTo: z.string().optional().meta({ description: "A person: the place they're connected to." }),
    connection: z.string().optional().meta({
      description: "A person: what the place's article says about them, e.g. who they are and how they're connected.",
    }),
    isMajor: z.boolean().optional().meta({
      description: 'Geography: whether the feature is a major one, linked to Wikipedia or Wikidata in OpenStreetMap.',
    }),
  })
  .meta({ id: 'Candidate' }) satisfies z.ZodType<Candidate>;

export const ScoredCandidateSchema = CandidateSchema.extend({
  score: z.number(),
  why: z.string().meta({ description: 'How the score was reached.' }),
}).meta({ id: 'ScoredCandidate' }) satisfies z.ZodType<ScoredCandidate>;

export const PlaceSchema = z
  .object({
    line: z.string(),
    road: z
      .object({ name: z.string(), ref: z.string().optional(), isMajor: z.boolean(), wikipedia: z.string().optional() })
      .optional(),
    neighborhood: z.string().optional(),
    town: z.string().optional(),
    county: z.string().optional(),
    state: z.string().optional(),
    country: z.string().optional(),
  })
  .meta({ id: 'Place' });

export const CapabilitiesSchema = z
  .object({
    story: z.object({
      models: z.array(z.object({ id: z.string(), label: z.string() })).meta({ description: 'Models to choose from.' }),
      efforts: z.array(StoryEffort),
      defaultModel: z.string(),
      defaultEffort: StoryEffort,
    }),
    voice: z.object({
      server: z.boolean().meta({ description: 'Whether it can speak in OpenAI voices: only with an OpenAI key.' }),
      serverVoices: z.array(z.string()).meta({ description: 'The OpenAI voices offered.' }),
    }),
    history: z.boolean().meta({ description: 'Whether it keeps past trips: only with a database.' }),
  })
  .meta({ id: 'Capabilities' }) satisfies z.ZodType<Capabilities>;

export const SpotSchema = LatLonSchema.extend({ label: z.string() }).meta({ id: 'Spot' }) satisfies z.ZodType<Spot>;

export const RouteSchema = z
  .object({
    mode: Mode,
    distanceM: z.number(),
    durationS: z.number().meta({ description: "The router's estimate, without traffic." }),
    points: z
      .array(LatLonSchema.extend({ t: z.number(), d: z.number() }))
      .meta({ description: "The route's line, each point with the seconds (t) and meters (d) from the start." }),
    steps: z
      .array(
        z.object({
          instruction: z.string().meta({ example: 'Turn left onto US 1 Lincoln Highway' }),
          road: z.string(),
          location: LatLonSchema,
          t: z.number(),
          d: z.number(),
        }),
      )
      .meta({ description: 'Each turn, with the seconds (t) and meters (d) from the start to it.' }),
  })
  .meta({ id: 'Route' }) satisfies z.ZodType<Route>;

export const AreaKindSchema = z.enum(['road', 'neighborhood', 'town', 'county', 'state'], {
  message: 'Use road, neighborhood, town, county or state.',
});

export const AreaSchema = z
  .object({
    name: z.string(),
    kind: AreaKindSchema,
    geometry: z
      .object({ type: z.string(), coordinates: z.array(z.unknown()) })
      .meta({ description: 'The outline, as a GeoJSON geometry, simplified to about 50 m.' }),
  })
  .meta({ id: 'Area' }) satisfies z.ZodType<Area>;

export const ToldSchema = z
  .object({ subjectId: z.string(), subjectName: z.string(), title: z.string(), at: z.number() })
  .meta({ id: 'Told' }) satisfies z.ZodType<Told>;

/** The most requests a trip's preference keeps, and the longest one: enough for a trip, small enough for a prompt. */
export const MAX_REQUESTS = 12;
export const MAX_REQUEST_CHARACTERS = 500;

export const ListenerPreferenceSchema = z
  .object({
    requests: z.array(z.string().max(MAX_REQUEST_CHARACTERS)).max(MAX_REQUESTS),
    note: z.string().max(1000),
    kindWeights: z.object(
      // A kind added since a preference was saved counts as usual.
      Object.fromEntries(CANDIDATE_KINDS.map((kind) => [kind, z.number().min(0).max(10).default(1)])) as Record<
        (typeof CANDIDATE_KINDS)[number],
        z.ZodDefault<z.ZodNumber>
      >,
    ),
    favor: z.array(z.string().max(80)).max(20),
    avoid: z.array(z.string().max(80)).max(20),
  })
  .meta({
    id: 'ListenerPreference',
    description: 'What the listener has asked to hear more or less of on this trip.',
    example: {
      requests: ['More about what used to be here, and fewer famous people'],
      note: 'Bring out what each place used to be, and how it has been redeveloped.',
      kindWeights: { wikipedia: 1, road: 1, neighborhood: 1, town: 1, county: 1, state: 1, person: 0.3, geography: 1 },
      favor: ['factory', 'plant', 'redevelopment', 'former'],
      avoid: [],
    },
  }) satisfies z.ZodType<ListenerPreference>;

/** A listener's request, with the trip's preference so far, for POST /api/preference. */
export const PreferenceRequestSchema = z
  .object({
    request: z
      .string()
      .trim()
      .min(1, 'Say what you would like to hear.')
      .max(MAX_REQUEST_CHARACTERS)
      .meta({ example: 'More about what used to be here, and fewer famous people' }),
    current: ListenerPreferenceSchema.optional().meta({ description: "The trip's preference so far, if any." }),
  })
  .meta({ id: 'PreferenceRequest' });

export const StoryRequestSchema = z
  .object({
    position: LatLonSchema,
    heading: z.number().optional(),
    speed: z.number().optional(),
    mode: Mode,
    length: Length,
    styleNotes: z.string().optional(),
    told: z.array(ToldSchema),
    preference: ListenerPreferenceSchema.optional(),
    subjectId: z.string().optional(),
    model: StoryModel.optional(),
    effort: StoryEffort.optional(),
    tripId: z.string().max(64).optional().meta({ description: 'The trip it is for: with storyId, the story is kept.' }),
    storyId: z.string().max(64).optional(),
  })
  .meta({
    id: 'StoryRequest',
    example: {
      position: { lat: 36.3715, lon: -121.9018 },
      heading: 180,
      speed: 20,
      mode: 'driving',
      length: 'short',
      told: [],
    },
  }) satisfies z.ZodType<StoryRequest>;

/** One event in the story stream that POST /api/story answers with, one JSON object a line. */
export const StoryEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('context'), placeLine: z.string(), candidates: z.array(ScoredCandidateSchema) }),
  z.object({ type: z.literal('subject'), subject: ScoredCandidateSchema }),
  z.object({ type: z.literal('title'), title: z.string() }),
  z.object({ type: z.literal('text'), delta: z.string() }),
  z.object({ type: z.literal('usage'), usage: z.record(z.string(), z.unknown()) as unknown as z.ZodType<StoryUsage> }),
  z.object({ type: z.literal('done') }),
  z.object({ type: z.literal('error'), message: z.string() }),
]) satisfies z.ZodType<StoryEvent>;

/** What GET /api/playground/scores answers: the traveler as read, and the candidates, best first. */
export const ScoresSchema = z.object({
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
  candidates: z.array(ScoredCandidateSchema.extend({ background: z.string(), prompt: z.string(), story: z.string() })),
});

// ---------------------------------------------------------------------------------------------
// Past trips (server/history.ts)

/** An id the app made: letters, digits and dashes, e.g. a UUID. */
export const Id = z
  .string()
  .regex(/^[\w-]{8,64}$/, 'Use 8 to 64 letters, digits, dashes or underscores.')
  .meta({ example: '0b6f9c1e-5d3a-4a51-9a63-2f4f1c9e7d21' });

export const TripStartSchema = z
  .object({
    id: Id,
    startedAt: z.number().int(),
    source: z.enum(['gps', 'spot', 'trip']),
    mode: Mode,
    label: z.string().max(200),
  })
  .meta({ id: 'TripStart' }) satisfies z.ZodType<TripStart>;

const StoryPlaybackSchema = z
  .object({
    id: Id,
    number: z.number().int().min(1),
    startedAt: z.number().int(),
    startedPos: LatLonSchema,
    endedAt: z.number().int().optional(),
    endedPos: LatLonSchema.optional(),
  })
  .meta({ id: 'StoryPlayback' }) satisfies z.ZodType<StoryPlayback>;

export const TripUpdateSchema = z
  .object({
    endedAt: z.number().int().optional(),
    trail: z.array(LatLonSchema).max(50_000).optional(),
    stories: z.array(StoryPlaybackSchema).max(500).optional(),
  })
  .meta({ id: 'TripUpdate' }) satisfies z.ZodType<TripUpdate>;

export const TripSummarySchema = TripStartSchema.extend({
  endedAt: z.number().optional(),
  owner: z.string().optional().meta({ description: 'Who took it. None for trips from before there were testers.' }),
  storyCount: z.number(),
  costUsd: z.number().meta({ description: 'What all the stories asked for on it cost, told or not, at list prices.' }),
  speechCostUsd: z.number().meta({ description: "What its stories' speech cost, estimated at list prices." }),
}).meta({ id: 'TripSummary' }) satisfies z.ZodType<TripSummary>;

// Usage is kept as Claude's answer said it, so it's described loosely here.
const StoryUsageSchema = z
  .record(z.string(), z.unknown())
  .meta({ id: 'StoryUsage' }) as unknown as z.ZodType<StoryUsage>;

export const PreferenceAnswerSchema = z
  .object({
    preference: ListenerPreferenceSchema,
    acknowledgement: z.string().meta({ example: 'Got it: more about what used to be here, and fewer people.' }),
    usage: StoryUsageSchema,
  })
  .meta({ id: 'PreferenceAnswer' }) satisfies z.ZodType<PreferenceAnswer>;

/** Feedback as given: missing fields are cleared. */
export const FeedbackInputSchema = z
  .object({
    rating: z.enum(['good', 'bad']).optional(),
    note: z.string().max(5000).optional().meta({ example: 'Good angle, but it missed the old plant.' }),
  })
  .meta({ id: 'FeedbackInput' });

export const FeedbackSchema = FeedbackInputSchema.extend({ updatedAt: z.number() }).meta({
  id: 'Feedback',
}) satisfies z.ZodType<Feedback>;

export const StorySpeechSchema = z
  .object({
    requests: z.number(),
    cachedRequests: z.number().meta({ description: 'Answered from audio kept from before, at no cost.' }),
    characters: z.number(),
    costUsd: z.number().meta({ description: 'Estimated at list prices.' }),
  })
  .meta({ id: 'StorySpeech' }) satisfies z.ZodType<StorySpeech>;

export const StoredStorySchema = z
  .object({
    id: z.string(),
    tripId: z.string(),
    createdAt: z.number(),
    isPlayed: z.boolean(),
    number: z.number().optional(),
    startedAt: z.number().optional(),
    startedPos: LatLonSchema.optional(),
    endedAt: z.number().optional(),
    endedPos: LatLonSchema.optional(),
    subject: CandidateSchema,
    title: z.string(),
    text: z.string(),
    placeLine: z.string(),
    prompt: z.string(),
    request: z.record(z.string(), z.unknown()) as unknown as z.ZodType<StoredStory['request']>,
    usage: StoryUsageSchema.optional(),
    speech: StorySpeechSchema.optional(),
    feedback: FeedbackSchema.optional(),
  })
  .meta({ id: 'StoredStory' }) satisfies z.ZodType<StoredStory>;

export const StoredTripSchema = TripSummarySchema.extend({
  feedback: FeedbackSchema.optional(),
  trail: z.array(LatLonSchema),
  stories: z.array(StoredStorySchema),
}).meta({ id: 'StoredTrip' }) satisfies z.ZodType<StoredTrip>;

/** Each problem on its own line, after the field it's about, e.g. "mode: Use driving or walking." */
export function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message).join('\n');
}

/** What a bad request gets back. */
export const ErrorSchema = z
  .object({ error: z.string(), help: z.string().meta({ example: '/api/playground' }) })
  .meta({ id: 'Error' });

export const PersonSpendingSchema = z
  .object({
    person: z.string().meta({ example: 'someone@example.com' }),
    todayUsd: z.number().meta({ description: 'Since midnight UTC.' }),
    weekUsd: z.number().meta({ description: 'Today and the 6 days before.' }),
    totalUsd: z.number(),
    stories: z.number(),
    lastAt: z.number(),
  })
  .meta({ id: 'PersonSpending' }) satisfies z.ZodType<PersonSpending>;

export const MeSchema = z
  .object({
    person: z.string().meta({ example: 'someone@example.com' }),
    isAdmin: z.boolean().meta({ description: "Sees everyone's trips and spending, with no daily limit." }),
    spentTodayUsd: z.number().meta({ description: 'What their stories and speech have cost since midnight UTC.' }),
    dailyLimitUsd: z.number().optional(),
  })
  .meta({ id: 'Me' }) satisfies z.ZodType<Me>;
