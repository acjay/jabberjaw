import { describe, expect, it } from 'vitest';
import { mergeCandidates, parseGeosearch, parseNominatim, parseSearch } from './context.ts';

describe('parseNominatim', () => {
  it('reads the road, town and county, and recognizes a major road with a Wikipedia tag', () => {
    const place = parseNominatim({
      category: 'highway',
      type: 'trunk',
      namedetails: { name: 'Lincoln Highway', ref: 'US 1' },
      extratags: { wikipedia: 'en:U.S. Route 1 in New Jersey' },
      address: {
        road: 'Lincoln Highway',
        town: 'Edison',
        county: 'Middlesex County',
        state: 'New Jersey',
        country: 'United States',
      },
    });

    expect(place.road).toEqual({
      name: 'Lincoln Highway',
      ref: 'US 1',
      isMajor: true,
      wikipedia: 'U.S. Route 1 in New Jersey',
    });

    expect(place.town).toBe('Edison');
    expect(place.line).toBe('Lincoln Highway, Edison, Middlesex County, New Jersey, United States');
  });

  it("doesn't treat a residential street as a story subject", () => {
    const place = parseNominatim({
      category: 'highway',
      type: 'residential',
      address: { road: 'Elm Street', town: 'Metuchen' },
    });

    expect(place.road?.isMajor).toBe(false);
  });
});

describe('parseGeosearch + mergeCandidates', () => {
  const articles = parseGeosearch({
    query: {
      pages: [
        { pageid: 1, title: 'Metuchen, New Jersey', length: 90_000, coordinates: [{ lat: 40.54, lon: -74.36 }] },
        { pageid: 2, title: 'Metuchen station', length: 9_000, coordinates: [{ lat: 40.54, lon: -74.36 }] },
        {
          pageid: 3,
          title: 'Metuchen (disambiguation)',
          pageprops: { disambiguation: '' },
          coordinates: [{ lat: 0, lon: 0 }],
        },
        { pageid: 4, title: 'No coordinates' },
      ],
    },
  });

  it('drops disambiguation pages and pages without coordinates', () => {
    expect(articles.map((article) => article.name)).toEqual(['Metuchen, New Jersey', 'Metuchen station']);
  });

  it("folds the town's own article into the town candidate instead of listing it twice", () => {
    const merged = mergeCandidates({ line: '', town: 'Metuchen', county: 'Middlesex County', state: 'New Jersey' }, [
      ...articles,
    ]);

    const town = merged.find((candidate) => candidate.kind === 'town')!;
    expect(town.id).toBe('place:town:Metuchen');
    expect(town.articleBytes).toBe(90_000);
    expect(town.wikiTitles).toEqual(['Metuchen, New Jersey']);
    expect(merged.filter((candidate) => candidate.name.startsWith('Metuchen, New Jersey'))).toHaveLength(0);
    expect(merged.map((candidate) => candidate.kind)).toEqual(['town', 'county', 'state', 'wikipedia']);
  });
});

describe('parseSearch', () => {
  it('takes the first result, with a short label', () => {
    const spot = parseSearch([
      {
        lat: '36.3715',
        lon: '-121.9018',
        name: 'Bixby Creek Bridge',
        display_name: 'Bixby Creek Bridge, Cabrillo Highway, Monterey County, California, 93923, United States',
      },
      { lat: '0', lon: '0', display_name: 'Somewhere else' },
    ]);

    expect(spot).toEqual({
      lat: 36.3715,
      lon: -121.9018,
      label: 'Bixby Creek Bridge, Cabrillo Highway, Monterey County',
    });
  });

  it('finds nothing in an empty result', () => {
    expect(parseSearch([])).toBeUndefined();
  });
});
