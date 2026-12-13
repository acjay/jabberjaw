/**
 * Past trips and their stories, kept in a D1 database (the `DB` binding in wrangler.jsonc).
 *
 * - The app starts a trip with `startTrip`, and adds to it as it goes with `updateTrip`: where it's
 *   been, and where each story was told.
 * - The server keeps each story it tells for a trip with `saveStory`: what was asked for, the prompt,
 *   the text, and what it took and cost. That includes stories asked for ahead of time and then
 *   dropped, which cost all the same.
 * - `recordSpeech` notes each time an OpenAI voice spoke part of a story, and what it cost.
 * - `saveFeedback` keeps what the listener thought of a story or a trip.
 * - `listTrips` and `getTrip` read them back, and `getTrips` all of them in full, for export.
 * - Each trip is its owner's: the person who started it (identity.ts). A `Viewer` sees only their
 *   own, unless they're an admin, who sees everyone's.
 * - `recordCharge` notes what each person's stories and speech cost, trip or not, for
 *   `spentToday` (their daily limit) and `spending` (what everyone has spent).
 *
 * The Worker makes its own tables, the first time it needs them, so a new database needs no setup.
 * Without the binding, `isHistoryAvailable()` is false and the rest isn't called. Each throws when the
 * database does.
 */
import { env } from 'cloudflare:workers';
import type { LatLon } from '../shared/geo.ts';
import type {
  Candidate,
  StoredStory,
  StoredTrip,
  StoryRequest,
  StorySpeech,
  Feedback,
  StoryUsage,
  PersonSpending,
  TripStart,
  TripSummary,
  TripUpdate,
} from '../shared/types.ts';

/** The database, when this deployment has one. */
function database(): D1Database | undefined {
  return (env as { DB?: D1Database }).DB;
}

export const isHistoryAvailable = () => !!database();

/**
 * The tables. Each statement is safe to run again; a later change adds statements, never edits
 * these. JSON columns hold what the app reads whole.
 */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS trips (
    id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    source TEXT NOT NULL,
    mode TEXT NOT NULL,
    label TEXT NOT NULL,
    trail TEXT NOT NULL DEFAULT '[]'
  )`,
  `CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    trip_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    played INTEGER NOT NULL DEFAULT 0,
    number INTEGER,
    started_at INTEGER,
    started_pos TEXT,
    ended_at INTEGER,
    ended_pos TEXT,
    subject TEXT NOT NULL,
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    place_line TEXT NOT NULL,
    prompt TEXT NOT NULL,
    request TEXT NOT NULL,
    usage TEXT,
    cost_usd REAL
  )`,
  `CREATE INDEX IF NOT EXISTS stories_by_trip ON stories (trip_id, created_at)`,

  // Each request for a story's audio: a story is spoken a few sentences at a time.
  `CREATE TABLE IF NOT EXISTS speech (
    story_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    characters INTEGER NOT NULL,
    cached INTEGER NOT NULL,
    voice TEXT NOT NULL,
    model TEXT NOT NULL,
    cost_usd REAL NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS speech_by_story ON speech (story_id)`,

  // What the listener thought of a story or a trip (kind 'story' or 'trip').
  `CREATE TABLE IF NOT EXISTS feedback (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    rating TEXT,
    note TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (kind, id)
  )`,

  // What each person's stories and speech cost (kind 'story' or 'speech'), trip or not.
  `CREATE TABLE IF NOT EXISTS charges (
    owner TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    cost_usd REAL NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS charges_by_owner ON charges (owner, created_at)`,
];

/**
 * Columns added to tables made above. SQLite can't add a column only if it's missing, so each is
 * tried on its own, and "duplicate column" means it's there already.
 */
const ADDED_COLUMNS = [
  // Who started the trip. Trips from before there were testers have none: only admins see them.
  'ALTER TABLE trips ADD COLUMN owner TEXT',
];

/** Who's looking: a person, and whether they may see everyone's trips. */
export type Viewer = { id: string; isAdmin: boolean };

let schemaReady: Promise<unknown> | undefined;

/** The database, once its tables are there. Made once an isolate; tried again if it failed. */
async function ready(): Promise<D1Database> {
  const db = database();
  if (!db) throw new Error('This deployment has no database.');

  schemaReady ??= makeTables(db).catch((error) => {
    schemaReady = undefined;
    throw error;
  });
  await schemaReady;
  return db;
}

async function makeTables(db: D1Database) {
  await db.batch(SCHEMA.map((statement) => db.prepare(statement)));
  for (const statement of ADDED_COLUMNS) {
    try {
      await db.prepare(statement).run();
    } catch (error) {
      if (!String(error).includes('duplicate column')) throw error;
    }
  }
}

/** Starts a trip, as `owner`'s. */
export async function startTrip(trip: TripStart, owner: string) {
  const db = await ready();
  await db
    .prepare(
      `INSERT INTO trips (id, started_at, source, mode, label, owner) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
    )
    .bind(trip.id, trip.startedAt, trip.source, trip.mode, trip.label, owner)
    .run();
}

