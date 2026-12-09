/**
 * Live or Test, at the top of the page. Live follows the device's own location. Test tries the app
 * without going anywhere: at a spot you pick, or along a simulated route. The switch is locked
 * while a trip is on: stop first, then switch.
 */
import { ROUTES } from './routes.ts';
import { settingSetter } from './setting.ts';
import type { Settings } from './store.ts';

const HEADINGS = ['North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest'];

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
      </form>
    </section>
  );
}
