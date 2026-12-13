import type { LatLon } from './geo.ts';

export type TravelMode = 'driving' | 'walking';
export type StoryLength = 'short' | 'medium' | 'long';

/** Something the narrator could talk about. */
export type Candidate = {
  /** Stable id used to track what's been told, e.g. "wiki:12345" or "place:town:Metuchen". */
  id: string;
  name: string;
  kind: 'wikipedia' | 'road' | 'neighborhood' | 'town' | 'county' | 'state';

  /** Short description, e.g. Wikipedia's "Borough in Middlesex County, New Jersey". */
  description?: string;

  /** Background facts handed to the LLM (e.g. the Wikipedia intro). */
  extract?: string;
  location?: LatLon;
  distanceM?: number;

  /** Bearing from the traveler to the candidate. */
  bearing?: number;

  /** Rough importance signal, e.g. Wikipedia article size in bytes. */
  articleBytes?: number;
  url?: string;

  /** Likely Wikipedia titles for area subjects, tried in order when fetching background. */
  wikiTitles?: string[];
};

export type ScoredCandidate = Candidate & {
  score: number;

  /** Human-readable breakdown of the score, for the debug panel. */
  why: string;
};

export type Told = {
  subjectId: string;
  subjectName: string;
  title: string;
  at: number;
};

export type StoryRequest = {
  position: LatLon;

  /** Direction of travel, if known. */
  heading?: number;

  /** Meters per second, if known. */
  speed?: number;
  mode: TravelMode;
  length: StoryLength;

  /** Free-form direction for the narrator ("more humor", "for kids", ...). */
  styleNotes?: string;

  /** Recently told stories, newest first. */
  told: Told[];

  /** Force a particular subject (from the debug panel). */
  subjectId?: string;
};

/** Newline-delimited JSON events streamed back from POST /api/story. */
export type StoryEvent =
  | { type: 'context'; placeLine: string; candidates: ScoredCandidate[] }
  | { type: 'subject'; subject: ScoredCandidate }
  | { type: 'title'; title: string }
  | { type: 'text'; delta: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

/** A place picked to try the app at, without going there. */
export type Spot = LatLon & {
  /** What it's called, e.g. "Bixby Creek Bridge, Cabrillo Highway, Monterey County". */
  label: string;
};

/** A point along a route, with the seconds and meters from the start to it. */
export type RoutePoint = LatLon & { t: number; d: number };

/** A turn along a route: where it is, what to do there, and the seconds and meters from the start. */
export type RouteStep = { instruction: string; road: string; location: LatLon; t: number; d: number };

/** A turn-by-turn route between two points (GET /api/route), timed for walking or driving. */
export type Route = {
  mode: TravelMode;
  distanceM: number;
  durationS: number;

  /** The route's line, from start to finish. */
  points: RoutePoint[];
  steps: RouteStep[];
};

/** What a deployment can do, which depends on its keys and settings (GET /api/capabilities). */
export type Capabilities = {
  voice: {
    /** Whether it can speak in OpenAI voices (POST /api/tts): only when it has an OpenAI key. */
    server: boolean;
    /** The OpenAI voices offered. */
    serverVoices: string[];
  };
};
