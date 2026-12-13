/**
 * Geometry at the scale of a trip: distances, bearings and directions in words. Shared by the app
 * and the Worker.
 */
export type LatLon = {
  lat: number;
  lon: number;
};

const EARTH_RADIUS_M = 6_371_000;

/** Meters in a statute mile, for showing distances in miles. */
export const METERS_PER_MILE = 1609.344;

/** Feet in a meter, for short distances in feet. */
export const FEET_PER_METER = 3.28084;

/** Miles an hour in one meter a second: GPS and the router give speeds in meters a second. */
export const MPH_PER_METER_PER_SECOND = 2.23694;
const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
const toDegrees = (radians: number) => (radians * 180) / Math.PI;

/** Great-circle distance in meters, by the haversine formula. */
export function distanceM(from: LatLon, to: LatLon): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLon = toRadians(to.lon - from.lon);
  const haversine =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(haversine));
}

/** Initial compass bearing from one point to another, 0–360°. */
export function bearingDeg(from: LatLon, to: LatLon): number {
  const east = Math.sin(toRadians(to.lon - from.lon)) * Math.cos(toRadians(to.lat));
  const north =
    Math.cos(toRadians(from.lat)) * Math.sin(toRadians(to.lat)) -
    Math.sin(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.cos(toRadians(to.lon - from.lon));

  return (toDegrees(Math.atan2(east, north)) + 360) % 360;
}

/** Smallest absolute difference between two bearings, 0–180°. */
export function angleDiff(first: number, second: number): number {
  const difference = Math.abs(first - second) % 360;
  return difference > 180 ? 360 - difference : difference;
}

/** The point a fraction (0–1) of the way from one point to another (linear; fine at street scale). */
export function lerp(from: LatLon, to: LatLon, fraction: number): LatLon {
  return { lat: from.lat + (to.lat - from.lat) * fraction, lon: from.lon + (to.lon - from.lon) * fraction };
}

/** A bearing as one of eight compass words, e.g. 100° is "east", for telling where something lies. */
export function compassWord(bearing: number): string {
  const words = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return words[Math.round(bearing / 45) % 8];
}

/** Where a traveler would be after going this far on this bearing (flat; fine for a few kilometers). */
export function travel(from: LatLon, bearing: number, meters: number): LatLon {
  const north = Math.cos(toRadians(bearing)) * meters;
  const east = Math.sin(toRadians(bearing)) * meters;
  return {
    lat: from.lat + toDegrees(north / EARTH_RADIUS_M),
    lon: from.lon + toDegrees(east / (EARTH_RADIUS_M * Math.cos(toRadians(from.lat)))),
  };
}
