/**
 * The app: the controls, the narration loop, and the debug panel. Start begins a trip with GPS, a
 * simulated route or a spot you choose; from then on, `runLoop` asks /api/story for a story,
 * speaks it, rests, and asks again, until Stop.
 */
import { distanceM } from '../shared/geo.ts';
import type { Capabilities, ScoredCandidate, Spot, StoryEvent, StoryRequest, TravelMode } from '../shared/types.ts';
import { type Fix, GpsSource, type LocationSource, SimSource, SpotSource } from './location.ts';
import { Narrator } from './narrator.ts';
import { ROUTES } from './routes.ts';
import { findSpot } from './spot.ts';
import {
  addToHistory,
  clearHistory,
  firstVisit,
  loadHistory,
  loadSettings,
  saveSettings,
  type Settings,
} from './store.ts';

const WELCOME = "Welcome to Jabberjaw! Once your trip begins, I'll start telling you about the places you pass by.";

/** "Wait for movement" threshold: about 100 feet. */
const START_DISTANCE_M = 30;

/** After an error, wait this long before trying again. */
const RETRY_MS = 15_000;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  status: byId('status'),
  intro: byId('intro'),
  error: byId('error'),
  now: byId('now'),
  subject: byId('subject'),
  title: byId('title'),
  transcript: byId('transcript'),
  start: byId<HTMLButtonElement>('start'),
  pause: byId<HTMLButtonElement>('pause'),
  skip: byId<HTMLButtonElement>('skip'),
  stop: byId<HTMLButtonElement>('stop'),
  talkNow: byId<HTMLButtonElement>('talk-now'),
  settings: byId<HTMLFormElement>('settings'),
  stats: byId('stats'),
  place: byId('place'),
  candidates: byId('candidates').querySelector('tbody')!,
  history: byId('history'),
};

// ---------------------------------------------------------------------------------------------
// State

let settings = loadSettings();
const narrator = new Narrator(voiceSettings());

type Phase = 'off' | 'waiting' | 'looking' | 'telling' | 'resting';
let phase: Phase = 'off';
let paused = false;
let source: LocationSource | undefined;

/** Where the "spot" source is, once found. */
let spot: Spot | undefined;
let fix: Fix | undefined;
let startFix: Fix | undefined;

/** Recent fixes, for working out walking vs. driving. */
let recentFixes: Fix[] = [];

/** Bumped whenever the current story should be abandoned (skip/stop). */
let storyAbort = new AbortController();

/** Each Start begins a new session; a loop from an earlier session quietly exits. */
let session = 0;

/** A subject the listener picked in the debug panel, to be told next. */
let requestedSubject: string | undefined;
let wakeLock: WakeLockSentinel | undefined;

function voiceSettings() {
  return {
    engine: settings.engine,
    browserVoice: settings.browserVoice,
    rate: settings.rate,
    serverVoice: settings.serverVoice,
  };
}

function travelMode(): TravelMode {
  if (settings.mode !== 'auto') return settings.mode;

  // Driving if we've gone faster than a brisk jog at any point in the last minute.
  const fastest = Math.max(0, ...recentFixes.map((recent) => recent.speed ?? 0));
  return fastest > 3.5 ? 'driving' : 'walking';
}

function setPhase(next: Phase, label?: string) {
  phase = next;
  const labels: Record<Phase, string> = {
    off: 'Off',
    waiting: 'Waiting for you to get moving',
    looking: 'Looking around…',
    telling: 'Telling a story',
    resting: 'Taking a breath',
  };

  ui.status.textContent = paused ? 'Paused' : (label ?? labels[next]);
  ui.status.dataset.state = next;
  const on = next !== 'off';
  ui.start.hidden = on;
  ui.pause.hidden = ui.skip.hidden = ui.stop.hidden = !on;
  ui.pause.textContent = paused ? 'Resume' : 'Pause';
  ui.talkNow.hidden = next !== 'waiting';
  ui.intro.hidden = on || !ui.now.hidden;
  renderStats();
}

