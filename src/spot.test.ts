import { describe, expect, it } from 'vitest';
import { parseCoordinates } from './spot.ts';

describe('parseCoordinates', () => {
  it('reads latitude then longitude', () => {
    expect(parseCoordinates('36.3715, -121.9018')).toEqual({
      lat: 36.3715,
      lon: -121.9018,
      label: '36.3715, -121.9018',
    });
  });

  it("rejects numbers that aren't on the globe", () => {
    expect(parseCoordinates('95, 10')).toBeUndefined();
    expect(parseCoordinates('45, 190')).toBeUndefined();
  });

  it('leaves place names to the geocoder', () => {
    expect(parseCoordinates('Times Square')).toBeUndefined();
  });
});
