import { describe, expect, it } from 'vitest';
import type { Route, ScoredCandidate } from '../shared/types.ts';
import { countWords, lineBetween, momentAt, planTrip, type TellAt } from './trip-plan.ts';

/** Ten minutes due east at 20 m/s, then ten due north at 10 m/s, turning onto Main Street. */
const ROUTE: Route = {
  mode: 'driving',
  distanceM: 18_000,
  durationS: 1200,
  points: [
    { lat: 40, lon: -74, t: 0, d: 0 },
    { lat: 40, lon: -73.8589, t: 600, d: 12_000 },
    { lat: 40.054, lon: -73.8589, t: 1200, d: 18_000 },
  ],
  steps: [
    { instruction: 'Start on US 1', road: 'US 1', location: { lat: 40, lon: -74 }, t: 0, d: 0 },
    {
      instruction: 'Turn left onto Main Street',
      road: 'Main Street',
      location: { lat: 40, lon: -73.8589 },
      t: 600,
      d: 12_000,
    },
  ],
};

const subject = (id: string): ScoredCandidate => ({ id, name: id, kind: 'wikipedia', score: 1, why: '' });

const collect = async <Item>(items: AsyncIterable<Item>) => {
  const all: Item[] = [];
  for await (const item of items) all.push(item);
  return all;
};

describe('momentAt', () => {
  it('finds the position, heading, speed and road between points', () => {
    const moment = momentAt(ROUTE, 300);

    expect(moment.d).toBe(6000);
    expect(moment.lon).toBeCloseTo(-73.92945, 4);
    expect(moment.heading).toBe(90);
    expect(moment.speedMps).toBeCloseTo(20);
    expect(moment.road).toBe('US 1');
    expect(momentAt(ROUTE, 900)).toMatchObject({ heading: 0, road: 'Main Street' });
  });

  it('stays at the end past arrival', () => {
    expect(momentAt(ROUTE, 5000)).toMatchObject({ lat: 40.054, d: 18_000, heading: 0 });
  });
});

describe('lineBetween', () => {
  it('runs from one moment to the other, through the points between', () => {
    const line = lineBetween(ROUTE, 300, 900);

    expect(line).toHaveLength(3);
    expect(line[1]).toEqual({ lat: 40, lon: -73.8589 });
  });
});

describe('planTrip', () => {
  const options = { length: 'short' as const, wordsPerMinute: 130, gapS: 4, startupS: 3, maxStories: 50 };

  it('times each story by its words, and asks for the next where the last one ended', async () => {
    const askedAt: number[] = [];
    const toldBefore: string[][] = [];
    const tellAt: TellAt = async (moment, told) => {
      askedAt.push(moment.t);
      toldBefore.push(told.map((entry) => entry.subjectId));
      return { subject: subject(`s${askedAt.length}`), title: 'A title', text: 'word '.repeat(260) };
    };

    const stories = await collect(planTrip(ROUTE, options, tellAt, new AbortController().signal));

    // 260 words at 130 a minute is two minutes, after 3 s to start and before a 4 s gap.
    expect(askedAt.slice(0, 3)).toEqual([0, 127, 254]);
    expect(stories[0]).toMatchObject({ words: 260, isEstimated: false, isPastArrival: false });
    expect(stories[0].start.t).toBe(3);
    expect(stories[0].end.t).toBeCloseTo(123);
    expect(toldBefore[2]).toEqual(['s2', 's1']);

    // The trip is 20 minutes, so the tenth story is asked for at 1143 s and runs past arrival.
    expect(stories).toHaveLength(10);
    expect(stories[9].isPastArrival).toBe(true);
  });

  it("estimates a story's words from its length when there's no text", async () => {
    const tellAt: TellAt = async () => ({ subject: subject('only') });
    const [first] = await collect(planTrip(ROUTE, { ...options, maxStories: 1 }, tellAt, new AbortController().signal));

    expect(first).toMatchObject({ words: 90, isEstimated: true });
    expect(first.end.t).toBeCloseTo(3 + (90 / 130) * 60);
  });

  it('moves on and asks again after a failure, counting it toward the most stories', async () => {
    let calls = 0;
    const tellAt: TellAt = async () => {
      calls++;
      if (calls === 1) throw new Error('No luck');

      return { subject: subject('later') };
    };

    const stories = await collect(planTrip(ROUTE, { ...options, maxStories: 2 }, tellAt, new AbortController().signal));

    expect(stories.map((story) => [story.error, story.asked.t])).toEqual([
      ['No luck', 0],
      [undefined, 15],
    ]);
  });

  it('stops when aborted', async () => {
    const abort = new AbortController();
    const tellAt: TellAt = async () => {
      abort.abort();
      return { subject: subject('never') };
    };

    expect(await collect(planTrip(ROUTE, options, tellAt, abort.signal))).toEqual([]);
  });
});

describe('countWords', () => {
  it('counts words across spaces and line breaks', () => {
    expect(countWords('  Before the bridge\n\nthere was a road. ')).toBe(7);
  });
});
