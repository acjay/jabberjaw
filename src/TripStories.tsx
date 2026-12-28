/**
 * The stories told on this trip, on a map of where the traveler has been. Choose a story, from the
 * list or its numbered pin, and the map shows where it started (▶) and ended (■), the stretch of
 * the trail between, and what it was about: a dot for a place, or the outline of a town, county,
 * neighborhood, state or road, from /api/area.
 */
import 'leaflet/dist/leaflet.css';
import { divIcon, latLngBounds } from 'leaflet';
import { useEffect, useState } from 'react';
import { CircleMarker, GeoJSON, MapContainer, Marker, Polyline, TileLayer, useMap } from 'react-leaflet';
import type { LatLon } from '../shared/geo.ts';
import { AreaSchema } from '../shared/schemas.ts';
import type { Area, AreaKind } from '../shared/types.ts';
import { getJson } from './responses.ts';
import type { TripStory } from './trip.ts';

/** What the map needs of a story: where it was told, and what about. */
export type MapStory = Pick<TripStory, 'number' | 'title' | 'subject' | 'startedAt' | 'endedAt'> & {
  /** The trail's length when it started and ended: its stretch of the trail. */
  startTrail: number;
  endTrail?: number;
};

const AREA_KINDS: AreaKind[] = ['road', 'neighborhood', 'town', 'county', 'state'];

type TripStoriesProps = {
  trail: LatLon[];
  stories: TripStory[];

  /** Where the traveler is now. */
  position?: LatLon;
};

