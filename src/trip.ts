/**
 * A trip: Start begins one with GPS, a simulated route or a spot you choose; from then on, the
 * narration loop asks /api/story for a story, speaks it, rests, and asks again, until Stop.
 *
 * The entry point is `Trip`. It knows nothing of the page: it keeps its state in `state`, and tells
 * subscribers when that changes (`subscribe`), so the UI can draw it (see App.tsx). Errors along
 * the way don't throw: they show up as `state.error`, and the loop tries again later.
 */
import { distanceM } from '../shared/geo.ts';
import type { ScoredCandidate, StoryEvent, StoryRequest, Told, TravelMode } from '../shared/types.ts';
import { type Fix, GpsSource, type LocationSource, SimSource, SpotSource } from './location.ts';
import { Narrator } from './narrator.ts';
import type { VoiceSettings } from './voice.ts';
import { ROUTES } from './routes.ts';
import { findSpot } from './spot.ts';
import { addToHistory, clearHistory, firstVisit, loadHistory, type Settings } from './store.ts';

const WELCOME = "Welcome to Jabberjaw! Once your trip begins, I'll start telling you about the places you pass by.";

/** "Wait for movement" threshold: about 100 feet. */
const START_DISTANCE_M = 30;

/** After an error, wait this long before trying again. */
const RETRY_MS = 15_000;

/** How many stories the "Heard" list shows. */
const HISTORY_SHOWN = 30;

export type Phase = 'off' | 'waiting' | 'looking' | 'telling' | 'resting';

/** The story being told, or the last one told. */
export type NowTelling = { subject: string; title: string; transcript: string };

/** Everything the page shows about the trip. A new object each time anything changes. */
export type TripState = {
  phase: Phase;

  /** What the status shows instead of the phase's own label, e.g. "Finding the spot…". */
  label?: string;
  paused: boolean;
  error?: string;
  now?: NowTelling;
  fix?: Fix;
  startFix?: Fix;
  mode: TravelMode;

  /** Where the "spot" source is, once found. */
  spotLabel?: string;

  /** The last story request's surroundings: where, and what could be talked about. */
  placeLine: string;
  candidates: ScoredCandidate[];
  chosenId?: string;
  history: Told[];
};

export class Trip {
  state: TripState;
  private listeners = new Set<() => void>();
  private narrator: Narrator;
  private source?: LocationSource;

  /** Recent fixes, for working out walking vs. driving. */
  private recentFixes: Fix[] = [];

  /** Bumped whenever the current story should be abandoned (skip/stop). */
  private storyAbort = new AbortController();

  /** Each Start begins a new session; a loop from an earlier session quietly exits. */
  private session = 0;

  /** A subject the listener picked in the debug panel, to be told next. */
  private requestedSubject?: string;
  private wakeLock?: WakeLockSentinel;
  private wakeUp: () => void = () => {};

