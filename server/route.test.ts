import { describe, expect, it } from 'vitest';
import { describeManeuver, parseRoute } from './route.ts';

/** A trimmed OSRM answer: three points, two stretches, and a turn between them. */
const OSRM_ANSWER = {
  code: 'Ok',
  routes: [
    {
      distance: 1500,
      duration: 90,
      geometry: {
        type: 'LineString',
        coordinates: [
          [-74.36, 40.54],
          [-74.37, 40.54],
          [-74.37, 40.53],
        ],
      },
      legs: [
        {
          annotation: { duration: [60, 30], distance: [900, 600] },
          steps: [
            {
              name: 'Main Street',
              distance: 900,
              duration: 60,
              maneuver: { type: 'depart', location: [-74.36, 40.54] },
            },
            {
              name: 'Lincoln Highway',
              ref: 'US 1',
              distance: 600,
              duration: 30,
              maneuver: { type: 'turn', modifier: 'left', location: [-74.37, 40.54] },
            },
            { name: '', distance: 0, duration: 0, maneuver: { type: 'arrive', location: [-74.37, 40.53] } },
          ],
        },
      ],
    },
  ],
};

describe('parseRoute', () => {
  it('gives each point and turn the seconds and meters from the start', () => {
    const route = parseRoute(OSRM_ANSWER, 'driving')!;

    expect(route).toMatchObject({ mode: 'driving', distanceM: 1500, durationS: 90 });
    expect(route.points).toEqual([
      { lat: 40.54, lon: -74.36, t: 0, d: 0 },
      { lat: 40.54, lon: -74.37, t: 60, d: 900 },
      { lat: 40.53, lon: -74.37, t: 90, d: 1500 },
    ]);
    expect(route.steps.map((step) => [step.instruction, step.t, step.d])).toEqual([
      ['Start on Main Street', 0, 0],
      ['Turn left onto US 1 Lincoln Highway', 60, 900],
      ['Arrive', 90, 1500],
    ]);
  });

  it('answers nothing when there are no routes', () => {
    expect(parseRoute({ code: 'Ok', routes: [] }, 'walking')).toBeUndefined();
  });
});

describe('describeManeuver', () => {
  it('puts the common maneuvers in words', () => {
    expect(describeManeuver({ type: 'turn', modifier: 'slight right' }, 'Elm Street')).toBe(
      'Bear right onto Elm Street',
    );
    expect(describeManeuver({ type: 'on ramp', modifier: 'right' }, 'I 95')).toBe('Take the ramp onto I 95');
    expect(describeManeuver({ type: 'fork', modifier: 'slight left' }, 'NJ 18')).toBe(
      'Keep left at the fork onto NJ 18',
    );
    expect(describeManeuver({ type: 'new name', modifier: 'straight' }, 'Route 27')).toBe('Continue onto Route 27');
  });
});
