/**
 * A trip: Start begins one with GPS, a simulated route or a spot you choose; from then on, the
 * narration loop asks /api/story for a story, speaks it, rests, and asks again, until Stop.
 *
 * The next story is asked for before the last one ends, so it's ready to go (upcoming.ts). It's
 * aimed at where the traveler will be when it starts; if they turn out to be somewhere else by
 * then, it's thrown away and asked for again from where they are.
 *
 * The entry point is `Trip`. It knows nothing of the page: it keeps its state in `state`, and tells
 * subscribers when that changes (`subscribe`), so the UI can draw it (see App.tsx). Errors along
 * the way don't throw: they show up as `state.error`, and the loop tries again later.
 */
import { distanceM, type LatLon } from '../shared/geo.ts';
import type { ListenerPreference, Route, ScoredCandidate, StoryRequest, Told, TravelMode } from '../shared/types.ts';
import { type Fix, GpsSource, type LocationSource, RouteSource, SpotSource } from './location.ts';
import { androidApp, onNativeEvent, sleep } from './native.ts';
import { Interlude } from './music.ts';
import { Narrator } from './narrator.ts';
import { askForPreference } from './preference-client.ts';
import type { VoiceSettings } from './voice.ts';
import { fetchRoute } from './route-client.ts';
import { findSpot, placeText, type Place } from './spot.ts';
import { addToHistory, clearHistory, isFirstVisit, loadHistory, type Settings } from './store.ts';
import { TripRecord } from './trip-record.ts';
import { aheadOf, isStale, PreparedStory } from './upcoming.ts';

const WELCOME = "Welcome to Jabberjaw! Once your trip begins, I'll start telling you about the places you pass by.";

/** "Wait for movement" threshold: about 100 feet. */
const START_DISTANCE_M = 30;

/** After an error, wait this long before trying again. */
const RETRY_MS = 15_000;

/** How many stories the "Heard" list shows. */
const HISTORY_SHOWN = 30;

/** Words a minute, spoken at a rate of 1: for guessing when a story will end. */
const SPOKEN_WORDS_A_MINUTE = 160;

/** Until a story has been timed, guess it takes this long from asking to its first words. */
const FIRST_LEAD_S = 15;

/** Ask this much earlier than the last story took to start, to be safe. */
const LEAD_MARGIN_S = 5;

/** The trail gets a new point each time the traveler has gone this far from the last one. */
const TRAIL_STEP_M = 15;

export type Phase = 'off' | 'waiting' | 'looking' | 'telling' | 'resting';

/** The story being told, or the last one told. */
export type NowTelling = { subject: string; title: string; transcript: string };

/** A story told on this trip, and where: for showing on the trip's map. */
export type TripStory = {
  /** The story's id, as it's kept on the server. */
  id: string;
  number: number;
  title: string;
  subject: ScoredCandidate;

  /** Where the traveler was when it started, when, and the trail's length then. */
  startedAt: LatLon;
  startedTime: number;
  startTrail: number;

  /** Where they were when it ended or was skipped, when, and the trail's length then; unset while it's told. */
  endedAt?: LatLon;
  endedTime?: number;
  endTrail?: number;
};

/** Everything the page shows about the trip. A new object each time anything changes. */
export type TripState = {
  phase: Phase;

  /** What the status shows instead of the phase's own label, e.g. "Finding the spot…". */
  label?: string;
  isPaused: boolean;
  error?: string;
  now?: NowTelling;
  fix?: Fix;
  startFix?: Fix;
  mode: TravelMode;

  /** Where the "spot" source is, once found. */
  spotLabel?: string;

  /** The route a "trip" is traveling, once found. */
  route?: Route;

  /** Where the next story, already asked for, is aimed. */
  nextAim?: LatLon;

  /** Where the traveler has been on this trip, a point every 15 m or so, and the stories told along it. */
  trail: LatLon[];
  stories: TripStory[];

  /** The last story request's surroundings: where, and what could be talked about. */
  placeLine: string;
  candidates: ScoredCandidate[];
  chosenId?: string;
  history: Told[];

  /** What the listener has asked to hear more or less of, kept until they clear it or the page reloads. */
  preference?: ListenerPreference;

  /** Whether a request is being worked out, and what was said back to the last one. */
  isAsking: boolean;
  acknowledgement?: string;
};

