import { describe, expect, it } from 'vitest';
import { parseAt, parseRadius } from './inspect.ts';

describe('parseAt', () => {
  it('reads coordinates as maps copy them', () => {
    expect(parseAt(new URLSearchParams({ at: '36.3715, -121.9018' }))).toEqual({ lat: 36.3715, lon: -121.9018 });
  });

  it('reads lat and lon given separately', () => {
    expect(parseAt(new URLSearchParams({ lat: '40.758', lon: '-73.9855' }))).toEqual({ lat: 40.758, lon: -73.9855 });
  });

  it('explains what it wants when the point is missing or malformed', () => {
    expect(() => parseAt(new URLSearchParams())).toThrow(/at=<lat>,<lon>/);
    expect(() => parseAt(new URLSearchParams({ at: 'Times Square' }))).toThrow(/at=<lat>,<lon>/);
  });

  it("rejects points that aren't on the globe", () => {
    expect(() => parseAt(new URLSearchParams({ at: '95,10' }))).toThrow(/isn't on the globe/);
  });
});

describe('parseRadius', () => {
  it('defaults to 2 km and caps at 10 km', () => {
    expect(parseRadius(null)).toBe(2000);
    expect(parseRadius('25000')).toBe(10_000);
  });

  it("rejects what isn't a distance", () => {
    expect(() => parseRadius('far')).toThrow(/isn't a distance/);
  });
});
