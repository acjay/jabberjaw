/**
 * Planning the stories along a route, to preview a trip without taking it. `planTrip` travels the
 * route on paper: at each moment it asks for the story the app would tell there, times the story
 * by its words at a speaking pace, and moves on to where the traveler would be when it ends, plus
 * the pause between stories.
 *
 * The timing is rough on purpose: the router's speeds without traffic, a fixed wait for each story
 * to start, and an even speaking pace.
 */
import { bearingDeg, type LatLon, lerp } from '../shared/geo.ts';
import { STORY_WORDS } from '../shared/story.ts';
import type { Route, RoutePoint, ScoredCandidate, StoryLength, Told } from '../shared/types.ts';

export type PlanOptions = {
  length: StoryLength;
  wordsPerMinute: number;

  /** Seconds of quiet between one story ending and the next being asked for, as in the app's settings. */
  gapS: number;

  /** Seconds from asking for a story to hearing it start. */
  startupS: number;

  /** The most stories to ask for, failures included, to bound the calls. */
  maxStories: number;
};

export const DEFAULT_PLAN: Omit<PlanOptions, 'length'> = {
  wordsPerMinute: 160,
  gapS: 4,
  startupS: 3,
  maxStories: 20,
};

/** Where the traveler is at a moment of the trip, and how they're moving. */
export type Moment = LatLon & {
  /** Seconds and meters from the start. */
  t: number;
  d: number;
  heading?: number;
  speedMps: number;
  road?: string;
};

/** What the app would tell at a moment: the subject, and the story itself when one was asked for. */
export type Telling = {
  subject?: ScoredCandidate;
  placeLine?: string;
  title?: string;
  text?: string;
  error?: string;
};

export type PlannedStory = Telling & {
  number: number;

  /** What had been told before it, newest first: to ask for it again, the same way. */
  toldBefore: Told[];

  /** When it's asked for, when it starts being heard, and when it ends. */
  asked: Moment;
  start: Moment;
  end: Moment;
  words: number;

  /** Whether `words` is the length's target, not a count of a story's words. */
  isEstimated: boolean;

  /** Whether it would still be going on arrival. */
  isPastArrival: boolean;
};

/** Asks for the story at a moment, given what's been told so far (newest first). */
export type TellAt = (moment: Moment, told: Told[], signal: AbortSignal) => Promise<Telling>;

/** How far the trip moves on after a moment that found nothing to tell, before asking again. */
const RETRY_S = 15;

/** How far ahead along the route the heading is taken, to smooth over the line's small kinks. */
const HEADING_AHEAD_M = 100;

/** Speed is averaged over this many seconds either side of a moment. */
const SPEED_WINDOW_S = 30;

/**
 * Plans the stories along a route, yielding each as soon as it's known. Stops at arrival, at
 * `maxStories`, or when the signal aborts. A failed or empty telling is yielded too, with its error,
 * and the trip moves on a little before asking again.
 */
export async function* planTrip(
  route: Route,
  options: PlanOptions,
  tellAt: TellAt,
  signal: AbortSignal,
): AsyncGenerator<PlannedStory> {
  const told: Told[] = [];
  let seconds = 0;

  for (let number = 1; number <= options.maxStories && seconds < route.durationS; number++) {
    const asked = momentAt(route, seconds);
    let telling: Telling;
    try {
      telling = await tellAt(asked, told, signal);
    } catch (error) {
      if (signal.aborted) return;

      telling = { error: error instanceof Error ? error.message : String(error) };
    }

    if (signal.aborted) return;

    if (!telling.subject || telling.error) {
      const end = momentAt(route, seconds + RETRY_S);
      yield {
        ...telling,
        number,
        toldBefore: [...told],
        asked,
        start: asked,
        end,
        words: 0,
        isEstimated: false,
        isPastArrival: false,
      };
      seconds += RETRY_S;
      continue;
    }

    const words = telling.text ? countWords(telling.text) : STORY_WORDS[options.length];
    const startSeconds = seconds + options.startupS;
    const endSeconds = startSeconds + (words / options.wordsPerMinute) * 60;
    yield {
      ...telling,
      number,
      toldBefore: [...told],
      asked,
      start: momentAt(route, startSeconds),
      end: momentAt(route, endSeconds),
      words,
      isEstimated: !telling.text,
      isPastArrival: endSeconds > route.durationS,
    };

    told.unshift({
      subjectId: telling.subject.id,
      subjectName: telling.subject.name,
      title: telling.title ?? '',
      at: Math.round(startSeconds * 1000),
    });
    seconds = endSeconds + options.gapS;
  }
}

/** Where the traveler is a number of seconds into the trip: past the end is the end. */
export function momentAt(route: Route, seconds: number): Moment {
  const point = pointAt(route.points, 't', seconds);
  const ahead = pointAt(route.points, 'd', point.d + HEADING_AHEAD_M);
  const behind = pointAt(route.points, 'd', point.d - HEADING_AHEAD_M);
  const [from, to] = ahead.d > point.d ? [point, ahead] : [behind, point];
  const heading = to.d > from.d ? Math.round(bearingDeg(from, to)) : undefined;

  const earlier = pointAt(route.points, 't', seconds - SPEED_WINDOW_S);
  const later = pointAt(route.points, 't', seconds + SPEED_WINDOW_S);
  const speedMps = later.t > earlier.t ? (later.d - earlier.d) / (later.t - earlier.t) : 0;

  const road = route.steps.filter((step) => step.t <= point.t).pop()?.road;
  return { ...point, heading, speedMps, road };
}

/** The route's line between two moments, for drawing a story's stretch on the map. */
export function lineBetween(route: Route, fromSeconds: number, toSeconds: number): LatLon[] {
  const inside = route.points.filter((point) => point.t > fromSeconds && point.t < toSeconds);
  return [pointAt(route.points, 't', fromSeconds), ...inside, pointAt(route.points, 't', toSeconds)].map(
    ({ lat, lon }) => ({ lat, lon }),
  );
}

/** Words in a text, as a narrator would speak them. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** The point at a time or distance along the line, between its points; clamped to the line's ends. */
function pointAt(points: RoutePoint[], key: 't' | 'd', value: number): RoutePoint {
  if (value <= points[0][key]) return points[0];

  const last = points[points.length - 1];
  if (value >= last[key]) return last;

  // The first point at or past the value: binary search, as a long route has thousands.
  let low = 1;
  let high = points.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (points[middle][key] < value) low = middle + 1;
    else high = middle;
  }

  const before = points[low - 1];
  const after = points[low];
  const span = after[key] - before[key];
  const fraction = span > 0 ? (value - before[key]) / span : 0;
  return {
    ...lerp(before, after, fraction),
    t: before.t + (after.t - before.t) * fraction,
    d: before.d + (after.d - before.d) * fraction,
  };
}
