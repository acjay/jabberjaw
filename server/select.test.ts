import { describe, expect, it } from 'vitest';
import { NO_PREFERENCE, type Candidate, type ListenerPreference } from '../shared/types.ts';
import { scoreCandidates } from './select.ts';

const noJitter = () => 0.5;
const article = (id: string, distanceM: number, bearing: number, articleBytes = 20_000): Candidate => ({
  id,
  name: id,
  kind: 'wikipedia',
  distanceM,
  bearing,
  articleBytes,
});

describe('scoreCandidates', () => {
  const driving = { mode: 'driving' as const, heading: 0, speed: 25, told: [] };

  it("prefers what's ahead over what's behind at the same distance", () => {
    const [first] = scoreCandidates([article('behind', 2000, 180), article('ahead', 2000, 10)], driving, noJitter);
    expect(first.id).toBe('ahead');
  });

  it('prefers a big article a little farther away over a stub next door', () => {
    const [first] = scoreCandidates(
      [article('stub', 300, 0, 1500), article('landmark', 2500, 0, 120_000)],
      driving,
      noJitter,
    );

    expect(first.id).toBe('landmark');
  });

  it('sinks subjects that have already been told', () => {
    const told = [{ subjectId: 'ahead', subjectName: 'ahead', title: 'x', at: 0 }];
    const [first] = scoreCandidates(
      [article('ahead', 1000, 0), article('other', 1000, 0)],
      { ...driving, told },
      noJitter,
    );

    expect(first.id).toBe('other');
  });

  it('looks much closer to home when walking', () => {
    const walking = { mode: 'walking' as const, heading: 0, speed: 1.4, told: [] };
    const [first] = scoreCandidates(
      [article('far landmark', 2000, 0, 120_000), article('corner building', 80, 0, 8000)],
      walking,
      noJitter,
    );

    expect(first.id).toBe('corner building');
  });

  it('mixes in a well-known person below the town, and holds back a second person in a row', () => {
    const person = (id: string, articleBytes: number): Candidate => ({ id, name: id, kind: 'person', articleBytes });
    const town: Candidate = { id: 'place:town:Metuchen', name: 'Metuchen', kind: 'town' };
    const candidates = [town, person('person:1', 60_000), person('person:2', 60_000)];

    const ranked = scoreCandidates(candidates, driving, noJitter);
    expect(ranked[0].id).toBe(town.id);
    expect(ranked[1].why).toContain('person 0.6');

    const told = [{ subjectId: 'person:1', subjectName: 'One', title: 'x', at: 0 }];
    const afterPerson = scoreCandidates(candidates, { ...driving, told }, noJitter);
    expect(afterPerson.find((candidate) => candidate.id === 'person:2')!.score).toBeCloseTo(ranked[1].score * 0.3);
  });
});

describe('the listener preference', () => {
  const driving = { mode: 'driving' as const, heading: 0, speed: 25, told: [] };
  const plant: Candidate = {
    ...article('wiki:plant', 3000, 0, 8_000),
    name: 'Ford Edison Assembly Plant',
    description: 'Former automobile factory in New Jersey',
  };
  const museum: Candidate = { ...article('wiki:museum', 800, 0, 40_000), name: 'Art Museum', description: 'Museum' };
  const person: Candidate = {
    id: 'person:x',
    name: 'Someone',
    kind: 'person',
    articleBytes: 200_000,
    connectedTo: 'Edison',
  };
  const preference = (changes: Partial<ListenerPreference>): ListenerPreference => ({ ...NO_PREFERENCE, ...changes });

  it('lets a favored topic beat a bigger article nearer by', () => {
    expect(scoreCandidates([plant, museum], driving, noJitter)[0].id).toBe('wiki:museum');

    const [first] = scoreCandidates(
      [plant, museum],
      { ...driving, preference: preference({ favor: ['factory'] }) },
      noJitter,
    );
    expect(first.id).toBe('wiki:plant');
    expect(first.why).toContain('asked for "factory"');
  });

  it('matches a topic at the start of a word, not inside one', () => {
    const scored = scoreCandidates([museum], { ...driving, preference: preference({ favor: ['use'] }) }, noJitter);
    expect(scored[0].why).not.toContain('asked for');

    const plural = scoreCandidates([plant], { ...driving, preference: preference({ favor: ['plan'] }) }, noJitter);
    expect(plural[0].why).toContain('asked for "plan"');
  });

  it('turns down an avoided topic, and weighs a kind as asked', () => {
    const avoided = scoreCandidates([museum], { ...driving, preference: preference({ avoid: ['museum'] }) }, noJitter);
    expect(avoided[0].why).toContain('asked to avoid "museum"');

    const usual = scoreCandidates([person], driving, noJitter)[0].score;
    const fewer = scoreCandidates(
      [person],
      { ...driving, preference: preference({ kindWeights: { ...NO_PREFERENCE.kindWeights, person: 0.3 } }) },
      noJitter,
    )[0];
    expect(fewer.score).toBeCloseTo(usual * 0.3);
    expect(fewer.why).toContain('asked: person ×0.3');
  });
});