export function TripStories({ trail, stories, position }: TripStoriesProps) {
  const [chosen, setChosen] = useState<number>();
  const story = stories.find((candidate) => candidate.number === chosen) ?? stories[stories.length - 1];

  if (!stories.length) return null;

  return (
    <details id="trip-stories" className="trip-stories" open>
      <summary>This trip's stories</summary>
      <StoryMap trail={trail} stories={stories} story={story} onChoose={setChosen} position={position} />
      <ol className="trip-story-list">
        {stories.map((other) => (
          <li key={other.number}>
            <button
              type="button"
              className="link"
              aria-pressed={other.number === story.number}
              onClick={() => setChosen(other.number)}
            >
              <span className="story-pin">{other.number}</span> {other.title}
            </button>
            <span className="why"> {other.subject.name}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

type StoryMapProps = {
  trail: LatLon[];
  stories: MapStory[];

  /** The story shown. */
  story: MapStory;
  onChoose: (number: number) => void;

  /** Where the traveler is now, while a trip is on. */
  position?: LatLon;
};

/** The trail, with the chosen story's start, end, stretch and subject, and the other stories' pins. */
export function StoryMap({ trail, stories, story, onChoose, position }: StoryMapProps) {
  const area = useArea(story);

  return (
    <>
      <MapContainer className="stories-map" center={toPoint(story.startedAt)} zoom={14} scrollWheelZoom={false}>
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={19}
        />
        <ShowStory story={story} trail={trail} area={area} />
        <Polyline positions={trail.map(toPoint)} pathOptions={{ color: '#9a9ca3', weight: 4, opacity: 0.8 }} />
        {area && (
          <GeoJSON
            key={`${story.number}:${area.name}`}
            data={area.geometry as GeoJSON.Geometry}
            style={{ color: '#f2b84b', weight: 2, fillOpacity: area.kind === 'road' ? 0 : 0.12 }}
          />
        )}
        <Polyline
          positions={trail.slice(story.startTrail - 1, (story.endTrail ?? trail.length) + 1).map(toPoint)}
          pathOptions={{ color: '#f2b84b', weight: 7 }}
        />
        {story.subject.location && (
          <>
            <Polyline
              positions={[toPoint(story.startedAt), toPoint(story.subject.location)]}
              pathOptions={{ color: '#f2b84b', weight: 1.5, dashArray: '4 6' }}
            />
            <CircleMarker
              center={toPoint(story.subject.location)}
              radius={7}
              pathOptions={{ color: '#14161a', fillColor: '#f2b84b', fillOpacity: 1, weight: 2 }}
            />
          </>
        )}
        {stories
          .filter((other) => other.number !== story.number)
          .map((other) => (
            <Marker
              key={other.number}
              position={toPoint(other.startedAt)}
              icon={pin(String(other.number), 'story-pin')}
              eventHandlers={{ click: () => onChoose(other.number) }}
            />
          ))}
        <Marker position={toPoint(story.startedAt)} icon={pin('▶', 'story-mark start')} interactive={false} />
        {story.endedAt && (
          <Marker position={toPoint(story.endedAt)} icon={pin('■', 'story-mark end')} interactive={false} />
        )}
        {position && (
          <CircleMarker
            center={toPoint(position)}
            radius={7}
            pathOptions={{ color: '#14161a', weight: 3, fillColor: '#4ba3f2', fillOpacity: 1 }}
            interactive={false}
          />
        )}
      </MapContainer>
      <p className="spot-summary">
        ▶ where it started, ■ where it ended, and in yellow, what it was about
        {AREA_KINDS.includes(story.subject.kind as AreaKind) && !area
          ? ` (${story.subject.name}'s outline isn't shown)`
          : ''}
        .
      </p>
    </>
  );
}

/** The outline of the story's subject, when it's an area: fetched once a story is chosen. */
function useArea(story?: MapStory): Area | undefined {
  const [area, setArea] = useState<Area>();
  const kind = story?.subject.kind as AreaKind | undefined;
  const wanted = story && kind && AREA_KINDS.includes(kind) ? story : undefined;

  useEffect(() => {
    setArea(undefined);
    if (!wanted) return;

    const controller = new AbortController();
    const { lat, lon } = wanted.startedAt;
    const query = new URLSearchParams({ at: `${lat},${lon}`, kind: wanted.subject.kind, name: wanted.subject.name });
    // No outline (a 404) or a failed lookup just leaves the map without one.
    getJson(`/api/area?${query}`, AreaSchema, 'The outline', controller.signal)
      .then(setArea)
      .catch(() => {});
    return () => controller.abort();
  }, [wanted?.number, wanted?.subject.id]);

  return area;
}

/** Brings the chosen story into view: its stretch of the trail, and its subject. */
function ShowStory({ story, trail, area }: { story: MapStory; trail: LatLon[]; area?: Area }) {
  const map = useMap();

  useEffect(() => {
    const points = [story.startedAt, ...(story.endedAt ? [story.endedAt] : [])];
    if (story.subject.location) points.push(story.subject.location);

    let bounds = latLngBounds(points.map(toPoint));

    // A town or road fits in view; a county or state would zoom out too far to see the trail.
    if (area && (area.kind === 'town' || area.kind === 'neighborhood' || area.kind === 'road')) {
      bounds = bounds.extend(latLngBounds(outlinePoints(area.geometry.coordinates)));
    }

    map.invalidateSize();
    // Without animation: an outline arriving mid-animation would otherwise land the map somewhere else.
    map.fitBounds(bounds.pad(0.2), { maxZoom: 16, animate: false });
  }, [map, story.number, story.endedAt, area, trail.length > 0]);

  return null;
}

/** Every point in a GeoJSON geometry's coordinates, however deeply nested, as Leaflet's [lat, lon]. */
function outlinePoints(coordinates: unknown[]): [number, number][] {
  if (typeof coordinates[0] === 'number') return [[coordinates[1] as number, coordinates[0] as number]];

  return coordinates.flatMap((inner) => outlinePoints(inner as unknown[]));
}

const toPoint = ({ lat, lon }: LatLon): [number, number] => [lat, lon];

const pin = (text: string, className: string) =>
  divIcon({ className: '', html: `<span class="${className}">${text}</span>`, iconSize: [24, 24] });
