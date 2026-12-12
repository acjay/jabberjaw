/**
 * Past trips (/history), from the server's records (/api/trips): a list, newest first, and each
 * trip on its own page (/history/<id>), with its map and its stories. Each story can be played
 * again, in the voice chosen in Settings, and shows what it cost and how it was asked for. Stories
 * asked for early and then dropped are listed after the rest, since they cost too.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { distanceM, type LatLon } from '../shared/geo.ts';
import { describeConfig } from '../shared/models.ts';
import type { StoredStory, StoredTrip, TripSummary } from '../shared/types.ts';
import { Narrator } from './narrator.ts';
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
  const [problem, setProblem] = useState<string>();

  useEffect(() => {
    getJson<TripSummary[]>('/api/trips').then(setTrips, (error) => setProblem(String(error.message ?? error)));
  }, []);

  if (problem) return <p className="error">{problem}</p>;

  if (!trips) return <p className="mode-hint">Loading…</p>;

  if (!trips.length) return <p className="mode-hint">No trips yet. Each trip you take is kept here.</p>;

  return (
    <ol className="past-trips">
      {trips.map((trip) => (
        <li key={trip.id}>
          <a href={`/history/${trip.id}`}>{trip.label}</a>
          <div className="why">
            {[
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
  );
}

function TripPage({ id }: { id: string }) {
  const [trip, setTrip] = useState<StoredTrip>();
  const [problem, setProblem] = useState<string>();
  const [chosen, setChosen] = useState<number>(1);
  const narrator = useNarrator();
  const [playing, setPlaying] = useState<string>();

  useEffect(() => {
    getJson<StoredTrip>(`/api/trips/${id}`).then(setTrip, (error) => setProblem(String(error.message ?? error)));
  }, [id]);

  const told = useMemo(
    () => (trip?.stories ?? []).filter((story) => story.played).sort((first, second) => first.number! - second.number!),
    [trip],
  );
  const mapStories = useMemo(() => told.map((story) => toMapStory(story, trip?.trail ?? [])), [told, trip]);

  if (problem) return <p className="error">{problem}</p>;

  if (!trip) return <p className="mode-hint">Loading…</p>;

  const dropped = trip.stories.filter((story) => !story.played);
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
            chosen={story.number === chosen}
            playing={playing === story.id}
            onChoose={() => setChosen(story.number!)}
            onPlay={() => void play(story)}
          />
        ))}
        {dropped.map((story) => (
          <StoryEntry
            key={story.id}
            story={story}
            chosen={false}
            playing={playing === story.id}
            onPlay={() => void play(story)}
          />
        ))}
      </ol>
    </>
  );
}

type StoryEntryProps = {
  story: StoredStory;
  chosen: boolean;
  playing: boolean;
  onChoose?: () => void;
  onPlay: () => void;
};

function StoryEntry({ story, chosen, playing, onChoose, onPlay }: StoryEntryProps) {
  const { usage } = story;
  return (
    <li className={`trip-story${chosen ? ' chosen' : ''}${story.played ? '' : ' dropped'}`}>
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
          !story.played && 'asked for ahead of time, then dropped: the traveler had gone elsewhere',
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <div className="controls">
        <button type="button" className="small" onClick={onPlay}>
          {playing ? 'Stop' : 'Play'}
        </button>
      </div>
      <p className="trip-text">{story.text}</p>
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

async function getJson<Type>(url: string): Promise<Type> {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `The server said ${response.status}.`);

  return body as Type;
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
