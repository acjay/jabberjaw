/**
 * Choosing what to talk about next. This is the heart of "does it feel right?", so every
 * knob lives in TUNING and every score carries a human-readable explanation for the debug panel.
 */
import { angleDiff } from '../shared/geo.ts';
import type { Candidate, ListenerPreference, ScoredCandidate, StoryRequest, TravelMode } from '../shared/types.ts';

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
  } as Record<TravelMode, Record<Exclude<Candidate['kind'], 'wikipedia' | 'person' | 'geography'>, number>>,
  /**
   * The rivers, lakes and landforms being passed (server/geography.ts). A major one (linked to
   * Wikipedia) starts at `major`, enough to beat the town when the road crosses it; any other at
   * `minor`. Each then fades with the distance to its nearest point, as an article does, though
   * peaks and ranges, which are seen from far off, fade over `farSeenStretch` times the distance.
   */
  geography: {
    major: { driving: 2.8, walking: 2.4 } as Record<TravelMode, number>,
    minor: { driving: 0.9, walking: 1.0 } as Record<TravelMode, number>,
    farSeenStretch: 3,
  },
  /** After a story about geography, more geography's score is multiplied by this, for variety. */
  geographyAfterGeography: 0.4,
  /**
   * A notable person connected to the town or neighborhood starts from this, times how much there
   * is to say about them (their article's size, like a nearby article's). Low, so people are mixed
   * in among the places rather than taking over.
   */
  personWeight: { driving: 0.6, walking: 0.5 } as Record<TravelMode, number>,
  /** After a story about a person, another person's score is multiplied by this, for variety. */
  personAfterPerson: 0.3,
  /** Things ahead beat things behind: you'll see them while you hear about them. */
  heading: { aheadDeg: 60, ahead: 1.4, sideDeg: 110, side: 1.0, behind: 0.5 },
  /** Each previous story about a subject multiplies its score by this. */
  repeatPenalty: 0.2,
  /**
   * What the listener asked for (server/preferences.ts): a subject that mentions a topic they want
   * more of is multiplied by `favor`, and one that mentions a topic they want less of by `avoid`.
   * Strong, so a request is heard: a favored article a few kilometers off beats a bigger one nearby.
   */
  preference: { favor: 5, avoid: 0.1 },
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
 * /api/playground can turn the jitter off.
 */
