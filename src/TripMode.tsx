/**
 * Live or Test, at the top of the page. Live follows the device's own location. Test tries the app
 * without going anywhere: at a spot you pick on a map, or along a simulated route. The switch is locked
 * while a trip is on: stop first, then switch.
 */
import { ROUTES } from './routes.ts';
import { settingSetter } from './setting.ts';
import { SpotPicker } from './SpotPicker.tsx';
import type { Settings } from './store.ts';

type TripModeProps = {
  settings: Settings;

  /** Whether a trip is on, which locks the switch. */
  running: boolean;
  onChange: (changes: Partial<Settings>) => void;
};

export function TripMode({ settings, running, onChange }: TripModeProps) {
  const set = settingSetter(onChange);
  const live = settings.source === 'gps';
  const isRoute = ROUTES.some((route) => route.id === settings.source);
  const locked = running ? 'Stop the trip to switch' : undefined;

  return (
    <section className="trip-mode">
      <div className="mode-switch" role="group" aria-label="Location">
        <button
          type="button"
          aria-pressed={live}
          disabled={running}
          title={locked}
          onClick={() => onChange({ source: 'gps' })}
        >
          Live
        </button>
        <button
          type="button"
          aria-pressed={!live}
          disabled={running}
          title={locked}
          onClick={() => onChange({ source: settings.testSource })}
        >
          Test
        </button>
      </div>

      <p className="mode-hint" hidden={!live}>
        Follows your device's location as you travel.
      </p>

      <form id="test-mode" className="settings" hidden={live} onSubmit={(event) => event.preventDefault()}>
        <label>
          Try it
          <select
            name="source"
            value={live ? settings.testSource : settings.source}
            disabled={running}
            onChange={(event) => onChange({ source: event.target.value, testSource: event.target.value })}
          >
            <option value="spot">At a spot I pick</option>
            {ROUTES.map((route) => (
              <option key={route.id} value={route.id}>
                {`Simulated ${route.name.charAt(0).toLowerCase()}${route.name.slice(1)}`}
              </option>
            ))}
          </select>
        </label>
        {settings.source === 'spot' && <SpotPicker settings={settings} onChange={onChange} />}
        <label data-sim hidden={!isRoute}>
          Simulation speed
          <select name="simSpeedup" value={settings.simSpeedup} onChange={set('simSpeedup', Number)}>
            <option value="1">1× (real time)</option>
            <option value="4">4×</option>
            <option value="15">15×</option>
          </select>
        </label>
        <p className="mode-hint">
          Or <a href="/trip">preview a whole trip</a>: the stories along a route, and when they'd be told.
        </p>
      </form>
    </section>
  );
}
