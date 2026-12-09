# Jabberjaw

> 🤖 **Agent-written.** This document was written by an AI agent.

A podcast-style companion that tells you stories about the places you're passing, whether you're
driving or on foot. Open it in a phone browser, press **Start**, and go.

This is the proof-of-concept web app: the goal is to get the _experience_ right and make it easy
to tweak. The original Deno/Danet backend and Kiro specs live in [`legacy/`](legacy/) for reference.

## Running it

It's hosted on Cloudflare Workers: production at https://jabberjaw.alanjay1.workers.dev, and a
preview build for every branch. Setup, secrets and costs are in [`docs/hosting.md`](docs/hosting.md).

To run it locally (Node 22):

```bash
npm install
```

```bash
npm run dev
```

and open http://localhost:5173.

## Trying the server's steps by hand

Open **`/api/inspect`** (e.g. http://localhost:5173/api/inspect, or on a preview build) for a page
of forms and examples. Each answers with readable JSON, and its URL holds the inputs, so you can
edit it to try another place, or keep it as a link:

- `/api/inspect/surroundings?at=36.3715,-121.9018&radius=2000`: what's around a point, the road,
  town, county and state, and the Wikipedia articles nearby, as the candidates the narrator could
  talk about. Each candidate links to its background.
- `/api/inspect/scores?at=36.3715,-121.9018&mode=driving&heading=180`: how those candidates score
  for a traveler, best first, with each score's breakdown. Add `speed` (meters a second), `told`
  (candidate ids already heard), or `jitter=on` for the app's randomness. Handy while changing
  `TUNING` in `server/select.ts`.
- `/api/inspect/prompt?at=36.3715,-121.9018&heading=180&length=short`: exactly what Claude would
  be asked for a story about the top pick, or the candidate given as `id`, as plain text, without
  asking it. Takes the same inputs as `scores`, plus `length` and `style`. Handy while changing
  `server/prompts.ts`.
- `/api/inspect/story?at=36.3715,-121.9018&heading=180&length=short`: the story itself. It asks
  Claude, as the app would, and shows the story as plain text as it's written. Takes the same
  inputs as `prompt`. Unlike the other steps, it costs a call to Claude.
- `/listen?at=36.3715,-121.9018&heading=180&length=short` (**Read it aloud** on the inspect page):
  the same story, spoken as it's written by the app's narrator, in the browser's voice or an
  OpenAI voice. A page rather than JSON, since it plays sound.
- `/api/inspect/background?title=Bixby Creek Bridge`: the Wikipedia intro a story would be
  grounded in.

## Development

```bash
npm test
```

```bash
npm run check   # typecheck
```

```bash
npm run format
```

Layout: `server/` is the Cloudflare Worker, `src/` is the browser app, and `shared/` holds code
used by both.
