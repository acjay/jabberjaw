import { describe, expect, it } from 'vitest';
import { parseCoordinates, placeFromText, placeText } from './spot.ts';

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

describe('placeFromText', () => {
  it('reads coordinates as a point, other text as a name, and blank text as nothing', () => {
    expect(placeFromText('36.3715, -121.9018')).toEqual({ kind: 'point', lat: 36.3715, lon: -121.9018 });
    expect(placeFromText('  Metuchen ')).toEqual({ kind: 'named', name: 'Metuchen' });
    expect(placeFromText('   ')).toBeUndefined();
  });

  it('round-trips through placeText', () => {
    for (const text of ['36.37150, -121.90180', 'Bixby Creek Bridge']) {
      expect(placeText(placeFromText(text)!)).toBe(text);
    }
  });
});
