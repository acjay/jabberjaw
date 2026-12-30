/**
 * The page: the status, the story being told, the controls, the settings, and the debug panel. It
 * draws a `Trip`'s state (trip.ts), which does the work, and hands it the settings as they change.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { distanceM, METERS_PER_MILE, MPH_PER_METER_PER_SECOND } from '../shared/geo.ts';
import type { Capabilities, ScoredCandidate } from '../shared/types.ts';
import { androidApp } from './native.ts';
import { fetchCapabilities } from './responses.ts';
import { settingSetter } from './setting.ts';
import { placeText } from './spot.ts';
import { saveSettings, type Settings } from './store.ts';
import type { Phase, Trip, TripState } from './trip.ts';
import { TripMode } from './TripMode.tsx';
import { TripStories } from './TripStories.tsx';
import { canHearRequests, hearRequest } from './voice-request.ts';

const PHASE_LABELS: Record<Phase, string> = {
  off: 'Off',
  waiting: 'Waiting for you to get moving',
  looking: 'Looking around…',
  telling: 'Telling a story',
  resting: 'Taking a breath',
};

/** Until /api/capabilities answers, or if it can't: only what every deployment can do. */
const NO_CAPABILITIES: Capabilities = { voice: { server: false, serverVoices: [] } };

export function App({ trip, initialSettings }: { trip: Trip; initialSettings: Settings }) {
  const state = useSyncExternalStore(trip.subscribe, trip.getState);
  const [settings, setSettings] = useState(initialSettings);
  const [capabilities, setCapabilities] = useState(NO_CAPABILITIES);

  useEffect(() => {
    fetchCapabilities()
      .catch(() => NO_CAPABILITIES)
      .then((answer) => {
        setCapabilities(answer);
      });
  }, []);

  // Without OpenAI on this deployment, the device's voice. The choice itself is kept as it is,
  // for a deployment that has it.
  const usedSettings = capabilities.voice.server ? settings : { ...settings, engine: 'browser' as const };
  useEffect(() => trip.updateSettings(usedSettings), [trip, usedSettings.engine, settings]);

  /** A change in the settings form: save it, and use it. */
  const changeSettings = (changes: Partial<Settings>) => {
    const next = { ...settings, ...changes };
    saveSettings(next);
    setSettings(next);
  };

  const isOn = state.phase !== 'off';

  return (
    <>
      <header>
        <h1>Jabberjaw</h1>
        <span id="status" className="status" data-state={state.phase}>
          {state.isPaused ? 'Paused' : (state.label ?? PHASE_LABELS[state.phase])}
        </span>
        {capabilities.history && <a href="/history">Past trips</a>}
      </header>

      <main>
        <TripMode settings={settings} isRunning={isOn} position={state.fix} onChange={changeSettings} />

        <NowTelling now={state.now} />

        <p id="intro" className="intro" hidden={isOn || !!state.now}>
          Press start and I'll tell you stories about the places you pass, on the road or on foot.
        </p>

        <p id="error" className="error" hidden={!state.error}>
          {state.error ?? ''}
        </p>

        <div className="controls">
          <button id="start" className="primary" hidden={isOn} onClick={trip.start}>
            Start
          </button>
          <button id="pause" hidden={!isOn} onClick={trip.togglePause}>
            {state.isPaused ? 'Resume' : 'Pause'}
          </button>
          <button id="skip" hidden={!isOn} onClick={trip.skip}>
            Skip
          </button>
          <button id="stop" hidden={!isOn} onClick={trip.stop}>
            Stop
          </button>
        </div>
        <button id="talk-now" className="link" hidden={state.phase !== 'waiting'} onClick={trip.talkNow}>
          Don't wait, tell me something now
        </button>

        <AskBox state={state} onAsk={trip.ask} onClear={trip.clearPreference} />

        <TripStories trail={state.trail} stories={state.stories} position={isOn ? state.fix : undefined} />

        <SettingsPanel
          settings={usedSettings}
          capabilities={capabilities}
          onChange={changeSettings}
          onForget={() => {
            if (confirm("Forget every story you've heard? They may be told again.")) trip.forgetHistory();
          }}
        />

        <UnderTheHood state={state} settings={settings} onTell={trip.tellAbout} />
      </main>
    </>
  );
}

/**
 * The box for asking for the stories to come, e.g. "more about old factories, fewer people": typed,
 * or spoken where the browser can hear it. Shows what has been asked on this trip, what was said
 * back, and a way to go back to the usual stories.
 */
