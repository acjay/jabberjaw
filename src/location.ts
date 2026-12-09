/**
 * Where the traveler is: real GPS, a simulated trip, or a spot you choose. All are
 * LocationSources, so the rest of the app doesn't know which one it has.
 */
import { bearingDeg, distanceM, lerp, type LatLon } from '../shared/geo.ts';
import type { SimRoute } from './routes.ts';
import type { SpotSpeed } from './store.ts';

/** One position report. */
export type Fix = LatLon & {
  /** Direction of travel, degrees from north. */
  heading?: number;

  /** Meters per second. */
  speed?: number;

  /** Meters, as the device reports it. */
  accuracy?: number;

  /** Milliseconds since the epoch. */
  time: number;
};

/** The entry point: `start()` reports each new fix, and any error, until `stop()`. */
export type LocationSource = {
  start(onFix: (fix: Fix) => void, onError: (message: string) => void): void;
  stop(): void;
};

/** Real GPS via the browser. Fills in heading/speed from successive fixes when the device doesn't. */
export class GpsSource implements LocationSource {
  private watchId?: number;

  /** Last point we measured movement from. Only replaced once we've clearly moved away from it. */
  private anchor?: Fix;
  private heading?: number;

  start(onFix: (fix: Fix) => void, onError: (message: string) => void) {
    if (!('geolocation' in navigator)) return onError('This browser has no geolocation.');

    this.watchId = navigator.geolocation.watchPosition(
      (position) => {
        const fix: Fix = {
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: position.coords.accuracy,
          heading: position.coords.heading ?? undefined,
          speed: position.coords.speed ?? undefined,
          time: position.timestamp,
        };

        const anchor = this.anchor;
        const moved = anchor ? distanceM(anchor, fix) : 0;

        // Ignore jitter: only derive a heading once we've moved well beyond the GPS error.
        if (!anchor || moved > Math.max(20, fix.accuracy ?? 0)) {
          if (anchor) {
            this.heading = bearingDeg(anchor, fix);
            fix.speed ??= moved / Math.max(1, (fix.time - anchor.time) / 1000);
          }

          this.anchor = fix;
        }

        if (fix.heading == null || Number.isNaN(fix.heading)) fix.heading = this.heading;
        else this.heading = fix.heading;
        onFix(fix);
      },
      (error) => onError(error.code === error.PERMISSION_DENIED ? 'Location permission was denied.' : error.message),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30_000 },
    );
  }

  stop() {
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = undefined;
    this.anchor = undefined;
    this.heading = undefined;
  }
}

/** Travels a route at its speed (times a speed-up factor), emitting a fix every second. */
export class SimSource implements LocationSource {
  private timer?: number;

  constructor(
    private route: SimRoute,
    private speedup = 1,
  ) {}

  start(onFix: (fix: Fix) => void) {
    const points = this.route.points.map(([lat, lon]) => ({ lat, lon }));
    let leg = 0;
    let along = 0; // meters into the current leg
    const tick = () => {
      along += this.route.speed * this.speedup;
      while (leg < points.length - 1 && along > distanceM(points[leg], points[leg + 1])) {
        along -= distanceM(points[leg], points[leg + 1]);
        leg++;
      }

      if (leg >= points.length - 1) {
        // End of the route: stay parked at the last point.
        onFix({ ...points[points.length - 1], speed: 0, time: Date.now(), accuracy: 5 });
        return;
      }

      const legStart = points[leg];
      const legEnd = points[leg + 1];
      onFix({
        ...lerp(legStart, legEnd, along / distanceM(legStart, legEnd)),
        heading: bearingDeg(legStart, legEnd),
        speed: this.route.speed,
        accuracy: 5,
        time: Date.now(),
      });
    };

    tick();
    this.timer = window.setInterval(tick, 1000);
  }

  stop() {
    clearInterval(this.timer);
  }
}

/** Meters a second: a walk, and about 25 and 65 mph. */
export const SPOT_SPEEDS = { walking: 1.4, city: 11, highway: 29 };

/**
 * Stays at one spot, as if passing it: for trying the app somewhere without going there. With a
 * heading, the scoring favors what's ahead, as it would for a real traveler; a faster driver's
 * stories reach farther.
 */
export class SpotSource implements LocationSource {
  private timer?: number;

  constructor(
    private spot: LatLon,
    private mode: 'driving' | 'walking',
    private heading?: number,
    private driveSpeed: SpotSpeed = 'highway',
  ) {}

  start(onFix: (fix: Fix) => void) {
    // A typical speed for the trip, so the scoring treats it as that kind of trip.
    const speed = SPOT_SPEEDS[this.mode === 'walking' ? 'walking' : this.driveSpeed];
    const tick = () =>
      onFix({ lat: this.spot.lat, lon: this.spot.lon, heading: this.heading, speed, accuracy: 5, time: Date.now() });
    tick();
    this.timer = window.setInterval(tick, 1000);
  }

  stop() {
    clearInterval(this.timer);
  }
}