  constructor(private settings: Settings) {
    this.narrator = new Narrator(this.voiceSettings());
    this.state = {
      phase: 'off',
      paused: false,
      mode: 'walking',
      placeLine: '',
      candidates: [],
      history: loadHistory().slice(0, HISTORY_SHOWN),
    };
    this.state.mode = this.travelMode();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.state.phase !== 'off') void this.requestWakeLock();
    });
  }

  // -------------------------------------------------------------------------------------------
  // For the UI

  /** Call `listener` whenever `state` changes; returns a function that stops. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  /** The settings changed: use them from now on. */
  updateSettings(settings: Settings) {
    this.settings = settings;
    this.narrator.voice = this.voiceSettings();
    this.update({});
  }

  /** Start a trip: from the Start button, so it can unlock audio. */
  start = async () => {
    this.narrator.voice = this.voiceSettings();
    this.narrator.unlock(); // must happen inside the click
    this.recentFixes = [];
    this.storyAbort = new AbortController();
    this.update({ error: undefined, paused: false, startFix: undefined });
    const mySession = ++this.session;

    // Stopped while finding the spot, or it couldn't be found.
    const found = await this.locationSource();
    if (!found || mySession !== this.session) return;

    this.source = found;
    this.source.start(this.onFix, (message) => {
      this.update({ error: message });
      this.stop();
    });

    void this.requestWakeLock();
    this.setPhase('waiting');
    this.setupMediaSession();

    if (firstVisit()) await this.narrator.say(WELCOME);
    void this.runLoop(mySession);
  };

  stop = () => {
    this.session++; // ends this session's loop, and a start still finding its spot
    this.setPhase('off');
    this.storyAbort.abort();
    this.narrator.reset();
    this.source?.stop();
    this.source = undefined;
    this.wakeUp();
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = undefined;
  };

  skip = () => {
    this.storyAbort.abort();
    this.narrator.reset();
    if (this.state.paused) this.togglePause();
  };

  togglePause = () => {
    const paused = !this.state.paused;
    if (paused) this.narrator.pause();
    else this.narrator.resume();
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
    this.state = { ...this.state, paused };
    this.setPhase(this.state.phase);
  };

  /** Don't wait for the traveler to move: tell a story now. */
  talkNow = () => this.wakeUp();

  /** Jump the queue with a specific subject (from the debug panel). */
  tellAbout = (subjectId: string) => {
    if (this.state.phase === 'off') return;

    this.requestedSubject = subjectId;
    this.skip();
    this.wakeUp();
  };

  forgetHistory = () => {
    clearHistory();
    this.update({ history: [] });
  };

  // -------------------------------------------------------------------------------------------
  // State

  private update(changes: Partial<TripState>) {
    this.state = { ...this.state, ...changes };
    this.state.mode = this.travelMode();
    for (const listener of this.listeners) listener();
  }

  private setPhase(phase: Phase, label?: string) {
    this.update({ phase, label });
  }

  private voiceSettings(): VoiceSettings {
    return {
      engine: this.settings.engine,
      browserVoice: this.settings.browserVoice,
      rate: this.settings.rate,
      serverVoice: this.settings.serverVoice,
    };
  }

  private travelMode(): TravelMode {
    // At a spot, the map's choice of walking or driving is the mode.
    if (this.settings.source === 'spot') return this.settings.spotMode;

    if (this.settings.mode !== 'auto') return this.settings.mode;

    // Driving if we've gone faster than a brisk jog at any point in the last minute.
    const fastest = Math.max(0, ...this.recentFixes.map((recent) => recent.speed ?? 0));
    return fastest > 3.5 ? 'driving' : 'walking';
  }

  // -------------------------------------------------------------------------------------------
  // The narration loop: wait for movement → pick and tell a story → rest → repeat.

  /** The source the settings ask for, or none if the spot to try can't be found. */
  private async locationSource(): Promise<LocationSource | undefined> {
    const route = ROUTES.find((simulated) => simulated.id === this.settings.source);
    if (route) return new SimSource(route, this.settings.simSpeedup);

    if (this.settings.source !== 'spot') return new GpsSource();

    this.setPhase('looking', 'Finding the spot…');
    let spot;
    try {
      spot = await findSpot(this.settings.spot);
    } catch (error) {
      this.update({ error: error instanceof Error ? error.message : String(error) });
      this.stop();
      return undefined;
    }

    this.update({ spotLabel: spot.label });
    const heading = this.settings.spotHeading === '' ? undefined : Number(this.settings.spotHeading);
    return new SpotSource(spot, this.settings.spotMode, heading, this.settings.spotSpeed);
  }

  private onFix = (next: Fix) => {
    this.recentFixes = [...this.recentFixes.filter((recent) => next.time - recent.time < 60_000), next];
    this.update({ fix: next, startFix: this.state.startFix ?? next });
    if (this.state.phase === 'waiting' && this.hasMoved()) this.wakeUp();
  };

  private hasMoved() {
    const { fix, startFix } = this.state;
    return (
      !this.settings.waitForMovement ||
      this.settings.source !== 'gps' ||
      (!!fix && !!startFix && distanceM(fix, startFix) > START_DISTANCE_M)
    );
  }

  /** Tell stories one after another, until Stop or a newer Start. */
  private async runLoop(mySession: number) {
    const live = () => this.state.phase !== 'off' && mySession === this.session;
    if (!this.hasMoved()) await new Promise<void>((resolve) => (this.wakeUp = resolve));
    while (live()) {
      const signal = this.storyAbort.signal;
      const subjectId = this.requestedSubject;
      this.requestedSubject = undefined;
      let ok = false;
      try {
        ok = await this.tellStory(signal, subjectId);
      } catch (error) {
        if (!signal.aborted) {
          this.update({ error: `Couldn't get a story: ${error instanceof Error ? error.message : error}` });
        }
      }

      if (!live()) break;

      // A skip lands here with an aborted signal: move straight on to the next story.
      if (!signal.aborted) {
        this.setPhase('resting');
        await sleep(ok ? this.settings.gap * 1000 : RETRY_MS, signal);
        await this.whileNotPaused(signal);
      }

      if (this.storyAbort.signal.aborted) this.storyAbort = new AbortController();
    }
  }

  /** Resolves once not paused (or the signal aborts). */
  private async whileNotPaused(signal: AbortSignal) {
    while (this.state.paused && !signal.aborted) await sleep(300, signal);
  }

  /** Fetches, streams and speaks one story. Returns false if nothing was told. */
  private async tellStory(signal: AbortSignal, subjectId?: string): Promise<boolean> {
    while (!this.state.fix && !signal.aborted) await sleep(500, signal);
    await this.whileNotPaused(signal);
    const fix = this.state.fix;
    if (!fix || signal.aborted) return false;

    this.setPhase('looking');
    this.narrator.reset();

    const request: StoryRequest = {
      position: { lat: fix.lat, lon: fix.lon },
      heading: fix.heading,
      speed: fix.speed,
      mode: this.travelMode(),
      length: this.settings.length,
      styleNotes: this.settings.styleNotes,
      told: loadHistory().slice(0, 40),
      subjectId,
    };

    const response = await fetch('/api/story', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });

    if (!response.ok || !response.body) throw new Error(`server said ${response.status}`);

    let subject: ScoredCandidate | undefined;
    let told = false;
    let failed = false;

    for await (const event of readEvents(response.body, signal)) {
      switch (event.type) {
        case 'context':
          this.update({ placeLine: event.placeLine, candidates: event.candidates, chosenId: undefined });
          break;
        case 'subject':
          subject = event.subject;
          this.update({ chosenId: subject.id });
          break;
        case 'title':
          this.update({
            error: undefined,
            phase: 'telling',
            label: undefined,
            now: { subject: subject ? describeSubject(subject) : '', title: event.title, transcript: '' },
          });
          this.updateMediaSession(event.title, subject?.name);
          if (subject) {
            // Counted as told as soon as it starts: a skipped story shouldn't come straight back.
            addToHistory({ subjectId: subject.id, subjectName: subject.name, title: event.title, at: Date.now() });
            this.update({ history: loadHistory().slice(0, HISTORY_SHOWN) });
          }

          told = true;
          break;
        case 'text':
          if (this.state.now)
            this.update({ now: { ...this.state.now, transcript: this.state.now.transcript + event.delta } });
          this.narrator.push(event.delta);
          break;
        case 'error':
          failed = true;
          this.update({ error: event.message });
          break;
      }
    }

    if (signal.aborted) return false;

    this.narrator.end();
    await Promise.race([this.narrator.finished(), new Promise((resolve) => signal.addEventListener('abort', resolve))]);
    return told && !failed;
  }

  // -------------------------------------------------------------------------------------------
  // Platform niceties: keep the screen on, and lock-screen / headset controls.

  private async requestWakeLock() {
    try {
      this.wakeLock = await navigator.wakeLock?.request('screen');
    } catch {
      // Not supported or denied; narration still works while the screen is on.
    }
  }

  private setupMediaSession() {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.setActionHandler('play', () => this.state.paused && this.togglePause());
    navigator.mediaSession.setActionHandler('pause', () => !this.state.paused && this.togglePause());
    navigator.mediaSession.setActionHandler('nexttrack', this.skip);
    navigator.mediaSession.setActionHandler('stop', this.stop);
  }

  private updateMediaSession(title: string, subject?: string) {
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: subject ?? 'Jabberjaw', album: 'Jabberjaw' });
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** The story stream's events, one JSON object a line, until it ends or the signal aborts. */
async function* readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield JSON.parse(line) as StoryEvent;
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

function describeSubject(subject: ScoredCandidate): string {
  const kind =
    subject.kind === 'wikipedia'
      ? subject.description
      : `the ${subject.kind} you're ${subject.kind === 'road' ? 'on' : 'in'}`;
  return [subject.name, kind].filter(Boolean).join(' · ');
}
