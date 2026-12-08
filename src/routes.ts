/**
 * Simulated trips for testing at a desk. Waypoints are approximate; the context sources don't
 * need you exactly on the road, just in the right neighborhood.
 */
export interface SimRoute {
  id: string;
  name: string;
  /** Meters per second. */
  speed: number;
  points: [lat: number, lon: number][];
}

/** The routes `?sim=<id>` can travel. */
export const ROUTES: SimRoute[] = [
  {
    id: 'pch',
    name: 'Drive: Highway 1, Monterey → Big Sur',
    speed: 18,
    points: [
      [36.6002, -121.8947], // Monterey
      [36.5552, -121.9233], // Carmel-by-the-Sea
      [36.516, -121.938], // Point Lobos
      [36.456, -121.922],
      [36.3715, -121.9017], // Bixby Creek Bridge
      [36.306, -121.889], // Point Sur
      [36.2704, -121.8081], // Big Sur village
    ],
  },
  {
    id: 'route66',
    name: 'Drive: Route 66 / I-40, Williams → Flagstaff',
    speed: 29,
    points: [
      [35.2495, -112.191], // Williams
      [35.256, -112.05],
      [35.26, -111.95], // Parks
      [35.237, -111.834], // Bellemont
      [35.21, -111.71],
      [35.1983, -111.6513], // Flagstaff
    ],
  },
  {
    id: 'nj-route-1',
    name: 'Drive: US Route 1, North Brunswick → Rahway, NJ',
    speed: 22,
    points: [
      [40.4598, -74.487],
      [40.496, -74.425],
      [40.5338, -74.3468],
      [40.56, -74.305],
      [40.58, -74.29],
      [40.606, -74.277],
    ],
  },
  {
    id: 'lower-manhattan',
    name: 'Walk: Lower Manhattan, Battery Park → Brooklyn Bridge',
    speed: 1.4,
    points: [
      [40.7033, -74.017], // Battery Park
      [40.7048, -74.0137], // Bowling Green
      [40.7081, -74.0119], // Trinity Church
      [40.7074, -74.0103], // Federal Hall
      [40.7105, -74.008], // Nassau St
      [40.7128, -74.006], // City Hall Park
      [40.7115, -74.0035], // Brooklyn Bridge walkway
    ],
  },
  {
    id: 'freedom-trail',
    name: "Walk: Boston's Freedom Trail",
    speed: 1.4,
    points: [
      [42.355, -71.0656], // Boston Common
      [42.3587, -71.0637], // State House
      [42.3567, -71.0621], // Park Street Church
      [42.3572, -71.0587], // Old South Meeting House
      [42.3587, -71.0575], // Old State House
      [42.36, -71.0568], // Faneuil Hall
      [42.3637, -71.0537], // Paul Revere House
      [42.3663, -71.0544], // Old North Church
    ],
  },
];
