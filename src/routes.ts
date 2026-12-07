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

export const ROUTES: SimRoute[] = [
  {
    id: "pch",
    name: "Drive: Highway 1, Monterey → Big Sur",
    speed: 18,
    points: [
      [36.6002, -121.8947], // Monterey
      [36.5552, -121.9233], // Carmel-by-the-Sea
      [36.5160, -121.9380], // Point Lobos
      [36.4560, -121.9220],
      [36.3715, -121.9017], // Bixby Creek Bridge
      [36.3060, -121.8890], // Point Sur
      [36.2704, -121.8081], // Big Sur village
    ],
  },
  {
    id: "route66",
    name: "Drive: Route 66 / I-40, Williams → Flagstaff",
    speed: 29,
    points: [
      [35.2495, -112.1910], // Williams
      [35.2560, -112.0500],
      [35.2600, -111.9500], // Parks
      [35.2370, -111.8340], // Bellemont
      [35.2100, -111.7100],
      [35.1983, -111.6513], // Flagstaff
    ],
  },
  {
    id: "nj-route-1",
    name: "Drive: US Route 1, North Brunswick → Rahway, NJ",
    speed: 22,
    points: [
      [40.4598, -74.4870],
      [40.4960, -74.4250],
      [40.5338, -74.3468],
      [40.5600, -74.3050],
      [40.5800, -74.2900],
      [40.6060, -74.2770],
    ],
  },
  {
    id: "lower-manhattan",
    name: "Walk: Lower Manhattan, Battery Park → Brooklyn Bridge",
    speed: 1.4,
    points: [
      [40.7033, -74.0170], // Battery Park
      [40.7048, -74.0137], // Bowling Green
      [40.7081, -74.0119], // Trinity Church
      [40.7074, -74.0103], // Federal Hall
      [40.7105, -74.0080], // Nassau St
      [40.7128, -74.0060], // City Hall Park
      [40.7115, -74.0035], // Brooklyn Bridge walkway
    ],
  },
  {
    id: "freedom-trail",
    name: "Walk: Boston's Freedom Trail",
    speed: 1.4,
    points: [
      [42.3550, -71.0656], // Boston Common
      [42.3587, -71.0637], // State House
      [42.3567, -71.0621], // Park Street Church
      [42.3572, -71.0587], // Old South Meeting House
      [42.3587, -71.0575], // Old State House
      [42.3600, -71.0568], // Faneuil Hall
      [42.3637, -71.0537], // Paul Revere House
      [42.3663, -71.0544], // Old North Church
    ],
  },
];
