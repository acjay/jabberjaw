/**
 * Test mode's map, for picking where to try the app. Click (or tap) anywhere, and a menu opens there.
 *
 * - **At a spot:** the menu asks how you're passing it: walking, or driving through town or on the
 *   highway, and which way. The choice goes into the settings as the spot's coordinates, mode, speed
 *   and heading; Start then tells stories there.
 * - **On a trip:** the menu asks whether the trip starts or ends there. The two ends are marked A
 *   and B, and the caller draws the route and its stories over the map, as `children`.
 *
 * A search box moves the map to a place by name, and opens the menu there.
 *
 * The map is Leaflet, with OpenStreetMap's tiles (https://operations.osmfoundation.org/policies/tiles/),
 * fetched by the browser as the map moves.
 */
import 'leaflet/dist/leaflet.css';
import { DomEvent, divIcon, type LatLng, latLng, type Popup as LeafletPopup } from 'leaflet';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import type { LatLon } from '../shared/geo.ts';
import { findSpot, placeFromText, placeText, pointPlace, type Place } from './spot.ts';
import type { CompassHeading, Settings, SpotSpeed } from './store.ts';

/** Where the map starts when no spot has been picked: the contiguous United States. */
const OVERVIEW = { center: latLng(39.5, -98.35), zoom: 4 };

/** How close the map comes to a picked or found spot. */
const CLOSE_ZOOM = 14;

/** The compass, as the menu lays it out: three rows, with "any direction" in the middle. */
const COMPASS: (readonly [label: string, degrees: CompassHeading | undefined])[][] = [
  [
    ['↖ NW', 315],
    ['↑ N', 0],
    ['↗ NE', 45],
  ],
  [
    ['← W', 270],
    ['Any', undefined],
    ['→ E', 90],
  ],
  [
    ['↙ SW', 225],
    ['↓ S', 180],
    ['↘ SE', 135],
  ],
];

const DIRECTION_NAMES: Record<CompassHeading, string> = {
  0: 'north',
  45: 'northeast',
  90: 'east',
  135: 'southeast',
  180: 'south',
  225: 'southwest',
  270: 'west',
  315: 'northwest',
};

type TestMapProps = {
  settings: Settings;
  onChange: (changes: Partial<Settings>) => void;

  /** Where a trip's ends are, once its route is found; until then, they're read from the settings. */
  ends?: { from?: LatLon; to?: LatLon };

  /** More to draw on the map: a trip's route and stories, and where the traveler is. */
  children?: ReactNode;
};

export function TestMap({ settings, onChange, ends, children }: TestMapProps) {
  const isTrip = settings.testSource === 'trip';
  const picked = pointOf(isTrip ? settings.tripFrom : settings.spot);
  const from = ends?.from ?? pointOf(settings.tripFrom);
  const to = ends?.to ?? pointOf(settings.tripTo);
  const [menuAt, setMenuAt] = useState<LatLng>();
  const popup = useRef<LeafletPopup>(null);

  /** The last place the search found, which the map brings into view. */
  const [found, setFound] = useState<LatLng>();

  const pick = (at: LatLng, changes: Pick<Settings, 'spotMode' | 'spotHeading'> & Partial<Settings>) => {
    onChange({ spot: placeAt(at), ...changes });
    setMenuAt(undefined);
  };

  const pickEnd = (at: LatLng, end: 'tripFrom' | 'tripTo') => {
    onChange({ [end]: placeAt(at) });
    setMenuAt(undefined);
  };

  return (
    <div className="spot-picker">
      <PlaceSearch
        onFound={(at) => {
          setFound(at);
          setMenuAt(at);
        }}
      />
      <MapContainer
        className="spot-map"
        center={picked ? latLng(picked.lat, picked.lon) : OVERVIEW.center}
        zoom={picked ? CLOSE_ZOOM : OVERVIEW.zoom}
        scrollWheelZoom={false}
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          maxZoom={19}
        />
        <OpenMenuOnClick onClick={setMenuAt} />
        <FlyTo target={found} />
        {!isTrip && picked && (
          <Marker position={latLng(picked.lat, picked.lon)} icon={spotIcon(settings)} interactive={false} />
        )}
        {isTrip && from && <Marker position={latLng(from.lat, from.lon)} icon={endIcon('A')} interactive={false} />}
        {isTrip && to && <Marker position={latLng(to.lat, to.lon)} icon={endIcon('B')} interactive={false} />}
        {children}
        {menuAt && (
          <Popup
            ref={popup}
            position={menuAt}
            eventHandlers={{
              // React redraws the menu as a step is chosen, before the click reaches the map, so
              // Leaflet can no longer tell the click came from the menu, and would open a new one
              // there. Clicks in the menu stop at its edge instead.
              add: (event) => DomEvent.on(event.target.getElement(), 'click', DomEvent.stopPropagation),
              remove: () => setMenuAt(undefined),
            }}
          >
            {isTrip ? (
              <div className="pick-menu">
                <button type="button" onClick={() => pickEnd(menuAt, 'tripFrom')}>
                  Start here
                </button>
                <button type="button" onClick={() => pickEnd(menuAt, 'tripTo')}>
                  End here
                </button>
              </div>
            ) : (
              <PickMenu
                key={menuAt.toString()}
                // Each step is a different size: refit the popup, and pan so all of it shows.
                onStep={() => popup.current?.update()}
                onWalk={() => pick(menuAt, { spotMode: 'walking', spotHeading: null })}
                onDrive={(speed, heading) =>
                  pick(menuAt, {
                    spotMode: 'driving',
                    spotSpeed: speed,
                    spotHeading: heading ?? null,
                  })
                }
              />
            )}
          </Popup>
        )}
      </MapContainer>
      {!isTrip && <p className="spot-summary">{describeSpot(settings)}</p>}
    </div>
  );
}

