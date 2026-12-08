import { describe, expect, it } from 'vitest';
import { parseAt, parseLength, parseMode, parseNumber, parseRadius } from './inspect.ts';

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

describe('parseMode', () => {
  it('defaults to driving, and takes walking', () => {
    expect(parseMode(null)).toBe('driving');
    expect(parseMode('walking')).toBe('walking');
  });

  it('rejects anything else', () => {
    expect(() => parseMode('flying')).toThrow(/driving or walking/);
  });
});

describe('parseNumber', () => {
  it('reads a number, or nothing when blank', () => {
    expect(parseNumber(new URLSearchParams({ heading: '180' }), 'heading')).toBe(180);
    expect(parseNumber(new URLSearchParams({ heading: '' }), 'heading')).toBeUndefined();
  });

  it("rejects what isn't a number", () => {
    expect(() => parseNumber(new URLSearchParams({ speed: 'fast' }), 'speed')).toThrow(/isn't a number/);
  });
});

describe('parseLength', () => {
  it('defaults to medium, and takes the three lengths', () => {
    expect(parseLength(null)).toBe('medium');
    expect(parseLength('long')).toBe('long');
  });

  it('rejects anything else', () => {
    expect(() => parseLength('epic')).toThrow(/short, medium or long/);
  });
});
