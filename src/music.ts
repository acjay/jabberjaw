/**
 * The interlude: soft, made-up music that plays between stories, so that the pause after one
 * story reads as the app thinking rather than as dead air, and a thread of music runs through a
 * trip. It is synthesized in the browser with Web Audio, as a guitar plucked softly with the flesh
 * of the thumb, so it needs no audio files.
 *
 * ## The music
 *
 * It is in G Lydian (G A B C# D E F#), at `TEMPO_BPM`, in 4/4, in two voices:
 *
 * - **The ground,** in the bass, on the low G of a guitar: a half note and two quarter notes, bar
 *   after bar. Over it, **the melody** wanders through the scale in sixteenth notes, an octave and
 *   more higher, a step or two at a time.
 * - **Into a story** (a half cadence): on the third and fourth beats of a bar, the two quarter-note
 *   Gs become a dotted-quarter G and an eighth-note E, the melody stops, and a D on the next
 *   downbeat rings for a beat. Then the story starts. Until its voice is heard (`wordsStarted`),
 *   the D is plucked again, softly, every half bar, so there is never silence before a story:
 *   over Bluetooth and car audio, the start of a sound after silence is often cut off.
 * - **Out of a story:** a dotted-quarter D and an eighth-note B lead back to the ground's G on the
 *   downbeat, and the melody starts again.
 *
 * ## Design decisions
 *
 * - **What is played (`chunkNotes`, in score.ts) is apart from how it is played (`Interlude`),** so the music can
 *   be tested without Web Audio. It is decided two beats at a time ("chunks"), so that a story can
 *   start within a bar or so of being ready.
 * - **Notes are scheduled ahead, on the audio clock,** a few seconds at a time, so the music
 *   stays in time when the page's timers are slowed, as they are when the screen is off. In the
 *   Android app, the waits between scheduling use the app's own timers (native.ts). When the
 *   scheduler wakes later than that anyway, it skips what it missed rather than playing it all at
 *   once.
 * - **The plucks are Karplus-Strong strings:** a burst of smoothed noise, fed back through a delay
 *   one period long, which softens the string a little more each time round. Smoothing the burst
 *   makes the pluck soft, like a thumb rather than a pick, and softening the loop takes away the
 *   twang.
 * - **A light reverb,** from a made-up room: an impulse response of fading noise, mixed in under the
 *   dry sound.
 */
import { sleep } from './native.ts';
import { type Chunk, chunkAfter, chunkBeats, chunkNotes, Melody, type Note, TEMPO_BPM, type Voice } from './score.ts';

/** How long a beat lasts, in seconds. */
const BEAT_S = 60 / TEMPO_BPM;

/** How far ahead of the audio clock notes are scheduled, in seconds: longer than a slowed timer's wait. */
const LOOKAHEAD_S = 3;

/** How often the scheduler looks for notes to schedule, in milliseconds. */
const TICK_MS = 250;

/** The music's loudness, from 0 to 1, overall and for each voice: well under the narrator's voice. */
const MASTER_GAIN = 0.35;
const VOICE_GAIN: Record<Voice, number> = { bass: 0.55, melody: 0.32 };

/** The tone: frequencies above this, in hertz, are softened, for a mellow sound. */
const TONE_CUTOFF_HZ = 1500;

/** The reverb: how long its made-up room rings, in seconds, and how loud it is next to the dry sound. */
const REVERB_S = 2.2;
const REVERB_GAIN = 0.3;
const DRY_GAIN = 0.85;

/** How long a plucked string rings before it has faded by 60 dB, in seconds, and how long its sample is. */
const RING_S = 2.5;
const SAMPLE_S = 3;

/** How quickly a note fades once the next note in its voice takes over, in seconds (a time constant). */
const RELEASE_S = 0.06;

/** How long the D before a story rings on after the story's voice is heard, in seconds. */
const DOMINANT_TAIL_S = 1.2;

/** How long the music takes to fade out when it stops, in seconds. */
const FADE_OUT_S = 0.4;

/** How many times the pluck's burst of noise is smoothed: more is a softer, rounder pluck. */
const PLUCK_SMOOTHING_PASSES = 8;

/** How long a pluck takes to reach full loudness, in seconds: long enough not to click or snap. */
const PLUCK_EASE_IN_S = 0.008;

