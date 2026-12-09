import { describe, expect, it } from 'vitest';
import type { Candidate } from '../shared/types.ts';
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
});