function AskBox({
  state,
  onAsk,
  onClear,
}: {
  state: TripState;
  onAsk: (request: string) => void;
  onClear: () => void;
}) {
  const [request, setRequest] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [heardError, setHeardError] = useState<string>();
  const requests = state.preference?.requests ?? [];

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!request.trim()) return;

    onAsk(request);
    setRequest('');
  };

  const handleSpeak = async () => {
    setHeardError(undefined);
    setIsListening(true);
    try {
      onAsk(await hearRequest());
    } catch (error) {
      setHeardError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsListening(false);
    }
  };

  return (
    <section id="ask" className="ask">
      <form onSubmit={handleSubmit}>
        <label htmlFor="ask-text">Ask for something</label>
        <div className="ask-row">
          <input
            id="ask-text"
            name="request"
            value={request}
            placeholder="More about old factories, fewer people…"
            maxLength={500}
            onChange={(event) => setRequest(event.target.value)}
          />
          {canHearRequests() && (
            <button type="button" id="ask-speak" onClick={handleSpeak} disabled={isListening || state.isAsking}>
              {isListening ? 'Listening…' : '🎤 Speak'}
            </button>
          )}
          <button type="submit" id="ask-send" disabled={state.isAsking || !request.trim()}>
            {state.isAsking ? 'Working it out…' : 'Ask'}
          </button>
        </div>
      </form>
      {heardError && <p className="error">{heardError}</p>}
      {(requests.length > 0 || state.acknowledgement) && (
        <div id="asked" className="asked">
          <p className="acknowledgement">{state.acknowledgement}</p>
          <ul hidden={!requests.length}>
            {requests.map((asked, index) => (
              <li key={index}>“{asked}”</li>
            ))}
          </ul>
          <button type="button" id="ask-clear" className="link" hidden={!requests.length} onClick={onClear}>
            Back to the usual stories
          </button>
        </div>
      )}
    </section>
  );
}

function NowTelling({ now }: { now: TripState['now'] }) {
  const transcript = useRef<HTMLDivElement>(null);

  // Keep the newest words in view as they stream in.
  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [now?.transcript]);

  return (
    <section id="now" className="now" hidden={!now}>
      <div id="subject" className="subject">
        {now?.subject}
      </div>
      <h2 id="title">{now?.title}</h2>
      <div id="transcript" className="transcript" ref={transcript}>
        {now?.transcript}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Settings

type SettingsPanelProps = {
  settings: Settings;
  capabilities: Capabilities;
  onChange: (changes: Partial<Settings>) => void;
  onForget: () => void;
};

function SettingsPanel({ settings, capabilities, onChange, onForget }: SettingsPanelProps) {
  const browserVoices = useBrowserVoices();
  const set = settingSetter(onChange);

  return (
    <details id="settings-panel">
      <summary>Settings</summary>
      <form id="settings" className="settings" onSubmit={(event) => event.preventDefault()}>
        <label>
          Story length
          <select name="length" value={settings.length} onChange={set('length')}>
            <option value="short">Short (~30 s)</option>
            <option value="medium">Medium (~1 min)</option>
            <option value="long">Long (~2 min)</option>
          </select>
        </label>
        <label>
          Travel mode
          <select name="mode" value={settings.mode} onChange={set('mode')}>
            <option value="auto">Automatic (from speed)</option>
            <option value="driving">Driving</option>
            <option value="walking">Walking</option>
          </select>
        </label>
        <label>
          Voice engine
          <select name="engine" value={settings.engine} onChange={set('engine')}>
            <option value="browser">This device's voice</option>
            <option value="server" disabled={!capabilities.voice.server}>
              OpenAI voice (needs OPENAI_API_KEY)
            </option>
          </select>
        </label>
        <label data-engine="browser" hidden={settings.engine !== 'browser'}>
          Device voice
          <select
            name="browserVoice"
            value={settings.browserVoice ?? ''}
            onChange={set('browserVoice', (value) => value || undefined)}
          >
            <option value="">Default</option>
            {browserVoices.map((voice) => (
              <option key={voice.voiceURI} value={voice.voiceURI}>
                {`${voice.name} (${voice.lang})`}
              </option>
            ))}
          </select>
        </label>
        <label data-engine="browser" hidden={settings.engine !== 'browser'}>
          Speaking rate
          <input
            name="rate"
            type="range"
            min="0.7"
            max="1.4"
            step="0.05"
            value={settings.rate}
            onChange={set('rate', Number)}
          />
        </label>
        <label data-engine="server" hidden={settings.engine !== 'server'}>
          OpenAI voice
          <select name="serverVoice" value={settings.serverVoice} onChange={set('serverVoice')}>
            {capabilities.voice.serverVoices.map((voice) => (
              <option key={voice} value={voice}>
                {voice}
              </option>
            ))}
          </select>
        </label>
        <label>
          Pause between stories (seconds)
          <input name="gap" type="number" min="0" max="120" value={settings.gap} onChange={set('gap', Number)} />
        </label>
        <label className="check">
          <input
            name="shouldWaitForMovement"
            type="checkbox"
            checked={settings.shouldWaitForMovement}
            onChange={(event) => onChange({ shouldWaitForMovement: event.target.checked })}
          />
          Wait until I've moved ~100 ft before the first story
        </label>
        <label className="check">
          <input
            name="hasMusic"
            type="checkbox"
            checked={settings.hasMusic}
            onChange={(event) => onChange({ hasMusic: event.target.checked })}
          />
          Play music between stories
        </label>
        <label>
          Style notes for the narrator
          <textarea
            name="styleNotes"
            rows={2}
            placeholder="e.g. more humor; skip the military history; my kids are listening"
            value={settings.styleNotes}
            onChange={set('styleNotes')}
          />
        </label>
        <button type="button" id="clear-history" className="link" onClick={onForget}>
          Forget stories I've heard
        </button>
        <AndroidAppSettings />
      </form>
    </details>
  );
}

/** In the Android app: which server it opens, and its version. Nothing elsewhere. */
function AndroidAppSettings() {
  const android = androidApp();

  // Asked once, as a call across the bridge is slower than reading a variable.
  const [appVersion] = useState(() => android?.appVersion());
  if (!android) return null;

  return (
    <p className="android-app">
      Android app {appVersion}, showing {location.host}.{' '}
      <button type="button" className="link" onClick={() => android.chooseServer()}>
        Use another server
      </button>
    </p>
  );
}

/**
 * The device's English voices, which some browsers only list a moment after the page loads. None in
 * the Android app, whose web view has no speech: the app speaks in the phone's default voice.
 */
function useBrowserVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    if (!('speechSynthesis' in window)) return;

    const fill = () => setVoices(speechSynthesis.getVoices().filter((voice) => voice.lang.startsWith('en')));
    fill();
    speechSynthesis.addEventListener('voiceschanged', fill);
    return () => speechSynthesis.removeEventListener('voiceschanged', fill);
  }, []);

  return voices;
}

