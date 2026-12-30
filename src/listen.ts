/**
 * The "Read it aloud" page (listen.html, served at /listen): tells the story that
 * /api/playground/story would, for the inputs in this page's URL, and speaks it with the app's
 * narrator as it streams in. It lets the narrator and both voices be tried from a browser, before
 * the app is there to drive them.
 *
 * Only the title and the story are spoken, not the lines on the subject (src/listen-text.ts).
 * A failed request shows its error on the page.
 */
import { fetchCapabilities } from './responses.ts';
import { spokenText } from './listen-text.ts';
import { Narrator } from './narrator.ts';
import { DEFAULT_SERVER_VOICE } from './voice.ts';

const voiceSelect = document.getElementById('voice') as HTMLSelectElement;
const startButton = document.getElementById('start') as HTMLButtonElement;
const pauseButton = document.getElementById('pause') as HTMLButtonElement;
const status = document.getElementById('status')!;
const storyView = document.getElementById('story')!;

const narrator = new Narrator({ engine: 'browser', rate: 1, serverVoice: DEFAULT_SERVER_VOICE });
let storyRequest: AbortController | undefined;

// Offer the OpenAI voices when the Worker has a key for them.
fetchCapabilities()
  .then(({ voice }) => {
    if (!voice.server) return;

    for (const serverVoice of voice.serverVoices) voiceSelect.add(new Option(`OpenAI: ${serverVoice}`, serverVoice));

    // The app's default voice, as in Settings.
    if (voice.serverVoices.includes(DEFAULT_SERVER_VOICE)) voiceSelect.value = DEFAULT_SERVER_VOICE;
  })
  .catch(() => {});

document.getElementById('controls')!.addEventListener('submit', (event) => {
  event.preventDefault();

  // Unlocking audio has to happen here, in the click, for mobile browsers to allow it later.
  narrator.unlock();
  void tellAloud();
});

pauseButton.addEventListener('click', () => {
  if (pauseButton.textContent === 'Pause') {
    narrator.pause();
    pauseButton.textContent = 'Resume';
  } else {
    narrator.resume();
    pauseButton.textContent = 'Pause';
  }
});

/** Asks for the story, shows it as it arrives, and feeds the spoken part to the narrator. */
async function tellAloud() {
  storyRequest?.abort();
  storyRequest = new AbortController();

  const choice = voiceSelect.value;
  narrator.voice =
    choice === 'browser'
      ? { ...narrator.voice, engine: 'browser' }
      : { ...narrator.voice, engine: 'server', serverVoice: choice };
  narrator.reset();

  storyView.textContent = '';
  status.textContent = 'Asking Claude…';
  startButton.disabled = true;
  pauseButton.disabled = false;
  pauseButton.textContent = 'Pause';

  try {
    const response = await fetch(`/api/playground/story${location.search}`, { signal: storyRequest.signal });
    if (!response.ok || !response.body) {
      status.textContent = `The story failed: ${response.status} ${await response.text()}`;

      return;
    }

    status.textContent = 'Telling…';
    await streamInto(response.body);
    narrator.end();
    await narrator.finished();
    status.textContent = 'Done.';
  } catch (error) {
    if (storyRequest.signal.aborted) return;

    status.textContent = `The story failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    startButton.disabled = false;
    pauseButton.disabled = true;
  }
}

/** Shows the stream as it arrives, and passes the narrator whatever new there is to speak. */
async function streamInto(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let received = '';
  let spokenLength = 0;

  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    received += decoder.decode(chunk, { stream: true });
    storyView.textContent = received;

    const spoken = spokenText(received);
    if (spoken === undefined) continue;

    narrator.push(spoken.slice(spokenLength));
    spokenLength = spoken.length;
  }
}
