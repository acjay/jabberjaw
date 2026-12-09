/**
 * The two ways the trip preview asks what the app would tell at a moment of a trip:
 *   - `subjectsOnly`: which subject it would pick, from the playground's scores step. Free, and quick.
 *   - `fullStories`: the story itself, from the app's own story endpoint. Each one asks Claude.
 * Both throw when the Worker answers with an error.
 */
import type { ScoredCandidate, StoryLength, StoryRequest, Told, TravelMode } from '../shared/types.ts';
import { readEvents } from './story-events.ts';
import type { Moment, TellAt, Telling } from './trip-plan.ts';

export type TellerOptions = { mode: TravelMode; length: StoryLength; styleNotes?: string };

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

export function fullStories({ mode, length, styleNotes }: TellerOptions): TellAt {
  return async (moment: Moment, told: Told[], signal: AbortSignal): Promise<Telling> => {
    const request: StoryRequest = {
      position: { lat: moment.lat, lon: moment.lon },
      heading: moment.heading,
      speed: moment.speedMps,
      mode,
      length,
      styleNotes: styleNotes || undefined,
      told,
    };
    const response = await fetch('/api/story', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    });
    if (!response.ok || !response.body) throw new Error(`The server said ${response.status}.`);

    const telling: Telling = { text: '' };
    for await (const event of readEvents(response.body, signal)) {
      if (event.type === 'context') telling.placeLine = event.placeLine;
      else if (event.type === 'subject') telling.subject = event.subject;
      else if (event.type === 'title') telling.title = event.title;
      else if (event.type === 'text') telling.text += event.delta;
      else if (event.type === 'error') telling.error = event.message;
    }

    return telling;
  };
}
