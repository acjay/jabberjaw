/**
 * The score of the interlude, the music between stories (src/music.ts, which plays it): what is
 * played, two beats at a time, without any Web Audio, so that it can be tested on its own.
 *
 * It is in G Lydian (G A B C# D E F#), in 4/4. The ground, in the bass, plays the low G of a
 * guitar as a half note and two quarter notes, bar after bar, while the melody wanders through the
 * scale in sixteenth notes above it. Into a story, the second half of a bar becomes a
 * dotted-quarter G and an eighth-note E, then a D on the downbeat, which is plucked again, softly,
 * every half bar until the story's voice is heard. Out of a story, a dotted-quarter D and an
 * eighth-note B lead back to the ground's G.
 */

/** The music's speed, in quarter-note beats a minute. */
export const TEMPO_BPM = 80;

/** MIDI note numbers: G2 is the low G of a guitar, about 98 Hz. */
const G2 = 43;
const B2 = 47;
const D3 = 50;
const E3 = 52;
const D5 = 74;

/** The pitch classes of G Lydian, counted in semitones from C: G A B C# D E F#. */
const G_LYDIAN = new Set([7, 9, 11, 1, 2, 4, 6]);

/** The melody's notes: G Lydian from G4 to B5, low to high. */
export const MELODY_NOTES: number[] = Array.from({ length: 84 - 67 }, (_, offset) => 67 + offset).filter((midi) =>
  G_LYDIAN.has(midi % 12),
);

/** How far, in scale steps, each melody note moves from the last, picked at random: mostly a step. */
const MELODY_STEPS = [-2, -1, -1, -1, 0, 1, 1, 1, 2];

/** The two voices: the ground in the bass, and the melody over it. */
export type Voice = 'bass' | 'melody';

/**
 * One note of a chunk: when it starts and how long it lasts, in beats from the chunk's start, and
 * how hard it is plucked, from 0 to 1 (1 when left out).
 */
export type Note = { voice: Voice; midi: number; beat: number; beats: number; velocity?: number };

/** How hard the D is plucked again while it waits for the story's voice: softly, so it stays in the background. */
const WAITING_VELOCITY = 0.55;

/**
 * A piece of the music, two beats long unless noted:
 * - `groundFirstHalf`, `groundSecondHalf`: the ground's two halves of a bar, with the melody;
 * - `halfCadence`: the second half of a bar, leading into a story;
 * - `dominant`: the D that the story starts on, one beat long;
 * - `waiting`: the D plucked again, softly, while the story's voice is still on its way;
 * - `homecoming`: the D and B after a story, leading back to the ground.
 */
export type Chunk = 'groundFirstHalf' | 'groundSecondHalf' | 'halfCadence' | 'dominant' | 'waiting' | 'homecoming';

/** How many beats a chunk lasts. */
export function chunkBeats(chunk: Chunk): number {
  return chunk === 'dominant' ? 1 : 2;
}

/**
 * The melody's random walk through `MELODY_NOTES`, which carries on from chunk to chunk. Takes the
 * random number source, so that tests can fix it.
 */
export class Melody {
  private index = MELODY_NOTES.indexOf(D5);

  constructor(private random: () => number = Math.random) {}

  /** The next note's MIDI number: a step or two from the last, turned back at the ends of its range. */
  next(): number {
    const step = MELODY_STEPS[Math.floor(this.random() * MELODY_STEPS.length)];
    let index = this.index + step;
    if (index < 0 || index >= MELODY_NOTES.length) index = this.index - step;
    this.index = Math.min(MELODY_NOTES.length - 1, Math.max(0, index));
    return MELODY_NOTES[this.index];
  }
}

/** The notes of one chunk, with the melody's next notes where it plays. */
export function chunkNotes(chunk: Chunk, melody: Melody): Note[] {
  const bass = (midi: number, beat: number, beats: number): Note => ({ voice: 'bass', midi, beat, beats });
  const sixteenths = (): Note[] =>
    Array.from({ length: 8 }, (_, index) => ({ voice: 'melody', midi: melody.next(), beat: index / 4, beats: 0.25 }));

  switch (chunk) {
    case 'groundFirstHalf':
      return [bass(G2, 0, 2), ...sixteenths()];
    case 'groundSecondHalf':
      return [bass(G2, 0, 1), bass(G2, 1, 1), ...sixteenths()];
    case 'halfCadence':
      return [bass(G2, 0, 1.5), bass(E3, 1.5, 0.5)];
    case 'dominant':
      return [bass(D3, 0, 1)];
    case 'waiting':
      return [{ ...bass(D3, 0, 2), velocity: WAITING_VELOCITY }];
    case 'homecoming':
      return [bass(D3, 0, 1.5), bass(B2, 1.5, 0.5)];
  }
}

/** The chunk that follows another, while the ground plays on. */
export function chunkAfter(chunk: Chunk): Chunk {
  return chunk === 'groundFirstHalf' ? 'groundSecondHalf' : 'groundFirstHalf';
}
