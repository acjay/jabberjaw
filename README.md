# Jabberjaw

> 🤖 **Agent-written.** This document was written by an AI agent.

A podcast-style companion that tells you stories about the places you're passing, whether you're
driving or on foot. Open it in a phone browser, press **Start**, and go.

This is the proof-of-concept web app: the goal is to get the _experience_ right and make it easy
to tweak. The original Deno/Danet backend and Kiro specs live in [`legacy/`](legacy/) for reference.

## How it works

```
phone browser                                  Cloudflare Worker (server/worker.ts)
─────────────                                  ────────────────────────────────────
GPS (or a spot, or a simulated route)
  │ every story: position, heading,
  │ speed, stories already heard ──POST /api/story──▶  1. What's around?   Nominatim (road, town, county, state)
  │                                                                        Wikipedia geosearch (nearby articles)
  │                                                                        Wikipedia "Notable people" (the town's)
  │                                                    2. Score candidates (server/select.ts)
  │                                                    3. Fetch background for the winner (Wikipedia intro)
  │◀── NDJSON stream: candidates, subject, ─────────   4. Claude writes the story, streamed
  │     title, text…
  ▼
speak each sentence as it arrives (browser voice, or OpenAI voice via /api/tts)
near the end, ask for the next one, aimed at where you'll be; rest a few seconds; tell it
```

- **Starts when you move.** By default the first story waits until you've moved ~100 ft, so it
  doesn't narrate your driveway. ("Don't wait, tell me something now" overrides it.)
- **Doesn't repeat itself.** Heard stories are kept in the browser's local storage and sent with
  each request. Subjects you've heard about score lower, and when one comes up again the narrator is
  told to take a different angle.
- **Low dead air.** Text streams from Claude and the voice starts on the first sentence. Near the end of
  each story, the next one is already being asked for (`src/upcoming.ts`), as early as the last one took
  to start, so it's ready when the pause ends.
- **Told where you'll be.** That next story is aimed at where you'll be when it starts: along the route
  on a simulated trip, or from your heading and speed. If you've gone somewhere else by then, it's
  dropped and asked for again from where you are. **Under the hood** shows how far ahead it's aimed.
- **Keeps your trips.** Each trip is kept in a database (D1, `server/history.ts`): where it went, and
  each story asked for on it, with its prompt, text, cost, and where it was told. `/api/trips` lists
  them, and `/api/trips/{id}` gives one in full, including stories asked for early and then dropped.
- **Lets you look back.** **Past trips** (`/history`, `src/PastTrips.tsx`) lists them. Each trip has its
  map and its stories, which you can play again, with what each one cost and how it was asked for.
- **Takes your feedback.** Each past story and trip takes a thumbs up or down and a note, and a trip,
  or all of them, downloads as JSON or Markdown (`server/export.ts`), everything kept about each story
  with your feedback, ready to read or paste into a conversation about making the stories better.
- **Pays for speech once.** An OpenAI voice's audio is kept (R2, `server/speech-cache.ts`), so the same
  words in the same voice are free the second time, and what each story's speech cost is kept with it.
- **Shows where each story was told.** "This trip's stories" maps where you've been, with each story's
  start (▶) and end (■), and what it was about: a dot for a place, or the outline of a town, county,
  neighborhood, state or road (`/api/area`, from OpenStreetMap).
- **Tells you about people too.** Now and then a story is about a notable contemporary person connected
  to the town or neighborhood (living, or died since 2000), from the "Notable people" section of its
  Wikipedia article (`server/people.ts`): what they're known for, and their connection to the place,
  grounded in the list's own line about them. They're weighted below the town, and two people in a row
  are held back.
- **Driving vs walking** is inferred from speed (or set manually). Walking looks closer
  (600 m vs 8 km) and favors the neighborhood and street-level detail.

## Running it