function showError(message?: string) {
  ui.error.hidden = !message;
  ui.error.textContent = message ?? '';
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** Resolves once not paused (or the signal aborts). */
async function whileNotPaused(signal: AbortSignal) {
  while (paused && !signal.aborted) await sleep(300, signal);
}

// ---------------------------------------------------------------------------------------------
// The narration loop: wait for movement → pick and tell a story → rest → repeat.

/** Start a trip: from the Start button, so it can unlock audio. */
async function start() {
  narrator.voice = voiceSettings();
  narrator.unlock(); // must happen inside the click
  showError();
  paused = false;
  startFix = undefined;
  recentFixes = [];
  storyAbort = new AbortController();
  const mySession = ++session;

  // Stopped while finding the spot, or it couldn't be found.
  const found = await locationSource();
  if (!found || mySession !== session) return;

  source = found;
  source.start(onFix, (message) => {
    showError(message);
    stop();
  });

  requestWakeLock();
  setPhase('waiting');
  setupMediaSession();

  if (firstVisit()) await narrator.say(WELCOME);
  runLoop(mySession);
}

/** The source the settings ask for, or none if the spot to try can't be found. */
async function locationSource(): Promise<LocationSource | undefined> {
  const route = ROUTES.find((simulated) => simulated.id === settings.source);
  if (route) return new SimSource(route, settings.simSpeedup);

  if (settings.source !== 'spot') return new GpsSource();

  setPhase('looking', 'Finding the spot…');
  try {
    spot = await findSpot(settings.spot);
  } catch (error) {
    showError(error instanceof Error ? error.message : String(error));
    stop();
    return undefined;
  }

  const heading = settings.spotHeading === '' ? undefined : Number(settings.spotHeading);
  return new SpotSource(spot, settings.mode === 'walking' ? 'walking' : 'driving', heading);
}

function onFix(next: Fix) {
  fix = next;
  startFix ??= next;
  recentFixes = [...recentFixes.filter((recent) => next.time - recent.time < 60_000), next];
  if (phase === 'waiting' && hasMoved()) wakeUp();
  renderStats();
}

function hasMoved() {
  return (
    !settings.waitForMovement ||
    settings.source !== 'gps' ||
    (!!fix && !!startFix && distanceM(fix, startFix) > START_DISTANCE_M)
  );
}

let wakeUp: () => void = () => {};

/** Tell stories one after another, until Stop or a newer Start. */
async function runLoop(mySession: number) {
  const live = () => phase !== 'off' && mySession === session;
  if (!hasMoved()) await new Promise<void>((resolve) => (wakeUp = resolve));
  while (live()) {
    const signal = storyAbort.signal;
    const subjectId = requestedSubject;
    requestedSubject = undefined;
    let ok = false;
    try {
      ok = await tellStory(signal, subjectId);
    } catch (error) {
      if (!signal.aborted) showError(`Couldn't get a story: ${error instanceof Error ? error.message : error}`);
    }

    if (!live()) break;

    // A skip lands here with an aborted signal: move straight on to the next story.
    if (!signal.aborted) {
      setPhase('resting');
      await sleep(ok ? settings.gap * 1000 : RETRY_MS, signal);
      await whileNotPaused(signal);
    }

    if (storyAbort.signal.aborted) storyAbort = new AbortController();
  }
}

/** Fetches, streams and speaks one story. Returns false if nothing was told. */
async function tellStory(signal: AbortSignal, subjectId?: string): Promise<boolean> {
  while (!fix && !signal.aborted) await sleep(500, signal);
  await whileNotPaused(signal);
  if (!fix || signal.aborted) return false;

  setPhase('looking');
  narrator.reset();

  const req: StoryRequest = {
    position: { lat: fix.lat, lon: fix.lon },
    heading: fix.heading,
    speed: fix.speed,
    mode: travelMode(),
    length: settings.length,
    styleNotes: settings.styleNotes,
    told: loadHistory().slice(0, 40),
    subjectId,
  };

  const res = await fetch('/api/story', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });

  if (!res.ok || !res.body) throw new Error(`server said ${res.status}`);

  let subject: ScoredCandidate | undefined;
  let told = false;
  let failed = false;

  for await (const event of readEvents(res.body, signal)) {
    switch (event.type) {
      case 'context':
        renderCandidates(event.placeLine, event.candidates);
        break;
      case 'subject':
        subject = event.subject;
        markChosen(subject.id);
        break;
      case 'title':
        showError();
        setPhase('telling');
        ui.now.hidden = false;
        ui.intro.hidden = true;
        ui.subject.textContent = subject ? describeSubject(subject) : '';
        ui.title.textContent = event.title;
        ui.transcript.textContent = '';
        updateMediaSession(event.title, subject?.name);
        if (subject) {
          // Counted as told as soon as it starts: a skipped story shouldn't come straight back.
          addToHistory({ subjectId: subject.id, subjectName: subject.name, title: event.title, at: Date.now() });
          renderHistory();
        }

        told = true;
        break;
      case 'text':
        ui.transcript.textContent += event.delta;
        ui.transcript.scrollTop = ui.transcript.scrollHeight;
        narrator.push(event.delta);
        break;
      case 'error':
        failed = true;
        showError(event.message);
        break;
    }
  }

  if (signal.aborted) return false;

  narrator.end();
  await Promise.race([narrator.finished(), new Promise((resolve) => signal.addEventListener('abort', resolve))]);
  return told && !failed;
}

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

