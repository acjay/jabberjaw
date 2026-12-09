import type { LatLon } from './geo.ts';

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
