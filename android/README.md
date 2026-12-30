# Jabberjaw for Android

> 🤖 **Agent-written.** This document was written by an AI agent.

The Jabberjaw web app, in an app that keeps it going with the phone locked and in your pocket.

The app opens the web app from a Jabberjaw server, fresh on each launch, and shows nothing else:
signing in, Live and Test mode, Past trips and the settings are all the web app's. So any change
to the web app or the server, and any branch's preview build, works in the app without
rebuilding it. The app only lends the web app what a web page cannot do with the screen off,
through a bridge (`Bridge.kt`, and `src/native.ts` on the web app's side):

- **GPS,** which keeps coming while the phone is locked;
- **speech,** in the phone's own voice or as an OpenAI voice's audio from `/api/tts`, since the
  app's web view has no speech of its own;
- **timers** for the pauses between stories, since a web page's timers slow to a crawl with the
  screen off;
- **the trip's notification,** with Pause, Skip, Ask and Stop, which runs as a foreground service
  and so keeps the app, and the trip, running;
- **a media session,** which shows the trip in Android Auto, on the lock screen and to headset
  buttons;
- **speech recognition,** for spoken requests ("more about old factories"), since the web view has
  none.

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

1. **Sign in:** the first time, and whenever the sign-in has run out, the app shows Cloudflare
   Access's sign-in page. Enter your email address, then the code it emails you. (Google sign-in
   refuses an in-app browser, so use the emailed code.)
2. **Start** a trip in Live mode, and **allow** location ("While using the app" is enough, since
   the trip runs in the foreground) and notifications. The notification has **Pause**, **Skip**,
   **Ask** and **Stop**.
3. **Ask for something,** e.g. "more about old factories, fewer people": press **Speak** under the
   trip's controls (the first time, allow the microphone), or **Ask** on the notification or in
   the car, and say it. The narrator pauses while you speak, then says back what it understood.
4. **Leave it running:** Back puts the app in the background rather than closing it, so as not to
   end a trip. Swiping it away from the recent apps ends the trip.

## In the car (Android Auto)

Jabberjaw shows in Android Auto as a media app. Its player shows the story being told, with
**Pause**, **Skip** and **Ask**; its one item, **Tell me about where I am**, starts a trip. "Hey
Google, play more about rivers on Jabberjaw" starts a trip with that request, if one isn't going.

- **Start on the phone first.** The trip runs in the app's screen, so open Jabberjaw on the phone
  before you drive. If it isn't open, the car says so: Android doesn't let an app open its own
  screen from the background.
- **Allow the microphone once** (press **Speak** on the phone), so that **Ask** works in the car.
- **Sideloaded apps are hidden in Android Auto** until you allow them: in the Android Auto
  settings on the phone, tap the version number repeatedly to turn on developer settings, then in
  its menu choose **Developer settings** and turn on **Unknown sources**. An app installed from
  Google Play wouldn't need this.

**Another server,** such as a branch's preview: open **Settings** in the web app, then **Use
another server**, and enter its address, e.g. `claude-my-branch-jabberjaw.alanjay1.workers.dev`.
The app also asks when it cannot reach the server.

If your daily limit runs out, the trip stops and says so (docs/hosting.md, "Letting other people
try it").

## Building it yourself

Open `android/` in Android Studio, or with the Android SDK installed run:

```bash
./gradlew testDebugUnitTest assembleDebug
```

The APK lands in `app/build/outputs/apk/debug/`.

## How it fits with the web app

- **Everything but the bridge is the web app's,** so most changes need no new build of the app.
- **The bridge is the contract:** the methods the web app calls and the events the app sends are
  listed in `src/native.ts`, and implemented in `Bridge.kt`. Testers update the app far less often
  than the web app is deployed, so the web app must keep working with every build still installed:
  add a method only with a check of `version()`, and never change what an existing one means.
- **Only the server's pages may use the bridge,** so that the sign-in pages, or any other site the
  web view opens, cannot read the phone's location.
- **The trip lives in the web view,** so the app keeps its one screen alive for as long as a trip
  runs: it handles rotation itself, and never pauses the web view.