function skip() {
  storyAbort.abort();
  narrator.reset();
  if (paused) togglePause();
}

/** Jump the queue with a specific subject (from the debug panel). */
function tellAbout(subjectId: string) {
  if (phase === 'off') return;

  requestedSubject = subjectId;
  skip();
  wakeUp();
}

function togglePause() {
  paused = !paused;
  if (paused) narrator.pause();
  else narrator.resume();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
  setPhase(phase);
}

function stop() {
  session++; // ends this session's loop, and a start still finding its spot
  setPhase('off');
  storyAbort.abort();
  narrator.reset();
  source?.stop();
  source = undefined;
  wakeUp();
  wakeLock?.release().catch(() => {});
  wakeLock = undefined;
}

// ---------------------------------------------------------------------------------------------
// Platform niceties: keep the screen on, and lock-screen / headset controls.

async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    // Not supported or denied; narration still works while the screen is on.
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && phase !== 'off') requestWakeLock();
});

function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;

  navigator.mediaSession.setActionHandler('play', () => paused && togglePause());
  navigator.mediaSession.setActionHandler('pause', () => !paused && togglePause());
  navigator.mediaSession.setActionHandler('nexttrack', skip);
  navigator.mediaSession.setActionHandler('stop', stop);
}

function updateMediaSession(title: string, subject?: string) {
  if (!('mediaSession' in navigator)) return;

  navigator.mediaSession.metadata = new MediaMetadata({ title, artist: subject ?? 'Jabberjaw', album: 'Jabberjaw' });
}

// ---------------------------------------------------------------------------------------------
// Rendering

function describeSubject(subject: ScoredCandidate): string {
  const kind =
    subject.kind === 'wikipedia'
      ? subject.description
      : `the ${subject.kind} you're ${subject.kind === 'road' ? 'on' : 'in'}`;
  return [subject.name, kind].filter(Boolean).join(' · ');
}

function renderStats() {
  const rows: [string, string][] = [
    ['Phase', phase + (paused ? ' (paused)' : '')],
    ['Mode', travelMode() + (settings.mode === 'auto' ? ' (auto)' : '')],
    ['Source', sourceLabel()],
  ];

  if (fix) {
    rows.push(
      ['Position', `${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)} ±${Math.round(fix.accuracy ?? 0)} m`],
      ['Speed', fix.speed != null ? `${(fix.speed * 2.237).toFixed(0)} mph` : '—'],
      ['Heading', fix.heading != null ? `${Math.round(fix.heading)}°` : '—'],
    );

    if (startFix && phase === 'waiting') rows.push(['Moved', `${Math.round(distanceM(fix, startFix))} m`]);
  }

  ui.stats.replaceChildren(...rows.flatMap(([label, value]) => [el('dt', label), el('dd', value)]));
}

function sourceLabel(): string {
  if (settings.source === 'gps') return 'GPS';

  if (settings.source === 'spot') return `spot: ${spot?.label ?? (settings.spot || '—')}`;

  return `simulated ×${settings.simSpeedup}`;
}

function renderCandidates(placeLine: string, candidates: ScoredCandidate[]) {
  ui.place.textContent = placeLine;
  ui.candidates.replaceChildren(
    ...candidates.map((candidate) => {
      const row = el('tr');
      row.dataset.id = candidate.id;
      const name = el('td');
      const link = candidate.url
        ? Object.assign(el('a', candidate.name), { href: candidate.url, target: '_blank' })
        : el('span', candidate.name);
      name.append(
        link,
        el('div', `${candidate.kind}${candidate.description ? ` · ${candidate.description}` : ''}`, 'why'),
        el('div', candidate.why, 'why'),
      );

      const dist = el(
        'td',
        candidate.distanceM != null ? `${(candidate.distanceM / 1000).toFixed(1)} km` : 'here',
        'num',
      );
      const score = el('td', candidate.score.toFixed(2), 'num');
      const button = el('button', 'Tell', 'small');
      button.onclick = () => tellAbout(candidate.id);
      const action = el('td');
      action.append(button);
      row.append(name, dist, score, action);
      return row;
    }),
  );
}

