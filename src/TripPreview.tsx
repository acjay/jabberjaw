/**
 * The trip preview (/trip): pick where a trip starts and ends, and see the stories the app would
 * tell along the way, and when, without taking it. The route comes from /api/route; `planTrip`
 * (trip-plan.ts) travels it on paper, asking at each moment what the app would tell there.
 *
 * It can ask for subjects only, which is free and quick, or for the full stories, which asks
 * Claude once a story. Full stories can be told in several versions, each by its own model and
 * effort, to compare them: each story shows its versions as tabs, with what each cost, and more can
 * be added to a story afterwards. The inputs go into the page's address, so a preview can be shared
 * or bookmarked, and run again later.
 */
import 'leaflet/dist/leaflet.css';
import { divIcon, latLngBounds } from 'leaflet';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { CircleMarker, MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet';
import { bearingDeg, compassWord, distanceM, type LatLon } from '../shared/geo.ts';
import { describeConfig, type Effort, EFFORTS, STORY_MODELS } from '../shared/models.ts';
import type { Capabilities, Route, RouteStep, StoryLength, TravelMode } from '../shared/types.ts';
import { findSpot } from './spot.ts';
import { DEFAULT_PLAN, lineBetween, type PlannedStory as Planned, planTrip } from './trip-plan.ts';
import {
  costByConfig,
  fullStories,
  type StoryConfig,
  type StoryVersion,
  subjectsOnly,
  tellVersion,
  type VersionedTelling,
} from './trip-tellers.ts';

type PlannedStory = Planned & VersionedTelling;

/** The most versions of each story to ask for at once. */
const MAX_VERSIONS = 4;

type Inputs = {
  from: string;
  to: string;
  mode: TravelMode;
  length: StoryLength;

  /** Subjects only (free), or the full stories (asks Claude). */
  tell: 'subjects' | 'stories';
  maxStories: number;
  wordsPerMinute: number;
  gapS: number;
  styleNotes: string;

  /** The models and efforts to tell full stories with, e.g. "claude-opus-5-5:low,claude-sonnet-5-5:low". */
  versions: string;
};

const DEFAULT_INPUTS: Inputs = {
  from: '',
  to: '',
  mode: 'driving',
  length: 'short',
  tell: 'subjects',
  maxStories: DEFAULT_PLAN.maxStories,
  wordsPerMinute: DEFAULT_PLAN.wordsPerMinute,
  gapS: DEFAULT_PLAN.gapS,
  styleNotes: '',
  versions: '',
};

/** The inputs in the page's address, under these names; any left out take their defaults. */
const PARAMETERS: Record<keyof Inputs, string> = {
  from: 'from',
  to: 'to',
  mode: 'mode',
  length: 'length',
  tell: 'tell',
  maxStories: 'max',
  wordsPerMinute: 'wpm',
  gapS: 'gap',
  styleNotes: 'notes',
  versions: 'versions',
};

/** The versions in the address, or the deployment's own model and effort when there are none. */
function parseVersions(text: string, fallback: StoryConfig): StoryConfig[] {
  const configs = text
    .split(',')
    .map((entry) => entry.split(':'))
    .filter(([model, effort]) => STORY_MODELS.some((known) => known.id === model) && EFFORTS.includes(effort as Effort))
    .map(([model, effort]) => ({ model, effort: effort as Effort }));
  return configs.length ? configs.slice(0, MAX_VERSIONS) : [fallback];
}

const formatVersions = (configs: StoryConfig[]) => configs.map(({ model, effort }) => `${model}:${effort}`).join(',');

/** Until /api/capabilities answers: the deployment's usual settings. */
const USUAL_CONFIG: StoryConfig = { model: 'claude-opus-5-5', effort: 'low' };

function inputsFromAddress(): Inputs {
  const query = new URLSearchParams(location.search);
  const inputs: Record<string, unknown> = { ...DEFAULT_INPUTS };
  for (const [key, name] of Object.entries(PARAMETERS)) {
    const value = query.get(name);
    if (value === null) continue;

    inputs[key] = typeof DEFAULT_INPUTS[key as keyof Inputs] === 'number' ? Number(value) || inputs[key] : value;
  }

  return inputs as Inputs;
}

function saveToAddress(inputs: Inputs) {
  const query = new URLSearchParams();
  for (const [key, name] of Object.entries(PARAMETERS)) {
    const value = inputs[key as keyof Inputs];
    if (value !== DEFAULT_INPUTS[key as keyof Inputs]) query.set(name, String(value));
  }

  history.replaceState(null, '', `?${query}`);
}

export function TripPreview() {
  const [inputs, setInputs] = useState(inputsFromAddress);
  const [route, setRoute] = useState<Route>();
  const [stories, setStories] = useState<PlannedStory[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [planning, setPlanning] = useState(false);
  const [selected, setSelected] = useState<number>();
  const abort = useRef<AbortController>(undefined);
  const [defaultConfig, setDefaultConfig] = useState(USUAL_CONFIG);
  const configs = parseVersions(inputs.versions, defaultConfig);

  const set = <Key extends keyof Inputs>(key: Key, value: Inputs[Key]) => setInputs({ ...inputs, [key]: value });

  // Stop asking for stories when the page goes away.
  useEffect(() => () => abort.current?.abort(), []);

  // The deployment's own model and effort, for the first version when the address names none.
  useEffect(() => {
    fetch('/api/capabilities')
      .then((response) => response.json())
      .then(
        ({ story }: Capabilities) =>
          story && setDefaultConfig({ model: story.defaultModel, effort: story.defaultEffort }),
      )
      .catch(() => {});
  }, []);

  const tellerOptions = { mode: inputs.mode, length: inputs.length, styleNotes: inputs.styleNotes };

  /** Tells one more version of a planned story, and adds it to the story's tabs. */
  async function addVersion(number: number, config: StoryConfig) {
    const story = stories.find((planned) => planned.number === number);
    if (!story) return;

    let version: StoryVersion;
    try {
      version = await tellVersion(tellerOptions, config, story, new AbortController().signal);
    } catch (failure) {
      version = { config, error: failure instanceof Error ? failure.message : String(failure) };
    }

    setStories((current) =>
      current.map((planned) =>
        planned.number === number ? { ...planned, versions: [...(planned.versions ?? []), version] } : planned,
      ),
    );
  }

  function download() {
    const preview = { inputs, distanceM: route?.distanceM, durationS: route?.durationS, stories };
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(preview, null, 2)], { type: 'application/json' }));
    link.download = 'trip-preview.json';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function plan(event: FormEvent) {
    event.preventDefault();
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    saveToAddress(inputs);
    setRoute(undefined);
    setStories([]);
    setSelected(undefined);
    setError('');
    setPlanning(true);

    try {
      setStatus('Finding the start and the end…');
      const from = await findSpot(inputs.from);
      const to = await findSpot(inputs.to);

      setStatus('Finding the route…');
      const query = new URLSearchParams({
        from: `${from.lat},${from.lon}`,
        to: `${to.lat},${to.lon}`,
        mode: inputs.mode,
      });
      const response = await fetch(`/api/route?${query}`, { signal: controller.signal });
      const found = await response.json();
      if (!response.ok) throw new Error(found.error ?? `The server said ${response.status}.`);

      setRoute(found);

      const tellAt = inputs.tell === 'stories' ? fullStories(tellerOptions, configs) : subjectsOnly(tellerOptions);
      const options = { ...DEFAULT_PLAN, ...inputs };
      setStatus(`Asking for story 1, of up to ${inputs.maxStories}…`);
      for await (const story of planTrip(found, options, tellAt, controller.signal)) {
        // Added to what's there, so a version added to an earlier story meanwhile isn't lost.
        setStories((current) => [...current, story]);
        setStatus(`Asking for story ${story.number + 1}, of up to ${inputs.maxStories}…`);
      }

      setStatus('');
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));

      setStatus('');
    } finally {
      if (abort.current === controller) setPlanning(false);
    }
  }

  function stop() {
    abort.current?.abort();
    setPlanning(false);
    setStatus('Stopped.');
  }

  return (
    <>
      <header>
        <h1>Preview a trip</h1>
        <a href="/">Jabberjaw</a>
      </header>
      <p className="mode-hint">
        The stories the app would tell along a route, and when, without taking it. The timing is rough: the router's
        speeds without traffic, and an even speaking pace.
      </p>

      <form className="settings trip-form" onSubmit={plan}>
        <label>
          From
          <input
            value={inputs.from}
            required
            placeholder="A place, or coordinates"
            onChange={(event) => set('from', event.target.value)}
          />
        </label>
        <label>
          To
          <input
            value={inputs.to}
            required
            placeholder="A place, or coordinates"
            onChange={(event) => set('to', event.target.value)}
          />
        </label>
        <label>
          Traveling by
          <select value={inputs.mode} onChange={(event) => set('mode', event.target.value as TravelMode)}>
            <option value="driving">Car</option>
            <option value="walking">Foot</option>
          </select>
        </label>
        <label>
          Story length
          <select value={inputs.length} onChange={(event) => set('length', event.target.value as StoryLength)}>
            <option value="short">Short</option>
            <option value="medium">Medium</option>
            <option value="long">Long</option>
          </select>
        </label>
        <label className="wide">
          Show
          <select value={inputs.tell} onChange={(event) => set('tell', event.target.value as Inputs['tell'])}>
            <option value="subjects">Subjects only: free and quick, timed by the length's target words</option>
            <option value="stories">Full stories: asks Claude once a story</option>
          </select>
        </label>
        <label>
          At most this many stories
          <input
            type="number"
            min={1}
            max={100}
            value={inputs.maxStories}
            onChange={(event) => set('maxStories', Number(event.target.value))}
          />
        </label>
        <label>
          Words a minute, spoken
          <input
            type="number"
            min={60}
            max={300}
            value={inputs.wordsPerMinute}
            onChange={(event) => set('wordsPerMinute', Number(event.target.value))}
          />
        </label>
        <label>
          Seconds between stories
          <input
            type="number"
            min={0}
            max={600}
            value={inputs.gapS}
            onChange={(event) => set('gapS', Number(event.target.value))}
          />
        </label>
        <label className="wide" hidden={inputs.tell !== 'stories'}>
          Style notes
          <input
            value={inputs.styleNotes}
            placeholder="e.g. more humor"
            onChange={(event) => set('styleNotes', event.target.value)}
          />
        </label>
        <fieldset className="wide trip-versions" hidden={inputs.tell !== 'stories'}>
          <legend>Tell each story with</legend>
          {configs.map((config, index) => (
            <div key={index} className="trip-version-row">
              <ConfigPicker
                config={config}
                onChange={(changed) =>
                  set('versions', formatVersions(configs.map((other, at) => (at === index ? changed : other))))
                }
              />
              {configs.length > 1 && (
                <button
                  type="button"
                  className="small"
                  onClick={() => set('versions', formatVersions(configs.filter((_, at) => at !== index)))}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
          {configs.length < MAX_VERSIONS && (
            <button
              type="button"
              className="link"
              onClick={() => set('versions', formatVersions([...configs, configs[configs.length - 1]]))}
            >
              + Another version to compare
            </button>
          )}
          <p className="trip-why">
            The first version picks each story's subject, and the trip is timed by it. The others tell the same subject,
            from the same place, so they can be compared. Each one is a call to Claude.
          </p>
        </fieldset>
        <div className="controls wide">
          <button className="primary" disabled={planning}>
            Preview the trip
          </button>
          {planning && (
            <button type="button" onClick={stop}>
              Stop
            </button>
          )}
        </div>
      </form>

      {status && <p className="mode-hint">{status}</p>}
      {error && <p className="error">{error}</p>}

      {route && (
        <>
          <Summary route={route} stories={stories} />
          {stories.length > 0 && (
            <button type="button" className="link" onClick={download}>
              Download this preview as JSON
            </button>
          )}
          <div className="trip-layout">
            <TripMap route={route} stories={stories} selected={selected} onSelect={setSelected} />
            <Timeline
              route={route}
              stories={stories}
              selected={selected}
              onSelect={setSelected}
              onAddVersion={inputs.tell === 'stories' ? addVersion : undefined}
            />
          </div>
        </>
      )}
    </>
  );
}

function Summary({ route, stories }: { route: Route; stories: PlannedStory[] }) {
  const told = stories.filter((story) => story.subject && !story.error);
  const talkingS = told.reduce(
    (total, story) => total + Math.min(story.end.t, route.durationS) - Math.min(story.start.t, route.durationS),
    0,
  );

  return (
    <p className="trip-summary">
      {miles(route.distanceM)} {route.mode === 'driving' ? 'by car' : 'on foot'}, {clock(route.durationS)}.{' '}
      {told.length} {told.length === 1 ? 'story' : 'stories'}, talking for{' '}
      {Math.round((100 * talkingS) / route.durationS)}% of the way.
      {costByConfig(stories).map(({ config, count, costUsd }) => (
        <span key={`${config.model}:${config.effort}`} className="trip-cost">
          {describeConfig(config)}: {dollars(costUsd)} for {count} {count === 1 ? 'story' : 'stories'}, about{' '}
          {dollars(costUsd / count)} each.
        </span>
      ))}
    </p>
  );
}

/** A model and effort to tell a story with. */
function ConfigPicker({ config, onChange }: { config: StoryConfig; onChange: (config: StoryConfig) => void }) {
  return (
    <>
      <select
        aria-label="Model"
        value={config.model}
        onChange={(event) => onChange({ ...config, model: event.target.value })}
      >
        {STORY_MODELS.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label}
          </option>
        ))}
      </select>
      <select
        aria-label="Effort"
        value={config.effort}
        onChange={(event) => onChange({ ...config, effort: event.target.value as Effort })}
      >
        {EFFORTS.map((effort) => (
          <option key={effort} value={effort}>
            {effort} effort
          </option>
        ))}
      </select>
    </>
  );
}

type ViewProps = {
  route: Route;
  stories: PlannedStory[];
  selected?: number;
  onSelect: (number: number) => void;

  /** Tells one more version of a story: only for full stories. */
  onAddVersion?: (number: number, config: StoryConfig) => Promise<void>;
};

const toLeaflet = (points: LatLon[]) => points.map(({ lat, lon }) => [lat, lon] as [number, number]);

function TripMap({ route, stories, selected, onSelect }: ViewProps) {
  return (
    <MapContainer className="trip-map" center={[route.points[0].lat, route.points[0].lon]} zoom={12}>
      <TileLayer
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />
      <FitRoute route={route} />
      <FocusStory route={route} story={stories.find((story) => story.number === selected)} />
      <Polyline positions={toLeaflet(route.points)} pathOptions={{ color: '#9a9ca3', weight: 4, opacity: 0.8 }} />
      {stories
        .filter((story) => story.subject && !story.error)
        .map((story) => {
          const chosen = story.number === selected;
          const where = story.subject?.location;
          return (
            <span key={story.number}>
              <Polyline
                positions={toLeaflet(lineBetween(route, story.start.t, story.end.t))}
                pathOptions={{ color: chosen ? '#ffffff' : '#f2b84b', weight: chosen ? 8 : 6 }}
                eventHandlers={{ click: () => onSelect(story.number) }}
              />
              {where && (
                <>
                  <Polyline
                    positions={toLeaflet([story.asked, where])}
                    pathOptions={{ color: '#f2b84b', weight: 1.5, dashArray: '4 6', opacity: chosen ? 1 : 0.6 }}
                  />
                  <CircleMarker
                    center={[where.lat, where.lon]}
                    radius={chosen ? 7 : 5}
                    pathOptions={{ color: '#14161a', fillColor: '#f2b84b', fillOpacity: 1, weight: 2 }}
                    eventHandlers={{ click: () => onSelect(story.number) }}
                  />
                </>
              )}
              <Marker
                position={[story.start.lat, story.start.lon]}
                icon={divIcon({
                  className: '',
                  html: `<span class="story-pin${chosen ? ' chosen' : ''}">${story.number}</span>`,
                  iconSize: [24, 24],
                })}
                eventHandlers={{ click: () => onSelect(story.number) }}
              />
            </span>
          );
        })}
    </MapContainer>
  );
}

/** Fits the map to the whole route when the route changes. */
function FitRoute({ route }: { route: Route }) {
  const map = useMap();
  useEffect(() => {
    map.fitBounds(latLngBounds(toLeaflet(route.points)), { padding: [20, 20] });
  }, [map, route]);

  return null;
}

/** Brings the chosen story's stretch and subject into view. */
function FocusStory({ route, story }: { route: Route; story?: PlannedStory }) {
  const map = useMap();
  useEffect(() => {
    if (!story) return;

    const points = lineBetween(route, story.asked.t, story.end.t);
    if (story.subject?.location) points.push(story.subject.location);
    map.flyToBounds(latLngBounds(toLeaflet(points)), { padding: [40, 40], maxZoom: 15 });
  }, [map, route, story]);

  return null;
}

function Timeline({ route, stories, selected, onSelect, onAddVersion }: ViewProps) {
  // Turns go between the stories, by when they come: a turn before a story asked for at the same moment.
  const entries: ({ at: number } & ({ story: PlannedStory } | { step: RouteStep }))[] = [
    ...stories.map((story) => ({ at: story.asked.t, story })),
    ...route.steps.map((step) => ({ at: step.t, step })),
  ].sort((first, second) => first.at - second.at || Number('story' in first) - Number('story' in second));

  useEffect(() => {
    if (selected !== undefined) document.getElementById(`story-${selected}`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  return (
    <ol className="trip-timeline">
      {entries.map((entry) =>
        'step' in entry ? (
          <li key={`step-${entry.step.t}-${entry.step.instruction}`} className="trip-step">
            <span className="trip-time">{clock(entry.step.t)}</span> {entry.step.instruction}
          </li>
        ) : (
          <StoryEntry
            key={entry.story.number}
            story={entry.story}
            chosen={entry.story.number === selected}
            onSelect={onSelect}
            onAddVersion={onAddVersion}
          />
        ),
      )}
    </ol>
  );
}

function StoryEntry({
  story,
  chosen,
  onSelect,
  onAddVersion,
}: {
  story: PlannedStory;
  chosen: boolean;
  onSelect: (number: number) => void;
  onAddVersion?: (number: number, config: StoryConfig) => Promise<void>;
}) {
  const { subject, asked } = story;
  const versions = story.versions ?? [];
  const [shown, setShown] = useState(0);
  const [adding, setAdding] = useState(false);
  const [newConfig, setNewConfig] = useState<StoryConfig>(versions[0]?.config ?? USUAL_CONFIG);
  const version = versions[shown];
  const moving = [
    asked.road && `on ${asked.road}`,
    asked.heading !== undefined && `heading ${compassWord(asked.heading)}`,
    `at ${Math.round(asked.speedMps * 2.237)} mph`,
  ]
    .filter(Boolean)
    .join(', ');

  if (!subject || story.error) {
    return (
      <li id={`story-${story.number}`} className="trip-story failed">
        <span className="trip-time">{clock(asked.t)}</span> Nothing told {moving}: {story.error ?? 'no subject'}
      </li>
    );
  }

  const away = subject.location ? distanceM(asked, subject.location) : undefined;
  return (
    <li id={`story-${story.number}`} className={`trip-story${chosen ? ' chosen' : ''}`}>
      <button type="button" className="link" onClick={() => onSelect(story.number)}>
        <span className="story-pin">{story.number}</span> {subject.name}
      </button>
      <div className="trip-when">
        <span className="trip-time">
          {clock(story.start.t)}–{clock(story.end.t)}
        </span>
        , mile {(story.start.d / 1609.34).toFixed(1)}–{(story.end.d / 1609.34).toFixed(1)}, {moving}
        {story.pastArrival && ', still going on arrival'}
      </div>
      <div className="trip-subject">
        {[
          subject.description ?? `the ${subject.kind} you're ${subject.kind === 'road' ? 'on' : 'in'}`,
          away !== undefined &&
            subject.location &&
            `${miles(away)} ${compassWord(bearingDeg(asked, subject.location))}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <div className="trip-why">{subject.why}</div>
      {versions.length > 0 && (
        <div className="trip-tabs" role="tablist">
          {versions.map((other, index) => (
            <button
              key={index}
              type="button"
              role="tab"
              className="small"
              aria-selected={index === shown}
              onClick={() => setShown(index)}
            >
              {describeConfig(other.config)}
              {other.usage?.costUsd !== undefined && ` · ${dollars(other.usage.costUsd)}`}
            </button>
          ))}
        </div>
      )}
      {version ? (
        <VersionView version={version} timedBy={shown === 0} />
      ) : (
        <>
          {story.title && <h3>{story.title}</h3>}
          {story.text ? (
            <p className="trip-text">{story.text}</p>
          ) : (
            <p className="trip-why">Timed as {story.words} words: the length's target.</p>
          )}
        </>
      )}
      {onAddVersion && (
        <div className="trip-add-version">
          <ConfigPicker config={newConfig} onChange={setNewConfig} />
          <button
            type="button"
            className="small"
            disabled={adding}
            onClick={async () => {
              setAdding(true);
              await onAddVersion(story.number, newConfig);
              setAdding(false);
              setShown(versions.length);
            }}
          >
            {adding ? 'Telling…' : 'Tell it this way too'}
          </button>
        </div>
      )}
    </li>
  );
}

/** One version of a story: its title and text, and what telling it took. */
function VersionView({ version, timedBy }: { version: StoryVersion; timedBy: boolean }) {
  const { usage } = version;
  const words = version.text ? version.text.split(/\s+/).filter(Boolean).length : 0;
  return (
    <>
      {version.title && <h3>{version.title}</h3>}
      {version.text && <p className="trip-text">{version.text}</p>}
      {version.error && <p className="error">{version.error}</p>}
      <p className="trip-why">
        {[
          `${words} words`,
          timedBy && 'the trip is timed by this version',
          usage && `${usage.inputTokens} tokens in, ${usage.outputTokens} out (thinking included)`,
          usage?.costUsd !== undefined && `about ${dollars(usage.costUsd)}`,
          usage && usage.servedBy !== usage.model && `answered by ${usage.servedBy} after ${usage.model} declined`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    </>
  );
}

/** Dollars, with enough places to tell small calls apart. */
function dollars(amount: number): string {
  return `$${amount < 0.1 ? amount.toFixed(4) : amount.toFixed(2)}`;
}

/** Seconds as m:ss, or h:mm:ss from an hour. */
function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

function miles(meters: number): string {
  const value = meters / 1609.34;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} mi`;
}
