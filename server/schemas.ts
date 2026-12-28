/**
 * The API's inputs and outputs as Zod schemas. Each one validates a request (turning a bad one
 * into a 400 that says what was wrong) and describes itself in the OpenAPI spec that the playground
 * at /api/playground is built from. Each `satisfies` keeps a schema in step with its type in
 * shared/types.ts, which the app uses without needing Zod.
 */
import { z } from '@hono/zod-openapi';
import type { LatLon } from '../shared/geo.ts';
import { EFFORTS, STORY_MODEL_IDS } from '../shared/models.ts';
import type {
  Area,
  Me,
  PersonSpending,
  StoredStory,
  StoredTrip,
  StoryPlayback,
  Feedback,
  StorySpeech,
  StoryUsage,
  TripStart,
  TripSummary,
  TripUpdate,
  Candidate,
  Capabilities,
  Route,
  ScoredCandidate,
  Spot,
  StoryRequest,
  Told,
} from '../shared/types.ts';

/** Wikipedia's geosearch goes no farther. */
export const MAX_RADIUS_M = 10_000;

// ---------------------------------------------------------------------------------------------
// Query parameters: strings in the URL, read into what the server works with.

/** A point as maps copy it, `<lat>,<lon>`. */
export const At = z
  .string()
  .transform((text, context): LatLon => {
    const [lat, lon] = text.split(',').map((part) => Number(part.trim()));
    if (text.split(',').length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      context.addIssue({ code: 'custom', message: 'Give a point as at=<lat>,<lon>, e.g. at=36.3715,-121.9018.' });
      return z.NEVER;
    }

    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      context.addIssue({ code: 'custom', message: `${lat}, ${lon} isn't on the globe.` });
      return z.NEVER;
    }

    return { lat, lon };
  })
  .openapi({ description: 'A point, as maps copy it: latitude, then longitude.', example: '36.3715,-121.9018' });

/** Meters to search around the point, capped at Wikipedia's 10 km. */
export const Radius = z.coerce
  .number({ message: "The radius isn't a distance in meters." })
  .positive({ message: "The radius isn't a distance in meters." })
  .transform((meters) => Math.min(meters, MAX_RADIUS_M))
  .openapi({ description: 'Meters to search around the point, up to 10 km.', example: 2000 });

export const Mode = z
  .enum(['driving', 'walking'], { message: 'Use driving or walking.' })
  .openapi({ description: 'How the traveler is getting around.' });

export const Length = z
  .enum(['short', 'medium', 'long'], { message: 'Use short, medium or long.' })
  .openapi({ description: 'How long a story to ask for.' });

export const StoryModel = z
  .enum(STORY_MODEL_IDS, { message: `Use one of ${STORY_MODEL_IDS.join(', ')}.` })
  .openapi({ description: "Which Claude model tells the story. Defaults to the deployment's." });

export const StoryEffort = z.enum(EFFORTS, { message: `Use one of ${EFFORTS.join(', ')}.` }).openapi({
  description: "How hard the model thinks: more costs more and starts later. Defaults to the deployment's.",
});

/** Subject ids, comma-separated, as if each had already been told once. */
export const ToldIds = z
  .string()
  .transform((text): Told[] =>
    text
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .map((subjectId) => ({ subjectId, subjectName: subjectId, title: '', at: 0 })),
  )
  .openapi({
    description: 'Subject ids already told about, comma-separated, e.g. place:town:Metuchen,wiki:12345.',
    example: '',
  });

// ---------------------------------------------------------------------------------------------
// JSON bodies and responses.

export const LatLonSchema = z
  .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
  .openapi('LatLon') satisfies z.ZodType<LatLon>;

export const CandidateSchema = z
  .object({
    id: z.string().openapi({ example: 'place:town:Metuchen' }),
    name: z.string(),
    kind: z.enum(['wikipedia', 'road', 'neighborhood', 'town', 'county', 'state', 'person']),
    description: z.string().optional(),
    extract: z.string().optional(),
    location: LatLonSchema.optional(),
    distanceM: z.number().optional(),
    bearing: z.number().optional(),
    articleBytes: z.number().optional(),
    url: z.string().optional(),
    wikiTitles: z.array(z.string()).optional(),
    connectedTo: z.string().optional().openapi({ description: "A person: the place they're connected to." }),
    connection: z.string().optional().openapi({
      description: "A person: what the place's article says about them, e.g. who they are and how they're connected.",
    }),
  })
  .openapi('Candidate') satisfies z.ZodType<Candidate>;