// ---------------------------------------------------------------------------------------------
// Under the hood

type UnderTheHoodProps = { state: TripState; settings: Settings; onTell: (subjectId: string) => void };

function UnderTheHood({ state, settings, onTell }: UnderTheHoodProps) {
  return (
    <details id="debug-panel">
      <summary>Under the hood</summary>
      <div className="debug">
        <dl id="stats">
          {stats(state, settings).map(([label, value]) => [
            <dt key={`${label}:label`}>{label}</dt>,
            <dd key={label}>{value}</dd>,
          ])}
        </dl>
        <p id="place" className="place">
          {state.placeLine}
        </p>
        <table id="candidates">
          <thead>
            <tr>
              <th>Candidate</th>
              <th>Dist</th>
              <th>Score</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {state.candidates.map((candidate) => (
              <CandidateRow
                key={candidate.id}
                candidate={candidate}
                isChosen={candidate.id === state.chosenId}
                onTell={onTell}
              />
            ))}
          </tbody>
        </table>
        <h3>Heard</h3>
        <ol id="history">
          {state.history.map((told) => (
            <li key={`${told.subjectId}:${told.at}`}>{`${told.title} — ${told.subjectName}`}</li>
          ))}
        </ol>
      </div>
    </details>
  );
}

function CandidateRow({
  candidate,
  isChosen,
  onTell,
}: {
  candidate: ScoredCandidate;
  isChosen: boolean;
  onTell: (subjectId: string) => void;
}) {
  return (
    <tr data-id={candidate.id} className={isChosen ? 'chosen' : undefined}>
      <td>
        {candidate.url ? (
          <a href={candidate.url} target="_blank">
            {candidate.name}
          </a>
        ) : (
          <span>{candidate.name}</span>
        )}
        <div className="why">{`${candidate.kind}${candidate.description ? ` · ${candidate.description}` : ''}`}</div>
        <div className="why">{candidate.why}</div>
      </td>
      <td className="num">{candidate.distanceM != null ? `${(candidate.distanceM / 1000).toFixed(1)} km` : 'here'}</td>
      <td className="num">{candidate.score.toFixed(2)}</td>
      <td>
        <button className="small" onClick={() => onTell(candidate.id)}>
          Tell
        </button>
      </td>
    </tr>
  );
}

/** The debug panel's figures: what the trip is doing, and where. */
function stats(state: TripState, settings: Settings): [string, string][] {
  const { fix, startFix } = state;
  const rows: [string, string][] = [
    ['Phase', state.phase + (state.isPaused ? ' (paused)' : '')],
    ['Mode', state.mode + (settings.mode === 'auto' ? ' (auto)' : '')],
    ['Source', sourceLabel(state, settings)],
  ];

  if (fix) {
    rows.push(
      ['Position', `${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)} ±${Math.round(fix.accuracy ?? 0)} m`],
      ['Speed', fix.speed != null ? `${(fix.speed * MPH_PER_METER_PER_SECOND).toFixed(0)} mph` : '—'],
      ['Heading', fix.heading != null ? `${Math.round(fix.heading)}°` : '—'],
    );

    if (startFix && state.phase === 'waiting') rows.push(['Moved', `${Math.round(distanceM(fix, startFix))} m`]);

    if (state.nextAim)
      rows.push(['Next story', `asked for, aimed ${Math.round(distanceM(fix, state.nextAim))} m ahead`]);
  }

  return rows;
}

function sourceLabel(state: TripState, settings: Settings): string {
  if (settings.source === 'gps') return 'GPS';

  if (settings.source === 'spot') return `spot: ${state.spotLabel ?? (settings.spot ? placeText(settings.spot) : '—')}`;

  const ends = state.route ? `${(state.route.distanceM / METERS_PER_MILE).toFixed(1)} mi` : 'finding the route';
  return `trip (${ends}), ×${settings.simSpeedup}`;
}
