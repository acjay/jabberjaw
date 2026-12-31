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
 * - **Into a story** (a half cadence): once the story's first words are ready to be heard, on the
 *   third and fourth beats of a bar, the two quarter-note Gs become a dotted-quarter G and an
 *   eighth-note E, the melody stops, and a D on the next downbeat rings for a beat. Then the story
 *   starts. Waiting for the words, on the ground, means there is no silence before a story for
 *   them to fall into: over Bluetooth and car audio, the start of a sound after silence is often
 *   cut off.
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

/**
 * How far from now the first note is scheduled, when the music starts or comes back after a
 * story, in seconds: a moment, so that the note is not already late when the audio thread gets it.
 */
const START_DELAY_S = 0.1;

/** How far from now the music picks up after the scheduler wakes up late, in seconds. */
const CATCH_UP_DELAY_S = 0.05;

/** The music's loudness, from 0 to 1, overall and for each voice: well under the narrator's voice. */
const MASTER_GAIN = 0.35;
const VOICE_GAIN: Record<Voice, number> = { bass: 0.55, melody: 0.32 };

/** The tone: frequencies above this, in hertz, are softened, for a mellow sound. */
const TONE_CUTOFF_HZ = 1500;

/** How sharply the tone filter turns at its cutoff: low, for a gentle roll-off with no peak. */
const TONE_Q = 0.5;

/** The reverb: how long its made-up room rings, in seconds, and how loud it is next to the dry sound. */
const REVERB_S = 2.2;
const REVERB_GAIN = 0.3;
const DRY_GAIN = 0.85;

/** How sharply the made-up room's ringing dies away: its loudness falls as the remaining time to this power. */
const REVERB_DECAY_POWER = 3;

/** How long a plucked string rings before it has faded by 60 dB, in seconds, and how long its sample is. */
const RING_S = 2.5;
const SAMPLE_S = 3;

/** How quickly a note fades once the next note in its voice takes over, in seconds (a time constant). */
const RELEASE_S = 0.06;

/** How long after it starts to fade a cut-short note is stopped, in seconds: by then it is silent. */
const RELEASE_STOP_S = RELEASE_S * 8;

/** How long the D before a story rings on after the story starts, and how slowly it then fades, in seconds. */
const DOMINANT_TAIL_S = 1.2;
const DOMINANT_RELEASE_S = RELEASE_S * 4;

/**
 * The longest the ground waits for a story to be ready, in seconds, before leading into it
 * anyway: the story's audio may never come, e.g. when its fetch hangs.
 */
const READY_TIMEOUT_S = 20;

/** How soon a scheduled chunk may still be called off for the half cadence, in seconds from now. */
const CALL_OFF_MARGIN_S = 0.1;

/** How long the music takes to fade out when it stops, in seconds. */
const FADE_OUT_S = 0.4;

/** How many times the pluck's burst of noise is smoothed: more is a softer, rounder pluck. */
const PLUCK_SMOOTHING_PASSES = 8;

/** How long a pluck takes to reach full loudness, in seconds: long enough not to click or snap. */
const PLUCK_EASE_IN_S = 0.008;

/**
 * How much of a sample, and of each of its two neighbors, goes into it when it is smoothed. The
 * weights add up to 1, so smoothing takes away the high frequencies without making it louder.
 */
const SMOOTHING_SELF = 0.5;
const SMOOTHING_NEIGHBOR = 0.25;

/** The A above middle C, by which MIDI note numbers are tuned: its number, and its frequency in hertz. */
const A4_MIDI = 69;
const A4_HZ = 440;

/**
 * Where the music is: not playing, playing the ground, playing the ground while a story gets
 * ready, heading into a story, or holding while a story is told.
 */
type State = 'off' | 'ground' | 'awaiting' | 'introducing' | 'holding';

/** A note that has been scheduled, which can be cut short or called off. */
type PlayedNote = { voice: Voice; gain: GainNode; source: AudioBufferSourceNode };

/** A chunk that has been scheduled: which it is, when it starts on the audio clock, and its notes. */
type ScheduledChunk = { chunk: Chunk; startsAt: number; beats: number; notes: PlayedNote[] };

/** A plucked string's sound, and how fast to play it to get the note's exact pitch. */
type Pluck = { buffer: AudioBuffer; playbackRate: number };

/**
 * The interlude's player. `unlock()` from a tap, so the browser allows sound; then `play()` starts
 * the ground, `introduce()` plays the half cadence once the story is ready and resolves when it
 * may start, `returnHome()` plays the way back into the ground after a story, and `stop()` fades
 * it out. `pause()` and `resume()` hold it where it is.
 *
 * Without Web Audio, it is silent, and `introduce()` resolves at once.
 */