/**
 * Where the music is: not playing, playing the ground, heading into a story, waiting on the D for
 * the story's voice, or holding while a story is told.
 */
type State = 'off' | 'ground' | 'introducing' | 'waiting' | 'holding';

/**
 * The interlude's player. `unlock()` from a tap, so the browser allows sound; then `play()` starts
 * the ground, `introduce()` plays the half cadence and resolves when a story may start,
 * `wordsStarted()` lets the D fade once the story's voice is heard, `returnHome()` plays the way
 * back into the ground after a story, and `stop()` fades it out.
 * `pause()` and `resume()` hold it where it is.
 *
 * Without Web Audio, it is silent, and `introduce()` resolves at once.
 */
export class Interlude {
  private context?: AudioContext;
  private output?: GainNode;
  private plucks = new Map<number, { buffer: AudioBuffer; playbackRate: number }>();
  private state: State = 'off';
  private loop?: AbortController;
  private melody = new Melody();

  /** The next chunk to schedule, and when it starts on the audio clock. */
  private nextChunk: Chunk = 'groundFirstHalf';
  private nextChunkAt = 0;

  /** The last note scheduled in each voice, which the next note in that voice cuts short. */
  private lastNote: Partial<Record<Voice, { gain: GainNode; source: AudioBufferSourceNode }>> = {};

  /** The soft Ds scheduled while waiting for the story's voice, when they start, to call off the ones not yet heard. */
  private waitingNotes: { gain: GainNode; source: AudioBufferSourceNode; startsAt: number }[] = [];

  /** The D that leads into a story, which rings on under the soft Ds, if any, that follow it. */
  private dominantNote?: { gain: GainNode; source: AudioBufferSourceNode };

  /** The made-up room's ringing, made once. */
  private reverb?: AudioBuffer;

  /** Called once the music has led into a story. */
  private introWaiters: (() => void)[] = [];

  /** Call from a tap (the Start button): browsers only allow sound that starts from one. */
  unlock() {
    if (typeof AudioContext === 'undefined') return;

    this.context ??= new AudioContext();
    void this.context.resume();
  }

  /** Starts the ground, if the music is not already playing. */
  play() {
    const context = this.context;
    if (!context || this.state !== 'off') return;

    // The notes go through the tone filter, then to the speakers both directly and through the reverb.
    const tone = context.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = TONE_CUTOFF_HZ;
    tone.Q.value = 0.5;
    const dry = context.createGain();
    dry.gain.value = DRY_GAIN;
    tone.connect(dry).connect(context.destination);
    const room = context.createConvolver();
    room.buffer = this.reverb ??= roomResponse(context);
    const wet = context.createGain();
    wet.gain.value = REVERB_GAIN;
    tone.connect(room).connect(wet).connect(context.destination);

    this.output = context.createGain();
    this.output.gain.value = MASTER_GAIN;
    this.output.connect(tone);
    this.lastNote = {};

    this.state = 'ground';
    this.nextChunk = 'groundFirstHalf';
    this.nextChunkAt = context.currentTime + 0.1;
    this.loop = new AbortController();
    void this.schedule(this.loop.signal);
  }

