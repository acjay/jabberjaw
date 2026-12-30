/**
 * The bridge to the Android app, which runs this web app as its whole interface and lends it what a
 * web page cannot do with the phone locked: GPS, speech, timers that keep running with the screen
 * off, and the notification that keeps a trip alive (android/app/src/main/java/app/jabberjaw/Bridge.kt).
 *
 * Outside the Android app, `androidApp()` is undefined and everything here falls back to the
 * browser's own APIs, so the rest of the app works the same in both.
 *
 * ## The two directions
 *
 * - **Web to Android:** the app adds `window.JabberjawAndroid`, whose methods take strings and
 *   numbers. They return at once; any result comes back as an event.
 * - **Android to web:** the app sends events as `jabberjaw-native` DOM events on `window`, each
 *   carrying one JSON object. `onNativeEvent` parses them with Zod and hands them to listeners.
 *
 * ## Compatibility
 *
 * The web app is deployed far more often than testers update the Android app, so this file must
 * keep working with every Android build still installed. `version()` says which bridge an install
 * has: add a method only with a version check here, and never change what an existing one means.
 */
import { z } from 'zod';

/**
 * The bridge this file was written for. Older installs have a lower number. 2 added `hearRequest`,
 * the `heard`, `heardError`, `request` and `requestError` events, and the `start` control. 3 added
 * the `speechReady` event.
 */
export const BRIDGE_VERSION = 3;

/** What the Android app offers, as `window.JabberjawAndroid` (Bridge.kt). */
export type AndroidApp = {
  /** The bridge's version, `BRIDGE_VERSION` in Bridge.kt. */
  version(): number;

  /** The app's own version, e.g. "0.1.42". */
  appVersion(): string;

  /** Ask which Jabberjaw server the app opens, e.g. a branch's preview, and open it. */
  chooseServer(): void;

  /** Start sending `fix` events, asking for the location permission first if needed. */
  startLocation(): void;
  stopLocation(): void;

  /** Speak `text` in the phone's own voice, at `rate` (1 is normal); a `speechDone` event follows. */
  speak(id: string, text: string, rate: number): void;

  /**
   * Start fetching `text` in an OpenAI voice from the server's `/api/tts`, ahead of playing it. With a
   * `storyId` (or an empty string for none), the server keeps the cost with that story.
   */
  prepareServerSpeech(id: string, text: string, voice: string, storyId: string): void;

  /**
   * Play what `prepareServerSpeech` fetched, or speak its text in the phone's voice if the fetch
   * failed; a `speechDone` event follows.
   */
  playServerSpeech(id: string, rate: number): void;

  /** Stop speaking, and forget everything prepared. */
  stopSpeech(): void;
  pauseSpeech(): void;
  resumeSpeech(): void;

  /** Send a `timer` event with this id after `ms` milliseconds, even with the screen off. */
  setTimer(id: string, ms: number): void;
  clearTimer(id: string): void;

  /** A trip started: show the notification and keep the app running with the screen off. */
  tripStarted(): void;
  tripStopped(): void;

  /** What the notification shows: the story being told, and its subject. */
  nowPlaying(title: string, subtitle: string): void;

  /**
   * Listen for one spoken request with the phone's speech recognizer; a `heard` or `heardError`
   * event with this id follows. Since version 2: check `version()` first.
   */
  hearRequest?(id: string): void;
};

/** The page's window, as far as the bridge needs it: where the Android app's events arrive, and the app itself. */
type BridgeHost = EventTarget & { JabberjawAndroid?: AndroidApp };

/**
 * The page's window. Read through `globalThis`, so that this module also type-checks and runs in
 * tests, which have no DOM and stand a plain EventTarget in for it.
 */
function host(): BridgeHost | undefined {
  return (globalThis as { window?: BridgeHost }).window;
}

/** The Android app's bridge, when this page runs inside it. */
export function androidApp(): AndroidApp | undefined {
  return host()?.JabberjawAndroid;
}

/** The name of the DOM event that carries the Android app's events. */
export const NATIVE_EVENT = 'jabberjaw-native';

/** An event from the Android app. */
export const NativeEventSchema = z.discriminatedUnion('type', [
  /** A GPS fix. Heading and speed are present only when the phone measured them. */
  z.object({
    type: z.literal('fix'),
    lat: z.number(),
    lon: z.number(),
    accuracy: z.number().optional(),
    heading: z.number().optional(),
    speed: z.number().optional(),
    time: z.number(),
  }),

  /** Location cannot be had, e.g. the permission was refused. */
  z.object({ type: z.literal('locationError'), message: z.string() }),

  /** The OpenAI speech with this id has been fetched, or could not be, so it can play at once. Since version 3. */
  z.object({ type: z.literal('speechReady'), id: z.string() }),

  /** The speech with this id has finished, or was given up on. */
  z.object({ type: z.literal('speechDone'), id: z.string() }),

  /** The timer with this id is due. */
  z.object({ type: z.literal('timer'), id: z.string() }),

  /**
   * A button on the notification, in Android Auto, or on a headset. `start` (since version 2) asks
   * to start a trip, e.g. Play pressed in the car with no trip going.
   */
  z.object({ type: z.literal('control'), action: z.enum(['stop', 'pause', 'play', 'skip', 'start']) }),

  /** What was heard for `hearRequest` with this id, or why nothing was. Since version 2. */
  z.object({ type: z.literal('heard'), id: z.string(), text: z.string() }),
  z.object({ type: z.literal('heardError'), id: z.string(), message: z.string() }),

  /**
   * A request for the stories to come, from the app rather than the page: said after the Ask button
   * on the notification or in Android Auto, or "Hey Google, play … on Jabberjaw". Since version 2.
   */
  z.object({ type: z.literal('request'), text: z.string() }),

  /** The Ask button heard nothing, or has no microphone. Since version 2. */
  z.object({ type: z.literal('requestError'), message: z.string() }),
]);

export type NativeEvent = z.infer<typeof NativeEventSchema>;

/**
 * Calls `listener` with each event the Android app sends; returns a function that stops. Events
 * that do not parse, e.g. a type from a newer Android build, are skipped.
 */
export function onNativeEvent(listener: (event: NativeEvent) => void): () => void {
  const handle = (domEvent: Event) => {
    const parsed = NativeEventSchema.safeParse((domEvent as CustomEvent).detail);
    if (parsed.success) listener(parsed.data);
  };

  const page = host();
  page?.addEventListener(NATIVE_EVENT, handle);
  return () => page?.removeEventListener(NATIVE_EVENT, handle);
}

/** The Android app, when it can hear requests: from bridge version 2. */
export function androidHearing(): (AndroidApp & { hearRequest(id: string): void }) | undefined {
  const android = androidApp();
  if (!android || android.version() < 2 || !android.hearRequest) return undefined;

  return android as AndroidApp & { hearRequest(id: string): void };
}

/** A new id for a speech or timer request. */
export function nativeId(): string {
  return crypto.randomUUID();
}

/**
 * Waits `ms` milliseconds, or until `signal` aborts. In the Android app it uses the app's timers,
 * since a page's own timers slow to a crawl while the screen is off.
 */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();

    const android = androidApp();
    if (!android) {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
      return;
    }

    const id = nativeId();
    const stopListening = onNativeEvent((event) => {
      if (event.type === 'timer' && event.id === id) finish();
    });
    const finish = () => {
      stopListening();
      resolve();
    };

    signal.addEventListener('abort', () => (android.clearTimer(id), finish()), { once: true });
    android.setTimer(id, ms);
  });
}