export class Interlude {
  private context?: AudioContext;

  /** Where every note goes: through the overall volume, the tone filter, and the reverb, to the speakers. */
  private output?: GainNode;

  /** Each note's plucked string, by MIDI note number, made the first time it is played. */
  private plucks = new Map<number, Pluck>();

  private state: State = 'off';

  /** Stops the scheduler (`schedule`) when the music stops. */
  private loop?: AbortController;

  private melody = new Melody();

  /** The next chunk to schedule, and when it starts on the audio clock. */
  private nextChunk: Chunk = 'groundFirstHalf';
  private nextChunkAt = 0;

  /** The last note scheduled in each voice, which the next note in that voice cuts short. */
  private lastNote: Partial<Record<Voice, PlayedNote>> = {};

  /** The chunks scheduled and not yet over, so that the half cadence can take the place of ones not yet heard. */
  private scheduled: ScheduledChunk[] = [];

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

    this.output = this.connectOutput(context);
    this.lastNote = {};
    this.scheduled = [];

    this.state = 'ground';
    this.nextChunk = 'groundFirstHalf';
    this.nextChunkAt = context.currentTime + START_DELAY_S;
    this.loop = new AbortController();
    void this.schedule(context, this.loop.signal);
  }

  /**
   * Leads into a story once `isReady` resolves, when its first words can be heard without delay:
   * the ground plays on until then, then the half cadence takes the next third beat, and the D
   * follows. Resolves on the beat after the D, when the story should start; at once if the music
   * is not playing; or when `signal` aborts.
   */
  introduce(signal: AbortSignal, isReady: Promise<void>): Promise<void> {
    if (this.state === 'off' || this.state === 'holding' || signal.aborted) return Promise.resolve();

    this.state = 'awaiting';

    // Lead into the story when it is ready, or after READY_TIMEOUT_S if it never is.
    const readyOrTooLong = Promise.race([isReady, sleep(READY_TIMEOUT_S * 1000, signal)]);
    void readyOrTooLong.then(() => this.cadenceSoon());

    // `scheduleNextChunk` resolves this a beat after the D (`resolveIntro`).
    return new Promise<void>((resolve) => {
      this.introWaiters.push(resolve);
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }

  /** After a story: the D and B that lead back to the ground. Nothing if the music is already on the ground. */
  returnHome() {
    const context = this.context;
    if (!context || this.state === 'off') return;

    // A story that never started, e.g. one skipped while the music led into it: the ground plays on.
    if (this.state === 'awaiting' || this.state === 'introducing') {
      this.state = 'ground';
      this.resolveIntro();
      return;
    }

    if (this.state !== 'holding') return;

    // The scheduler wakes up again now that the state is `ground`, and starts with the homecoming.
    this.state = 'ground';
    this.nextChunk = 'homecoming';
    this.nextChunkAt = Math.max(this.nextChunkAt, context.currentTime + START_DELAY_S);
  }

  /** Holds the music where it is, notes scheduled ahead and all, by holding the audio clock. */
  pause() {
    void this.context?.suspend();
  }

  /** Carries on from where `pause()` held the music. */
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

    // Fade the whole output, which reaches silence within FADE_OUT_S, then let go of it, and with
    // it every note still scheduled.
    output.gain.setTargetAtTime(0, context.currentTime, FADE_OUT_S / 3);
    setTimeout(() => output.disconnect(), FADE_OUT_S * 2 * 1000);
  }

  /**
   * Builds the path every note goes through, and returns its start: the overall volume, then the
   * tone filter, then the speakers, both directly and through the reverb.
   */
  private connectOutput(context: AudioContext): GainNode {
    const tone = context.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = TONE_CUTOFF_HZ;
    tone.Q.value = TONE_Q;

    // The dry sound, straight to the speakers.
    const dry = context.createGain();
    dry.gain.value = DRY_GAIN;
    tone.connect(dry).connect(context.destination);

    // The reverb: the same sound, played through the made-up room's ringing.
    const room = context.createConvolver();
    room.buffer = this.reverb ??= roomResponse(context);

    const wet = context.createGain();
    wet.gain.value = REVERB_GAIN;
    tone.connect(room).connect(wet).connect(context.destination);

    const output = context.createGain();
    output.gain.value = MASTER_GAIN;
    output.connect(tone);
    return output;
  }

  /**
   * The scheduler: every TICK_MS, until stopped, schedules the chunks that start within
   * LOOKAHEAD_S. While a story is told (`holding`), it schedules nothing, and picks up again when
   * `returnHome()` changes the state.
   */
  private async schedule(context: AudioContext, signal: AbortSignal) {
    while (!signal.aborted) {
      const now = context.currentTime;

      // Woken later than the look-ahead covers, e.g. with timers held up while the screen was off:
      // pick up from now rather than play everything missed at once.
      if (this.nextChunkAt < now) this.nextChunkAt = now + CATCH_UP_DELAY_S;

      this.forgetFinishedChunks(now);
      while (this.state !== 'off' && this.state !== 'holding' && this.nextChunkAt < context.currentTime + LOOKAHEAD_S) {
        this.scheduleNextChunk(context);
      }

      await sleep(TICK_MS, signal);
    }
  }

  /**
   * Starts the lead into a story, once the story is ready to be heard.
   *
   * The half cadence replaces the second half of a bar (beats 3 and 4). Notes are scheduled up to
   * `LOOKAHEAD_S` ahead, so by the time the story is ready, the next second half of a bar is
   * usually already scheduled as ordinary ground. Rather than wait until after it, which would
   * keep the listener waiting up to a few seconds more, this calls off that second half and
   * everything scheduled after it, none of which has been heard yet, and has the cadence start in
   * its place.
   *
   * When no second half is scheduled yet, there is nothing to call off: `scheduleNextChunk` turns
   * the next one into the cadence when its turn comes, because the state is now `introducing`.
   */
  private cadenceSoon() {
    const context = this.context;
    if (!context || this.state !== 'awaiting') return;

    this.state = 'introducing';

    // Only chunks still to come can be called off.
    const now = context.currentTime;
    this.forgetFinishedChunks(now);

    // The first second half of a bar that has not started yet, with a moment to spare, so that
    // none of its notes is already sounding when it is called off.
    const firstReplaced = this.scheduled.findIndex(
      (chunk) => chunk.chunk === 'groundSecondHalf' && chunk.startsAt > now + CALL_OFF_MARGIN_S,
    );
    if (firstReplaced < 0) return;

    // Call off that chunk and every one after it: their notes never play.
    const calledOff = this.scheduled.splice(firstReplaced);
    for (const note of calledOff.flatMap((chunk) => chunk.notes)) {
      note.source.stop();
      note.gain.disconnect();
    }

    // In each voice, the next note cuts short the last one scheduled (`playNote`). That was a
    // called-off note, so point it at the last note that will still play instead: the cadence's G
    // then cuts short the bass note sounding before it.
    const kept = this.scheduled.flatMap((chunk) => chunk.notes);
    this.lastNote = {
      bass: kept.filter((note) => note.voice === 'bass').at(-1),
      melody: kept.filter((note) => note.voice === 'melody').at(-1),
    };

    // The cadence is scheduled next, starting where the called-off chunk would have.
    this.nextChunk = 'halfCadence';
    this.nextChunkAt = calledOff[0].startsAt;
  }

  /** Drops the chunks that have finished playing from `scheduled`. */
  private forgetFinishedChunks(now: number) {
    this.scheduled = this.scheduled.filter((chunk) => chunk.startsAt + chunk.beats * BEAT_S > now);
  }

  /**
   * Schedules the next chunk's notes, at `nextChunkAt`, then works out which chunk comes after
   * it. While leading into a story, the ground's second half of a bar becomes the half cadence,
   * which the D follows. After the D, the music holds while the story is told, and `introduce()`
   * resolves a beat later, when the story starts.
   */
  private scheduleNextChunk(context: AudioContext) {
    const isIntroducing = this.state === 'introducing';
    const chunk = this.nextChunk === 'groundSecondHalf' && isIntroducing ? 'halfCadence' : this.nextChunk;
    const startsAt = this.nextChunkAt;
    const notes = chunkNotes(chunk, this.melody).flatMap((note) => this.playNote(context, note, startsAt) ?? []);
    this.scheduled.push({ chunk, startsAt, beats: chunkBeats(chunk), notes });

    this.nextChunkAt = startsAt + chunkBeats(chunk) * BEAT_S;
    switch (chunk) {
      case 'halfCadence':
        this.nextChunk = 'dominant';
        break;
      case 'dominant':
        this.holdForStory(context);
        break;
      default:
        this.nextChunk = chunkAfter(chunk);
    }
  }

  /**
   * After the D: stops scheduling while the story is told, and lets `introduce()` resolve when the
   * story should start, a beat after the D (now `nextChunkAt`). The D rings on a little under the
   * story's first words, then fades.
   */
  private holdForStory(context: AudioContext) {
    const storyStartsAt = this.nextChunkAt;
    this.state = 'holding';
    this.nextChunk = 'groundFirstHalf';
    this.lastNote.bass?.gain.gain.setTargetAtTime(0, storyStartsAt + DOMINANT_TAIL_S, DOMINANT_RELEASE_S);

    const untilStoryMs = (storyStartsAt - context.currentTime) * 1000;
    void sleep(untilStoryMs, this.loop!.signal).then(() => this.resolveIntro());
  }

  /** Schedules one plucked note, cutting short the note before it in the same voice. */
  private playNote(context: AudioContext, note: Note, chunkStartsAt: number): PlayedNote | undefined {
    const output = this.output;
    if (!output) return undefined;

    // The note's string, played through its voice's volume.
    const startsAt = chunkStartsAt + note.beat * BEAT_S;
    const { buffer, playbackRate } = this.pluck(context, note.midi);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;

    const gain = context.createGain();
    gain.gain.value = VOICE_GAIN[note.voice];
    source.connect(gain).connect(output);

    // A string stops ringing when the same voice plays its next note, as a guitarist's finger would stop it.
    const previous = this.lastNote[note.voice];
    if (previous) {
      previous.gain.gain.setTargetAtTime(0, startsAt, RELEASE_S);
      previous.source.stop(startsAt + RELEASE_STOP_S);
    }

    source.start(startsAt);
    source.stop(startsAt + SAMPLE_S);

    const played = { voice: note.voice, gain, source };
    this.lastNote[note.voice] = played;
    return played;
  }

  /** A plucked string for this note, made once and then reused. */
  private pluck(context: AudioContext, midi: number): Pluck {
    let pluck = this.plucks.get(midi);
    if (!pluck) {
      pluck = pluckString(context, A4_HZ * 2 ** ((midi - A4_MIDI) / 12));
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
 * A plucked string at `frequency`, by the Karplus-Strong method: a burst of noise one period long
 * (`softPluck`), then the same period played over and over, a little quieter and softer each time
 * round, as a real string's vibration dies away and loses its upper harmonics.
 *
 * The period is a whole number of samples, so the sample comes out slightly off pitch; it is
 * played at `playbackRate` to bring it exactly to `frequency`.
 */
export function pluckString(context: BaseAudioContext, frequency: number): Pluck {
  const sampleRate = context.sampleRate;
  const period = Math.max(2, Math.round(sampleRate / frequency));
  const playbackRate = (period * frequency) / sampleRate;

  // How much each trip round the string keeps, so that it fades by 60 dB (to a thousandth of its
  // loudness) over RING_S.
  const periodsInRing = (sampleRate * RING_S) / period;
  const keptPerPeriod = 10 ** (-3 / periodsInRing);

  const length = Math.floor(sampleRate * SAMPLE_S);
  const samples = new Float32Array(length);
  samples.set(softPluck(period));
  for (let index = period; index < length; index++) {
    // The sample one period back, smoothed with its neighbors, which takes away the twang. The
    // neighbors sit evenly either side of it, so the pitch stays exact.
    const before = index > period ? samples[index - period - 1] : 0;
    const after = samples[index - period + 1];
    const smoothed =
      SMOOTHING_NEIGHBOR * before + SMOOTHING_SELF * samples[index - period] + SMOOTHING_NEIGHBOR * after;
    samples[index] = keptPerPeriod * smoothed;
  }

  // Loudest at 1, and eased in over a few milliseconds so the pluck does not click.
  const peak = samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0) || 1;
  const easeInSamples = Math.floor(sampleRate * PLUCK_EASE_IN_S);
  for (let index = 0; index < length; index++) {
    samples[index] = (samples[index] / peak) * Math.min(1, index / easeInSamples);
  }

  const buffer = context.createBuffer(1, length, sampleRate);
  buffer.copyToChannel(samples, 0);
  return { buffer, playbackRate };
}

/**
 * The start of a plucked string, one period long: random noise, smoothed many times over so that
 * it sounds like the flesh of a thumb rather than a pick, and centered on zero so the string does
 * not thump.
 */
function softPluck(period: number): Float32Array {
  let burst = Float32Array.from({ length: period }, () => Math.random() * 2 - 1);
  for (let pass = 0; pass < PLUCK_SMOOTHING_PASSES; pass++) {
    // Each sample with its neighbors, wrapping round at the ends, since the burst repeats.
    burst = burst.map(
      (sample, index) =>
        SMOOTHING_NEIGHBOR * burst[(index + period - 1) % period] +
        SMOOTHING_SELF * sample +
        SMOOTHING_NEIGHBOR * burst[(index + 1) % period],
    );
  }

  const mean = burst.reduce((sum, sample) => sum + sample, 0) / period;
  return burst.map((sample) => sample - mean);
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
      const remaining = 1 - index / length;
      samples[index] = (Math.random() * 2 - 1) * remaining ** REVERB_DECAY_POWER;
    }
  }

  return room;
}