It's hosted on Cloudflare Workers: production at https://jabberjaw.alanjay1.workers.dev, and a
preview build for every branch. Both are HTTPS, so they work on a phone with real GPS. Setup,
secrets and costs are in [`docs/hosting.md`](docs/hosting.md).

To run it locally (Node 22):

```bash
npm install
```

```bash
cp .dev.vars.example .dev.vars   # then add your ANTHROPIC_API_KEY (and optionally OPENAI_API_KEY)
```

```bash
npm run dev
```

Open http://localhost:5173.

### Trying it without going anywhere

Switch the page from **Live** to **Test** at the top (stop a trip first). Either of these works on a
preview build too, which is the easiest way to hear real stories:

- **A spot you pick.** Leave **Travel to a destination** unchecked, and click (or tap) the map. A menu
  asks how you're passing: **Walk here**, or **Drive here** at city or highway speed, heading one
  of eight ways (what's ahead then scores higher, as on a real trip, and a faster driver's stories
  reach farther). **Find** a place by name to jump there. Press **Start**, and the narrator stays
  there, telling one story after another, as if you were passing by. A link does the same:
  `/?at=Bixby Creek Bridge`, or `/?at=Fenway Park&mode=walking`. The map is
  [Leaflet](https://leafletjs.com) with OpenStreetMap's tiles.
- **A trip.** Check **Travel to a destination**, click the map, and choose **Start here**, then
  click again and choose **End here** (or **Find** each by name). Choose **Car** or **Foot**, and
  the router (`/api/route`, the OpenStreetMap community's free router) draws the way between them.
  Press **Start**, and the app travels the route in simulated time, at the **Simulation speed**,
  telling stories as it goes; a blue dot shows where you are. **Preset** has a few ready-made trips:
  Highway 1 down to Big Sur, Route 66 into Flagstaff, US 1 in New Jersey, and walks through Lower
  Manhattan and Boston's Freedom Trail (in `src/routes.ts`). A link does the same: `/?sim=pch`, or
  `/?from=Metuchen, NJ&to=New Brunswick, NJ&mode=driving`.

Phones only allow GPS on HTTPS pages, so for a real-world test use a preview build rather than
`http://<laptop-ip>:5173`.

## Tuning the experience

| What                                                                               | Where                          |
| ---------------------------------------------------------------------------------- | ------------------------------ |
| The narrator's voice, rules and story structure                                    | `server/prompts.ts`            |
| What gets picked: distance falloff, ahead/behind, repeat penalty, area weights     | `TUNING` in `server/select.ts` |
| How often people come up (`personWeight`, `personAfterPerson`), and who counts     | `TUNING`; `server/people.ts`   |
| Story length, pause between stories, style notes ("more humor", "kids in the car") | Settings panel in the app      |
| Claude model and effort (lower effort = faster first sentence)                     | `vars` in `wrangler.jsonc`     |
| OpenAI voice and acting direction                                                  | `server/tts.ts`                |

Open **Under the hood** in the app to see the current position, speed, heading, the ranked
candidates with a breakdown of each score, and a **Tell** button to force any of them.

## Trying the server's steps by hand

Open **`/api/playground`** (e.g. http://localhost:5173/api/playground, or on a preview build) for the
playground, an API explorer: every endpoint, the app's own and the ones below for trying the server's steps, with its
inputs, a few example places, and a **Try it out** button. It's Swagger UI, reading the OpenAPI spec
the Worker serves at `/api/openapi.json`, which is generated from the routes' schemas in
`server/api.ts`, `server/playground.ts` and `server/schemas.ts`.

The steps' endpoints answer with readable JSON, and their URLs hold the inputs, so you can also
edit one to try another place, or keep it as a link:

- `/api/playground/surroundings?at=36.3715,-121.9018&radius=2000`: what's around a point, the road,
  town, county and state, and the Wikipedia articles nearby, as the candidates the narrator could
  talk about. Each candidate links to its background.
- `/api/playground/scores?at=36.3715,-121.9018&mode=driving&heading=180`: how those candidates score
  for a traveler, best first, with each score's breakdown. Add `speed` (meters a second), `told`
  (candidate ids already heard), or `jitter=on` for the app's randomness. Handy while changing
  `TUNING` in `server/select.ts`.
- `/api/playground/prompt?at=36.3715,-121.9018&heading=180&length=short`: exactly what Claude would
  be asked for a story about the top pick, or the candidate given as `id`, as plain text, without
  asking it. Takes the same inputs as `scores`, plus `length` and `style`. Handy while changing
  `server/prompts.ts`.
- `/api/playground/story?at=36.3715,-121.9018&heading=180&length=short`: the story itself. It asks
  Claude, as the app would, and shows the story as plain text as it's written. Takes the same
  inputs as `prompt`, plus `model` and `effort` to try other models and effort levels (the choices are
  in `shared/models.ts`, with their prices). Unlike the other steps, it costs a call to Claude: its
  last line says what it cost, at list prices.
- `/listen?at=36.3715,-121.9018&heading=180&length=short` (linked from the story step):
  the same story, spoken as it's written by the app's narrator, in the browser's voice or an
  OpenAI voice. A page rather than JSON, since it plays sound.
- `/api/playground/background?title=Bixby Creek Bridge`: the Wikipedia intro a story would be
  grounded in.
- `/api/playground/speech?text=Welcome to Jabberjaw!&voice=ash`: some text in an OpenAI voice, which
  the playground can play (it can't play `POST /api/tts`'s answer). Kept like the app's speech.

### Previewing a trip

Under a Test trip's map, **Preview the trip** shows the stories the app would tell along the way,
and when, without taking it: on the map, and in a timeline with the turns between them. It travels
the route on paper (`src/trip-plan.ts`): at each moment it asks what the app would tell there,
times the story by its words at a speaking pace, and moves on to where the traveler would be when
it ends, plus the pause between stories.

- **Subjects only** is free and quick: it asks the scores step which subject would be picked, and
  times each story by its length's target words.
- **Full stories** asks Claude once a story, as the app would, and times each by its real words.
  Each story can be told in up to four versions, each with its own model and effort, to compare
  them: the first picks the subject and times the trip, and the others tell the same subject from
  the same place. Each story shows its versions as tabs, with what each took and cost, and can be
  told another way afterwards. The summary totals the cost of each version, and **Download this
  preview as JSON** saves everything, usage included, for analysis.

Story length, style notes and the pause between stories come from **Settings**. The timing is rough
on purpose: the router's speeds without traffic, a few seconds for each story to start, and an even
speaking pace. Previewing puts the trip and its choices in the page's address, so a preview can be
shared or run again later, e.g. `/?from=Metuchen, NJ&to=New Brunswick, NJ&tell=stories`.

## Development

```bash
npm test        # scoring and parsing tests
```

```bash
npm run check   # typecheck
```

Layout: `server/` is the Cloudflare Worker (context gathering, scoring, prompts, Claude, TTS), `src/`
is the browser app (narration loop, speech, GPS/simulator, settings), and `shared/` holds types
and geo math used by both. The app's page is React (`src/App.tsx`), drawing the state of a `Trip`
(`src/trip.ts`), which runs the narration loop and knows nothing of the page.

## Known limitations

- **Keep the screen on.** The app holds a wake lock, but mobile browsers suspend pages when the
  phone locks, and the device voice stops with them. On Android, the native app in `android/`
  keeps telling stories with the phone locked (see `android/README.md`).
- **Free public data sources.** Nominatim and Wikipedia are free but have usage policies
  (Nominatim allows about one request per second). That's fine for a prototype with a handful of
  users, not for a launch.
- **Facts come from Wikipedia intros plus the model's own knowledge.** The prompt asks for
  accuracy over color, but spot-check stories for places you know.
- **Needs a connection.** There's no offline mode or prefetching yet.
