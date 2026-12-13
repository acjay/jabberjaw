import { describe, expect, it } from 'vitest';
import { parseOutline } from './area.ts';

describe('parseOutline', () => {
  it("reads a reverse answer's name and outline", () => {
    const geojson = {
      type: 'Polygon',
      coordinates: [
        [
          [-74.37, 40.54],
          [-74.35, 40.54],
          [-74.36, 40.55],
          [-74.37, 40.54],
        ],
      ],
    };
    expect(parseOutline({ name: 'Metuchen', display_name: 'Metuchen, Middlesex County', geojson })).toEqual({
      name: 'Metuchen',
      geometry: geojson,
    });
  });

  it('has nothing without an outline', () => {
    expect(parseOutline({ name: 'Metuchen' })).toBeUndefined();
    expect(parseOutline({ error: 'Unable to geocode' })).toBeUndefined();
  });
});
