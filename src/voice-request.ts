/**
 * Hearing a listener's request by voice, with the browser's own speech recognition (the Web Speech
 * API, https://developer.mozilla.org/docs/Web/API/SpeechRecognition): Chrome and Safari have it,
 * Firefox and Android's web view do not.
 *
 * The entry points are `canHearRequests`, which says whether this browser can, and
 * `hearRequest`, which listens for one utterance and resolves with what was said. It rejects with
 * a sentence to show when nothing was heard or the microphone was refused.
 */
import { androidApp } from './native.ts';

/** The part of the browser's SpeechRecognition that this uses: TypeScript's DOM types leave the constructor out. */
type Recognition = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};

type RecognitionConstructor = new () => Recognition;

/** The browser's recognizer, under its standard name or Chrome's prefixed one. */
function recognizer(): RecognitionConstructor | undefined {
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };

  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** Whether a request can be spoken here. Not in the Android app: its web view has no recognizer that works. */
export function canHearRequests(): boolean {
  return !androidApp() && !!recognizer();
}

/** Listens for one request, and resolves with what was said. Stops listening when `signal` aborts. */
export function hearRequest(signal?: AbortSignal): Promise<string> {
  const Recognizer = recognizer();
  if (!Recognizer) return Promise.reject(new Error("This browser can't hear requests. Type it instead."));

  return new Promise((resolve, reject) => {
    const recognition = new Recognizer();
    recognition.lang = navigator.language || 'en-US';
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
