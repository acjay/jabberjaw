/** What the app remembers between visits, in localStorage: the settings and the stories told. */
import { z } from 'zod';
import { ToldSchema } from '../shared/schemas.ts';
import type { StoryLength, Told, TravelMode } from '../shared/types.ts';
import { presetSettings, ROUTES } from './routes.ts';
import { placeFromText, type Place } from './spot.ts';
import { DEFAULT_SERVER_VOICE, type Engine } from './voice.ts';

/** How fast a driver at a test spot is going: through town, or on the highway. */
export type SpotSpeed = 'city' | 'highway';

/** The directions Test mode's map offers a driver, in degrees clockwise from north. */
export const COMPASS_HEADINGS = [0, 45, 90, 135, 180, 225, 270, 315] as const;
export type CompassHeading = (typeof COMPASS_HEADINGS)[number];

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
  shouldWaitForMovement: boolean;

  /** Whether soft music plays between stories (src/music.ts). */
  hasMusic: boolean;

  styleNotes: string;

  /** Where the trip's location comes from: "gps" (Live), or "spot" or "trip" (Test). */
  source: TestSource | 'gps';

  /** The Test source to go back to when switching from Live. */
  testSource: TestSource;

  /** How many times faster than real time a Test trip travels its route. */
  simSpeedup: number;

  /** For the "spot" source: where, or null until one is picked. */
  spot: Place | null;

  /** For the "spot" source: which way a driver is heading, or null for no direction. */
  spotHeading: CompassHeading | null;

  /** For the "spot" source: walking or driving there, and if driving, how fast. */
  spotMode: 'walking' | 'driving';
  spotSpeed: SpotSpeed;

  /** For the "trip" source: where it starts and ends, each null until picked, and how it's traveled. */
  tripFrom: Place | null;
  tripTo: Place | null;
  tripMode: TravelMode;
};

/** Test mode's two ways to try the app: at one spot, or along a trip from one place to another. */
export type TestSource = 'spot' | 'trip';

const DEFAULTS: Settings = {
  length: 'medium',
  mode: 'auto',
  engine: 'server',
  serverVoice: DEFAULT_SERVER_VOICE,
  rate: 1,
  gap: 4,
  shouldWaitForMovement: true,
  hasMusic: true,
  styleNotes: '',
  source: 'gps',
  testSource: 'spot',
  simSpeedup: 1,
  spot: null,
  spotHeading: null,
  spotMode: 'driving',
  spotSpeed: 'highway',
  tripFrom: null,
  tripTo: null,
  tripMode: 'driving',
};

/** A saved place. Before places were structured, they were saved as text, or '' for none. */
const SavedPlace = z.preprocess(
  (value) => (typeof value === 'string' ? (placeFromText(value) ?? null) : value),
  z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('point'), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }),
      z.object({ kind: z.literal('named'), name: z.string().trim().min(1) }),
    ])
    .nullable(),
);

/** A saved heading. Before headings were structured, they were saved as text, or '' for none. */
const SavedHeading = z.preprocess(
  (value) => (value === '' ? null : typeof value === 'string' ? Number(value) : value),
  z.union(COMPASS_HEADINGS.map((heading) => z.literal(heading))).nullable(),
);

/**
 * The saved settings, each checked on its own: one that's missing or can't be read takes its
 * default, and the rest are kept. Test sources are left to `migrate`, which reads the old ones.
 */