/** The menu at a clicked spot: walk, or drive at a speed in a direction. */
function PickMenu({
  onWalk,
  onDrive,
  onStep,
}: {
  onWalk: () => void;
  onDrive: (speed: SpotSpeed, heading: CompassHeading | undefined) => void;
  onStep: () => void;
}) {
  const [speed, setSpeed] = useState<SpotSpeed>();
  const [isDriving, setIsDriving] = useState(false);

  // Only when the step changes, not on every redraw.
  useEffect(onStep, [isDriving, speed]);

  if (!isDriving) {
    return (
      <div className="pick-menu">
        <button type="button" onClick={onWalk}>
          Walk here
        </button>
        <button type="button" onClick={() => setIsDriving(true)}>
          Drive here
        </button>
      </div>
    );
  }

  if (!speed) {
    return (
      <div className="pick-menu">
        <p>How fast?</p>
        <button type="button" onClick={() => setSpeed('city')}>
          City (25 mph)
        </button>
        <button type="button" onClick={() => setSpeed('highway')}>
          Highway (65 mph)
        </button>
      </div>
    );
  }

  return (
    <div className="pick-menu">
      <p>Heading which way?</p>
      <div className="compass">
        {COMPASS.flat().map(([label, degrees]) => (
          <button key={label} type="button" onClick={() => onDrive(speed, degrees)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A box to find a place by name: the map flies there and opens the menu. */
function PlaceSearch({ onFound }: { onFound: (at: LatLng) => void }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string>();

  const search = async () => {
    setProblem(undefined);
    try {
      const found = await findSpot(placeFromText(text) ?? null);
      onFound(latLng(found.lat, found.lon));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="place-search">
      <input
        name="find"
        type="search"
        placeholder="Find a place, e.g. Bixby Creek Bridge"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void search();
          }
        }}
      />
      <button type="button" className="small" onClick={() => void search()}>
        Find
      </button>
      {problem && <p className="error">{problem}</p>}
    </div>
  );
}

function OpenMenuOnClick({ onClick }: { onClick: (at: LatLng) => void }) {
  useMapEvents({ click: (event) => onClick(event.latlng) });
  return null;
}

/** Brings a spot from the search into view, close up. */
function FlyTo({ target }: { target?: LatLng }) {
  const map = useMap();

  useEffect(() => {
    if (target && (!map.getBounds().contains(target) || map.getZoom() < CLOSE_ZOOM - 2))
      map.setView(target, CLOSE_ZOOM);
  }, [map, target]);

  return null;
}

/** A point's coordinates, as they go into the settings. */
function placeAt(at: LatLng): Place {
  const wrapped = at.wrap();
  return pointPlace(wrapped.lat, wrapped.lng);
}

/** Where a place is on the map, if it's a point; a named place is found only when the trip starts. */
function pointOf(place: Place | null): LatLon | undefined {
  return place?.kind === 'point' ? { lat: place.lat, lon: place.lon } : undefined;
}

/** A trip's start (A) or end (B). */
function endIcon(letter: 'A' | 'B') {
  return divIcon({ className: '', html: `<span class="trip-end">${letter}</span>`, iconSize: [26, 26] });
}

/** The picked spot's marker: an arrow pointing the way the driver's heading, or a dot. */
function spotIcon(settings: Settings) {
  const heading = settings.spotHeading;
  const html =
    heading == null
      ? '<span class="spot-dot"></span>'
      : `<span class="spot-arrow" style="transform: rotate(${heading}deg)">↑</span>`;
  return divIcon({ className: 'spot-icon', html, iconSize: [28, 28], iconAnchor: [14, 14] });
}

/** What the picked spot is, in words, under the map. */
function describeSpot(settings: Settings): string {
  if (!settings.spot) return 'Click the map to pick a spot.';

  const heading = settings.spotHeading == null ? undefined : DIRECTION_NAMES[settings.spotHeading];
  const how =
    settings.spotMode === 'walking'
      ? 'Walking'
      : `Driving${heading ? ` ${heading}` : ''} at ${settings.spotSpeed === 'city' ? 'city' : 'highway'} speed`;
  return `${how}, at ${placeText(settings.spot)}.`;
}
