/**
 * Hearing a listener's request by voice: in the Android app, with the phone's speech recognizer
 * through the bridge (bridge version 2 and later); in a browser, with its own speech recognition
 * (the Web Speech API, https://developer.mozilla.org/docs/Web/API/SpeechRecognition), which Chrome
 * and Safari have and Firefox and Android's web view do not.
 *
 * The entry points are `canHearRequests`, which says whether this browser can, and
 * `hearRequest`, which listens for one utterance and resolves with what was said. It rejects with
 * a sentence to show when nothing was heard or the microphone was refused.
 */
import { androidApp, androidHearing, nativeId, onNativeEvent } from './native.ts';

/**
 * The part of the browser's SpeechRecognition that this uses, declared here rather than taken from
 * the DOM's types, which leave the constructor out and which the tests, run without a DOM, lack.
 */
type Recognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};

type RecognitionConstructor = new () => Recognition;

/** The browser's recognizer, under its standard name or Chrome's prefixed one. */
function recognizer(): RecognitionConstructor | undefined {
  const scope = ((globalThis as { window?: unknown }).window ?? {}) as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };

  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/**
 * Whether a request can be spoken here: in an Android app new enough to hear it, or a browser with
 * speech recognition. An older Android app's web view has no recognizer that works.
 */
export function canHearRequests(): boolean {
  if (androidApp()) return !!androidHearing();

  return !!recognizer();
}

/** Listens for one request, and resolves with what was said. Stops listening when `signal` aborts. */
export function hearRequest(signal?: AbortSignal): Promise<string> {
  const android = androidHearing();
  if (android) return hearInApp(android.hearRequest.bind(android));

  const Recognizer = recognizer();
  if (!Recognizer) return Promise.reject(new Error("This browser can't hear requests. Type it instead."));

  return new Promise((resolve, reject) => {
    const recognition = new Recognizer();
    recognition.lang = (globalThis as { navigator?: { language?: string } }).navigator?.language || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    let heard = '';

    recognition.onresult = (event) => {
      heard = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? '')
        .join(' ')
        .trim();
    };
    recognition.onerror = (event) => {
      const message =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'The microphone was turned down. Allow it, or type your request.'
          : event.error === 'no-speech'
            ? "I didn't hear anything. Try again."
            : `Couldn't hear that (${event.error}).`;
      reject(new Error(message));
    };
    recognition.onend = () => (heard ? resolve(heard) : reject(new Error("I didn't hear anything. Try again.")));
    signal?.addEventListener('abort', () => recognition.abort(), { once: true });
    recognition.start();
  });
}

/** Hears a request through the Android app: it answers with a `heard` or `heardError` event. */
function hearInApp(hear: (id: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = nativeId();
    const stopListening = onNativeEvent((event) => {
      if (event.type === 'heard' && event.id === id) {
        stopListening();
        resolve(event.text);
      } else if (event.type === 'heardError' && event.id === id) {
        stopListening();
        reject(new Error(event.message));
      }
    });
    hear(id);
  });
}