  /**
   * Leads into a story: the half cadence on the next third beat that is not yet scheduled, then
   * the D. Resolves on the beat after the D, when the story should start, or at once if the
   * music is not playing, or when `signal` aborts.
   */
  introduce(signal: AbortSignal): Promise<void> {
    if (this.state === 'off' || this.state === 'holding' || signal.aborted) return Promise.resolve();

    this.state = 'introducing';
    return new Promise<void>((resolve) => {
      this.introWaiters.push(resolve);
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }

  /**
   * The story's voice is heard: the D stops being plucked again, and fades under the first words.
   * Nothing unless the music is waiting for it.
   */
  wordsStarted() {
    const context = this.context;
    if (!context || this.state !== 'waiting') return;

    this.state = 'holding';
    this.callOffWaiting(context);
  }

  /** After a story: the D and B that lead back to the ground. Nothing if the music is already on the ground. */
  returnHome() {
    const context = this.context;
    if (!context || this.state === 'off') return;

    // A story that never started, e.g. one skipped while the music led into it.
    if (this.state === 'introducing') {
      this.state = 'ground';
      this.resolveIntro();
      return;
    }

    if (this.state !== 'holding' && this.state !== 'waiting') return;

    // A story whose voice never came, e.g. one that failed: stop waiting for it.
    if (this.state === 'waiting') this.callOffWaiting(context);

    this.state = 'ground';
    this.nextChunk = 'homecoming';
    this.nextChunkAt = Math.max(this.nextChunkAt, context.currentTime + 0.1);
  }

  pause() {
    void this.context?.suspend();
  }

  resume() {
    void this.context?.resume();
  }

  /** Fades the music out. */
  stop() {
    this.state = 'off';
    this.loop?.abort();
    this.resolveIntro();

    const context = this.context;
    const output = this.output;
    this.output = undefined;
    if (!context || !output) return;

    output.gain.setTargetAtTime(0, context.currentTime, FADE_OUT_S / 3);
    setTimeout(() => output.disconnect(), FADE_OUT_S * 2000);
  }

  /** Schedules chunks as their time comes near, until stopped. */
  private async schedule(signal: AbortSignal) {
    while (!signal.aborted) {
      const context = this.context!;

      // Woken later than the look-ahead covers, e.g. with timers held up while the screen was off:
      // pick up from now rather than play everything missed at once.
      if (this.nextChunkAt < context.currentTime) this.nextChunkAt = context.currentTime + 0.05;

      while (this.state !== 'off' && this.state !== 'holding' && this.nextChunkAt < context.currentTime + LOOKAHEAD_S) {
        this.scheduleNextChunk(context);
      }

      await sleep(TICK_MS, signal);
    }
  }

  private scheduleNextChunk(context: AudioContext) {
    const isIntroducing = this.state === 'introducing';
    const chunk = this.nextChunk === 'groundSecondHalf' && isIntroducing ? 'halfCadence' : this.nextChunk;
    const startsAt = this.nextChunkAt;
    for (const note of chunkNotes(chunk, this.melody)) {
      // The soft Ds ring on over each other, so that one called off cuts nothing short.
      const played = this.playNote(context, note, startsAt, chunk === 'waiting');
      if (played && chunk === 'waiting') this.waitingNotes.push({ ...played, startsAt: startsAt + note.beat * BEAT_S });
      if (played && chunk === 'dominant') this.dominantNote = played;
    }

    this.nextChunkAt = startsAt + chunkBeats(chunk) * BEAT_S;
    if (chunk === 'halfCadence') {
      this.nextChunk = 'dominant';
    } else if (chunk === 'dominant') {
      // The story may start a beat after the D; until its voice is heard, the D is plucked again, softly.
      this.state = 'waiting';
      this.nextChunk = 'waiting';
      const untilStory = (this.nextChunkAt - context.currentTime) * 1000;
      void sleep(untilStory, this.loop!.signal).then(() => this.resolveIntro());
    } else if (chunk === 'waiting') {
      this.nextChunk = 'waiting';
    } else {
      this.nextChunk = chunkAfter(chunk);
    }
  }

  /**
   * Calls off the soft Ds scheduled but not yet heard, now that the story's voice is (or will not
   * be). The D sounding now is left to fade, and the music picks up where the first one called
   * off would have started.
   */
  private callOffWaiting(context: AudioContext) {
    const now = context.currentTime;
    const heard = this.waitingNotes.filter((note) => note.startsAt <= now);
    const unheard = this.waitingNotes.filter((note) => note.startsAt > now);
    for (const note of unheard) {
      note.source.stop();
      note.gain.disconnect();
    }

    // The Ds still ringing fade a little after the story's first words.
    for (const note of [this.dominantNote, ...heard]) {
      note?.gain.gain.setTargetAtTime(0, now + DOMINANT_TAIL_S, RELEASE_S * 4);
    }

    if (unheard.length) this.nextChunkAt = Math.min(this.nextChunkAt, unheard[0].startsAt);
    this.waitingNotes = [];
    this.nextChunk = 'groundFirstHalf';
  }

  /**
   * Schedules one plucked note, cutting short the note before it in the same voice, unless
   * `shouldLetRing`, when it plays over whatever is ringing and leaves it be.
   */
  private playNote(
    context: AudioContext,
    note: Note,
    chunkStartsAt: number,
    shouldLetRing = false,
  ): { gain: GainNode; source: AudioBufferSourceNode } | undefined {
    const output = this.output;
    if (!output) return undefined;

    const startsAt = chunkStartsAt + note.beat * BEAT_S;
    const { buffer, playbackRate } = this.pluck(context, note.midi);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    const gain = context.createGain();
    gain.gain.value = VOICE_GAIN[note.voice] * (note.velocity ?? 1);
    source.connect(gain).connect(output);

    const previous = shouldLetRing ? undefined : this.lastNote[note.voice];
    if (previous) {
      previous.gain.gain.setTargetAtTime(0, startsAt, RELEASE_S);
      previous.source.stop(startsAt + RELEASE_S * 8);
    }

    source.start(startsAt);
    source.stop(startsAt + SAMPLE_S);
    if (!shouldLetRing) this.lastNote[note.voice] = { gain, source };
    return { gain, source };
  }

  /** A plucked string for this note, made once and then reused. */
  private pluck(context: AudioContext, midi: number): { buffer: AudioBuffer; playbackRate: number } {
    let pluck = this.plucks.get(midi);
    if (!pluck) {
      pluck = pluckString(context, 440 * 2 ** ((midi - 69) / 12));
      this.plucks.set(midi, pluck);
    }

    return pluck;
  }

  private resolveIntro() {
    const waiters = this.introWaiters;
    this.introWaiters = [];
    waiters.forEach((resolve) => resolve());
  }
}

/**
 * A plucked string at `frequency`, by the Karplus-Strong method: a burst of noise one period long,
 * smoothed so the pluck is soft, then fed back through a delay of one period, averaged and
 * slightly damped each time round. The delay is a whole number of samples, so the sample is played
 * at `playbackRate` to bring it exactly to `frequency`.
 */
export function pluckString(
  context: BaseAudioContext,
  frequency: number,
): { buffer: AudioBuffer; playbackRate: number } {
  const sampleRate = context.sampleRate;
  const period = Math.max(2, Math.round(sampleRate / frequency));
  const playbackRate = (period * frequency) / sampleRate;

  // The pluck: noise, smoothed many times over (a soft thumb, not a pick), without any offset from zero.
  let burst = Float32Array.from({ length: period }, () => Math.random() * 2 - 1);
  for (let pass = 0; pass < PLUCK_SMOOTHING_PASSES; pass++) {
    burst = burst.map(
      (sample, index) =>
        0.25 * burst[(index + period - 1) % period] + 0.5 * sample + 0.25 * burst[(index + 1) % period],
    );
  }
  const mean = burst.reduce((sum, sample) => sum + sample, 0) / period;

  // Each time round the loop, the string loses enough to fade by 60 dB over RING_S, and is softened
  // by averaging each sample with its neighbors, centered so the pitch stays exact: its upper
  // harmonics, the twang, die away well before the note does.
  const lossPerPeriod = 10 ** ((-3 * period) / (sampleRate * RING_S));
  const length = Math.floor(sampleRate * SAMPLE_S);
  const samples = new Float32Array(length);
  for (let index = 0; index < length; index++) {
    if (index < period) {
      samples[index] = burst[index] - mean;
      continue;
    }

    const before = index > period ? samples[index - period - 1] : 0;
    const after = samples[index - period + 1];
    samples[index] = lossPerPeriod * (0.25 * before + 0.5 * samples[index - period] + 0.25 * after);
  }

  // Loudest at 1, and eased in over a few milliseconds so the pluck does not click.
  const peak = samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0) || 1;
  const easeIn = Math.floor(sampleRate * PLUCK_EASE_IN_S);
  for (let index = 0; index < length; index++) samples[index] = (samples[index] / peak) * Math.min(1, index / easeIn);

  const buffer = context.createBuffer(1, length, sampleRate);
  buffer.copyToChannel(samples, 0);
  return { buffer, playbackRate };
}

/**
 * The ringing of a made-up room, for the reverb: two channels of noise, fading away over
 * `REVERB_S`, a little differently in each ear so the sound spreads.
 */
function roomResponse(context: BaseAudioContext): AudioBuffer {
  const length = Math.floor(context.sampleRate * REVERB_S);
  const room = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const samples = room.getChannelData(channel);
    for (let index = 0; index < length; index++) {
      const fraction = index / length;
      samples[index] = (Math.random() * 2 - 1) * (1 - fraction) ** 3;
    }
  }

  return room;
}
