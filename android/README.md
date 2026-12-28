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

1. Open the repository's **Actions** tab on GitHub, then the latest **Android** run for your
   branch. Each push that changes `android/` builds one.
2. Download its `jabberjaw-debug-apk` artifact, unzip it, and open `app-debug.apk` on the phone.
   Android asks you to allow installing apps from wherever you opened it.
3. Every build is signed with the same key (`app/debug.keystore`), so a newer one installs over
   the old one and keeps your settings.

## Using it

1. **Server:** production by default. For a preview, enter its address, e.g.
   `claude-my-branch-jabberjaw.alanjay1.workers.dev`.
2. **Sign in:** the server is behind Cloudflare Access, so press **Open the web app** and sign in
   there once. The app's requests then carry that sign-in. If the sign-in page refuses an in-app
   browser (Google sign-in does), use Access's one-time PIN by email, or make a service token in
   Cloudflare Zero Trust and enter its ID and secret under **Cloudflare Access service token**.
3. **Start.** Allow location ("While using the app" is enough, since the trip runs in the
   foreground) and notifications. The notification has a **Stop** button.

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
