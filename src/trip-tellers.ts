/**
 * The two ways the trip preview asks what the app would tell at a moment of a trip:
 *   - `subjectsOnly`: which subject it would pick, from the playground's scores step. Free, and quick.
 *   - `fullStories`: the story itself, from the app's own story endpoint, once for each model and
 *     effort being compared. Each one asks Claude, and says what it cost.
 * `tellVersion` asks for one more version of a story already planned. All of them throw when the
 * Worker answers with an error.
 */
import type { Effort } from '../shared/models.ts';
import type { ScoredCandidate, StoryLength, StoryRequest, StoryUsage, Told, TravelMode } from '../shared/types.ts';
import { readEvents } from './story-events.ts';
import type { Moment, TellAt, Telling } from './trip-plan.ts';

export type TellerOptions = { mode: TravelMode; length: StoryLength; styleNotes?: string };

/** A model and effort to tell stories with. */
export type StoryConfig = { model: string; effort: Effort };

/** One telling of a story, by one model and effort. */
export type StoryVersion = {
  config: StoryConfig;
  title?: string;
  text?: string;
  usage?: StoryUsage;
  error?: string;
};

/** A planned story's tellings: the first one picks the subject, and the story is timed by it. */
export type VersionedTelling = Telling & { versions?: StoryVersion[] };

export function subjectsOnly({ mode }: TellerOptions): TellAt {
  return async (moment, told, signal) => {
    const query = new URLSearchParams({
      at: `${moment.lat.toFixed(5)},${moment.lon.toFixed(5)}`,
      mode,
      speed: moment.speedMps.toFixed(1),
      told: told.map((entry) => entry.subjectId).join(','),
    });
    if (moment.heading !== undefined) query.set('heading', String(moment.heading));

    const response = await fetch(`/api/playground/scores?${query}`, { signal });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? `The server said ${response.status}.`);

    const best: (ScoredCandidate & Record<string, unknown>) | undefined = data.candidates[0];
    if (!best) return { placeLine: data.place, error: 'Nothing nearby to talk about.' };

    // Drop the playground's links to the other steps: only the candidate is wanted.
    const { background: _background, prompt: _prompt, story: _story, ...subject } = best;
    return { placeLine: data.place, subject };
  };
}

/**
 * Tells each story once for each config. The first picks the subject; the others tell the same
 * subject, from the same place, at the same time, so they can be compared.
 */
export function fullStories(options: TellerOptions, configs: StoryConfig[]): TellAt {
  return async (moment, told, signal): Promise<VersionedTelling> => {
    const [first, ...others] = configs;
    const lead = await tellOnce(options, first, moment, told, undefined, signal);
    if (!lead.telling.subject) return { ...lead.telling, versions: [lead.version] };

    const subjectId = lead.telling.subject.id;
    const rest = await Promise.all(others.map((config) => tellOnce(options, config, moment, told, subjectId, signal)));
    return { ...lead.telling, versions: [lead.version, ...rest.map((other) => other.version)] };
  };
}

/** One more version of a story already planned: the same subject, place, time and history. */
export async function tellVersion(
  options: TellerOptions,
  config: StoryConfig,
  story: { asked: Moment; toldBefore: Told[]; subject?: ScoredCandidate },
  signal: AbortSignal,
): Promise<StoryVersion> {
  const { version } = await tellOnce(options, config, story.asked, story.toldBefore, story.subject?.id, signal);
  return version;
}

/** Asks the app's story endpoint for one story, and reads its stream into a telling and a version. */
async function tellOnce(
  { mode, length, styleNotes }: TellerOptions,
  config: StoryConfig,
  moment: Moment,
  told: Told[],
  subjectId: string | undefined,
  signal: AbortSignal,
): Promise<{ telling: Telling; version: StoryVersion }> {
  const request: StoryRequest = {
    position: { lat: moment.lat, lon: moment.lon },
    heading: moment.heading,
    speed: moment.speedMps,
    mode,
    length,
    styleNotes: styleNotes || undefined,
    told,
    subjectId,
    model: config.model,
    effort: config.effort,
  };
  const response = await fetch('/api/story', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok || !response.body) throw new Error(`The server said ${response.status}.`);

  const telling: Telling = { text: '' };
  const version: StoryVersion = { config, text: '' };
  for await (const event of readEvents(response.body, signal)) {
    if (event.type === 'context') telling.placeLine = event.placeLine;
    else if (event.type === 'subject') telling.subject = event.subject;
    else if (event.type === 'title') telling.title = version.title = event.title;
    else if (event.type === 'text') {
      telling.text += event.delta;
      version.text += event.delta;
    } else if (event.type === 'usage') version.usage = event.usage;
    else if (event.type === 'error') telling.error = version.error = event.message;
  }

  return { telling, version };
}

/** What the versions told with each config cost in all, and how many there were, in the configs' order. */
export function costByConfig(stories: VersionedTelling[]): { config: StoryConfig; count: number; costUsd: number }[] {
  const totals = new Map<string, { config: StoryConfig; count: number; costUsd: number }>();
  for (const version of stories.flatMap((story) => story.versions ?? [])) {
    const key = `${version.config.model}:${version.config.effort}`;
    const total = totals.get(key) ?? { config: version.config, count: 0, costUsd: 0 };
    total.count++;
    total.costUsd += version.usage?.costUsd ?? 0;
    totals.set(key, total);
  }

  return [...totals.values()];
}
