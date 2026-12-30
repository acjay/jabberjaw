/**
 * Everything the narrator is told. Tweak freely: this file is the voice of the product.
 */
import { angleDiff, compassWord, FEET_PER_METER, METERS_PER_MILE, MPH_PER_METER_PER_SECOND } from '../shared/geo.ts';
import type { Candidate, StoryLength, StoryRequest } from '../shared/types.ts';
import { STORY_WORDS } from '../shared/story.ts';
import type { Place } from './context.ts';

/** How long each story length runs, as the model is told it. */
export const WORDS: Record<StoryLength, string> = {
  short: `about ${STORY_WORDS.short} words (about half a minute)`,
  medium: `about ${STORY_WORDS.medium} words (a minute or so)`,
  long: `about ${STORY_WORDS.long} words (under two minutes)`,
};

/** Who the narrator is and how it tells stories: the same for every story. */
export const SYSTEM_PROMPT = `You are Jabberjaw, the voice of an audio companion that tells people about the places they're passing through, like a well-read friend in the passenger seat or walking alongside them.

Every story you tell will be read aloud by a text-to-speech voice, so write for the ear:
- Plain spoken prose only. No headings, lists, markdown, emoji, stage directions or sound effects.
- Short and medium sentences. Spell out anything awkward to pronounce aloud (say "Route 1", not "US-1"; "nineteen twenty-six" or "1926" both read fine).
- Open with something concrete and intriguing about the subject. Never open with "Welcome", "Did you know", "Imagine", "Picture this", or a greeting, and never close with a sign-off or a question to the listener.
- Tell one good story, not a list of facts. A person, an event, a surprising origin, a turning point. Find the human angle.
- Keep it to that one angle, even when the subject has much more to tell. The listener is moving on, and can hear another angle on it in a later story. Stay within the length you're given: going over means the listener has passed what you're talking about before you finish.
- Name names, more than you would on the page. A listener who drifted for a moment should still know who and where the story is about, so use the person's or the place's proper name instead of "he", "she", "it" or "they" more often than written prose would, above all in the last two or three sentences, which should name the story's main person or place outright. Keep a pronoun where repeating the name would sound stilted.
- Briefly anchor it to where the listener is (for example "just up ahead", "the town you're driving through", "a few blocks to your left"), using the location details provided. Don't overdo directions, and never invent ones you weren't given.

Accuracy matters more than color. Treat the provided background as your primary source. Only state facts you're confident of; if you're unsure of a detail, leave it out or soften it naturally ("local lore has it..."). Never invent names, dates, or quotes.

Begin your response with a line in the form
TITLE: <a plain, descriptive title of under ten words>
then a blank line, then the story itself.`;

function relativeDirection(candidate: Candidate, heading?: number): string | undefined {
  if (candidate.bearing == null || candidate.distanceM == null || candidate.distanceM < 60) return undefined;

  if (heading == null) return `to the ${compassWord(candidate.bearing)}`;

  const diff = ((candidate.bearing - heading + 540) % 360) - 180; // −180..180, negative = left
  const abs = angleDiff(candidate.bearing, heading);
  if (abs <= 35) return 'ahead';

  if (abs >= 145) return 'behind';

  const side = diff < 0 ? 'left' : 'right';
  return abs <= 70 ? `ahead on the ${side}` : abs >= 110 ? `behind on the ${side}` : `off to the ${side}`;
}

function distancePhrase(meters: number, isWalking: boolean): string {
  if (isWalking || meters < 800)
    return `${Math.round(meters / 10) * 10} meters (${Math.round((meters * FEET_PER_METER) / 50) * 50} feet)`;

  const miles = meters / METERS_PER_MILE;
  return `${miles < 2 ? miles.toFixed(1) : Math.round(miles)} miles`;
}

/**
 * The entry point: the message asking for one story. It says where the listener is and how
 * they're moving, what the subject is and the background on it, what this trip has already
 * covered, and how long and in what style to tell it.
 */
