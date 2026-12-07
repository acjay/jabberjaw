# Jabberjaw

A podcast-style companion that tells you stories about the places you're passing, whether you're
driving or on foot. Open it in a phone browser, press **Start**, and go.

This is the proof-of-concept web app: the goal is to get the _experience_ right and make it easy
to tweak. The original Deno/Danet backend and Kiro specs live in [`legacy/`](legacy/) for reference.

## How it works

```
phone browser                                  server (Node)
─────────────                                  ─────────────
GPS (or a simulated route)
  │ every story: position, heading,
  │ speed, stories already heard ──POST /api/story──▶  1. What's around?   Nominatim (road, town, county, state)
  │                                                                        Wikipedia geosearch (nearby articles)
  │                                                    2. Score candidates (server/select.ts)
  │                                                    3. Fetch background for the winner (Wikipedia intro)
  │◀── NDJSON stream: candidates, subject, ─────────   4. Claude writes the story, streamed
  │     title, text…
  ▼
speak each sentence as it arrives (browser voice, or OpenAI voice via /api/tts)
then rest a few seconds, then do it again
```

- **Starts when you move.** By default the first story waits until you've moved ~100 ft, so it
  doesn't narrate your driveway. ("Don't wait, tell me something now" overrides it.)
- **Doesn't repeat itself.** Heard stories are kept in the browser's local storage and sent with
  each request. Subjects you've heard about score lower, and when one comes up again the narrator is
  told to take a different angle.
- **Low dead air.** Text streams from Claude and the voice starts on the first sentence.
- **Driving vs walking** is inferred from speed (or set manually). Walking looks closer
  (600 m vs 8 km) and favors the neighborhood and street-level detail.

## Running it

Needs Node 20+.

```bash
npm install
```

```bash
cp .env.example .env   # then add your ANTHROPIC_API_KEY (and optionally OPENAI_API_KEY)
```

```bash
npm run dev
```

Open http://localhost:5173. To try it without going anywhere, pick a **Simulate** route in
Settings (or open `http://localhost:5173/?sim=pch`). Routes include Highway 1 down to Big Sur,
Route 66 into Flagstaff, US 1 in New Jersey, and walks through Lower Manhattan and Boston's
Freedom Trail.

### On your phone

Browsers only allow GPS on HTTPS pages, so `http://<laptop-ip>:5173` won't work. The quickest fix
is a tunnel, for example:

```bash
npx cloudflared tunnel --url http://localhost:5173
```

then open the `https://….trycloudflare.com` URL it prints on your phone. For a permanent setup,
deploy anywhere that runs Node (`npm run build && npm start`, with the same environment variables).

## Tuning the experience

| What                                                                               | Where                                           |
| ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| The narrator's voice, rules and story structure                                    | `server/prompts.ts`                             |
| What gets picked: distance falloff, ahead/behind, repeat penalty, area weights     | `TUNING` in `server/select.ts`                  |
| Story length, pause between stories, style notes ("more humor", "kids in the car") | Settings panel in the app                       |
| Claude model and effort (lower effort = faster first sentence)                     | `JABBERJAW_MODEL`, `JABBERJAW_EFFORT` in `.env` |
| OpenAI voice and acting direction                                                  | `server/tts.ts`                                 |

Open **Under the hood** in the app to see the current position, speed, heading, the ranked
candidates with a breakdown of each score, and a **Tell** button to force any of them.

## Development

```bash
npm test        # scoring and parsing tests
```

```bash
npm run check   # typecheck
```

Layout: `server/` is the Node server (context gathering, scoring, prompts, Claude, TTS), `src/`
is the browser app (narration loop, speech, GPS/simulator, settings), and `shared/` holds types
and geo math used by both.

## Known limitations

- **Keep the screen on.** The app holds a wake lock, but mobile browsers suspend pages when the
  phone locks, and the device voice stops with them. A native app (or at least the OpenAI voice
  plus a media session) is the long-term fix.
- **Free public data sources.** Nominatim and Wikipedia are free but have usage policies
  (Nominatim allows about one request per second). That's fine for a prototype with a handful of
  users, not for a launch.
- **Facts come from Wikipedia intros plus the model's own knowledge.** The prompt asks for
  accuracy over color, but spot-check stories for places you know.
- **Needs a connection.** There's no offline mode or prefetching yet.
