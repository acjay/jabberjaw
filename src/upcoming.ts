/**
 * Getting the next story ready before the last one ends, so there's no long pause between them, and
 * aiming it at where the traveler will be when it starts, not where they were when it was asked for.
 *
 * - `PreparedStory` asks /api/story right away, and keeps what streams back until it's played.
 * - `aheadOf` works out where the traveler will be in so many seconds, if they keep going as they are.
 * - `isStale` says when a prepared story missed: the traveler isn't near where it was aimed, so it's
 *   thrown away, and a new one is asked for from where they really are.
 */
import { distanceM, type LatLon, travel } from '../shared/geo.ts';
import type { StoryEvent, StoryRequest } from '../shared/types.ts';
import { readEvents, serverRefusal } from './story-events.ts';

/** The farthest ahead a story is aimed: past this, guessing where a traveler will be is little help. */
const MOST_AHEAD_M = 3000;

/** A prepared story still counts if the traveler is this close to where it was aimed... */
const NEAR_ENOUGH_M = 250;

/** ...or within this share of the distance it was aimed ahead, whichever is more. */
const NEAR_ENOUGH_SHARE = 0.35;

/**
 * A traveler's position, heading and speed. Not the app's own `Fix` (location.ts), which needs the
 * browser's types, so the tests can run without them.
 */
type Moving = LatLon & { heading?: number; speed?: number };

/** Where a traveler at `fix` will be `seconds` from now, if they keep their heading and speed. */
export function aheadOf(fix: Moving, seconds: number): LatLon {
  if (fix.heading == null || !fix.speed) return { lat: fix.lat, lon: fix.lon };

  return travel(fix, fix.heading, Math.min(fix.speed * seconds, MOST_AHEAD_M));
}

/** Whether a story aimed at `aim`, from `askedFrom`, has missed the traveler, who's now at `now`. */
export function isStale(askedFrom: LatLon, aim: LatLon, now: LatLon): boolean {
  const tolerance = Math.max(NEAR_ENOUGH_M, NEAR_ENOUGH_SHARE * distanceM(askedFrom, aim));
  return distanceM(aim, now) > tolerance;
}

/**
 * A story asked for now and played later. The request starts at once; `events()` gives what has
 * arrived so far, then the rest as it comes. A failed request throws from `events()`.
 */
export class PreparedStory {
  readonly askedAt = Date.now();

  /** When its title arrived: how long a story takes to start, for knowing how early to ask. */
  titleAt?: number;
  private abortController = new AbortController();
  private received: StoryEvent[] = [];
  private isDone = false;
  private failure?: unknown;
  private wake: () => void = () => {};

  constructor(
    readonly request: StoryRequest,

    /** Where the traveler was when it was asked for. */
    readonly askedFrom: LatLon,
  ) {
    void this.read();
  }

  /** Where it's meant to be told. */
  get aim(): LatLon {
    return this.request.position;
  }

  abort() {
    this.abortController.abort();
    this.wake();
  }

  get isAborted() {
    return this.abortController.signal.aborted;
  }

  async *events(): AsyncGenerator<StoryEvent> {
    let next = 0;
    while (true) {
      while (next < this.received.length) yield this.received[next++];

      if (this.failure) throw this.failure;

      if (this.isDone || this.isAborted) return;

      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }

  private async read() {
    const signal = this.abortController.signal;
    try {
      const response = await fetch('/api/story', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(this.request),
        signal,
      });
      if (!response.ok || !response.body) throw await serverRefusal(response);

      for await (const event of readEvents(response.body, signal)) {
        if (event.type === 'title') this.titleAt ??= Date.now();

        this.received.push(event);
        this.wake();
      }
    } catch (error) {
      if (!signal.aborted) this.failure = error;
    } finally {
      this.isDone = true;
      this.wake();
    }
  }
}
