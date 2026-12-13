/**
 * What to speak of the plain-text story /api/playground/story streams: a few lines on the subject, a
 * blank line, an optional "━━━━ title ━━━━" line, the story, then a "[Cost: …]" line, which isn't spoken. Used by the "Read it aloud"
 * page (src/listen.ts).
 */
import { withExamples } from './regex.ts';

/** The title line that opens the story, and the blank line after it. */
const TITLE_LINE = withExamples(/^━+ (?<title>.*?) ━+\n\n/, {
  matches: { "━━━━ The Bridge That Almost Wasn't ━━━━\n\nBefore": { title: "The Bridge That Almost Wasn't" } },

  // Not yet whole, or not a title at all.
  rejects: ['━━━━ The Bridge That', 'Before the bridge opened, ━━━━ came later\n\n'],
});

/** Where the line saying what the story cost starts. */
const COST_LINE = '\n[Cost: ';

/**
 * The entry point: the part of the stream received so far that should be spoken, the title as a
 * sentence of its own, then the story, leaving out the subject lines. Undefined until that can
 * be told apart: before the subject lines end, and while a title is still arriving. It only ever
 * grows as more arrives, so the caller can speak whatever is new since last time.
 */
export function spokenText(received: string): string | undefined {
  const storyStart = received.indexOf('\n\n');
  if (storyStart < 0) return undefined;

  const rest = received.slice(storyStart + 2);
  const costLine = rest.indexOf(COST_LINE);
  const story = costLine >= 0 ? rest.slice(0, costLine) : rest;
  if (!story) return undefined;

  const title = TITLE_LINE.exec(story);
  if (title?.groups) return `${title.groups.title}.\n\n${story.slice(title[0].length)}`;

  // A title that hasn't finished arriving.
  if (story.startsWith('━')) return undefined;

  return story;
}