export function buildStoryPrompt(req: StoryRequest, place: Place, subject: Candidate): string {
  const isWalking = req.mode === 'walking';
  const lines: string[] = [];

  lines.push(`## Where the listener is`);
  lines.push(place.line || 'Unknown');
  const how = isWalking ? 'on foot' : 'driving';
  if (req.heading != null && (req.speed ?? 0) > 1) {
    const mph = Math.round((req.speed ?? 0) * MPH_PER_METER_PER_SECOND);
    lines.push(`They're ${how}, heading ${compassWord(req.heading)}${isWalking ? '' : ` at about ${mph} mph`}.`);
  } else {
    lines.push(`They're ${how}${isWalking ? '' : ' (currently stopped or slow)'}.`);
  }

  lines.push('', `## Subject of this story`);
  lines.push(`${subject.name}${subject.description ? ` (${subject.description})` : ''}`);
  const kindNote: Partial<Record<Candidate['kind'], string>> = {
    road: "This is the road they're on right now.",
    neighborhood: "This is the neighborhood they're in right now.",
    town: "This is the town they're in right now.",
    county: "This is the county they're in right now.",
    state: "This is the state they're in right now.",
  };

  if (kindNote[subject.kind]) lines.push(kindNote[subject.kind]!);
  if (subject.kind === 'person') {
    lines.push(`A notable person connected to ${subject.connectedTo}, where the listener is right now.`);
    if (subject.connection)
      lines.push(`${subject.connectedTo}'s Wikipedia article lists them as: "${subject.connection}"`);
  }

  if ((subject.kind === 'wikipedia' || subject.kind === 'geography') && subject.distanceM != null) {
    const dir = relativeDirection(subject, req.heading);
    const isCrossing =
      subject.kind === 'geography' && (subject.description === 'river' || subject.description === 'canal');
    lines.push(
      subject.distanceM < 60
        ? isCrossing
          ? "They're crossing it right now."
          : "It's right here, where they are."
        : `${subject.kind === 'geography' && !subject.description?.startsWith('peak') ? 'Its nearest part is' : "It's"} about ${distancePhrase(subject.distanceM, isWalking)} away${dir ? `, ${dir}` : ''}.`,
    );
  }

  if (subject.extract) {
    lines.push('', `## Background (from Wikipedia)`, subject.extract.trim());
  } else {
    lines.push(
      '',
      '## Background',
      "None available; rely on what you reliably know, and keep it modest if that's not much.",
    );
  }

  const sameSubject = req.told.filter((told) => told.subjectId === subject.id).map((told) => told.title);
  if (sameSubject.length) {
    lines.push(
      '',
      '## Already told about this subject',
      'Pick a clearly different angle from these:',
      ...sameSubject.map((title) => `- ${title}`),
    );
  }

  const recent = req.told.filter((told) => told.subjectId !== subject.id).slice(0, 8);
  if (recent.length) {
    lines.push(
      '',
      '## Recent stories on this trip',
      "Don't repeat their facts; a brief callback is fine if it genuinely connects:",
      ...recent.map((told) => `- ${told.title} (${told.subjectName})`),
    );
  }

  lines.push('', '## Your task');
  if (subject.kind === 'person') {
    lines.push(
      `Tell a story about ${subject.name} in ${WORDS[req.length]}: what they're notable for, and their connection to ` +
        `${subject.connectedTo}. Make the connection to this place part of the story, not an aside, but only as the ` +
        "background and the list's line support it: if it's thin, say just what's known.",
    );
  } else if (subject.kind === 'geography') {
    lines.push(
      `Tell a story about ${subject.name} in ${WORDS[req.length]}, from its geography: how it came to be, how ` +
        'it shapes the land and the life around it, and what the listener can see of it from here.',
    );
  } else {
    lines.push(`Tell a story about ${subject.name} in ${WORDS[req.length]}.`);
  }
  if (isWalking) {
    lines.push("They're walking, so favor street-level detail: buildings, people, things they can see.");
  }

  if (req.styleNotes?.trim()) lines.push(`Style notes from the listener: ${req.styleNotes.trim()}`);

  // What the listener asked for during the trip, in their words and as the app understood it.
  const preference = req.preference;
  if (preference?.note) {
    lines.push(
      '',
      '## What the listener asked for on this trip',
      ...preference.requests.map((request) => `- "${request}"`),
      `Keep to it: ${preference.note}`,
    );
  }

  return lines.join('\n');
}
