/**
 * Preset trips for trying the app at a desk: one click sets Test mode's start, end and way of
 * traveling, and the router finds the way between them. `?sim=<id>` opens the app on one.
 */
import type { TravelMode } from '../shared/types.ts';

export type PresetTrip = {
  id: string;
  name: string;
  mode: TravelMode;
  from: [lat: number, lon: number];
  to: [lat: number, lon: number];
};

export const ROUTES: PresetTrip[] = [
  {
    id: 'pch',
    name: 'Drive: Highway 1, Monterey → Big Sur',
    mode: 'driving',
    from: [36.6002, -121.8947], // Monterey
    to: [36.2704, -121.8081], // Big Sur village
  },
  {
    id: 'route66',
    name: 'Drive: Route 66 / I-40, Williams → Flagstaff',
    mode: 'driving',
    from: [35.2495, -112.191], // Williams
    to: [35.1983, -111.6513], // Flagstaff
  },
  {
    id: 'nj-route-1',
    name: 'Drive: US Route 1, North Brunswick → Rahway, NJ',
    mode: 'driving',
    from: [40.4598, -74.487],
    to: [40.606, -74.277],
  },
  {
    id: 'lower-manhattan',
    name: 'Walk: Lower Manhattan, Battery Park → Brooklyn Bridge',
    mode: 'walking',
    from: [40.7033, -74.017], // Battery Park
    to: [40.7115, -74.0035], // Brooklyn Bridge walkway
  },
  {
    id: 'freedom-trail',
    name: "Walk: Boston's Freedom Trail",
    mode: 'walking',
    from: [42.355, -71.0656], // Boston Common
    to: [42.3663, -71.0544], // Old North Church
  },
];

/** A point as the settings keep it, e.g. "36.60020, -121.89470". */
export const formatPoint = (lat: number, lon: number) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

/** The settings that set Test mode to travel a preset trip. */
export function presetSettings(preset: PresetTrip) {
  return {
    source: 'trip',
    testSource: 'trip',
    tripFrom: formatPoint(...preset.from),
    tripTo: formatPoint(...preset.to),
    tripMode: preset.mode,
  } as const;
}
