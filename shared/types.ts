import type { LatLon } from './geo.ts';
import type { Effort } from './models.ts';

export type TravelMode = 'driving' | 'walking';
export type StoryLength = 'short' | 'medium' | 'long';

/** The kinds of subject the narrator can talk about. */
export const CANDIDATE_KINDS = [
  'wikipedia',
  'road',
  'neighborhood',
  'town',
  'county',
  'state',
  'person',
  'geography',
] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];

/**
 * What the listener has asked to hear more or less of on a trip, worked out from their requests
 * (server/preferences.ts). The ranking uses the weights and topics to choose subjects
 * (server/select.ts), and the storyteller gets the note (server/prompts.ts).
 */
export type ListenerPreference = {
  /** The listener's requests on this trip, in their own words, oldest first. */
  requests: string[];

  /** For the storyteller: how to tell the stories and what to bring out, in a sentence or two. Empty for none. */
  note: string;

  /** A multiplier on each kind of subject's score, e.g. 0.3 for people when they asked for fewer: 1 leaves it as it is. */
  kindWeights: Record<CandidateKind, number>;

  /** Short words or phrases: a subject whose name or description mentions one is favored, or avoided. */
  favor: string[];
  avoid: string[];
};

/** No preference: every kind of subject weighed as usual, and nothing favored or avoided. */
export const NO_PREFERENCE: ListenerPreference = {
  requests: [],
  note: '',
  kindWeights: { wikipedia: 1, road: 1, neighborhood: 1, town: 1, county: 1, state: 1, person: 1, geography: 1 },
  favor: [],
  avoid: [],
};

/** What POST /api/preference answers: the preference after the listener's request, and what to say back. */
export type PreferenceAnswer = {
  preference: ListenerPreference;

  /** A short sentence for the narrator to say, so the listener knows they were understood. */
  acknowledgement: string;
  usage: StoryUsage;
};

/** Something the narrator could talk about. */
export type Candidate = {
  /** Stable id used to track what's been told, e.g. "wiki:12345" or "place:town:Metuchen". */
  id: string;
  name: string;
  kind: CandidateKind;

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

  /** A person: the place they're connected to, and what its article's list says about them. */
  connectedTo?: string;
  connection?: string;

  /** Geography: whether the feature is a major one, linked to Wikipedia or Wikidata in OpenStreetMap. */
  isMajor?: boolean;
};

export type ScoredCandidate = Candidate & {
  score: number;

  /** Human-readable breakdown of the score, for the debug panel. */
  why: string;
};

/** The kinds of subject that are areas (or a road) with an outline on the map. */
export type AreaKind = 'road' | 'neighborhood' | 'town' | 'county' | 'state';

/** An area's outline, as GeoJSON (https://datatracker.ietf.org/doc/html/rfc7946#section-3.1). */
export type Area = {
  name: string;
  kind: AreaKind;
  geometry: { type: string; coordinates: unknown[] };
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

  /** What the listener has asked to hear more or less of on this trip, if anything. */
  preference?: ListenerPreference;

  /** Force a particular subject (from the debug panel). */
  subjectId?: string;

  /** Which Claude model to tell it with, and how hard it thinks; the deployment's settings when left out. */
  model?: string;
  effort?: Effort;

  /** The trip it's for, and an id for the story, both made by the app: with them, the story is kept (history.ts). */
  tripId?: string;
  storyId?: string;
};

/** What telling a story took, and what it cost at list prices: everything the API says about the call. */
export type StoryUsage = {
  /** The model asked, and the one that answered: another, when a declined story was retried on a fallback. */
  model: string;
  servedBy: string;
  effort: Effort;
  inputTokens: number;

  /** Including the model's thinking, which is billed as output. */
  outputTokens: number;

  /** How many of the output tokens were thinking, when the API says. */
  thinkingTokens?: number;

  /** Prompt tokens written to and read from the cache. */
  cacheWriteTokens: number;
  cacheReadTokens: number;

  /** Each model's share, when more than one answered (a fallback after a decline). */
  attempts?: (TokenCountsByModel & { type: string })[];
  serviceTier?: string;
  speed?: string;
  inferenceGeo?: string;
  stopReason?: string;

  /** Milliseconds from asking to the first words of the story, and to its end. */
  msToFirstText?: number;
  msTotal: number;

  /** At list prices (shared/models.ts), each attempt at its own model's; missing for a model not listed. */
  costUsd?: number;
};

