import { describe, expect, it } from 'vitest';
import { bearingDeg, distanceM, travel } from '../shared/geo.ts';
import { aheadOf, isStale } from './upcoming.ts';

const HERE = { lat: 40.5, lon: -74.4 };

describe('travel', () => {
  it('goes the distance, on the bearing', () => {
    const there = travel(HERE, 45, 1000);
    expect(distanceM(HERE, there)).toBeCloseTo(1000, -1);
    expect(bearingDeg(HERE, there)).toBeCloseTo(45, 0);
  });
});

describe('aheadOf', () => {
  it('keeps going at the heading and speed', () => {
    const there = aheadOf({ ...HERE, heading: 90, speed: 20 }, 30);
    expect(distanceM(HERE, there)).toBeCloseTo(600, -1);
    expect(bearingDeg(HERE, there)).toBeCloseTo(90, 0);
  });

  it('stays put without a heading, or when stopped', () => {
    expect(aheadOf({ ...HERE, speed: 20 }, 30)).toEqual(HERE);
    expect(aheadOf({ ...HERE, heading: 90, speed: 0 }, 30)).toEqual(HERE);
  });

  it("doesn't guess more than 3 km ahead", () => {
    const there = aheadOf({ ...HERE, heading: 0, speed: 30 }, 600);
    expect(distanceM(HERE, there)).toBeCloseTo(3000, -1);
  });
});

describe('isStale', () => {
  const aim = travel(HERE, 90, 1000);

  it('keeps a story when the traveler is near where it was aimed', () => {
    expect(isStale(HERE, aim, travel(aim, 0, 300))).toBe(false);
  });

  it('drops it when the traveler went somewhere else', () => {
    expect(isStale(HERE, aim, travel(HERE, 180, 500))).toBe(true);
  });

  it('allows at least 250 m, for a story aimed close by', () => {
    expect(isStale(HERE, HERE, travel(HERE, 0, 200))).toBe(false);
    expect(isStale(HERE, HERE, travel(HERE, 0, 300))).toBe(true);
  });
});
