import { describe, expect, it } from 'vitest';
import { type Chunk, chunkBeats, chunkNotes, Melody, MELODY_NOTES } from './score.ts';

/** The pitch classes of G Lydian, counted in semitones from C. */
const G_LYDIAN = [7, 9, 11, 1, 2, 4, 6];

/** A melody whose random walk always picks the same way. */
const steadyMelody = (pick: number) => new Melody(() => pick);

/** A chunk's bass notes, as [note number, starting beat, beats long]. */
const bassOf = (chunk: Chunk) =>
  chunkNotes(chunk, steadyMelody(0.5))
    .filter((note) => note.voice === 'bass')
    .map((note) => [note.midi, note.beat, note.beats]);

describe('the music', () => {
  it('keeps the melody in G Lydian, between G4 and B5', () => {
    expect(MELODY_NOTES.every((midi) => G_LYDIAN.includes(midi % 12))).toBe(true);
    expect(MELODY_NOTES[0]).toBe(67);
    expect(MELODY_NOTES.at(-1)).toBe(83);
  });

  it('plays the ground on the low G: a half note, then two quarter notes', () => {
    expect(bassOf('groundFirstHalf')).toEqual([[43, 0, 2]]);
    expect(bassOf('groundSecondHalf')).toEqual([
      [43, 0, 1],
      [43, 1, 1],
    ]);
  });

  it('leads into a story with G, E and then D, without the melody', () => {
    expect(chunkNotes('halfCadence', steadyMelody(0.5)).map((note) => [note.midi, note.beat, note.beats])).toEqual([
      [43, 0, 1.5],
      [52, 1.5, 0.5],
    ]);
    expect(bassOf('dominant')).toEqual([[50, 0, 1]]);
    expect(chunkBeats('dominant')).toBe(1);
  });

  it('plucks the D again, softly and alone, while it waits for the story to be heard', () => {
    const notes = chunkNotes('waiting', steadyMelody(0.5));
    expect(notes.map((note) => [note.voice, note.midi, note.beat, note.beats])).toEqual([['bass', 50, 0, 2]]);
    expect(notes[0].velocity).toBeLessThan(1);
    expect(chunkBeats('waiting')).toBe(2);
  });

  it('leads back out of a story with D and B, to the ground', () => {
    expect(bassOf('homecoming')).toEqual([
      [50, 0, 1.5],
      [47, 1.5, 0.5],
    ]);
  });

  it('plays the melody in sixteenth notes over the ground', () => {
    const melody = chunkNotes('groundSecondHalf', steadyMelody(0.5)).filter((note) => note.voice === 'melody');
    expect(melody.map((note) => note.beat)).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75]);
  });

  it('walks the melody a step or two at a time, and keeps it in range', () => {
    const melody = new Melody(Math.random);
    let last = melody.next();
    for (let note = 0; note < 2000; note++) {
      const next = melody.next();
      expect(Math.abs(MELODY_NOTES.indexOf(next) - MELODY_NOTES.indexOf(last))).toBeLessThanOrEqual(2);
      last = next;
    }
  });

  it('turns the melody back at the top of its range', () => {
    const climbing = steadyMelody(0.99);
    const notes = Array.from({ length: 20 }, () => climbing.next());
    expect(notes.every((midi) => MELODY_NOTES.includes(midi))).toBe(true);
    const highest = Math.max(...notes);
    expect(notes.slice(notes.indexOf(highest)).some((midi) => midi < highest)).toBe(true);
  });
});