export const ScoredCandidateSchema = CandidateSchema.extend({
  score: z.number(),
  why: z.string().openapi({ description: 'How the score was reached.' }),
}).openapi('ScoredCandidate') satisfies z.ZodType<ScoredCandidate>;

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
  .openapi('Place');

export const CapabilitiesSchema = z
  .object({
    story: z.object({
      models: z
        .array(z.object({ id: z.string(), label: z.string() }))
        .openapi({ description: 'Models to choose from.' }),
      efforts: z.array(StoryEffort),
      defaultModel: z.string(),
      defaultEffort: StoryEffort,
    }),
    voice: z.object({
      server: z.boolean().openapi({ description: 'Whether it can speak in OpenAI voices: only with an OpenAI key.' }),
      serverVoices: z.array(z.string()).openapi({ description: 'The OpenAI voices offered.' }),
    }),
    history: z.boolean().openapi({ description: 'Whether it keeps past trips: only with a database.' }),
  })
  .openapi('Capabilities') satisfies z.ZodType<Capabilities>;

export const SpotSchema = LatLonSchema.extend({ label: z.string() }).openapi('Spot') satisfies z.ZodType<Spot>;

export const RouteSchema = z
  .object({
    mode: Mode,
    distanceM: z.number(),
    durationS: z.number().openapi({ description: "The router's estimate, without traffic." }),
    points: z
      .array(LatLonSchema.extend({ t: z.number(), d: z.number() }))
      .openapi({ description: "The route's line, each point with the seconds (t) and meters (d) from the start." }),
    steps: z
      .array(
        z.object({
          instruction: z.string().openapi({ example: 'Turn left onto US 1 Lincoln Highway' }),
          road: z.string(),
          location: LatLonSchema,
          t: z.number(),
          d: z.number(),
        }),
      )
      .openapi({ description: 'Each turn, with the seconds (t) and meters (d) from the start to it.' }),
  })
  .openapi('Route') satisfies z.ZodType<Route>;

export const AreaKindSchema = z.enum(['road', 'neighborhood', 'town', 'county', 'state'], {
  message: 'Use road, neighborhood, town, county or state.',
});

export const AreaSchema = z
  .object({
    name: z.string(),
    kind: AreaKindSchema,
    geometry: z
      .object({ type: z.string(), coordinates: z.array(z.unknown()) })
      .openapi({ description: 'The outline, as a GeoJSON geometry, simplified to about 50 m.' }),
  })
  .openapi('Area') satisfies z.ZodType<Area>;

export const ToldSchema = z
  .object({ subjectId: z.string(), subjectName: z.string(), title: z.string(), at: z.number() })
  .openapi('Told') satisfies z.ZodType<Told>;

export const StoryRequestSchema = z
  .object({
    position: LatLonSchema,
    heading: z.number().optional(),
    speed: z.number().optional(),
    mode: Mode,
    length: Length,
    styleNotes: z.string().optional(),
    told: z.array(ToldSchema),
    subjectId: z.string().optional(),
    model: StoryModel.optional(),
    effort: StoryEffort.optional(),
    tripId: z
      .string()
      .max(64)
      .optional()
      .openapi({ description: 'The trip it is for: with storyId, the story is kept.' }),
    storyId: z.string().max(64).optional(),
  })
  .openapi('StoryRequest', {
    example: {
      position: { lat: 36.3715, lon: -121.9018 },
      heading: 180,
      speed: 20,
      mode: 'driving',
      length: 'short',
      told: [],
    },
  }) satisfies z.ZodType<StoryRequest>;

// ---------------------------------------------------------------------------------------------
// Past trips (server/history.ts)

/** An id the app made: letters, digits and dashes, e.g. a UUID. */
export const Id = z
  .string()
  .regex(/^[\w-]{8,64}$/, 'Use 8 to 64 letters, digits, dashes or underscores.')
  .openapi({ example: '0b6f9c1e-5d3a-4a51-9a63-2f4f1c9e7d21' });

