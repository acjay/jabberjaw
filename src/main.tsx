/**
 * The app's entry point: reads the settings (and any the address sets), starts a `Trip` with them,
 * and draws the page (App.tsx).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ROUTES } from './routes.ts';
import { loadSettings, type Settings } from './store.ts';
import { Trip } from './trip.ts';

/**
 * The saved settings, with any the address sets on top. These aren't saved, so a shared link
 * doesn't change the listener's own settings.
 */
function startingSettings(): Settings {
  const settings = loadSettings();
  const query = new URLSearchParams(location.search);

  // ?sim=<route id> picks a simulated route, handy for sharing a demo link.
  const sim = query.get('sim');
  if (sim && ROUTES.some((route) => route.id === sim)) Object.assign(settings, { source: sim, testSource: sim });

  // ?at=<place or coordinates> tries the app at a spot, and &mode=walking or driving sets the trip.
  const at = query.get('at');
  if (at) Object.assign(settings, { source: 'spot', testSource: 'spot', spot: at });
  const mode = query.get('mode');
  if (mode === 'walking' || mode === 'driving') Object.assign(settings, { mode, spotMode: mode });

  return settings;
}

const settings = startingSettings();
const trip = new Trip(settings);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App trip={trip} initialSettings={settings} />
  </StrictMode>,
);