function markChosen(id: string) {
  for (const row of ui.candidates.querySelectorAll('tr')) row.classList.toggle('chosen', row.dataset.id === id);
}

function renderHistory() {
  ui.history.replaceChildren(
    ...loadHistory()
      .slice(0, 30)
      .map((told) => el('li', `${told.title} — ${told.subjectName}`)),
  );
}

function el(tag: string, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}

// ---------------------------------------------------------------------------------------------
// Settings form

function populateSettings(capabilities: Capabilities) {
  const form = ui.settings;
  const select = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;

  for (const route of ROUTES) select('source').add(new Option(`Simulate: ${route.name}`, route.id));
  for (const voice of capabilities.voice.serverVoices) select('serverVoice').add(new Option(voice, voice));
  const serverOption = select('engine').querySelector<HTMLOptionElement>('[value="server"]')!;
  serverOption.disabled = !capabilities.voice.server;
  if (!capabilities.voice.server && settings.engine === 'server') settings.engine = 'browser';

  const fillVoices = () => {
    const voices = speechSynthesis.getVoices().filter((voice) => voice.lang.startsWith('en'));
    select('browserVoice').replaceChildren(
      new Option('Default', ''),
      ...voices.map((voice) => new Option(`${voice.name} (${voice.lang})`, voice.voiceURI)),
    );

    select('browserVoice').value = settings.browserVoice ?? '';
  };

  fillVoices();
  speechSynthesis.addEventListener('voiceschanged', fillVoices);

  // ?sim=<route id> picks a simulated route, handy for sharing a demo link.
  const sim = new URLSearchParams(location.search).get('sim');
  if (sim && ROUTES.some((route) => route.id === sim)) settings.source = sim;

  // ?at=<place or coordinates> tries the app at a spot, and &mode=walking or driving sets the trip.
  const at = new URLSearchParams(location.search).get('at');
  if (at) Object.assign(settings, { source: 'spot', spot: at });
  const mode = new URLSearchParams(location.search).get('mode');
  if (mode === 'walking' || mode === 'driving') settings.mode = mode;

  for (const [key, value] of Object.entries(settings)) {
    const input = form.elements.namedItem(key) as HTMLInputElement | null;
    if (!input) continue;

    if (input.type === 'checkbox') input.checked = !!value;
    else input.value = String(value ?? '');
  }

  syncSettingsVisibility();
  renderStats(); // the URL may have changed the source or mode

  form.addEventListener('change', () => {
    const data = new FormData(form);
    settings = {
      ...settings,
      length: data.get('length') as Settings['length'],
      mode: data.get('mode') as Settings['mode'],
      engine: data.get('engine') as Settings['engine'],
      browserVoice: (data.get('browserVoice') as string) || undefined,
      serverVoice: data.get('serverVoice') as string,
      rate: Number(data.get('rate')),
      gap: Number(data.get('gap')),
      waitForMovement: data.get('waitForMovement') === 'on',
      styleNotes: data.get('styleNotes') as string,
      source: data.get('source') as string,
      simSpeedup: Number(data.get('simSpeedup')),
      spot: data.get('spot') as string,
      spotHeading: data.get('spotHeading') as string,
    };

    saveSettings(settings);
    narrator.voice = voiceSettings();
    syncSettingsVisibility();
    renderStats();
  });
}

function syncSettingsVisibility() {
  for (const element of ui.settings.querySelectorAll<HTMLElement>('[data-engine]')) {
    element.hidden = element.dataset.engine !== settings.engine;
  }

  const isRoute = ROUTES.some((route) => route.id === settings.source);
  for (const element of ui.settings.querySelectorAll<HTMLElement>('[data-sim]')) element.hidden = !isRoute;
  for (const element of ui.settings.querySelectorAll<HTMLElement>('[data-spot]'))
    element.hidden = settings.source !== 'spot';
}

// ---------------------------------------------------------------------------------------------
// Wire up

ui.start.onclick = start;
ui.pause.onclick = togglePause;
ui.skip.onclick = skip;
ui.stop.onclick = stop;
ui.talkNow.onclick = () => wakeUp();
byId('clear-history').onclick = () => {
  if (confirm("Forget every story you've heard? They may be told again.")) {
    clearHistory();
    renderHistory();
  }
};

fetch('/api/capabilities')
  .then((response) => response.json())
  .catch((): Capabilities => ({ voice: { server: false, serverVoices: [] } }))
  .then(populateSettings);
renderHistory();
setPhase('off');