/** Whether the viewer may see and change this trip: false too when there's no such trip. */
async function maySee(db: D1Database, tripId: string, viewer: Viewer): Promise<boolean> {
  const trip = await db.prepare('SELECT owner FROM trips WHERE id = ?').bind(tripId).first<{ owner: string | null }>();
  return !!trip && (viewer.isAdmin || trip.owner === viewer.id);
}

/**
 * Adds what the app knows to a trip: its trail so far (replacing what was there), its stories'
 * places, its end. False when there's no such trip of the viewer's.
 */
export async function updateTrip(id: string, update: TripUpdate, viewer: Viewer): Promise<boolean> {
  const db = await ready();
  if (!(await maySee(db, id, viewer))) return false;

  const statements: D1PreparedStatement[] = [];
  if (update.trail) {
    const trail = update.trail.map(({ lat, lon }) => ({ lat: round(lat), lon: round(lon) }));
    statements.push(db.prepare('UPDATE trips SET trail = ? WHERE id = ?').bind(JSON.stringify(trail), id));
  }

  if (update.endedAt)
    statements.push(db.prepare('UPDATE trips SET ended_at = ? WHERE id = ?').bind(update.endedAt, id));

  for (const story of update.stories ?? []) {
    statements.push(
      db
        .prepare(
          `UPDATE stories SET played = 1, number = ?, started_at = ?, started_pos = ?, ended_at = ?, ended_pos = ?
           WHERE id = ? AND trip_id = ?`,
        )
        .bind(
          story.number,
          story.startedAt,
          JSON.stringify(story.startedPos),
          story.endedAt ?? null,
          story.endedPos ? JSON.stringify(story.endedPos) : null,
          story.id,
          id,
        ),
    );
  }

  if (statements.length) await db.batch(statements);
  return true;
}

