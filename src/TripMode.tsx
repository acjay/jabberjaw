/**
 * Live or Test, at the top of the page. Live follows the device's own location. Test tries the app
 * without going anywhere, on a map (TestMap.tsx):
 *
 * - **At a spot:** pick a place, and how you're passing it.
 * - **On a trip,** with "Travel to a destination" checked: pick where it starts and ends, or a preset
 *   trip. Start drives the route in simulated time, telling stories as it goes; "Preview the trip"
 *   (TripPlanner.tsx) lists the stories it would tell, and when, without taking it.
 *
 * The switch and the trip's ends are locked while a trip is on: stop first, then change them.
 */
import { useEffect, useState } from 'react';
import { CircleMarker } from 'react-leaflet';
import { METERS_PER_MILE } from '../shared/geo.ts';
import type { Route } from '../shared/types.ts';
import type { Fix } from './location.ts';
import { fetchRoute } from './route-client.ts';
import { presetSettings, ROUTES } from './routes.ts';
import { placeText, isSamePlace } from './spot.ts';
import { settingSetter } from './setting.ts';
import type { Settings } from './store.ts';
import { TestMap } from './TestMap.tsx';
import { type PlannedStory, StoryLayers, TripPlanner } from './TripPlanner.tsx';

type TripModeProps = {
  settings: Settings;

  /** Whether a trip is on, which locks the switch. */
  isRunning: boolean;

  /** Where the traveler is, while a trip is on. */
  position?: Fix;
  onChange: (changes: Partial<Settings>) => void;
};

export function TripMode({ settings, isRunning, position, onChange }: TripModeProps) {
  const set = settingSetter(onChange);
  const isLive = settings.source === 'gps';
  const isTrip = settings.testSource === 'trip';
  const locked = isRunning ? 'Stop the trip to switch' : undefined;
  const { route, problem } = useTripRoute(settings, !isLive && isTrip);
  const [stories, setStories] = useState<PlannedStory[]>([]);
  const [selected, setSelected] = useState<number>();
  const preset = ROUTES.find(
    (candidate) =>
      isSamePlace(presetSettings(candidate).tripFrom, settings.tripFrom) &&
      isSamePlace(presetSettings(candidate).tripTo, settings.tripTo),
  );

  // A new route's preview starts empty.
  useEffect(() => {
    setStories([]);
    setSelected(undefined);
  }, [route]);

  const switchTest = (source: 'spot' | 'trip') => onChange({ source, testSource: source });

  return (
    <section className="trip-mode">
      <div className="mode-switch" role="group" aria-label="Location">
        <button
          type="button"
          aria-pressed={isLive}
          disabled={isRunning}
          title={locked}
          onClick={() => onChange({ source: 'gps' })}
        >
          Live
        </button>
        <button
          type="button"
          aria-pressed={!isLive}
          disabled={isRunning}
          title={locked}
          onClick={() => onChange({ source: settings.testSource })}
        >
          Test
        </button>
      </div>

      <p className="mode-hint" hidden={!isLive}>
        Follows your device's location as you travel.
      </p>

      {!isLive && (
        <form id="test-mode" className="settings" onSubmit={(event) => event.preventDefault()}>
          <label className="check">
            <input
              type="checkbox"
              name="destination"
              checked={isTrip}
              disabled={isRunning}
              title={locked}
              onChange={(event) => switchTest(event.target.checked ? 'trip' : 'spot')}
            />
            Travel to a destination
          </label>
          <p className="mode-hint">
            {isTrip
              ? 'Click the map to set where the trip starts (A) and ends (B), or pick a preset. Start drives it in simulated time.'
              : 'Click the map to pick a spot, and how you’re passing it. Check the box above to take a trip instead.'}
          </p>
          {isTrip && (
            <div className="trip-options">
              <label>
                Preset
                <select
                  name="preset"
                  value={preset?.id ?? ''}
                  disabled={isRunning}
                  onChange={(event) => {
                    const chosen = ROUTES.find((candidate) => candidate.id === event.target.value);
                    if (chosen) onChange(presetSettings(chosen));
                  }}
                >
                  <option value="">Choose…</option>
                  {ROUTES.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Traveling by
                <select name="tripMode" value={settings.tripMode} disabled={isRunning} onChange={set('tripMode')}>
                  <option value="driving">Car</option>
                  <option value="walking">Foot</option>
                </select>
              </label>
              <label>
                Simulation speed
                <select name="simSpeedup" value={settings.simSpeedup} onChange={set('simSpeedup', Number)}>
                  <option value="1">1× (real time)</option>
                  <option value="4">4×</option>
                  <option value="15">15×</option>
                </select>
              </label>
            </div>
          )}
          <TestMap
            settings={settings}
            onChange={isRunning ? () => {} : onChange}
            ends={route && { from: route.points[0], to: route.points[route.points.length - 1] }}
          >
            {isTrip && route && (
              <StoryLayers route={route} stories={stories} selected={selected} onSelect={setSelected} />
            )}
            {position && isRunning && (
              <CircleMarker
                center={[position.lat, position.lon]}
                radius={8}
                pathOptions={{ color: '#14161a', weight: 3, fillColor: '#4ba3f2', fillOpacity: 1 }}
                interactive={false}
              />
            )}
          </TestMap>
          {isTrip && <p className="spot-summary">{describeTrip(settings, route, problem)}</p>}
        </form>
      )}

      {!isLive && isTrip && (
        <TripPlanner
          settings={settings}
          route={route}
          stories={stories}
          setStories={setStories}
          selected={selected}
          onSelect={setSelected}
        />
      )}
    </section>
  );
}

/** The route between the trip's two ends, found again whenever either end or the way of traveling changes. */
function useTripRoute(settings: Settings, isWanted: boolean) {
  const [route, setRoute] = useState<Route>();
  const [problem, setProblem] = useState<string>();
  const { tripFrom, tripTo, tripMode } = settings;

  // Effects compare by identity, so they're keyed by the places' text: the same place, saved again, isn't a new trip.
  const fromKey = tripFrom && placeText(tripFrom);
  const toKey = tripTo && placeText(tripTo);

  useEffect(() => {
    setRoute(undefined);
    setProblem(undefined);
    if (!isWanted || !tripFrom || !tripTo) return;

    const controller = new AbortController();
    fetchRoute(tripFrom, tripTo, tripMode, controller.signal)
      .then(setRoute)
      .catch((error) => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, [isWanted, fromKey, toKey, tripMode]);

  return { route, problem };
}

/** The trip, in words, under the map. */
function describeTrip(settings: Settings, route: Route | undefined, problem: string | undefined): string {
  if (!settings.tripFrom) return 'Click the map, and choose "Start here".';

  if (!settings.tripTo) return 'Now click where it ends, and choose "End here".';

  if (problem) return problem;

  if (!route) return 'Finding the route…';

  const miles = route.distanceM / METERS_PER_MILE;
  const minutes = Math.max(1, Math.round(route.durationS / 60));
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} miles ${route.mode === 'driving' ? 'by car' : 'on foot'}, about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}
