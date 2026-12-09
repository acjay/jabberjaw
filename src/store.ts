/** What the app remembers between visits, in localStorage: the settings and the stories told. */
import type { StoryLength, Told } from '../shared/types.ts';
import type { Engine } from './voice.ts';

/** How fast a driver at a test spot is going: through town, or on the highway. */
export type SpotSpeed = 'city' | 'highway';

/** Everything in the settings panel. */
export type Settings = {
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

  /** Where the trip's location comes from: "gps" (Live), or "spot" or a simulated route id (Test). */
  source: string;

  /** The Test source to go back to when switching from Live: "spot" or a simulated route id. */
  testSource: string;
  simSpeedup: number;

  /** For the "spot" source: a place's name, or coordinates. */
  spot: string;

  /** For the "spot" source: degrees from north the traveler is facing, or '' for no direction. */
  spotHeading: string;

  /** For the "spot" source: walking or driving there, and if driving, how fast. */
  spotMode: 'walking' | 'driving';
  spotSpeed: SpotSpeed;
};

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
  testSource: 'spot',
  simSpeedup: 1,
  spot: '',
  spotHeading: '',
  spotMode: 'driving',
  spotSpeed: 'highway',
};

const KEY = { settings: 'jj.settings', history: 'jj.history', welcomed: 'jj.welcomed' };

/** The saved settings, with defaults for anything never set (or unreadable). */
export function loadSettings(): Settings {
  try {
    const saved: Partial<Settings> = JSON.parse(localStorage.getItem(KEY.settings) ?? '{}');

    // Saved before there was a Live/Test switch: a test source saved then is the one to go back to.
    const testSource = saved.testSource ?? (saved.source && saved.source !== 'gps' ? saved.source : undefined);
    return { ...DEFAULTS, ...saved, ...(testSource ? { testSource } : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

/** Save every setting. */
export function saveSettings(settings: Settings) {
  localStorage.setItem(KEY.settings, JSON.stringify(settings));
}

/** Stories already told, newest first. Kept across sessions so we don't repeat ourselves. */
export function loadHistory(): Told[] {
  try {
    return JSON.parse(localStorage.getItem(KEY.history) ?? '[]');
  } catch {
    return [];
  }
}

/** Remember a story, keeping the newest 300. */
export function addToHistory(told: Told) {
  localStorage.setItem(KEY.history, JSON.stringify([told, ...loadHistory()].slice(0, 300)));
}

/** Forget every story, so subjects can be told again. */
export function clearHistory() {
  localStorage.removeItem(KEY.history);
}

/** True only the first time it's asked on this device: for showing the welcome once. */
export function firstVisit(): boolean {
  const first = !localStorage.getItem(KEY.welcomed);
  localStorage.setItem(KEY.welcomed, '1');
  return first;
}