/** Keeps a story the server told for a trip. */
export async function saveStory(story: {
  request: StoryRequest;
  subject: Candidate;
  title: string;
  text: string;
  placeLine: string;
  prompt: string;
  usage?: StoryUsage;
}) {
  const { tripId, storyId, told: _told, ...request } = story.request;
  if (!tripId || !storyId) return;

  const db = await ready();
  await db
    .prepare(
      `INSERT INTO stories (id, trip_id, created_at, subject, title, text, place_line, prompt, request, usage, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    )
    .bind(
      storyId,
      tripId,
      Date.now(),
      JSON.stringify(withoutBackground(story.subject)),
      story.title,
      story.text,
      story.placeLine,
      story.prompt,
      JSON.stringify(request),
      story.usage ? JSON.stringify(story.usage) : null,
      story.usage?.costUsd ?? null,
    )
    .run();
}

/** Notes what one of a person's stories, or part of its speech, cost. */
export async function recordCharge(owner: string, kind: 'story' | 'speech', costUsd: number) {
  if (!(costUsd > 0)) return;

  const db = await ready();
  await db
    .prepare('INSERT INTO charges (owner, created_at, kind, cost_usd) VALUES (?, ?, ?, ?)')
    .bind(owner, Date.now(), kind, costUsd)
    .run();
}

/** Midnight UTC today, which is when a day's limit starts again. */
export const startOfDay = (now = Date.now()) => now - (now % 86_400_000);

/** What a person's stories and speech have cost since midnight UTC. */
export async function spentToday(owner: string): Promise<number> {
  const db = await ready();
  const row = await db
    .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM charges WHERE owner = ? AND created_at >= ?')
    .bind(owner, startOfDay())
    .first<{ total: number }>();
  return row?.total ?? 0;
}

/** What each person has spent today, in the last 7 days and in all, and when they last used it: biggest spenders first. */
export async function spending(): Promise<PersonSpending[]> {
  const db = await ready();
  const today = startOfDay();
  const week = today - 6 * 86_400_000;
  const { results } = await db
    .prepare(
      `SELECT owner, SUM(CASE WHEN created_at >= ? THEN cost_usd ELSE 0 END) AS today_usd,
              SUM(CASE WHEN created_at >= ? THEN cost_usd ELSE 0 END) AS week_usd,
              SUM(cost_usd) AS total_usd, SUM(CASE WHEN kind = 'story' THEN 1 ELSE 0 END) AS stories,
              MAX(created_at) AS last_at
       FROM charges GROUP BY owner ORDER BY total_usd DESC`,
    )
    .bind(today, week)
    .all<{ owner: string; today_usd: number; week_usd: number; total_usd: number; stories: number; last_at: number }>();
  return results.map((row) => ({
    person: row.owner,
    todayUsd: row.today_usd,
    weekUsd: row.week_usd,
    totalUsd: row.total_usd,
    stories: row.stories,
    lastAt: row.last_at,
  }));
}

/** Notes that part of a story was spoken, and what it cost: nothing when the audio was kept from before. */
export async function recordSpeech(speech: {
  storyId: string;
  characters: number;
  isCached: boolean;
  voice: string;
  model: string;
  costUsd: number;
}) {
  const db = await ready();
  await db
    .prepare(
      `INSERT INTO speech (story_id, created_at, characters, cached, voice, model, cost_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      speech.storyId,
      Date.now(),
      speech.characters,
      speech.isCached ? 1 : 0,
      speech.voice,
      speech.model,
      speech.isCached ? 0 : speech.costUsd,
    )
    .run();
}

/**
 * Keeps what the listener thought of a story or a trip, replacing what they said before. Returns
 * what was kept, or undefined when there's no such story or trip of the viewer's.
 */
export async function saveFeedback(
  kind: 'story' | 'trip',
  id: string,
  feedback: Omit<Feedback, 'updatedAt'>,
  viewer: Viewer,
): Promise<Feedback | undefined> {
  const db = await ready();
  const tripId =
    kind === 'trip'
      ? id
      : (await db.prepare('SELECT trip_id FROM stories WHERE id = ?').bind(id).first<{ trip_id: string }>())?.trip_id;
  if (!tripId || !(await maySee(db, tripId, viewer))) return undefined;

  const saved: Feedback = { rating: feedback.rating, note: feedback.note?.trim() || undefined, updatedAt: Date.now() };
  await db
    .prepare(
      `INSERT INTO feedback (kind, id, rating, note, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (kind, id) DO UPDATE SET rating = excluded.rating, note = excluded.note, updated_at = excluded.updated_at`,
    )
    .bind(kind, id, saved.rating ?? null, saved.note ?? null, saved.updatedAt)
    .run();
  return saved;
}

/**
 * The viewer's latest trips (everyone's, for an admin), newest first, with how many stories each
 * told and what all its stories cost.
 */
export async function listTrips(viewer: Viewer, limit = 100): Promise<TripSummary[]> {
  const db = await ready();
  const { results } = await db
    .prepare(
      `SELECT trips.*, COUNT(CASE WHEN stories.played = 1 THEN 1 END) AS story_count,
              COALESCE(SUM(stories.cost_usd), 0) AS cost_usd,
              COALESCE(SUM(spoken.cost_usd), 0) AS speech_cost_usd
       FROM trips LEFT JOIN stories ON stories.trip_id = trips.id
       LEFT JOIN (SELECT story_id, SUM(cost_usd) AS cost_usd FROM speech GROUP BY story_id) AS spoken
         ON spoken.story_id = stories.id
       WHERE ? OR trips.owner = ?
       GROUP BY trips.id ORDER BY trips.started_at DESC LIMIT ?`,
    )
    .bind(viewer.isAdmin ? 1 : 0, viewer.id, limit)
    .all<TripRow & SummaryTotals>();
  return results.map(readSummary);
}

/**
 * A trip, with its trail and every story asked for on it, in the order they were asked for.
 * Undefined when there's no such trip of the viewer's.
 */
export async function getTrip(id: string, viewer: Viewer): Promise<StoredTrip | undefined> {
  const db = await ready();
  if (!(await maySee(db, id, viewer))) return undefined;

  const [trips, stories, speech, feedback] = await db.batch([
    db.prepare('SELECT * FROM trips WHERE id = ?').bind(id),
    db.prepare('SELECT * FROM stories WHERE trip_id = ? ORDER BY created_at').bind(id),
    db
      .prepare(
        `SELECT story_id, COUNT(*) AS requests, SUM(cached) AS cached_requests, SUM(characters) AS characters,
                SUM(cost_usd) AS cost_usd
         FROM speech WHERE story_id IN (SELECT id FROM stories WHERE trip_id = ?) GROUP BY story_id`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT * FROM feedback WHERE (kind = 'trip' AND id = ?)
           OR (kind = 'story' AND id IN (SELECT id FROM stories WHERE trip_id = ?))`,
      )
      .bind(id, id),
  ]);
  const trip = (trips.results as TripRow[])[0];
  if (!trip) return undefined;

  const spoken = new Map((speech.results as SpeechRow[]).map((row) => [row.story_id, readSpeech(row)]));
  const thoughts = new Map(
    (feedback.results as FeedbackRow[]).map((row) => [`${row.kind}:${row.id}`, readFeedback(row)]),
  );
  const told = (stories.results as StoryRow[]).map((row) => ({
    ...readStory(row),
    speech: spoken.get(row.id),
    feedback: thoughts.get(`story:${row.id}`),
  }));
  return {
    ...readSummary({
      ...trip,
      story_count: told.filter((story) => story.isPlayed).length,
      cost_usd: told.reduce((sum, story) => sum + (story.usage?.costUsd ?? 0), 0),
      speech_cost_usd: told.reduce((sum, story) => sum + (story.speech?.costUsd ?? 0), 0),
    }),
    feedback: thoughts.get(`trip:${id}`),
    trail: JSON.parse(trip.trail),
    stories: told,
  };
}

/** Every trip of the viewer's in full, newest first, for export: at most `limit`. */
export async function getTrips(viewer: Viewer, limit = 500): Promise<StoredTrip[]> {
  const trips: StoredTrip[] = [];
  for (const summary of await listTrips(viewer, limit)) {
    const trip = await getTrip(summary.id, viewer);
    if (trip) trips.push(trip);
  }

  return trips;
}

// ---------------------------------------------------------------------------------------------
// Rows

type TripRow = {
  id: string;
  started_at: number;
  ended_at: number | null;
  source: TripStart['source'];
  mode: TripStart['mode'];
  label: string;
  trail: string;
  owner: string | null;
};

type StoryRow = {
  id: string;
  trip_id: string;
  created_at: number;
  played: number;
  number: number | null;
  started_at: number | null;
  started_pos: string | null;
  ended_at: number | null;
  ended_pos: string | null;
  subject: string;
  title: string;
  text: string;
  place_line: string;
  prompt: string;
  request: string;
  usage: string | null;
};

type FeedbackRow = {
  kind: string;
  id: string;
  rating: Feedback['rating'] | null;
  note: string | null;
  updated_at: number;
};

function readFeedback(row: FeedbackRow): Feedback {
  return { rating: row.rating ?? undefined, note: row.note ?? undefined, updatedAt: row.updated_at };
}

type SummaryTotals = { story_count: number; cost_usd: number; speech_cost_usd: number };

type SpeechRow = { story_id: string; requests: number; cached_requests: number; characters: number; cost_usd: number };

function readSpeech(row: SpeechRow): StorySpeech {
  return {
    requests: row.requests,
    cachedRequests: row.cached_requests,
    characters: row.characters,
    costUsd: row.cost_usd,
  };
}

function readSummary(row: TripRow & SummaryTotals): TripSummary {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    source: row.source,
    mode: row.mode,
    label: row.label,
    owner: row.owner ?? undefined,
    storyCount: row.story_count,
    costUsd: row.cost_usd,
    speechCostUsd: row.speech_cost_usd,
  };
}

function readStory(row: StoryRow): StoredStory {
  const point = (text: string | null): LatLon | undefined => (text ? JSON.parse(text) : undefined);
  return {
    id: row.id,
    tripId: row.trip_id,
    createdAt: row.created_at,
    isPlayed: !!row.played,
    number: row.number ?? undefined,
    startedAt: row.started_at ?? undefined,
    startedPos: point(row.started_pos),
    endedAt: row.ended_at ?? undefined,
    endedPos: point(row.ended_pos),
    subject: JSON.parse(row.subject),
    title: row.title,
    text: row.text,
    placeLine: row.place_line,
    prompt: row.prompt,
    request: JSON.parse(row.request),
    usage: row.usage ? JSON.parse(row.usage) : undefined,
  };
}

/** The subject, without its background, which is in the prompt already. */
function withoutBackground({ extract: _extract, ...subject }: Candidate): Candidate {
  return subject;
}

/** Five places: about a meter, plenty for a trail. */
const round = (degrees: number) => Math.round(degrees * 1e5) / 1e5;
