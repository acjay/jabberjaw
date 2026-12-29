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

- **It's a Cloudflare Worker plus a single-page app.** `server/worker.ts` handles `/api/*`, and everything else is the app in `src/`: React components (`src/App.tsx`) drawing the state of a `Trip` (`src/trip.ts`), which runs the narration loop. Keep the loop's logic in `Trip`, out of the components. After changing `wrangler.jsonc`, run `npm run types`.
- **`android/` is an Android app that runs the web app** in a web view (Kotlin, built by `.github/workflows/android.yml`, since a cloud session has no Android SDK). It lends the web app GPS, speech, timers and a notification that keep working with the phone locked, through a bridge: `src/native.ts` on the web side, `Bridge.kt` on the app's. Installed apps lag behind the web app, so keep every bridge method and event working as it does; add new ones behind a check of the bridge's `version()`.
- **Keys:** the ones listed in `.dev.vars.example`. In Cloudflare, set them on both the **Production** and **Previews Base** tabs (`docs/hosting.md`).
- **A cloud session usually can't reach Wikipedia or OpenStreetMap, and has no Claude key,** so check the story flow against mocks (see the shared workflow): point the URLs in `server/context.ts`, and `baseURL` on the Anthropic client in `server/story.ts`, at a local mock, with a placeholder key in `.dev.vars`.
- **Driving the app in a headless browser:**
  - Open it with `?sim=<route id>` (routes are in `src/routes.ts`) to travel a simulated route instead of using GPS.
  - Headless Chromium has no voices, so a story never finishes speaking. Stub `speechSynthesis` with an init script whose `speak()` calls `onend` after a short delay.
- **Story quality can only be judged with real calls.** Say in the pull request when a change to prompts or scoring wasn't tried against Claude and the live data sources.
- **Test mode's trips preview the stories along a whole route** (`src/TripPlanner.tsx`, under the map in `src/TripMode.tsx`, with its timing in `src/trip-plan.ts`), for judging story content in places you can't travel to. Keep its planning in `trip-plan.ts`, out of the components.
- **`/api/playground` is the playground, for trying the API by hand:** Swagger UI over the OpenAPI spec at `/api/openapi.json`, generated from each route's Zod schemas (`server/api.ts`, with the steps' endpoints in `server/playground.ts` and shared schemas in `server/schemas.ts`). Declare every route with `createRoute`, so it validates its inputs and shows up in the explorer. When a step gains inputs or a new step is added, add them to its playground endpoint too, so it stays testable from a browser.
- **Name booleans for what they say,** with `is` or `are` (`isTrip`, `isPaused`), or `has`, `was`, `can` or `should` where `is` reads awkwardly (`hasArrived`, `shouldWaitForMovement`). Functions that answer yes or no too (`isFirstVisit()`). Database columns, and the capability fields the Android app reads (`voice.server`, `history`), keep their names.

## Shared workflow

This project follows the workflow shared across projects, from [acjay/devops](https://github.com/acjay/devops), copied into `.claude/` by its sync script:

@.claude/devops/WORKFLOW.md
