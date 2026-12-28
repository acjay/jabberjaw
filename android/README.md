# Jabberjaw for Android

> 🤖 **Agent-written.** This document was written by an AI agent.

A small native app that does live mode: it follows your GPS and tells stories about where you
are, like the web app's **Live** mode, but it keeps going with the phone locked and in your
pocket, since it runs as a foreground service.

Everything about the stories comes from a Jabberjaw server: what's nearby, which subject is
picked, the prompt, Claude, the OpenAI voices and the saved trips. The app only reads GPS, asks
the server for a story, speaks it and repeats. So any change to the server, and any branch's
preview build, works in the app without rebuilding it: type the preview's address into
**Server**.

## Getting it on your phone

Open **https://jabberjaw.alanjay1.workers.dev/api/android.apk** on the phone, sign in if asked, and
open the download. Android asks you to allow installing apps from your browser the first time.
That's the latest build of `main`. For a branch's build, add `?branch=<branch>`, e.g.
`?branch=claude/my-branch`.

Each build has a number, shown at the bottom of the app's screen, and installs over the one
before, keeping your settings, since every build is signed with the same key
(`app/debug.keystore`).

The build is also kept on each GitHub Actions run of the **Android** workflow, as the
`jabberjaw-debug-apk` artifact.

### Setting up the download (once)

GitHub Actions puts each push's build in the R2 bucket `jabberjaw-audio`, under
`downloads/android/`, where `/api/android.apk` serves it from. It needs two repository secrets
(GitHub: **Settings** → **Secrets and variables** → **Actions**):

- `CLOUDFLARE_ACCOUNT_ID`: your account's ID, shown on the Cloudflare dashboard's home page.
- `CLOUDFLARE_API_TOKEN`: a token that can write to R2. In the Cloudflare dashboard: **My Profile**
  → **API Tokens** → **Create Token** → **Create Custom Token**, with the permission **Account** →
  **Workers R2 Storage** → **Edit**, for your account.

Without them, the build is still made and kept on the run, but not uploaded.

## Using it

1. **Server:** production by default. For a preview, enter its address, e.g.
   `claude-my-branch-jabberjaw.alanjay1.workers.dev`.
2. **Start.** The first time, and whenever the sign-in has run out, the app opens Cloudflare
   Access's sign-in page: enter your email address, then the code it emails you. It closes by
   itself once you're signed in; press **Start** again. (Google sign-in refuses an in-app browser,
   so use the emailed code. Or make a service token in Cloudflare Zero Trust and enter its ID and
   secret under **Cloudflare Access service token**.)
3. **Allow** location ("While using the app" is enough, since the trip runs in the foreground) and
   notifications. The notification has a **Stop** button.

If your daily limit runs out, the trip stops and says so (docs/hosting.md, "Letting other people
try it").

The voice can be the phone's own, or an OpenAI voice if the server has an OpenAI key. Trips are
kept on the server when it keeps them, so they show in the web app's **Past trips**.

## Building it yourself

Open `android/` in Android Studio, or with the Android SDK installed run:

```bash
./gradlew testDebugUnitTest assembleDebug
```

The APK lands in `app/build/outputs/apk/debug/`.

## What's shared with the web app

- **The server's API:** `/api/story` (the same request and NDJSON stream), `/api/tts`,
  `/api/capabilities` and, where the server has them, `/api/trips`.
- **The same rules for speaking:** stories are split into sentences, and grouped into longer
  pieces for the OpenAI voice, as `src/narrator.ts` does (`Text.kt`).
- **Not shared:** the app has its own simpler loop. It doesn't yet ask for the next story early,
  aim it ahead, or keep a list of what it told beyond the last 300 subjects.
