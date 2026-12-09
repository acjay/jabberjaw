# Notes for AI agents

> 🤖 **Agent-written.** This document was written by an AI agent.

Jabberjaw tells podcast-style stories about the places you're passing, by car or on foot. See the
README for how it works and where the experience is tuned (`server/prompts.ts`, `TUNING` in
`server/select.ts`). `legacy/` is the original implementation, kept for reference only: don't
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
- **Keys are secrets:** `.dev.vars` locally (see `.dev.vars.example`), and the Worker's secrets in Cloudflare. Never commit them.
- **A cloud session usually can't reach Wikipedia or OpenStreetMap, and has no Claude key.** To check the story flow end to end anyway, run a local mock of the three services, point the Worker at it temporarily (the URLs in `server/context.ts`, and `baseURL` on the Anthropic client in `server/story.ts`), and put a placeholder key in `.dev.vars`. Revert all three before committing, and say in the pull request what was mocked.
- **Driving the app in a headless browser:**
  - Open it with `?sim=<route id>` (routes are in `src/routes.ts`) to travel a simulated route instead of using GPS.
  - Headless Chromium has no voices, so a story never finishes speaking. Stub `speechSynthesis` with an init script whose `speak()` calls `onend` after a short delay.
- **Story quality can only be judged with real calls.** Say in the pull request when a change to prompts or scoring wasn't tried against Claude and the live data sources.
- **`/api/inspect` is the API explorer:** Swagger UI over the OpenAPI spec at `/api/openapi.json`, generated from each route's Zod schemas (`server/api.ts`, with the steps' endpoints in `server/inspect.ts` and shared schemas in `server/schemas.ts`). Declare every route with `createRoute`, so it validates its inputs and shows up in the explorer. When a step gains inputs or a new step is added, add them to its inspect endpoint too, so it stays testable from a browser.

## Code style

- **Document each module's main entry points:** what they do, what they take, and how they fail.
- **Blank lines:** before every comment (unless it opens a block), after every early `return`, `continue`, `break` or `throw`, and between logical chunks of code.
- **No single-letter names**, not even in a lambda or a `catch`: name a variable for what it holds, e.g. `candidate`, `error`, `fraction`.
- **Prefer `type` to `interface`**, e.g. `type Fix = LatLon & { … }` rather than `interface Fix extends LatLon`.

## Shared workflow

This project follows the workflow shared across projects, from [acjay/devops](https://github.com/acjay/devops), copied into `.claude/` by its sync script:

@.claude/devops/WORKFLOW.md
