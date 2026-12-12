/**
 * Past trips and their stories, kept in a D1 database (the `DB` binding in wrangler.jsonc).
 *
 * - The app starts a trip with `startTrip`, and adds to it as it goes with `updateTrip`: where it's
 *   been, and where each story was told.
 * - The server keeps each story it tells for a trip with `saveStory`: what was asked for, the prompt,
 *   the text, and what it took and cost. That includes stories asked for ahead of time and then
 *   dropped, which cost all the same.
 * - `listTrips` and `getTrip` read them back.
 *
 * The Worker makes its own tables, the first time it needs them, so a new database needs no setup.
 * Without the binding, `historyAvailable()` is false and the rest isn't called. Each throws when the
 * database does.
 */
import { env } from 'cloudflare:workers';
import type { LatLon } from '../shared/geo.ts';
import type {
  Candidate,
  StoredStory,
  StoredTrip,
  StoryRequest,
  StoryUsage,
  TripStart,
  TripSummary,
  TripUpdate,
} from '../shared/types.ts';

/** The database, when this deployment has one. */
function database(): D1Database | undefined {
  return (env as { DB?: D1Database }).DB;
}

export const historyAvailable = () => !!database();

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
];

let schemaReady: Promise<unknown> | undefined;

/** The database, once its tables are there. Made once an isolate; tried again if it failed. */
async function ready(): Promise<D1Database> {
  const db = database();
  if (!db) throw new Error('This deployment has no database.');

  schemaReady ??= db.batch(SCHEMA.map((statement) => db.prepare(statement))).catch((error) => {
    schemaReady = undefined;
    throw error;
  });
  await schemaReady;
  return db;
}

export async function startTrip(trip: TripStart) {
  const db = await ready();
  await db
    .prepare(
      `INSERT INTO trips (id, started_at, source, mode, label) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
    )
    .bind(trip.id, trip.startedAt, trip.source, trip.mode, trip.label)
    .run();
}

/** Adds what the app knows to a trip: its trail so far (replacing what was there), its stories' places, its end. */
export async function updateTrip(id: string, update: TripUpdate) {
  const db = await ready();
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

/** The latest trips, newest first, with how many stories each told and what all its stories cost. */
export async function listTrips(limit = 100): Promise<TripSummary[]> {
  const db = await ready();
  const { results } = await db
    .prepare(
      `SELECT trips.*, COUNT(CASE WHEN stories.played = 1 THEN 1 END) AS story_count,
              COALESCE(SUM(stories.cost_usd), 0) AS cost_usd
       FROM trips LEFT JOIN stories ON stories.trip_id = trips.id
       GROUP BY trips.id ORDER BY trips.started_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<TripRow & { story_count: number; cost_usd: number }>();
  return results.map(readSummary);
}

/** A trip, with its trail and every story asked for on it, in the order they were asked for. */
export async function getTrip(id: string): Promise<StoredTrip | undefined> {
  const db = await ready();
  const [trips, stories] = await db.batch([
    db.prepare('SELECT * FROM trips WHERE id = ?').bind(id),
    db.prepare('SELECT * FROM stories WHERE trip_id = ? ORDER BY created_at').bind(id),
  ]);
  const trip = (trips.results as TripRow[])[0];
  if (!trip) return undefined;

  const told = (stories.results as StoryRow[]).map(readStory);
  return {
    ...readSummary({
      ...trip,
      story_count: told.filter((story) => story.played).length,
      cost_usd: told.reduce((sum, story) => sum + (story.usage?.costUsd ?? 0), 0),
    }),
    trail: JSON.parse(trip.trail),
    stories: told,
  };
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

function readSummary(row: TripRow & { story_count: number; cost_usd: number }): TripSummary {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    source: row.source,
    mode: row.mode,
    label: row.label,
    storyCount: row.story_count,
    costUsd: row.cost_usd,
  };
}

function readStory(row: StoryRow): StoredStory {
  const point = (text: string | null): LatLon | undefined => (text ? JSON.parse(text) : undefined);
  return {
    id: row.id,
    tripId: row.trip_id,
    createdAt: row.created_at,
    played: !!row.played,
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
