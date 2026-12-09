/**
 * Choosing what to talk about next. This is the heart of "does it feel right?", so every
 * knob lives in TUNING and every score carries a human-readable explanation for the debug panel.
 */
import { angleDiff } from '../shared/geo.ts';
import type { Candidate, ScoredCandidate, StoryRequest, TravelMode } from '../shared/types.ts';

/** Every knob that decides what gets told. Change these to change the experience. */
export const TUNING = {
  /** How far to look for Wikipedia articles. */
  searchRadiusM: { driving: 8000, walking: 600 },
  /**
   * Distance at which an article's appeal is halved. When driving, this stretches with speed
   * so that it roughly covers what you'll pass in the next couple of minutes.
   */
  halfDistanceM: {
    walking: () => 150,
    driving: (speed = 0) => Math.min(6000, Math.max(1500, speed * 120)),
  },
  /** Built-in appeal of the area subjects, comparable to articleSignificance (≈1–3). */
  areaWeight: {
    driving: { road: 2.2, neighborhood: 1.2, town: 2.0, county: 0.9, state: 0.6 },
    walking: { road: 1.0, neighborhood: 2.2, town: 1.5, county: 0.6, state: 0.3 },
  } as Record<TravelMode, Record<Exclude<Candidate['kind'], 'wikipedia'>, number>>,
  /** Things ahead beat things behind: you'll see them while you hear about them. */
  heading: { aheadDeg: 60, ahead: 1.4, sideDeg: 110, side: 1.0, behind: 0.5 },
  /** Each previous story about a subject multiplies its score by this. */
  repeatPenalty: 0.2,
  /** Random ± spread so the same spot doesn't always give the same story. */
  jitter: 0.15,
};

/** log-scaled article size: 1 KB → 1, 10 KB → 2, 100 KB → 3. Big articles = more to say. */
export function articleSignificance(bytes = 1000): number {
  return Math.max(0.5, Math.log10(bytes / 1000) + 1);
}

/**
 * The entry point: rank every candidate for the next story, best first. Each gets a `score` and a
 * `why` that shows how it was reached: an article's size, distance and direction, or an area's
 * weight; a penalty for each time it was told; and jitter. `random` is there so tests and
 * /api/inspect can turn the jitter off.
 */
export function scoreCandidates(
  candidates: Candidate[],
  req: Pick<StoryRequest, 'heading' | 'speed' | 'mode' | 'told'>,
  random: () => number = Math.random,
): ScoredCandidate[] {
  const { mode } = req;
  const half = mode === 'walking' ? TUNING.halfDistanceM.walking() : TUNING.halfDistanceM.driving(req.speed);
  const moving = req.heading != null && (req.speed ?? 0) > (mode === 'walking' ? 0.5 : 3);

  return candidates
    .map((candidate) => {
      const parts: string[] = [];
      let score: number;

      if (candidate.kind === 'wikipedia') {
        score = articleSignificance(candidate.articleBytes);
        parts.push(`size ${score.toFixed(2)}`);

        const distance = candidate.distanceM ?? 0;
        const nearness = 1 / (1 + (distance / half) ** 2);
        score *= nearness;
        parts.push(`dist ×${nearness.toFixed(2)}`);

        if (moving && candidate.bearing != null && distance > 50) {
          const diff = angleDiff(req.heading!, candidate.bearing);
          const heading = TUNING.heading;
          const factor =
            diff <= heading.aheadDeg ? heading.ahead : diff <= heading.sideDeg ? heading.side : heading.behind;
          score *= factor;
          parts.push(
            `${diff <= heading.aheadDeg ? 'ahead' : diff <= heading.sideDeg ? 'beside' : 'behind'} ×${factor}`,
          );
        }
      } else {
        score = TUNING.areaWeight[mode][candidate.kind];
        parts.push(`${candidate.kind} ${score}`);
      }

      const timesTold = req.told.filter((told) => told.subjectId === candidate.id).length;
      if (timesTold) {
        const penalty = TUNING.repeatPenalty ** timesTold;
        score *= penalty;
        parts.push(`told ${timesTold}× ×${penalty.toFixed(3)}`);
      }

      const jitter = 1 + (random() * 2 - 1) * TUNING.jitter;
      score *= jitter;
      parts.push(`jitter ×${jitter.toFixed(2)}`);

      return { ...candidate, score, why: parts.join(', ') };
    })
    .sort((first, second) => second.score - first.score);
}
