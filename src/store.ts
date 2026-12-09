/** What the app remembers between visits, in localStorage: the settings and the stories told. */
import type { StoryLength, Told, TravelMode } from '../shared/types.ts';
import { presetSettings, ROUTES } from './routes.ts';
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

  /** Where the trip's location comes from: "gps" (Live), or "spot" or "trip" (Test). */
  source: TestSource | 'gps';

  /** The Test source to go back to when switching from Live. */
  testSource: TestSource;

  /** How many times faster than real time a Test trip travels its route. */
  simSpeedup: number;

  /** For the "spot" source: a place's name, or coordinates. */
  spot: string;

  /** For the "spot" source: degrees from north the traveler is facing, or '' for no direction. */
  spotHeading: string;

  /** For the "spot" source: walking or driving there, and if driving, how fast. */
  spotMode: 'walking' | 'driving';
  spotSpeed: SpotSpeed;

  /** For the "trip" source: where it starts and ends, each a place's name or coordinates, and how it's traveled. */
  tripFrom: string;
  tripTo: string;
  tripMode: TravelMode;
};

/** Test mode's two ways to try the app: at one spot, or along a trip from one place to another. */
export type TestSource = 'spot' | 'trip';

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
  tripFrom: '',
  tripTo: '',
  tripMode: 'driving',
};

const KEY = { settings: 'jj.settings', history: 'jj.history', welcomed: 'jj.welcomed' };

/** The saved settings, with defaults for anything never set (or unreadable). */
export function loadSettings(): Settings {
  try {
    const saved: Partial<Record<keyof Settings, unknown>> = JSON.parse(localStorage.getItem(KEY.settings) ?? '{}');
    return migrate({ ...DEFAULTS, ...(saved as Partial<Settings>) }, saved);
  } catch {
    return { ...DEFAULTS };
  }
}

/**
 * Settings saved by earlier versions, brought up to date:
 *   - Before the Live/Test switch, a test source was saved only as the source.
 *   - Before trips were picked on the map, Test mode traveled fixed routes, saved by id: each is
 *     now a preset trip.
 */
export function migrate(settings: Settings, saved: Partial<Record<keyof Settings, unknown>>): Settings {
  const oldTestSource = saved.testSource ?? (saved.source !== 'gps' ? saved.source : undefined);
  const preset = ROUTES.find((route) => route.id === oldTestSource);
  if (preset) {
    const trip = presetSettings(preset);
    return { ...settings, ...trip, source: saved.source === 'gps' ? 'gps' : 'trip' };
  }

  const testSource = oldTestSource === 'trip' ? 'trip' : 'spot';
  const source = saved.source === 'trip' || saved.source === 'spot' ? saved.source : 'gps';
  return { ...settings, testSource, source: saved.source === undefined ? settings.source : source };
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