export class Trip {
  state: TripState;
  private listeners = new Set<() => void>();
  private narrator: Narrator;

  /** The music between stories. */
  private music = new Interlude();
  private source?: LocationSource;

  /** Recent fixes, for working out walking vs. driving. */
  private recentFixes: Fix[] = [];

  /** Bumped whenever the current story should be abandoned (skip/stop). */
  private storyAbort = new AbortController();

  /** Each Start begins a new session; a loop from an earlier session quietly exits. */
  private session = 0;

  /** The next story, asked for ahead of time. */
  private upcoming?: PreparedStory;

  /** This trip, as it's kept on the server. */
  private record?: TripRecord;

  /** How long, in seconds, the last story took from asking to its title: how early to ask for the next. */
  private leadS = FIRST_LEAD_S;

  /** What to say back to the listener's last request, once the story being told has ended. */
  private pendingAcknowledgement?: string;

  /** Resolves when what is being said back to a request has been said, so a story does not cut it off. */
  private acknowledging: Promise<void> = Promise.resolve();

  /** Aborts the request being worked out, when another replaces it. */
  private askAbort?: AbortController;

  /** A subject the listener picked in the debug panel, to be told next. */
  private requestedSubject?: string;
  private wakeLock?: WakeLockSentinel;
  private wakeUp: () => void = () => {};