const SavedSettings = z.object({
  length: z.enum(['short', 'medium', 'long']).catch(DEFAULTS.length),
  mode: z.enum(['auto', 'driving', 'walking']).catch(DEFAULTS.mode),
  engine: z.enum(['browser', 'server']).catch(DEFAULTS.engine),
  browserVoice: z.string().optional().catch(undefined),
  serverVoice: z.string().catch(DEFAULTS.serverVoice),
  rate: z.number().positive().catch(DEFAULTS.rate),
  gap: z.number().nonnegative().catch(DEFAULTS.gap),
  shouldWaitForMovement: z.boolean().catch(DEFAULTS.shouldWaitForMovement),
  hasMusic: z.boolean().catch(DEFAULTS.hasMusic),

  /** Saved as `waitForMovement` before booleans were named for what they say. */
  waitForMovement: z.boolean().optional().catch(undefined),
  styleNotes: z.string().catch(DEFAULTS.styleNotes),
  simSpeedup: z.number().positive().catch(DEFAULTS.simSpeedup),
  spot: SavedPlace.catch(DEFAULTS.spot),
  spotHeading: SavedHeading.catch(DEFAULTS.spotHeading),
  spotMode: z.enum(['walking', 'driving']).catch(DEFAULTS.spotMode),
  spotSpeed: z.enum(['city', 'highway']).catch(DEFAULTS.spotSpeed),
  tripFrom: SavedPlace.catch(DEFAULTS.tripFrom),
  tripTo: SavedPlace.catch(DEFAULTS.tripTo),
  tripMode: z.enum(['driving', 'walking']).catch(DEFAULTS.tripMode),
}) satisfies z.ZodType<Omit<Settings, 'source' | 'testSource'>>;

/**
 * The version of the saved settings, bumped when an old default should give way to a new one:
 * 2 since the OpenAI voice became the default.
 */
const SETTINGS_VERSION = 2;

/** Saved settings as they were read, before checking: any field, from any version. */
type SavedRecord = Partial<Record<keyof Settings | 'settingsVersion', unknown>>;

const KEY = { settings: 'jj.settings', history: 'jj.history', welcomed: 'jj.welcomed' };

/** The saved settings, with defaults for anything never set (or unreadable). */
export function loadSettings(): Settings {
  try {
    const saved: SavedRecord = JSON.parse(localStorage.getItem(KEY.settings) ?? '{}');
    const { waitForMovement, ...read } = SavedSettings.parse(saved ?? {});
    const shouldWaitForMovement = (saved ?? {}).shouldWaitForMovement === undefined ? waitForMovement : undefined;
    return migrate(
      { ...DEFAULTS, ...read, ...(shouldWaitForMovement === undefined ? {} : { shouldWaitForMovement }) },
      saved ?? {},
    );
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
export function migrate(settings: Settings, saved: SavedRecord): Settings {
  const voiced = migrateVoice(settings, saved);
  return migrateSource(voiced, saved);
}

/**
 * Settings saved before the OpenAI voice became the default (settings version 1) kept the device's
 * voice only because it was the default then: they move to the new default. A device voice picked
 * by name is kept.
 */
function migrateVoice(settings: Settings, saved: SavedRecord): Settings {
  const version = typeof saved.settingsVersion === 'number' ? saved.settingsVersion : 1;
  const hasPickedDeviceVoice = typeof saved.browserVoice === 'string';
  if (version >= 2 || settings.engine !== 'browser' || hasPickedDeviceVoice) return settings;

  return { ...settings, engine: 'server' };
}

/** The Live or Test source, from the way earlier versions saved it. */
function migrateSource(settings: Settings, saved: SavedRecord): Settings {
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

/** Save every setting, marked with the version they were saved by (see `migrate`). */
export function saveSettings(settings: Settings) {
  localStorage.setItem(KEY.settings, JSON.stringify({ ...settings, settingsVersion: SETTINGS_VERSION }));
}

/** Stories already told, newest first. Kept across sessions so we don't repeat ourselves. */
export function loadHistory(): Told[] {
  try {
    const saved = z.array(z.unknown()).parse(JSON.parse(localStorage.getItem(KEY.history) ?? '[]'));

    // Keep every entry that's readable, rather than losing them all to one that isn't.
    return saved.flatMap((entry) => {
      const told = ToldSchema.safeParse(entry);
      return told.success ? [told.data] : [];
    });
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
export function isFirstVisit(): boolean {
  const first = !localStorage.getItem(KEY.welcomed);
  localStorage.setItem(KEY.welcomed, '1');
  return first;
}
