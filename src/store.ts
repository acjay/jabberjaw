import type { StoryLength, Told } from '../shared/types.ts';
import type { Engine } from './narrator.ts';

export interface Settings {
  length: StoryLength;
  mode: 'auto' | 'driving' | 'walking';
  engine: Engine;
  browserVoice?: string;
  serverVoice: string;
  rate: number;
  /** Seconds of quiet between stories. */
  gap: number;
  /** Don't start talking until the traveler has moved ~100 ft, so it doesn't narrate your driveway. */
  waitForMovement: boolean;
  styleNotes: string;
  /** "gps", "spot", or a simulated route id. */
  source: string;
  simSpeedup: number;
  /** For the "spot" source: a place's name, or coordinates. */
  spot: string;
  /** For the "spot" source: degrees from north the traveler is facing, or '' for no direction. */
  spotHeading: string;
}

const DEFAULTS: Settings = {
  length: 'medium',
  mode: 'auto',
  engine: 'browser',
  serverVoice: 'ash',
  rate: 1,
  gap: 4,
  waitForMovement: true,
  styleNotes: '',
  source: 'gps',
  simSpeedup: 1,
  spot: '',
  spotHeading: '',
};

const KEY = { settings: 'jj.settings', history: 'jj.history', welcomed: 'jj.welcomed' };

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY.settings) ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  localStorage.setItem(KEY.settings, JSON.stringify(s));
}

/** Stories already told, newest first. Kept across sessions so we don't repeat ourselves. */
export function loadHistory(): Told[] {
  try {
    return JSON.parse(localStorage.getItem(KEY.history) ?? '[]');
  } catch {
    return [];
  }
}

export function addToHistory(t: Told) {
  localStorage.setItem(KEY.history, JSON.stringify([t, ...loadHistory()].slice(0, 300)));
}

export function clearHistory() {
  localStorage.removeItem(KEY.history);
}

export function firstVisit(): boolean {
  const first = !localStorage.getItem(KEY.welcomed);
  localStorage.setItem(KEY.welcomed, '1');
  return first;
}
