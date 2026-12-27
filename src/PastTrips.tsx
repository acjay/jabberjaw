/**
 * Past trips (/history), from the server's records (/api/trips): a list, newest first, and each
 * trip on its own page (/history/<id>), with its map and its stories. Each story can be played
 * again, in the voice chosen in Settings, and shows what it cost and how it was asked for. Stories
 * asked for early and then dropped are listed after the rest, since they cost too.
 *
 * Each story and trip takes feedback, a thumbs up or down and a note, kept on the server. A trip, or
 * all of them, can be downloaded as JSON or as Markdown, to read or to paste into a conversation.
 *
 * Each person sees their own trips, and what they've spent today against their limit. An admin
 * sees everyone's trips, with who took each, and what each person has spent.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { distanceM, type LatLon } from '../shared/geo.ts';
import { describeConfig } from '../shared/models.ts';
import { MeSchema, PersonSpendingSchema, StoredTripSchema, TripSummarySchema } from '../shared/schemas.ts';
import type { Feedback, Me, PersonSpending, StoredStory, StoredTrip, TripSummary } from '../shared/types.ts';
import { Narrator } from './narrator.ts';
import { getJson } from './responses.ts';
import { loadSettings } from './store.ts';
import { type MapStory, StoryMap } from './TripStories.tsx';

export function PastTrips({ tripId }: { tripId?: string }) {
  return (
    <>
      <header>
        <h1>{tripId ? 'A past trip' : 'Past trips'}</h1>
        <a href={tripId ? '/history' : '/'}>{tripId ? 'All trips' : 'Jabberjaw'}</a>
      </header>
      <main>{tripId ? <TripPage id={tripId} /> : <TripList />}</main>
    </>
  );
}

function TripList() {
  const [trips, setTrips] = useState<TripSummary[]>();
  const [me, setMe] = useState<Me>();
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    getJson('/api/trips', z.array(TripSummarySchema), 'The trips').then(setTrips, (error) =>
      setProblem(String(error.message ?? error)),
    );
    getJson('/api/me', MeSchema, 'Who you are').then(setMe, () => undefined);
  }, []);

  if (problem) return <p className="error">{problem}</p>;

  if (!trips) return <p className="mode-hint">Loading…</p>;

  return (
    <>
      {me && <SignedIn me={me} />}
      {me?.isAdmin && <Spending />}
      {trips.length ? (
        <Trips trips={trips} shouldShowOwner={!!me?.isAdmin} />
      ) : (
        <p className="mode-hint">No trips yet. Each trip you take is kept here.</p>
      )}
    </>
  );
}

/** Who's signed in, and what they've spent today. */
function SignedIn({ me }: { me: Me }) {
  const spent = dollars(me.spentTodayUsd);
  return (
    <p className="mode-hint signed-in">
      {me.person === 'local' ? 'Not signed in' : `Signed in as ${me.person}`}
      {me.isAdmin && ' (admin)'} ·{' '}
      {me.dailyLimitUsd ? `${spent} of today's ${dollars(me.dailyLimitUsd)}` : `${spent} today`}
    </p>
  );
}