export const TripStartSchema = z
  .object({
    id: Id,
    startedAt: z.number().int(),
    source: z.enum(['gps', 'spot', 'trip']),
    mode: Mode,
    label: z.string().max(200),
  })
  .openapi('TripStart') satisfies z.ZodType<TripStart>;

const StoryPlaybackSchema = z
  .object({
    id: Id,
    number: z.number().int().min(1),
    startedAt: z.number().int(),
    startedPos: LatLonSchema,
    endedAt: z.number().int().optional(),
    endedPos: LatLonSchema.optional(),
  })
  .openapi('StoryPlayback') satisfies z.ZodType<StoryPlayback>;

export const TripUpdateSchema = z
  .object({
    endedAt: z.number().int().optional(),
    trail: z.array(LatLonSchema).max(50_000).optional(),
    stories: z.array(StoryPlaybackSchema).max(500).optional(),
  })
  .openapi('TripUpdate') satisfies z.ZodType<TripUpdate>;

export const TripSummarySchema = TripStartSchema.extend({
  endedAt: z.number().optional(),
  owner: z.string().optional().openapi({ description: 'Who took it. None for trips from before there were testers.' }),
  storyCount: z.number(),
  costUsd: z
    .number()
    .openapi({ description: 'What all the stories asked for on it cost, told or not, at list prices.' }),
  speechCostUsd: z.number().openapi({ description: "What its stories' speech cost, estimated at list prices." }),
}).openapi('TripSummary') satisfies z.ZodType<TripSummary>;

// Usage is kept as Claude's answer said it, so it's described loosely here.
const StoryUsageSchema = z.record(z.string(), z.unknown()).openapi('StoryUsage') as unknown as z.ZodType<StoryUsage>;

/** Feedback as given: missing fields are cleared. */
export const FeedbackInputSchema = z
  .object({
    rating: z.enum(['good', 'bad']).optional(),
    note: z.string().max(5000).optional().openapi({ example: 'Good angle, but it missed the old plant.' }),
  })
  .openapi('FeedbackInput');

export const FeedbackSchema = FeedbackInputSchema.extend({ updatedAt: z.number() }).openapi(
  'Feedback',
) satisfies z.ZodType<Feedback>;

export const StorySpeechSchema = z
  .object({
    requests: z.number(),
    cachedRequests: z.number().openapi({ description: 'Answered from audio kept from before, at no cost.' }),
    characters: z.number(),
    costUsd: z.number().openapi({ description: 'Estimated at list prices.' }),
  })
  .openapi('StorySpeech') satisfies z.ZodType<StorySpeech>;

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
  .openapi('StoredStory') satisfies z.ZodType<StoredStory>;

export const StoredTripSchema = TripSummarySchema.extend({
  feedback: FeedbackSchema.optional(),
  trail: z.array(LatLonSchema),
  stories: z.array(StoredStorySchema),
}).openapi('StoredTrip') satisfies z.ZodType<StoredTrip>;

/** Each problem on its own line, after the field it's about, e.g. "mode: Use driving or walking." */
export function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => (issue.path.length ? `${issue.path.join('.')}: ` : '') + issue.message).join('\n');
}

/** What a bad request gets back. */
export const ErrorSchema = z
  .object({ error: z.string(), help: z.string().openapi({ example: '/api/playground' }) })
  .openapi('Error');

export const PersonSpendingSchema = z
  .object({
    person: z.string().openapi({ example: 'someone@example.com' }),
    todayUsd: z.number().openapi({ description: 'Since midnight UTC.' }),
    weekUsd: z.number().openapi({ description: 'Today and the 6 days before.' }),
    totalUsd: z.number(),
    stories: z.number(),
    lastAt: z.number(),
  })
  .openapi('PersonSpending') satisfies z.ZodType<PersonSpending>;

export const MeSchema = z
  .object({
    person: z.string().openapi({ example: 'someone@example.com' }),
    isAdmin: z.boolean().openapi({ description: "Sees everyone's trips and spending, with no daily limit." }),
    spentTodayUsd: z.number().openapi({ description: 'What their stories and speech have cost since midnight UTC.' }),
    dailyLimitUsd: z.number().optional(),
  })
  .openapi('Me') satisfies z.ZodType<Me>;