export function scoreCandidates(
  candidates: Candidate[],
  req: Pick<StoryRequest, 'heading' | 'speed' | 'mode' | 'told' | 'preference'>,
  random: () => number = Math.random,
): ScoredCandidate[] {
  const { mode } = req;

  // How far away an article can be before its appeal halves. Driving stretches it with speed, so a
  // faster trip looks further down the road.
  const half = mode === 'walking' ? TUNING.halfDistanceM.walking() : TUNING.halfDistanceM.driving(req.speed);

  // Only favor what's ahead when the traveler is really moving: a heading from a parked car or a
  // standing walker is just GPS noise.
  const moving = req.heading != null && (req.speed ?? 0) > (mode === 'walking' ? 0.5 : 3);

  // Whether either of the last two stories was about a person (`told` is newest first).
  const wasPersonJustTold = req.told.slice(0, 2).some((told) => told.subjectId.startsWith('person:'));

  // Whether the last story was about geography: two in a row would crowd out the rest.
  const wasGeographyJustTold = !!req.told[0]?.subjectId.startsWith('geo:');

  // When moving, what's ahead gets a boost and what's behind a cut. Something within 50 m has no
  // meaningful direction, so it's left alone.
  const directionFactor = (candidate: Candidate, distance: number): { label: string; factor: number } | undefined => {
    if (!moving || candidate.bearing == null || distance <= 50) return undefined;

    const diff = angleDiff(req.heading!, candidate.bearing);
    const heading = TUNING.heading;
    const direction = diff <= heading.aheadDeg ? 'ahead' : diff <= heading.sideDeg ? 'beside' : 'behind';
    return {
      label: direction,
      factor: { ahead: heading.ahead, beside: heading.side, behind: heading.behind }[direction],
    };
  };

  return candidates
    .map((candidate) => {
      // Each factor that shapes the score adds a note here, for the debug panel's "why".
      const parts: string[] = [];
      let score: number;

      if (candidate.kind === 'wikipedia') {
        // An article starts from how much there is to say about it: its size.
        score = articleSignificance(candidate.articleBytes);
        parts.push(`size ${score.toFixed(2)}`);

        // Then it fades with distance: full appeal close by, half at `half`, and falling off
        // smoothly beyond, so a big article far away can still beat a small one nearby.
        const distance = candidate.distanceM ?? 0;
        const nearness = 1 / (1 + (distance / half) ** 2);
        score *= nearness;
        parts.push(`dist ×${nearness.toFixed(2)}`);

        const direction = directionFactor(candidate, distance);
        if (direction) {
          score *= direction.factor;
          parts.push(`${direction.label} ×${direction.factor}`);
        }
      } else if (candidate.kind === 'geography') {
        // A river, lake or landform starts from whether it is a major one, then fades with the
        // distance to its nearest point, like an article; peaks and ranges are seen from farther.
        const weights = TUNING.geography;
        score = (candidate.isMajor ? weights.major : weights.minor)[mode];
        parts.push(`${candidate.isMajor ? 'major' : 'minor'} ${candidate.description ?? 'feature'} ${score}`);

        const isFarSeen = candidate.description?.startsWith('peak') || candidate.description === 'mountain range';
        const distance = candidate.distanceM ?? 0;
        const nearness = 1 / (1 + (distance / (isFarSeen ? half * weights.farSeenStretch : half)) ** 2);
        score *= nearness;
        parts.push(`dist ×${nearness.toFixed(2)}`);

        // A feature right under the traveler (the river the road is crossing) is in view now, so it
        // counts as much as one ahead; the moment passes quickly.
        const direction =
          moving && distance <= 50
            ? { label: 'here', factor: TUNING.heading.ahead }
            : directionFactor(candidate, distance);
        if (direction) {
          score *= direction.factor;
          parts.push(`${direction.label} ×${direction.factor}`);
        }

        if (wasGeographyJustTold) {
          score *= TUNING.geographyAfterGeography;
          parts.push(`after geography ×${TUNING.geographyAfterGeography}`);
        }
      } else if (candidate.kind === 'person') {
        // A person has no place of their own: they come with the town, so distance doesn't apply.
        const weight = TUNING.personWeight[mode];
        const significance = articleSignificance(candidate.articleBytes);
        score = weight * significance;
        parts.push(`person ${weight} × size ${significance.toFixed(2)}`);

        if (wasPersonJustTold) {
          score *= TUNING.personAfterPerson;
          parts.push(`after a person ×${TUNING.personAfterPerson}`);
        }
      } else {
        // The road, neighborhood, town, county and state are always "here", so distance and
        // direction don't apply: each kind has a fixed weight for this way of traveling.
        score = TUNING.areaWeight[mode][candidate.kind];
        parts.push(`${candidate.kind} ${score}`);
      }

      // What the listener asked for: more or less of this kind, and topics they want or don't.
      if (req.preference) {
        for (const note of applyPreference(candidate, req.preference)) {
          score *= note.factor;
          parts.push(`${note.label} ×${note.factor}`);
        }
      }

      // Each story already told about this subject cuts its score sharply, so the narrator moves on,
      // but can come back to it when nothing else is left.
      const timesTold = req.told.filter((told) => told.subjectId === candidate.id).length;
      if (timesTold) {
        const penalty = TUNING.repeatPenalty ** timesTold;
        score *= penalty;
        parts.push(`told ${timesTold}× ×${penalty.toFixed(3)}`);
      }

      // A little randomness, so close calls don't always go the same way.
      const jitter = 1 + (random() * 2 - 1) * TUNING.jitter;
      score *= jitter;
      parts.push(`jitter ×${jitter.toFixed(2)}`);

      return { ...candidate, score, why: parts.join(', ') };
    })
    .sort((first, second) => second.score - first.score);
}

/**
 * How the listener's preference changes a subject's score: a factor for its kind, if they asked for
 * more or less of that kind, and one for the first topic it mentions that they want more of, and the
 * first they want less of. Each comes with a label for the score's "why".
 */
export function applyPreference(
  candidate: Candidate,
  preference: ListenerPreference,
): { label: string; factor: number }[] {
  const notes: { label: string; factor: number }[] = [];

  const kindWeight = preference.kindWeights[candidate.kind];
  if (kindWeight !== 1) notes.push({ label: `asked: ${candidate.kind}`, factor: kindWeight });

  const text = [candidate.name, candidate.description, candidate.connectedTo].filter(Boolean).join(' ').toLowerCase();
  const favored = preference.favor.find((topic) => mentions(text, topic));
  if (favored) notes.push({ label: `asked for "${favored}"`, factor: TUNING.preference.favor });

  const avoided = preference.avoid.find((topic) => mentions(text, topic));
  if (avoided) notes.push({ label: `asked to avoid "${avoided}"`, factor: TUNING.preference.avoid });

  return notes;
}

/** Whether `text` mentions `topic` as a word or the start of one: "plant" matches "plants", not "implant". */
function mentions(text: string, topic: string): boolean {
  for (let at = text.indexOf(topic); at !== -1; at = text.indexOf(topic, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])) return true;
  }

  return false;
}
