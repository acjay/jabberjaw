/**
 * Where the traveler is: real GPS, a trip along a route, or a spot you choose. All are
 * LocationSources, so the rest of the app doesn't know which one it has.
 */
import { bearingDeg, distanceM, type LatLon } from '../shared/geo.ts';
import type { Route } from '../shared/types.ts';
import { androidApp, onNativeEvent } from './native.ts';
import { momentAt } from './trip-plan.ts';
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

  /**
   * Where the traveler will be `seconds` from now, when the source knows: a simulated trip knows
   * its route, and a spot stays put. Otherwise the trip guesses from the heading and speed.
   */
  ahead?(seconds: number): LatLon;
};

/**
 * Real GPS: the Android app's, when the page runs inside it, since it keeps going with the phone
 * locked, or else the browser's. Fills in heading and speed from successive fixes when the device
 * does not report them.
 */
export class GpsSource implements LocationSource {
  private watchId?: number;
  private stopNative?: () => void;

  /** Last point we measured movement from. Only replaced once we've clearly moved away from it. */
  private anchor?: Fix;
  private heading?: number;

  start(onFix: (fix: Fix) => void, onError: (message: string) => void) {
    const android = androidApp();
    if (android) {
      this.stopNative = onNativeEvent((event) => {
        if (event.type === 'fix') onFix(this.withMovement({ ...event }));
        else if (event.type === 'locationError') onError(event.message);
      });
      android.startLocation();
      return;
    }

    if (!('geolocation' in navigator)) return onError('This browser has no geolocation.');

    this.watchId = navigator.geolocation.watchPosition(
      (position) =>
        onFix(
          this.withMovement({
            lat: position.coords.latitude,
            lon: position.coords.longitude,
            accuracy: position.coords.accuracy,
            heading: position.coords.heading ?? undefined,
            speed: position.coords.speed ?? undefined,
            time: position.timestamp,
          }),
        ),
      (error) => onError(error.code === error.PERMISSION_DENIED ? 'Location permission was denied.' : error.message),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30_000 },
    );
  }

  /** The fix, with a heading and speed worked out from earlier fixes where the device gave none. */
  private withMovement(fix: Fix): Fix {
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
    return fix;
  }

  stop() {
    if (this.stopNative) {
      this.stopNative();
      androidApp()?.stopLocation();
    }

    this.stopNative = undefined;
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = undefined;
    this.anchor = undefined;
    this.heading = undefined;
  }
}

/**
 * Travels a route found by the router, at the router's speeds times a speed-up factor, reporting
 * a fix every second. Parks at the end.
 */
export class RouteSource implements LocationSource {
  private timer?: number;

  constructor(
    private route: Route,
    private speedup = 1,
  ) {}

  private startedAt = Date.now();

  start(onFix: (fix: Fix) => void) {
    this.startedAt = Date.now();
    const tick = () => {
      const seconds = ((Date.now() - this.startedAt) / 1000) * this.speedup;
      const moment = momentAt(this.route, seconds);
      const hasArrived = seconds >= this.route.durationS;
      onFix({
        lat: moment.lat,
        lon: moment.lon,
        heading: moment.heading,
        speed: hasArrived ? 0 : moment.speedMps,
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

  ahead(seconds: number): LatLon {
    const elapsed = ((Date.now() - this.startedAt) / 1000 + seconds) * this.speedup;
    const { lat, lon } = momentAt(this.route, Math.min(elapsed, this.route.durationS));
    return { lat, lon };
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

  ahead(): LatLon {
    return this.spot;
  }
}