/** One model's tokens in a call. */
export type TokenCountsByModel = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
};

/** Newline-delimited JSON events streamed back from POST /api/story. */
export type StoryEvent =
  | { type: 'context'; placeLine: string; candidates: ScoredCandidate[] }
  | { type: 'subject'; subject: ScoredCandidate }
  | { type: 'title'; title: string }
  | { type: 'text'; delta: string }
  | { type: 'usage'; usage: StoryUsage }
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
  story?: {
    /** The models and effort levels a story can be told with, and the deployment's own choice. Missing only before a deployment answers. */
    models: { id: string; label: string }[];
    efforts: Effort[];
    defaultModel: string;
    defaultEffort: Effort;
  };
  voice: {
    /** Whether it can speak in OpenAI voices (POST /api/tts): only when it has an OpenAI key. */
    server: boolean;
    /** The OpenAI voices offered. */
    serverVoices: string[];
  };

  /** Whether it keeps past trips (/api/trips): only with a database. Missing only before a deployment answers. */
  history?: boolean;
};

/** A trip as it starts: the app makes its id. */
export type TripStart = {
  id: string;
  startedAt: number;

  /** Where its positions came from: GPS, a spot picked on the map, or a simulated trip. */
  source: 'gps' | 'spot' | 'trip';
  mode: TravelMode;

  /** What it's called in the list, e.g. "Spot: Bixby Creek Bridge" or "Metuchen to New Brunswick". */
  label: string;
};

/** Where a story was told, from the app: kept with what the server knows of it. */
export type StoryPlayback = {
  id: string;

  /** Its place in the trip, from 1. */
  number: number;
  startedAt: number;
  startedPos: LatLon;
  endedAt?: number;
  endedPos?: LatLon;
};

/** What the app adds to a trip as it goes: where it's been, which stories were told, and when it ended. */
export type TripUpdate = {
  endedAt?: number;
  trail?: LatLon[];
  stories?: StoryPlayback[];
};

/** A past trip, in the list. */
export type TripSummary = TripStart & {
  endedAt?: number;

  /** Who took it: their email address. None for trips from before there were testers. */
  owner?: string;

  /** Stories told, and what all the stories asked for on it cost, told or not. */
  storyCount: number;
  costUsd: number;

  /** What its stories' speech cost, when an OpenAI voice spoke them: audio kept from before is free. */
  speechCostUsd: number;
};

/** What the listener thought of a story or a trip: a thumbs up or down, and a note. */
export type Feedback = {
  rating?: 'good' | 'bad';
  note?: string;
  updatedAt: number;
};

/** A story's speech by an OpenAI voice: every time it was spoken, live or played again. */
export type StorySpeech = {
  /** Requests for its audio (a story is spoken a few sentences at a time), and how many were kept from before. */
  requests: number;
  cachedRequests: number;
  characters: number;

  /** Estimated, at list prices, for the audio that wasn't kept from before. */
  costUsd: number;
};

/** A story kept from a trip: what was asked for, what was told, what it took, and where it was told. */
export type StoredStory = {
  id: string;
  tripId: string;
  createdAt: number;

  /** Whether it was told: a story asked for ahead of time can be dropped unheard, but it still cost. */
  isPlayed: boolean;
  number?: number;
  startedAt?: number;
  startedPos?: LatLon;
  endedAt?: number;
  endedPos?: LatLon;
  subject: Candidate;
  title: string;
  text: string;

  /** Where the story was asked for, in words, and the message Claude was sent. */
  placeLine: string;
  prompt: string;

  /** What was asked for, without the trip's earlier stories. */
  request: Omit<StoryRequest, 'told'>;
  usage?: StoryUsage;
  speech?: StorySpeech;
  feedback?: Feedback;
};

/** A past trip, with where it went and all its stories. */
export type StoredTrip = TripSummary & {
  feedback?: Feedback;
  trail: LatLon[];
  stories: StoredStory[];
};

/** What one person's stories and speech have cost, at list prices. */
export type PersonSpending = {
  person: string;
  todayUsd: number;
  weekUsd: number;
  totalUsd: number;

  /** Stories told, on trips or not. */
  stories: number;
  lastAt: number;
};

/** Who's signed in, and what they've spent today against their limit. */
export type Me = {
  person: string;
  isAdmin: boolean;
  spentTodayUsd: number;

  /** Their daily limit, in US dollars: none for an admin, or when the deployment sets none. */
  dailyLimitUsd?: number;
};
