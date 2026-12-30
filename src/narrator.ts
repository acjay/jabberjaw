/**
 * Turns streamed story text into speech, chunk by chunk, so talking starts at the first sentence.
 *
 * Two engines:
 *  - "browser": the Web Speech API. Free, offline, voice quality depends on the device.
 *  - "server": OpenAI speech via /api/tts. Consistent and natural; costs a little per story.
 *
 * Both are driven through one queue we control ourselves (rather than the browser's own speech
 * queue), which sidesteps a pile of cross-browser pause/cancel bugs.
 *
 * Inside the Android app (native.ts), the app speaks each chunk instead: "browser" becomes the
 * phone's own voice, and "server" audio is fetched and played by the app, so both carry on with the
 * phone locked. The queue, the chunking and the pausing stay here.
 */

import { androidApp, nativeId, onNativeEvent } from './native.ts';
import { withExamples } from './regex.ts';
import type { VoiceSettings } from './voice.ts';

/** How often to check that the browser is still speaking (see `watchSpeech`). */
const SPEECH_CHECK_MS = 750;

/**
 * The smallest chunk, in characters, spoken in the browser's voice: 1, so every sentence is its own
 * chunk. Long utterances get cut off in some browsers, and speaking starts at the first sentence.
 */
const BROWSER_CHUNK_MIN_CHARS = 1;

/**
 * The smallest chunk, in characters, sent to the server for an OpenAI voice: a few sentences, since
 * each chunk is one request and longer pieces sound smoother. The server keeps audio by its text,
 * so the same story split the same way is not paid for twice.
 */
const SERVER_CHUNK_MIN_CHARS = 220;

/**
 * The smallest first chunk of a story, in characters, for an OpenAI voice: one sentence, so that
 * its audio is fetched as soon as the story's first sentence is written. The music between
 * stories plays on until that audio is ready (`whenReady`), so a longer first chunk would only
 * keep the listener waiting longer.
 */
const SERVER_FIRST_CHUNK_MIN_CHARS = 1;

type Chunk = {
  text: string;

  /** Server engine: the audio, fetched ahead of time. */
  audio?: Promise<string | undefined>;

  /** Server engine in the Android app: the id the app is fetching the audio under. */
  nativeId?: string;
};

/** The end of a sentence: its punctuation, any closing quotes or brackets, and the space after. */
const SENTENCE_END = withExamples(/[.!?…]["'”’)\]]*\s+/g, {
  matches: {
    'It stood. Then': '. ',
    'Really?" she asked': '?" ',
    '(It was rebuilt in 1932.) Later': '.) ',
  },
  // A decimal point isn't the end of a sentence, nor is a full stop with nothing after it yet.
  rejects: ['3.14 miles', 'The end.', 'no punctuation here'],
});

/**
 * The entry point. A story is told by `reset()`, then `push()` as text streams in, then `end()`;
 * `finished()` resolves once it has all been spoken. `pause()` and `resume()` work in between.
 */
export class Narrator {
  private queue: Chunk[] = [];
  private buffer = '';
  private isEnded = false;
  private isPlaying = false;
  private isPaused = false;

  /** Whether speech waits, with its chunks queued, for something else to finish first (`hold`). */
  private isHeld = false;
  private current?: Chunk;
  private generation = 0;
  private finishWaiters: (() => void)[] = [];
  private audio = new Audio();
  private fetches = new AbortController();
  private utterance?: SpeechSynthesisUtterance;

  /** The Android app, when this page runs inside it: it speaks the chunks instead (native.ts). */
  private android = androidApp();

  /** What to do when the Android app says the speech with this id is done. */
  private nativeDone = new Map<string, () => void>();

  /** How many chunks this story has queued so far, since the first is kept short. */
  private chunksQueued = 0;

  /** Whether the story's first chunk can be heard without waiting (`whenReady`), and who waits for it. */
  private isReady = false;
  private readyWaiters: (() => void)[] = [];

  /** The first chunk's id, while the Android app fetches its audio: its `speechReady` event makes the story ready. */
  private nativeReadyId?: string;

  /** The story being told, if it's kept: its speech's cost is kept with it. Cleared by reset(). */
  storyId?: string;

  constructor(public voice: VoiceSettings) {
    if (this.android) {
      onNativeEvent((event) => {
        if (event.type === 'speechReady' && event.id === this.nativeReadyId) {
          this.nativeReadyId = undefined;
          this.markReady();
        }

        if (event.type !== 'speechDone') return;

        const done = this.nativeDone.get(event.id);
        this.nativeDone.delete(event.id);
        done?.();
      });
    }
  }

