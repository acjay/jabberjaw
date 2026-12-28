/**
 * The app's entry point: reads the settings (and any the address sets), starts a `Trip` with them,
 * and draws the page (App.tsx).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { PastTrips } from './PastTrips.tsx';
import { presetSettings, ROUTES } from './routes.ts';
import { placeFromText } from './spot.ts';
import { loadSettings, type Settings } from './store.ts';
import { Trip } from './trip.ts';

/**
 * The saved settings, with any the address sets on top. These aren't saved, so a shared link
 * doesn't change the listener's own settings.
 */
function startingSettings(): Settings {
  const settings = loadSettings();
  const query = new URLSearchParams(location.search);

  // ?sim=<preset id> takes a preset trip, handy for sharing a demo link.
  const preset = ROUTES.find((route) => route.id === query.get('sim'));
  if (preset) Object.assign(settings, presetSettings(preset));

  // ?from=<place>&to=<place> takes a trip between them, by &mode=driving or walking. A trip
  // preview's address has these, and the preview's own choices, which TripPlanner reads.
  const from = placeFromText(query.get('from') ?? '');
  const to = placeFromText(query.get('to') ?? '');
  const tripMode = query.get('mode');
  if (from && to) {
    Object.assign(settings, { source: 'trip', testSource: 'trip', tripFrom: from, tripTo: to });
    if (tripMode === 'walking' || tripMode === 'driving') settings.tripMode = tripMode;
  }

  // ?at=<place or coordinates> tries the app at a spot, and &mode=walking or driving sets the trip.
  const at = placeFromText(query.get('at') ?? '');
  if (at) Object.assign(settings, { source: 'spot', testSource: 'spot', spot: at });
  const mode = query.get('mode');
  if (mode === 'walking' || mode === 'driving') Object.assign(settings, { mode, spotMode: mode });

  return settings;
}

/** /history lists past trips, and /history/<id> shows one; any other address is the app. */
const history = location.pathname.match(/^\/history(?:\/(?<id>[\w-]+))?\/?$/);

createRoot(document.getElementById('root')!).render(
  <StrictMode>{history ? <PastTrips tripId={history.groups?.id} /> : <StartApp />}</StrictMode>,
);

function StartApp() {
  const settings = startingSettings();
  return <App trip={new Trip(settings)} initialSettings={settings} />;
}
