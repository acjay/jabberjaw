import type { LatLon } from './geo.ts';

export type TravelMode = 'driving' | 'walking';
export type StoryLength = 'short' | 'medium' | 'long';

/** Something the narrator could talk about. */
export interface Candidate {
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
}

export interface ScoredCandidate extends Candidate {
  score: number;
  /** Human-readable breakdown of the score, for the debug panel. */
  why: string;
}

export interface Told {
  subjectId: string;
  subjectName: string;
  title: string;
  at: number;
}

export interface StoryRequest {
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
}

/** Newline-delimited JSON events streamed back from POST /api/story. */
export type StoryEvent =
  | { type: 'context'; placeLine: string; candidates: ScoredCandidate[] }
  | { type: 'subject'; subject: ScoredCandidate }
  | { type: 'title'; title: string }
  | { type: 'text'; delta: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

/** A place picked to try the app at, without going there. */
export interface Spot extends LatLon {
  /** What it's called, e.g. "Bixby Creek Bridge, Cabrillo Highway, Monterey County". */
  label: string;
}