  /** Call from a user gesture (the Start button) so mobile browsers allow audio later. */
  unlock() {
    // The Android app plays audio itself, and needs no gesture.
    if (this.android) return;

    speechSynthesis.cancel();
    speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(''), { volume: 0 }));

    // A tiny silent clip, so the <audio> element is blessed for later playback too.
    this.audio.src = silentWav();
    this.audio.play().catch(() => {});
  }

  /** Throw away whatever is queued or playing and get ready for a new story. */
  reset() {
    this.generation++;
    this.fetches.abort();
    this.fetches = new AbortController();
    this.queue = [];
    this.buffer = '';
    this.isEnded = false;
    this.isPlaying = false;
    this.isHeld = false;
    this.current = undefined;
    this.storyId = undefined;
    if (this.utterance) this.utterance.onend = this.utterance.onerror = null;
    this.utterance = undefined;
    this.nativeDone.clear();
    this.chunksQueued = 0;
    this.nativeReadyId = undefined;
    this.isReady = false;
    this.releaseReadyWaiters();
    if (this.android) this.android.stopSpeech();
    else speechSynthesis.cancel();
    this.audio.pause();
    this.resolveFinished();
  }

  /** Feed more story text as it streams in. */
  push(text: string) {
    this.buffer += text;

    let cut = 0;
    for (const sentenceEnd of this.buffer.matchAll(SENTENCE_END)) {
      const end = sentenceEnd.index! + sentenceEnd[0].length;
      const minChars =
        this.voice.engine === 'browser'
          ? BROWSER_CHUNK_MIN_CHARS
          : this.chunksQueued === 0
            ? SERVER_FIRST_CHUNK_MIN_CHARS
            : SERVER_CHUNK_MIN_CHARS;
      if (end - cut >= minChars) {
        this.enqueue(this.buffer.slice(cut, end));
        cut = end;
      }
    }

    this.buffer = this.buffer.slice(cut);
  }

  /** No more text is coming for this story. */
  end() {
    this.isEnded = true;
    if (this.buffer.trim()) this.enqueue(this.buffer);
    this.buffer = '';

    // A story with nothing to say has nothing to wait for.
    if (this.chunksQueued === 0) this.markReady();

    this.maybeFinished();
  }

  /** Speak something complete, e.g. the welcome message, or a kept story (`storyId`) played again. */
  say(text: string, storyId?: string): Promise<void> {
    this.reset();
    this.storyId = storyId;
    this.push(text);
    this.end();
    return this.finished();
  }

  /** Resolves when everything pushed so far has been spoken (or reset() is called). */
  finished(): Promise<void> {
    return new Promise((resolve) => {
      this.finishWaiters.push(resolve);
      this.maybeFinished();
    });
  }

  pause() {
    this.isPaused = true;
    if (this.android) {
      this.android.pauseSpeech();
    } else if (this.voice.engine === 'server') {
      this.audio.pause();
    } else if (this.current) {
      // Browser pause/resume is unreliable on mobile; cancel and restart the sentence instead.
      this.queue.unshift(this.current);
      this.current = undefined;
      this.generation++;
      this.isPlaying = false;
      speechSynthesis.cancel();
    }
  }

  resume() {
    this.isPaused = false;
    if (this.android) {
      this.android.resumeSpeech();
      if (!this.current) this.playNext();
    } else if (this.voice.engine === 'server' && this.current) this.audio.play().catch(() => {});
    else this.playNext();
  }

  /**
   * Resolves when the story's first words can be heard without waiting: as soon as they are
   * written, for a device voice, or once their audio has been fetched (or failed, when the device
   * voice says them instead), for an OpenAI voice. Also resolves on `reset()`. For the music
   * between stories, which plays on until then.
   */
  whenReady(): Promise<void> {
    if (this.isReady) return Promise.resolve();

    return new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  get isSpeaking() {
    return this.isPlaying;
  }

  /** Roughly how many words are still to be spoken: what's playing now, what's queued, and what's buffered. */
  get wordsLeft(): number {
    const texts = [this.current?.text ?? '', ...this.queue.map((chunk) => chunk.text), this.buffer];
    return texts.join(' ').split(/\s+/).filter(Boolean).length;
  }

  private enqueue(text: string) {
    text = text.trim();
    if (!text) return;

    const chunk: Chunk = { text };
    const isFirst = this.chunksQueued === 0;
    this.chunksQueued++;
    if (this.voice.engine === 'server' && this.android) {
      chunk.nativeId = nativeId();
      this.android.prepareServerSpeech(chunk.nativeId, text, this.voice.serverVoice, this.storyId ?? '');

      // From bridge version 3 the app says when the audio is fetched; an older one is not waited for.
      if (isFirst && this.android.version() >= 3) this.nativeReadyId = chunk.nativeId;
      else if (isFirst) this.markReady();
    } else if (this.voice.engine === 'server') {
      chunk.audio = this.fetchAudio(text);
      const gen = this.generation;
      if (isFirst) void chunk.audio.then(() => gen === this.generation && this.markReady());
    } else if (isFirst) {
      this.markReady();
    }

    this.queue.push(chunk);
    this.playNext();
  }

  private async fetchAudio(text: string): Promise<string | undefined> {
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: this.voice.serverVoice, storyId: this.storyId }),
        signal: this.fetches.signal,
      });

      if (!res.ok) throw new Error(`TTS ${res.status}`);

      return URL.createObjectURL(await res.blob());
    } catch (error) {
      if (!this.fetches.signal.aborted) console.warn('Server TTS failed; falling back to browser voice', error);
      return undefined;
    }
  }

  /**
   * Keeps the story's speech queued, without speaking, until the returned function is called:
   * for music to finish leading into the story. Cleared by `reset()`.
   */
  hold(): () => void {
    this.isHeld = true;
    const generation = this.generation;
    return () => {
      if (generation !== this.generation || !this.isHeld) return;

      this.isHeld = false;
      this.playNext();
    };
  }

  private async playNext() {
    if (this.isPlaying || this.isPaused || this.isHeld) return;

    const chunk = this.queue.shift();
    if (!chunk) return this.maybeFinished();

    this.isPlaying = true;
    this.current = chunk;
    const gen = this.generation;
    if (this.android) return this.playInApp(chunk, gen);

    const url = chunk.audio ? await chunk.audio : undefined;
    if (gen !== this.generation) return;

    let over = false;
    const done = () => {
      if (over || gen !== this.generation) return;

      over = true;
      if (url) URL.revokeObjectURL(url);
      this.isPlaying = false;
      this.current = undefined;
      this.playNext();
    };

    if (url) {
      this.audio.src = url;
      this.audio.onended = done;
      this.audio.onerror = done;
      if (!this.isPaused) this.audio.play().catch(done);
    } else {
      const utterance = new SpeechSynthesisUtterance(chunk.text);
      utterance.rate = this.voice.rate;
      const voice = speechSynthesis.getVoices().find((candidate) => candidate.voiceURI === this.voice.browserVoice);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }

      utterance.onend = done;
      utterance.onerror = done;

      // Held on to: Chrome can drop an utterance nothing refers to before its end event fires.
      this.utterance = utterance;
      speechSynthesis.speak(utterance);
      this.watchSpeech(gen, () => over, done);
    }
  }

  /** Has the Android app speak or play one chunk, then moves on to the next once it says it is done. */
  private playInApp(chunk: Chunk, gen: number) {
    const android = this.android!;
    const id = chunk.nativeId ?? nativeId();
    this.nativeDone.set(id, () => {
      if (gen !== this.generation) return;

      this.isPlaying = false;
      this.current = undefined;
      this.playNext();
    });

    if (chunk.nativeId) android.playServerSpeech(id, this.voice.rate);
    else android.speak(id, chunk.text, this.voice.rate);
  }

  private markReady() {
    this.isReady = true;
    this.releaseReadyWaiters();
  }

  private releaseReadyWaiters() {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    waiters.forEach((resolve) => resolve());
  }

  /**
   * Some browsers sometimes never send an utterance's end event: Chrome drops one spoken right after
   * cancel(), for one, without a word. Rather than wait forever, call it done once the browser has
   * been neither speaking nor about to for two checks in a row.
   */
  private watchSpeech(gen: number, isOver: () => boolean, done: () => void) {
    let quietChecks = 0;
    const timer = window.setInterval(() => {
      if (isOver() || gen !== this.generation) return window.clearInterval(timer);

      quietChecks = speechSynthesis.speaking || speechSynthesis.pending ? 0 : quietChecks + 1;
      if (quietChecks >= 2) {
        window.clearInterval(timer);
        done();
      }
    }, SPEECH_CHECK_MS);
  }

  private maybeFinished() {
    if (this.isEnded && !this.isPlaying && this.queue.length === 0) this.resolveFinished();
  }

  private resolveFinished() {
    const waiters = this.finishWaiters;
    this.finishWaiters = [];
    waiters.forEach((resolve) => resolve());
  }
}

/** A tenth of a second of silence as a WAV data URI. */
function silentWav(): string {
  const samples = 800; // 0.1 s at 8 kHz, 8-bit mono
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) =>
    [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 8000, true); // sample rate
  view.setUint32(28, 8000, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, samples, true);
  bytes.fill(128, 44); // 8-bit silence is the midpoint
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`;
}
