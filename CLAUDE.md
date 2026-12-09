# Notes for AI agents

> 🤖 **Agent-written.** This document was written by an AI agent.

Jabberjaw tells podcast-style stories about the places you're passing, by car or on foot. See the
README for how it works. `legacy/` is the original implementation, kept for reference only: don't
change or build it.

## Project settings

The shared workflow (below) refers to these.

- **Preview URL:** `https://<branch>-jabberjaw.alanjay1.workers.dev`
- **Screenshots repository:** `acjay/jabberjaw-screenshots`
- **Default branch:** `main`
- **Build:** `npm run build`, or `npx vite build --outDir <dir>`. **Serve a build:** `npx vite preview --outDir <dir> --port <port>`. Both run the Worker too, in Cloudflare's runtime.
- **Format:** `npm run format`. **Type-check:** `npm run check`. **Test:** `npm test`

## Working on Jabberjaw

- **It's a Cloudflare Worker plus a single-page app.** `server/worker.ts` handles `/api/*`, and everything else is the app in `src/`. After changing `wrangler.jsonc`, run `npm run types`.
- **`/api/inspect` tries the server's steps by hand** (`server/inspect.ts`): each endpoint takes its inputs in the URL and answers with JSON. When a step gains inputs or a new step is added, add them there too, so it stays testable from a browser.

## Code style

- **Document each module's main entry points:** what they do, what they take, and how they fail.
- **Blank lines:** before every comment (unless it opens a block), after every early `return`, `continue`, `break` or `throw`, and between logical chunks of code.
- **No single-letter names**, not even in a lambda or a `catch`: name a variable for what it holds, e.g. `candidate`, `error`, `fraction`.
- **Prefer `type` to `interface`**, e.g. `type Fix = LatLon & { … }` rather than `interface Fix extends LatLon`.

## Shared workflow

This project follows the workflow shared across projects, from [acjay/devops](https://github.com/acjay/devops), copied into `.claude/` by its sync script:

@.claude/devops/WORKFLOW.md
