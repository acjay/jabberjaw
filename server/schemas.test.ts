import { z } from '@hono/zod-openapi';
import { describe, expect, it } from 'vitest';
import { At, describeIssues, Length, Mode, Radius, StoryRequestSchema, ToldIds } from './schemas.ts';

/** The message a bad value would get back in a 400. */
function errorFor(schema: z.ZodType, value: unknown): string {
  const result = schema.safeParse(value);
  if (result.success) throw new Error(`${JSON.stringify(value)} was accepted`);

  return describeIssues(result.error);
}

describe('At', () => {
  it('reads coordinates as maps copy them', () => {
    expect(At.parse('36.3715, -121.9018')).toEqual({ lat: 36.3715, lon: -121.9018 });
  });

  it('explains what it wants when the point is malformed', () => {
    expect(errorFor(At, 'Times Square')).toMatch(/at=<lat>,<lon>/);
    expect(errorFor(At, '1,2,3')).toMatch(/at=<lat>,<lon>/);
  });

  it("rejects points that aren't on the globe", () => {
    expect(errorFor(At, '95,10')).toMatch(/isn't on the globe/);
  });
});

describe('Radius', () => {
  it('reads meters from the URL, capped at 10 km', () => {
    expect(Radius.parse('1500')).toBe(1500);
    expect(Radius.parse('25000')).toBe(10_000);
  });

  it("rejects what isn't a distance", () => {
    expect(errorFor(Radius, 'far')).toMatch(/isn't a distance/);
    expect(errorFor(Radius, '-5')).toMatch(/isn't a distance/);
  });
});

describe('Mode and Length', () => {
  it('take only the values they list, and say which', () => {
    expect(Mode.parse('walking')).toBe('walking');
    expect(errorFor(Mode, 'flying')).toMatch(/driving or walking/);
    expect(Length.parse('long')).toBe('long');
    expect(errorFor(Length, 'epic')).toMatch(/short, medium or long/);
  });
});

describe('ToldIds', () => {
  it('reads comma-separated ids as stories already told', () => {
    expect(ToldIds.parse(' place:town:Metuchen, ,wiki:12 ').map((told) => told.subjectId)).toEqual([
      'place:town:Metuchen',
      'wiki:12',
    ]);
  });
});

describe('StoryRequestSchema', () => {
  const request = {
    position: { lat: 36.3715, lon: -121.9018 },
    mode: 'driving',
    length: 'short',
    told: [],
  };

  it('accepts what the app sends', () => {
    expect(StoryRequestSchema.parse({ ...request, heading: 180, speed: 20 })).toMatchObject(request);
  });

  it('names the field each problem is in', () => {
    expect(errorFor(StoryRequestSchema, { ...request, position: undefined, mode: 'flying' })).toBe(
      'position: Invalid input: expected object, received undefined\nmode: Use driving or walking.',
    );
  });
});