  constructor(private settings: Settings) {
    this.narrator = new Narrator(this.voiceSettings());
    this.state = {
      phase: 'off',
      isPaused: false,
      mode: 'walking',
      placeLine: '',
      candidates: [],
      trail: [],
      stories: [],
      history: loadHistory().slice(0, HISTORY_SHOWN),
      isAsking: false,
    };
    this.state.mode = this.travelMode();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.state.phase !== 'off') void this.requestWakeLock();
    });

    // The Android app's notification buttons and Android Auto's, as the lock screen's media controls
    // are below; and requests spoken to the app or the car.
    onNativeEvent((event) => {
      if (event.type === 'request') {
        if (this.state.phase === 'off') this.start();
        void this.ask(event.text);
        return;
      }

      if (event.type === 'requestError') {
        this.update({ error: event.message });
        return;
      }

      if (event.type !== 'control') return;

      if (this.state.phase === 'off') {
        if (event.action === 'start' || event.action === 'play') this.start();
        return;
      }

      if (event.action === 'stop') this.stop();
      else if (event.action === 'skip') this.skip();
      else if (event.action !== 'start' && (event.action === 'pause') !== this.state.isPaused) this.togglePause();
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
    const wasMusicOn = this.settings.hasMusic;
    this.settings = settings;
    this.narrator.voice = this.voiceSettings();
    if (wasMusicOn && !settings.hasMusic) this.music.stop();
    else if (!wasMusicOn && settings.hasMusic && this.state.phase !== 'off' && this.state.phase !== 'telling') {
      this.music.unlock();
      this.music.play();
    }
    this.update({});
  }

  /** Start a trip: from the Start button, so it can unlock audio. */
  start = async () => {
    this.narrator.voice = this.voiceSettings();
    this.narrator.unlock(); // must happen inside the click
    this.music.unlock();
    this.recentFixes = [];
    this.storyAbort = new AbortController();
    this.update({ error: undefined, isPaused: false, startFix: undefined, trail: [], stories: [] });
    const mySession = ++this.session;

    // Stopped while finding the spot, or it couldn't be found.
    const found = await this.locationSource();
    if (!found || mySession !== this.session) return;

    this.source = found;

    // In the Android app, keep the trip going with the screen off.
    androidApp()?.tripStarted();
    this.record = new TripRecord({
      startedAt: Date.now(),
      source: this.settings.source,
      mode: this.travelMode(),
      label: this.tripLabel(),
    });
    await this.record.started;
    if (mySession !== this.session) return;
    this.source.start(this.onFix, (message) => {
      this.update({ error: message });
      this.stop();
    });

    void this.requestWakeLock();
    this.setPhase('waiting');
    this.setupMediaSession();

    if (isFirstVisit()) await this.narrator.say(WELCOME);
    if (mySession !== this.session) return;

    if (this.settings.hasMusic) this.music.play();
    void this.runLoop(mySession);
  };

  stop = () => {
    if (this.record && this.state.phase !== 'off') this.saveRecord(Date.now());

    this.session++; // ends this session's loop, and a start still finding its spot
    this.setPhase('off');
    this.storyAbort.abort();
    this.dropUpcoming();
    this.narrator.reset();
    this.music.stop();
    this.source?.stop();
    this.source = undefined;
    this.wakeUp();
    this.wakeLock?.release().catch(() => {});
    this.wakeLock = undefined;
    androidApp()?.tripStopped();
  };

  skip = () => {
    this.storyAbort.abort();
    this.narrator.reset();
    if (this.state.isPaused) this.togglePause();
  };

  togglePause = () => {
    const isPaused = !this.state.isPaused;
    if (isPaused) {
      this.narrator.pause();
      this.music.pause();
    } else {
      this.narrator.resume();
      this.music.resume();
    }

    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = isPaused ? 'paused' : 'playing';
    this.state = { ...this.state, isPaused };
    this.setPhase(this.state.phase);
  };

  /** Don't wait for the traveler to move: tell a story now. */
  talkNow = () => this.wakeUp();

  /** Jump the queue with a specific subject (from the debug panel). */
  tellAbout = (subjectId: string) => {
    if (this.state.phase === 'off') return;

    this.requestedSubject = subjectId;
    this.dropUpcoming();
    this.skip();
    this.wakeUp();
  };

  /**
   * Takes in what the listener asked for, in their words: from then on it shapes which subjects are
   * chosen and how stories are told. The story asked for ahead of time is dropped, so the next one
   * follows the request, and the narrator says back what it understood: now, between stories, or
   * once the story being told ends. A failure shows as `state.error`.
   */
  ask = async (request: string) => {
    const text = request.trim();
    if (!text) return;

    this.askAbort?.abort();
    const abort = new AbortController();
    this.askAbort = abort;
    this.update({ isAsking: true, error: undefined });
    try {
      const answer = await askForPreference(text, this.state.preference, abort.signal);
      if (abort.signal.aborted) return;

      // A preference with no requests left is the usual stories: none at all.
      const preference = answer.preference.requests.length ? answer.preference : undefined;
      this.update({ preference, acknowledgement: answer.acknowledgement });
      this.dropUpcoming();
      this.sayBack(answer.acknowledgement);
    } catch (error) {
      if (!abort.signal.aborted) this.update({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (this.askAbort === abort) this.update({ isAsking: false });
    }
  };

  /** Forgets what the listener asked for: stories are chosen and told as usual again. */
  clearPreference = () => {
    this.askAbort?.abort();
    this.pendingAcknowledgement = undefined;
    this.update({ preference: undefined, acknowledgement: undefined, isAsking: false });
    this.dropUpcoming();
  };

  forgetHistory = () => {
    clearHistory();
    this.update({ history: [] });
  };

  // -------------------------------------------------------------------------------------------
  // State

  /**
   * Says `acknowledgement` between stories: now, if the narrator is free, otherwise after the story
   * being told. Not at all when no trip is running: the page shows it instead.
   */
  private sayBack(acknowledgement: string) {
    const { phase } = this.state;
    if (phase === 'off') return;

    if (phase === 'resting' || phase === 'waiting') {
      this.acknowledging = this.narrator.say(acknowledgement);
      return;
    }

    this.pendingAcknowledgement = acknowledgement;
  }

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

    if (this.settings.source === 'trip') return this.settings.tripMode;

    if (this.settings.mode !== 'auto') return this.settings.mode;

    // Driving if we've gone faster than a brisk jog at any point in the last minute.
    const fastest = Math.max(0, ...this.recentFixes.map((recent) => recent.speed ?? 0));
    return fastest > 3.5 ? 'driving' : 'walking';
  }

  // -------------------------------------------------------------------------------------------
  // The narration loop: wait for movement → pick and tell a story → rest → repeat.

  /** The source the settings ask for, or none if the spot to try can't be found. */
  private async locationSource(): Promise<LocationSource | undefined> {
    if (this.settings.source === 'gps') return new GpsSource();

    if (this.settings.source === 'trip') {
      this.setPhase('looking', 'Finding the route…');
      try {
        const { tripFrom, tripTo, tripMode } = this.settings;
        const route = await fetchRoute(tripFrom, tripTo, tripMode);
        this.update({ route });
        return new RouteSource(route, this.settings.simSpeedup);
      } catch (error) {
        this.update({ error: error instanceof Error ? error.message : String(error) });
        this.stop();
        return undefined;
      }
    }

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
    const heading = this.settings.spotHeading ?? undefined;
    return new SpotSource(spot, this.settings.spotMode, heading, this.settings.spotSpeed);
  }

  private onFix = (next: Fix) => {
    this.recentFixes = [...this.recentFixes.filter((recent) => next.time - recent.time < 60_000), next];
    const last = this.state.trail[this.state.trail.length - 1];
    const trail =
      !last || distanceM(last, next) >= TRAIL_STEP_M
        ? [...this.state.trail, { lat: next.lat, lon: next.lon }]
        : this.state.trail;
    this.update({ fix: next, startFix: this.state.startFix ?? next, trail });
    if (this.state.phase === 'waiting' && this.hasMoved()) this.wakeUp();
  };

  private hasMoved() {
    const { fix, startFix } = this.state;
    return (
      !this.settings.shouldWaitForMovement ||
      this.settings.source !== 'gps' ||
      (!!fix && !!startFix && distanceM(fix, startFix) > START_DISTANCE_M)
    );
  }

  /** Tell stories one after another, until Stop or a newer Start. */
  private async runLoop(mySession: number) {
    const isLive = () => this.state.phase !== 'off' && mySession === this.session;
    if (!this.hasMoved()) await new Promise<void>((resolve) => (this.wakeUp = resolve));
    while (isLive()) {
      const signal = this.storyAbort.signal;
      const subjectId = this.requestedSubject;
      this.requestedSubject = undefined;
      let wasTold = false;
      try {
        wasTold = await this.tellStory(signal, subjectId);
      } catch (error) {
        this.markEnd();
        if (!signal.aborted) {
          this.update({ error: `Couldn't get a story: ${error instanceof Error ? error.message : error}` });
        }
      }

      if (!isLive()) break;

      // Back to the music for the pause between stories, or into it, if it was turned on during the story.
      this.music.returnHome();
      if (this.settings.hasMusic) this.music.play();

      // What the listener asked for during the story gets its answer now, before the pause.
      const acknowledgement = this.pendingAcknowledgement;
      this.pendingAcknowledgement = undefined;
      if (acknowledgement) {
        this.setPhase('resting');
        this.acknowledging = this.narrator.say(acknowledgement);
        await this.acknowledging;
        if (!isLive()) break;
      }

      // A skip lands here with an aborted signal: move straight on to the next story.
      if (!signal.aborted) {
        this.setPhase('resting');
        await sleep(wasTold ? this.settings.gap * 1000 : RETRY_MS, signal);
        await this.whileNotPaused(signal);
      }

      if (this.storyAbort.signal.aborted) this.storyAbort = new AbortController();
    }
  }

  /** Resolves once not paused (or the signal aborts). */
  private async whileNotPaused(signal: AbortSignal) {
    while (this.state.isPaused && !signal.aborted) await sleep(300, signal);
  }

  /** Fetches, streams and speaks one story. Returns false if nothing was told. */
  private async tellStory(signal: AbortSignal, subjectId?: string): Promise<boolean> {
    while (!this.state.fix && !signal.aborted) await sleep(500, signal);
    await this.whileNotPaused(signal);
    const fix = this.state.fix;
    if (!fix || signal.aborted) return false;

    // The story asked for ahead of time, if it's aimed near enough to where the traveler is now.
    let story = this.upcoming;
    this.upcoming = undefined;
    this.update({ nextAim: undefined });
    if (story && (subjectId || story.isAborted || isStale(story.askedFrom, story.aim, fix))) {
      story.abort();
      story = undefined;
    }

    if (!story) {
      this.setPhase('looking');
      story = new PreparedStory(this.storyRequest(fix, fix, subjectId), fix);
    }

    // Let the narrator finish saying back what the listener asked for.
    await this.acknowledging;
    if (signal.aborted) {
      story.abort();
      return false;
    }

    this.narrator.reset();
    const prepared = story;
    this.narrator.storyId = prepared.request.tripId ? prepared.request.storyId : undefined;
    signal.addEventListener('abort', () => prepared.abort(), { once: true });

    let subject: ScoredCandidate | undefined;
    let hasTold = false;
    let hasFailed = false;

    for await (const event of prepared.events()) {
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

          // The story's words wait, queued, while the music leads into it; the music holds its D
          // until the voice is heard, so there is no silence for the story's first words to fall into.
          void this.music.introduce(signal).then(this.narrator.hold());
          void this.narrator.whenSpeaking().then(() => this.music.wordsStarted());
          if (subject) {
            this.markStart(prepared.request.storyId ?? crypto.randomUUID(), event.title, subject);

            // Counted as told as soon as it starts: a skipped story shouldn't come straight back.
            addToHistory({ subjectId: subject.id, subjectName: subject.name, title: event.title, at: Date.now() });
            this.update({ history: loadHistory().slice(0, HISTORY_SHOWN) });
          }

          hasTold = true;
          break;
        case 'text':
          if (this.state.now)
            this.update({ now: { ...this.state.now, transcript: this.state.now.transcript + event.delta } });
          this.narrator.push(event.delta);
          break;
        case 'error':
          hasFailed = true;
          this.update({ error: event.message });
          break;
      }
    }

    if (signal.aborted) {
      this.markEnd();
      return false;
    }

    if (prepared.titleAt) this.leadS = (prepared.titleAt - prepared.askedAt) / 1000 + LEAD_MARGIN_S;

    this.narrator.end();
    let isFinished = false;
    void this.narrator.finished().then(() => (isFinished = true));
    while (!isFinished && !signal.aborted) {
      // Near the end, ask for the next story, so it's ready when this one finishes.
      if (!this.upcoming && !this.state.isPaused && this.secondsLeft() <= this.leadS) this.prepareNext();

      await sleep(500, signal);
    }

    this.markEnd();
    return hasTold && !hasFailed;
  }

  /** Puts a story on the trip's map, starting where the traveler is now. */
  private markStart(id: string, title: string, subject: ScoredCandidate) {
    const fix = this.state.fix;
    if (!fix) return;

    const story: TripStory = {
      id,
      number: this.state.stories.length + 1,
      title,
      subject,
      startedAt: { lat: fix.lat, lon: fix.lon },
      startedTime: Date.now(),
      startTrail: this.state.trail.length,
    };
    this.update({ stories: [...this.state.stories, story] });
  }

  /** Marks where the story being told ended (or was skipped). */
  private markEnd() {
    const fix = this.state.fix;
    const last = this.state.stories[this.state.stories.length - 1];
    if (!fix || !last || last.endedAt) return;

    const ended = {
      ...last,
      endedAt: { lat: fix.lat, lon: fix.lon },
      endedTime: Date.now(),
      endTrail: this.state.trail.length,
    };
    this.update({ stories: [...this.state.stories.slice(0, -1), ended] });
    this.saveRecord();
  }

  /** Sends the trip so far to be kept: its trail and where its stories were told. */
  private saveRecord(endedAt?: number) {
    const stories = this.state.stories.map((story) => ({
      id: story.id,
      number: story.number,
      startedAt: story.startedTime,
      startedPos: story.startedAt,
      endedAt: story.endedTime,
      endedPos: story.endedAt,
    }));
    void this.record?.update(this.state.trail, stories, endedAt);
  }

  /** What the trip is called in the list of past trips. */
  private tripLabel(): string {
    const { source, spot, tripFrom, tripTo } = this.settings;
    const named = (place: Place | null) => (place ? placeText(place) : '?');
    if (source === 'spot') return `At ${this.state.spotLabel ?? named(spot)}`;

    if (source === 'trip') return `${named(tripFrom)} to ${named(tripTo)}`;

    return `Live, ${new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
  }

  /** Roughly how long the story being told has left to speak, in seconds. */
  private secondsLeft(): number {
    return (this.narrator.wordsLeft / (SPOKEN_WORDS_A_MINUTE * this.settings.rate)) * 60;
  }

  /** Asks for the next story now, aimed at where the traveler will be when it starts. */
  private prepareNext() {
    const fix = this.state.fix;
    if (!fix) return;

    const seconds = this.secondsLeft() + this.settings.gap;
    const aim = this.source?.ahead?.(seconds) ?? aheadOf(fix, seconds);
    this.upcoming = new PreparedStory(this.storyRequest(fix, aim), fix);
    this.update({ nextAim: aim });
  }

  private dropUpcoming() {
    this.upcoming?.abort();
    this.upcoming = undefined;
    this.update({ nextAim: undefined });
  }

  /** What to ask /api/story for: a story at `at`, for a traveler moving as at `fix`. */
  private storyRequest(fix: Fix, at: LatLon, subjectId?: string): StoryRequest {
    return {
      position: { lat: at.lat, lon: at.lon },
      heading: fix.heading,
      speed: fix.speed,
      mode: this.travelMode(),
      length: this.settings.length,
      styleNotes: this.settings.styleNotes,
      told: loadHistory().slice(0, 40),
      preference: this.state.preference,
      subjectId,
      tripId: this.record?.tripId,
      storyId: crypto.randomUUID(),
    };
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

    navigator.mediaSession.setActionHandler('play', () => this.state.isPaused && this.togglePause());
    navigator.mediaSession.setActionHandler('pause', () => !this.state.isPaused && this.togglePause());
    navigator.mediaSession.setActionHandler('nexttrack', this.skip);
    navigator.mediaSession.setActionHandler('stop', this.stop);
  }

  private updateMediaSession(title: string, subject?: string) {
    androidApp()?.nowPlaying(title, subject ?? '');
    if (!('mediaSession' in navigator)) return;

    navigator.mediaSession.metadata = new MediaMetadata({ title, artist: subject ?? 'Jabberjaw', album: 'Jabberjaw' });
  }
}

function describeSubject(subject: ScoredCandidate): string {
  const kind =
    subject.kind === 'wikipedia' || subject.kind === 'geography'
      ? subject.description
      : subject.kind === 'person'
        ? `${subject.description ?? 'someone'} connected to ${subject.connectedTo}`
        : `the ${subject.kind} you're ${subject.kind === 'road' ? 'on' : 'in'}`;
  return [subject.name, kind].filter(Boolean).join(' · ');
}
