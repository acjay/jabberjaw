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
