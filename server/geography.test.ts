import { describe, expect, it } from 'vitest';
import { distanceM } from '../shared/geo.ts';
import { mergeFeatures } from './context.ts';
import { nearestOnSegment, overpassQuery, parseFeatures } from './geography.ts';
import { scoreCandidates } from './select.ts';

// Route 1 crossing the Raritan River in New Brunswick, New Jersey.
const traveler = { lat: 40.4862, lon: -74.4518 };

const answer = {
  elements: [
    // Two pieces of the river: the one under the bridge, and one upstream.
    {
      type: 'way',
      id: 1,
      tags: { waterway: 'river', name: 'Raritan River', wikipedia: 'en:Raritan River', wikidata: 'Q1365063' },
      geometry: [
        { lat: 40.4855, lon: -74.46 },
        { lat: 40.4866, lon: -74.444 },
      ],
    },
    {
      type: 'way',
      id: 2,
      tags: { waterway: 'river', name: 'Raritan River', wikidata: 'Q1365063' },
      geometry: [{ lat: 40.5, lon: -74.5 }, null, { lat: 40.51, lon: -74.52 }],
    },
    { type: 'node', id: 3, lat: 40.47, lon: -74.47, tags: { natural: 'peak', name: 'Little Hill', ele: '61.3' } },
    {
      type: 'way',
      id: 4,
      tags: { natural: 'water', water: 'pond', name: 'Mill Pond' },
      geometry: [
        { lat: 40.49, lon: -74.45 },
        { lat: 40.491, lon: -74.45 },
      ],
    },
    // Not looked for: a stream, and a feature without a name.
    { type: 'way', id: 5, tags: { waterway: 'stream', name: 'Mile Run' }, geometry: [{ lat: 40.48, lon: -74.45 }] },
    { type: 'way', id: 6, tags: { natural: 'water' }, geometry: [{ lat: 40.486, lon: -74.451 }] },
  ],
};

describe('parseFeatures', () => {
  const features = parseFeatures(answer, traveler);

  it('makes one candidate per river, at the point the road crosses it', () => {
    const rivers = features.filter((feature) => feature.name === 'Raritan River');
    expect(rivers).toHaveLength(1);
    expect(rivers[0]).toMatchObject({
      id: 'geo:Q1365063',
      kind: 'geography',
      description: 'river',
      isMajor: true,
      wikiTitles: ['Raritan River'],
    });
    expect(rivers[0].distanceM).toBeLessThan(40);
  });

  it('describes peaks and ponds, skips what is not looked for, and lists the nearest first', () => {
    expect(features.map((feature) => feature.name)).toEqual(['Raritan River', 'Mill Pond', 'Little Hill']);
    expect(features.find((feature) => feature.name === 'Little Hill')?.description).toBe('peak, 61 m high');
    expect(features.find((feature) => feature.name === 'Mill Pond')).toMatchObject({
      description: 'pond',
      isMajor: false,
    });
  });

  it('reads an answer that is not Overpass as nothing', () => {
    expect(parseFeatures({ remark: 'runtime error' }, traveler)).toEqual([]);
    expect(parseFeatures(undefined, traveler)).toEqual([]);
  });
});

describe('nearestOnSegment', () => {
  it('finds the foot of the perpendicular, and stops at the ends', () => {
    const foot = nearestOnSegment({ lat: 1, lon: 0.5 }, { lat: 0, lon: 0 }, { lat: 0, lon: 1 });
    expect(foot.lat).toBeCloseTo(0);
    expect(foot.lon).toBeCloseTo(0.5);
    expect(nearestOnSegment({ lat: 0, lon: 3 }, { lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toEqual({ lat: 0, lon: 1 });
  });
});

describe('overpassQuery', () => {
  it('asks for named waterways, water and landforms around the point', () => {
    const query = overpassQuery(traveler, 4000);
    expect(query).toContain('way["waterway"~"^(river|canal)$"]["name"](around:4000,40.4862,-74.4518);');
    expect(query).toContain('out tags geom(');
  });
});

describe('mergeFeatures', () => {
  it("folds a feature's Wikipedia article into it, and keeps the other articles", () => {
    const [river] = parseFeatures(answer, traveler);
    const articles = [
      { id: 'wiki:1', kind: 'wikipedia' as const, name: 'Raritan River', articleBytes: 40_000 },
      { id: 'wiki:2', kind: 'wikipedia' as const, name: 'Rutgers University', articleBytes: 90_000 },
    ];
    const left = mergeFeatures([river], articles);

    expect(left.map((article) => article.name)).toEqual(['Rutgers University']);
    expect(river.articleBytes).toBe(40_000);
  });
});

describe('scoring geography', () => {
  const driving = { mode: 'driving' as const, heading: 90, speed: 25, told: [] };
  const noJitter = () => 0.5;
  const town = { id: 'place:town:New Brunswick', kind: 'town' as const, name: 'New Brunswick' };

  it('puts a major river being crossed ahead of the town, and a minor pond behind it', () => {
    const features = parseFeatures(answer, traveler);
    const scored = scoreCandidates([town, ...features], driving, noJitter);

    expect(scored.map((candidate) => candidate.name).slice(0, 2)).toEqual(['Raritan River', 'New Brunswick']);
    expect(scored.find((candidate) => candidate.name === 'Mill Pond')!.score).toBeLessThan(scored[1].score);
  });

  it('holds back geography right after a story about geography', () => {
    const [river] = parseFeatures(answer, traveler);
    const told = [{ subjectId: 'geo:Q999', subjectName: 'Lake Carnegie', title: 'The Lake', at: 0 }];
    const [first] = scoreCandidates([town, river], { ...driving, told }, noJitter);

    expect(first.name).toBe('New Brunswick');
  });

  it('measures a long feature to its nearest point, not its middle', () => {
    const [river] = parseFeatures(answer, traveler);
    expect(distanceM(traveler, river.location!)).toBeCloseTo(river.distanceM!);
  });
});