/** What each person has spent, for an admin. */
function Spending() {
  const [people, setPeople] = useState<PersonSpending[]>();
  useEffect(() => {
    getJson('/api/spending', z.array(PersonSpendingSchema), 'The spending').then(setPeople, () => undefined);
  }, []);

  if (!people?.length) return null;

  return (
    <details className="spending">
      <summary>What each person has spent</summary>
      <div className="spending-table">
        <table>
          <thead>
            <tr>
              <th>Who</th>
              <th>Today</th>
              <th>7 days</th>
              <th>In all</th>
              <th>Stories</th>
              <th>Last used</th>
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.person}>
                <td>{person.person}</td>
                <td>{dollars(person.todayUsd)}</td>
                <td>{dollars(person.weekUsd)}</td>
                <td>{dollars(person.totalUsd)}</td>
                <td>{person.stories}</td>
                <td>{new Date(person.lastAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mode-hint">At list prices. Days start at midnight UTC.</p>
    </details>
  );
}

function Trips({ trips, shouldShowOwner }: { trips: TripSummary[]; shouldShowOwner: boolean }) {
  return (
    <>
      <ExportLinks base="/api/export" what="every trip" />
      <ol className="past-trips">
        {trips.map((trip) => (
          <li key={trip.id}>
            <a href={`/history/${trip.id}`}>{trip.label}</a>
            <div className="why">
              {[
                shouldShowOwner && (trip.owner ?? 'from before sign-ins'),
                when(trip.startedAt),
                trip.endedAt && duration(trip.endedAt - trip.startedAt),
                `${trip.storyCount} ${trip.storyCount === 1 ? 'story' : 'stories'}`,
                dollars(trip.costUsd + trip.speechCostUsd),
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

/** Links to download trips as JSON or Markdown. */
function ExportLinks({ base, what }: { base: string; what: string }) {
  return (
    <p className="export-links">
      Download {what}: <a href={`${base}?format=markdown`}>Markdown</a> · <a href={`${base}?format=json`}>JSON</a>
    </p>
  );
}

function TripPage({ id }: { id: string }) {
  const [trip, setTrip] = useState<StoredTrip>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<number>(1);
  const narrator = useNarrator();
  const [playing, setPlaying] = useState<string>();

  useEffect(() => {
    getJson(`/api/trips/${id}`, StoredTripSchema, 'The trip').then(setTrip, (error) =>
      setProblem(String(error.message ?? error)),
    );
  }, [id]);

  const told = useMemo(
    () =>
      (trip?.stories ?? []).filter((story) => story.isPlayed).sort((first, second) => first.number! - second.number!),
    [trip],
  );
  const mapStories = useMemo(() => told.map((story) => toMapStory(story, trip?.trail ?? [])), [told, trip]);

  if (problem) return <p className="error">{problem}</p>;

  if (!trip) return <p className="mode-hint">Loading…</p>;

  const dropped = trip.stories.filter((story) => !story.isPlayed);
  const droppedCost = dropped.reduce((sum, story) => sum + (story.usage?.costUsd ?? 0), 0);
  const shown = mapStories.find((story) => story.number === chosen) ?? mapStories[0];

  /** Plays a story, or stops it if it's playing. */
  const play = async (story: StoredStory) => {
    if (playing === story.id) {
      narrator.current.reset();
      setPlaying(undefined);
      return;
    }

    narrator.current.voice = voiceFromSettings();
    narrator.current.unlock();
    setPlaying(story.id);
    setChosen(story.number ?? chosen);

    // Spoken as it was on the trip, the text without its title, so an OpenAI voice's audio is reused.
    await narrator.current.say(story.text, story.id);
    setPlaying((current) => (current === story.id ? undefined : current));
  };

  return (
    <>
      <p className="trip-summary">
        {[
          when(trip.startedAt),
          trip.endedAt && duration(trip.endedAt - trip.startedAt),
          trip.mode === 'driving' ? 'by car' : 'on foot',
          `${trip.storyCount} ${trip.storyCount === 1 ? 'story' : 'stories'}`,
          `${dollars(trip.costUsd + trip.speechCostUsd)} in all`,
        ]
          .filter(Boolean)
          .join(' · ')}
        <span className="trip-cost">
          Claude: {dollars(trip.costUsd)}. Speech: {dollars(trip.speechCostUsd)}
          {trip.speechCostUsd > 0 && ' (estimated)'}.
        </span>
        {dropped.length > 0 && (
          <span className="trip-cost">
            Of that, {dollars(droppedCost)} was for {dropped.length} {dropped.length === 1 ? 'story' : 'stories'} asked
            for early and then dropped.
          </span>
        )}
      </p>
      <p className="trip-summary">{trip.label}</p>
      <FeedbackBox url={`/api/trips/${trip.id}/feedback`} what="this trip" initial={trip.feedback} />
      <ExportLinks base={`/api/trips/${trip.id}/export`} what="this trip" />
      {shown && (
        <div className="trip-stories">
          <StoryMap trail={trip.trail} stories={mapStories} story={shown} onChoose={setChosen} />
        </div>
      )}
      <ol className="trip-timeline past-stories">
        {told.map((story) => (
          <StoryEntry
            key={story.id}
            story={story}
            isChosen={story.number === chosen}
            isPlaying={playing === story.id}
            onChoose={() => setChosen(story.number!)}
            onPlay={() => void play(story)}
          />
        ))}
        {dropped.map((story) => (
          <StoryEntry
            key={story.id}
            story={story}
            isChosen={false}
            isPlaying={playing === story.id}
            onPlay={() => void play(story)}
          />
        ))}
      </ol>
    </>
  );
}

type StoryEntryProps = {
  story: StoredStory;
  isChosen: boolean;
  isPlaying: boolean;
  onChoose?: () => void;
  onPlay: () => void;
};

function StoryEntry({ story, isChosen, isPlaying, onChoose, onPlay }: StoryEntryProps) {
  const { usage } = story;
  return (
    <li className={`trip-story${isChosen ? ' chosen' : ''}${story.isPlayed ? '' : ' dropped'}`}>
      {onChoose ? (
        <button type="button" className="link" onClick={onChoose}>
          <span className="story-pin">{story.number}</span> {story.title}
        </button>
      ) : (
        <strong>Dropped: {story.title}</strong>
      )}
      <div className="trip-when">
        {[
          story.subject.name,
          story.startedAt && new Date(story.startedAt).toLocaleTimeString([], { timeStyle: 'short' }),
          story.startedAt && story.endedAt && duration(story.endedAt - story.startedAt),
          !story.isPlayed && 'asked for ahead of time, then dropped: the traveler had gone elsewhere',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <div className="controls">
        <button type="button" className="small" onClick={onPlay}>
          {isPlaying ? 'Stop' : 'Play'}
        </button>
      </div>
      <p className="trip-text">{story.text}</p>
      <FeedbackBox url={`/api/stories/${story.id}/feedback`} what="this story" initial={story.feedback} />
      <p className="trip-why">{describeCost(story)}</p>
      <details>
        <summary>How it was asked for</summary>
        <p className="trip-why">{story.placeLine}</p>
        <pre className="prompt">{story.prompt}</pre>
        {usage && <pre className="prompt">{JSON.stringify(usage, null, 2)}</pre>}
      </details>
    </li>
  );
}

type Saving = 'saving' | 'saved' | 'failed' | undefined;

/**
 * A thumbs up or down and a note, kept on the server: the rating when it's pressed, the note when
 * the box loses focus. Pressing a rating again clears it.
 */
function FeedbackBox({ url, what, initial }: { url: string; what: string; initial?: Feedback }) {
  const [rating, setRating] = useState(initial?.rating);
  const [note, setNote] = useState(initial?.note ?? '');
  const [saving, setSaving] = useState<Saving>();
  const kept = useRef<{ rating?: Feedback['rating']; note: string }>({
    rating: initial?.rating,
    note: initial?.note ?? '',
  });

  const save = async (next: { rating?: Feedback['rating']; note: string }) => {
    if (next.rating === kept.current.rating && next.note.trim() === kept.current.note.trim()) return;

    setSaving('saving');
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating: next.rating, note: next.note }),
      });
      if (!response.ok) throw new Error(`The server said ${response.status}.`);

      kept.current = next;
      setSaving('saved');
    } catch {
      setSaving('failed');
    }
  };

  const rate = (choice: Feedback['rating']) => {
    const next = rating === choice ? undefined : choice;
    setRating(next);
    void save({ rating: next, note });
  };

  return (
    <div className="feedback">
      <div className="feedback-ratings" role="group" aria-label={`What you thought of ${what}`}>
        <button type="button" className="small" aria-pressed={rating === 'good'} onClick={() => rate('good')}>
          👍 Good
        </button>
        <button type="button" className="small" aria-pressed={rating === 'bad'} onClick={() => rate('bad')}>
          👎 Not good
        </button>
        <span className="feedback-status" aria-live="polite">
          {saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Saved' : saving === 'failed' ? "Couldn't save" : ''}
        </span>
      </div>
      <textarea
        aria-label={`Notes on ${what}`}
        placeholder={`Notes on ${what}: what worked, what didn't`}
        rows={2}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onBlur={() => void save({ rating, note })}
      />
    </div>
  );
}

/** What a story cost, and what it took, in a line. */
export function describeCost(story: StoredStory): string {
  const { usage } = story;
  if (!usage) return 'No record of what it cost.';

  const words = story.text.split(/\s+/).filter(Boolean).length;
  return [
    `${words} words`,
    describeConfig(usage),
    `${usage.inputTokens} tokens in, ${usage.outputTokens} out`,
    usage.costUsd !== undefined ? `Claude: ${dollars(usage.costUsd)}` : 'Claude: price unknown',
    usage.msToFirstText !== undefined && `first words after ${(usage.msToFirstText / 1000).toFixed(1)} s`,
    describeSpeech(story),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What an OpenAI voice's speech of a story cost, and how much of it was played from saved audio. */
function describeSpeech({ speech }: StoredStory): string | undefined {
  if (!speech) return undefined;

  const saved = speech.cachedRequests ? `, ${speech.cachedRequests} of ${speech.requests} parts from saved audio` : '';
  return `speech: about ${dollars(speech.costUsd)}${saved}`;
}

/** A stored story, for the map: its stretch of the trail is between the trail's nearest points to where it started and ended. */
function toMapStory(story: StoredStory, trail: LatLon[]): MapStory {
  const startedAt = story.startedPos ?? story.request.position;
  return {
    number: story.number ?? 0,
    title: story.title,
    subject: { ...story.subject, score: 0, why: '' },
    startedAt,
    endedAt: story.endedPos,
    startTrail: nearestIndex(trail, startedAt) + 1,
    endTrail: story.endedPos ? nearestIndex(trail, story.endedPos) : undefined,
  };
}

function nearestIndex(trail: LatLon[], point: LatLon): number {
  let best = 0;
  trail.forEach((candidate, index) => {
    if (distanceM(candidate, point) < distanceM(trail[best], point)) best = index;
  });
  return best;
}

/** One narrator for the page, stopped when the page goes away. */
function useNarrator() {
  const narrator = useRef<Narrator>(undefined as unknown as Narrator);
  narrator.current ??= new Narrator(voiceFromSettings());
  useEffect(() => () => narrator.current.reset(), []);
  return narrator;
}

function voiceFromSettings() {
  const settings = loadSettings();
  return {
    engine: settings.engine,
    browserVoice: settings.browserVoice,
    rate: settings.rate,
    serverVoice: settings.serverVoice,
  };
}

const when = (time: number) => new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function duration(milliseconds: number): string {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 1) return `${Math.round(milliseconds / 1000)} s`;

  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Dollars, with enough places to tell small calls apart. */
export function dollars(amount: number): string {
  return `$${amount < 0.1 ? amount.toFixed(4) : amount.toFixed(2)}`;
}
