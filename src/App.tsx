/**
 * The page: the status, the story being told, the controls, the settings, and the debug panel. It
 * draws a `Trip`'s state (trip.ts), which does the work, and hands it the settings as they change.
 */
import { type ChangeEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { distanceM } from '../shared/geo.ts';
import type { Capabilities, ScoredCandidate } from '../shared/types.ts';
import { ROUTES } from './routes.ts';
import { saveSettings, type Settings } from './store.ts';
import type { Phase, Trip, TripState } from './trip.ts';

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
    fetch('/api/capabilities')
      .then((response) => response.json())
      .catch(() => NO_CAPABILITIES)
      .then((answer: Capabilities) => {
        setCapabilities(answer);

        // Not saved: the OpenAI voice may work again on another deployment.
        if (!answer.voice.server) setSettings((current) => ({ ...current, engine: 'browser' as const }));
      });
  }, []);

  useEffect(() => trip.updateSettings(settings), [trip, settings]);

  /** A change in the settings form: save it, and use it. */
  const changeSettings = (changes: Partial<Settings>) => {
    const next = { ...settings, ...changes };
    saveSettings(next);
    setSettings(next);
  };

  const on = state.phase !== 'off';

  return (
    <>
      <header>
        <h1>Jabberjaw</h1>
        <span id="status" className="status" data-state={state.phase}>
          {state.paused ? 'Paused' : (state.label ?? PHASE_LABELS[state.phase])}
        </span>
      </header>

      <main>
        <NowTelling now={state.now} />

        <p id="intro" className="intro" hidden={on || !!state.now}>
          Press start and I'll tell you stories about the places you pass, on the road or on foot.
        </p>

        <p id="error" className="error" hidden={!state.error}>
          {state.error ?? ''}
        </p>

        <div className="controls">
          <button id="start" className="primary" hidden={on} onClick={trip.start}>
            Start
          </button>
          <button id="pause" hidden={!on} onClick={trip.togglePause}>
            {state.paused ? 'Resume' : 'Pause'}
          </button>
          <button id="skip" hidden={!on} onClick={trip.skip}>
            Skip
          </button>
          <button id="stop" hidden={!on} onClick={trip.stop}>
            Stop
          </button>
        </div>
        <button id="talk-now" className="link" hidden={state.phase !== 'waiting'} onClick={trip.talkNow}>
          Don't wait, tell me something now
        </button>

        <SettingsPanel
          settings={settings}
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

const HEADINGS = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];

type SettingsPanelProps = {
  settings: Settings;
  capabilities: Capabilities;
  onChange: (changes: Partial<Settings>) => void;
  onForget: () => void;
};

function SettingsPanel({ settings, capabilities, onChange, onForget }: SettingsPanelProps) {
  const browserVoices = useBrowserVoices();
  const isRoute = ROUTES.some((route) => route.id === settings.source);

  /** Change one setting from an input, as the value its type holds. */
  const set =
    <Key extends keyof Settings>(
      key: Key,
      convert: (value: string) => Settings[Key] = (value) => value as Settings[Key],
    ) =>
    (event: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      onChange({ [key]: convert(event.target.value) } as Partial<Settings>);

  return (
    <details id="settings-panel">
      <summary>Settings</summary>
      <form id="settings" className="settings" onSubmit={(event) => event.preventDefault()}>
        <label>
          Story length
          <select name="length" value={settings.length} onChange={set('length')}>
            <option value="short">Short (~1 min)</option>
            <option value="medium">Medium (~2 min)</option>
            <option value="long">Long (~3 min)</option>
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
            name="waitForMovement"
            type="checkbox"
            checked={settings.waitForMovement}
            onChange={(event) => onChange({ waitForMovement: event.target.checked })}
          />
          Wait until I've moved ~100 ft before the first story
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
        <label>
          Location
          <select name="source" value={settings.source} onChange={set('source')}>
            <option value="gps">Real GPS</option>
            <option value="spot">A spot I pick (no travel needed)</option>
            {ROUTES.map((route) => (
              <option key={route.id} value={route.id}>
                {`Simulate: ${route.name}`}
              </option>
            ))}
          </select>
        </label>
        <label data-spot hidden={settings.source !== 'spot'}>
          Place or coordinates
          <input
            name="spot"
            type="text"
            placeholder="e.g. Bixby Creek Bridge, or 36.3715, -121.9018"
            value={settings.spot}
            onChange={set('spot')}
          />
        </label>
        <label data-spot hidden={settings.source !== 'spot'}>
          Facing
          <select name="spotHeading" value={settings.spotHeading} onChange={set('spotHeading')}>
            <option value="">Any direction</option>
            {HEADINGS.map((name, index) => (
              <option key={name} value={String(index * 45)}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label data-sim hidden={!isRoute}>
          Simulation speed
          <select name="simSpeedup" value={settings.simSpeedup} onChange={set('simSpeedup', Number)}>
            <option value="1">1× (real time)</option>
            <option value="4">4×</option>
            <option value="15">15×</option>
          </select>
        </label>
        <button type="button" id="clear-history" className="link" onClick={onForget}>
          Forget stories I've heard
        </button>
      </form>
    </details>
  );
}

/** The device's English voices, which some browsers only list a moment after the page loads. */
function useBrowserVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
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
                chosen={candidate.id === state.chosenId}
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
  chosen,
  onTell,
}: {
  candidate: ScoredCandidate;
  chosen: boolean;
  onTell: (subjectId: string) => void;
}) {
  return (
    <tr data-id={candidate.id} className={chosen ? 'chosen' : undefined}>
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
    ['Phase', state.phase + (state.paused ? ' (paused)' : '')],
    ['Mode', state.mode + (settings.mode === 'auto' ? ' (auto)' : '')],
    ['Source', sourceLabel(state, settings)],
  ];

  if (fix) {
    rows.push(
      ['Position', `${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)} ±${Math.round(fix.accuracy ?? 0)} m`],
      ['Speed', fix.speed != null ? `${(fix.speed * 2.237).toFixed(0)} mph` : '—'],
      ['Heading', fix.heading != null ? `${Math.round(fix.heading)}°` : '—'],
    );

    if (startFix && state.phase === 'waiting') rows.push(['Moved', `${Math.round(distanceM(fix, startFix))} m`]);
  }

  return rows;
}

function sourceLabel(state: TripState, settings: Settings): string {
  if (settings.source === 'gps') return 'GPS';

  if (settings.source === 'spot') return `spot: ${state.spotLabel ?? (settings.spot || '—')}`;

  return `simulated ×${settings.simSpeedup}`;
}
