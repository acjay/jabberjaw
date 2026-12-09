/**
 * What to speak of the plain-text story /api/playground/story streams: a few lines on the subject, a
 * blank line, an optional "━━━━ title ━━━━" line, then the story. Used by the "Read it aloud"
 * page (src/listen.ts).
 */
import { withExamples } from './regex.ts';

/** The title line that opens the story, and the blank line after it. */
const TITLE_LINE = withExamples(/^━+ (?<title>.*?) ━+\n\n/, {
  matches: { "━━━━ The Bridge That Almost Wasn't ━━━━\n\nBefore": { title: "The Bridge That Almost Wasn't" } },

  // Not yet whole, or not a title at all.
  rejects: ['━━━━ The Bridge That', 'Before the bridge opened, ━━━━ came later\n\n'],
});

/**
 * The entry point: the part of the stream received so far that should be spoken, the title as a
 * sentence of its own, then the story, leaving out the subject lines. Undefined until that can
 * be told apart: before the subject lines end, and while a title is still arriving. It only ever
 * grows as more arrives, so the caller can speak whatever is new since last time.
 */
export function spokenText(received: string): string | undefined {
  const storyStart = received.indexOf('\n\n');
  if (storyStart < 0) return undefined;

  const story = received.slice(storyStart + 2);
  if (!story) return undefined;

  const title = TITLE_LINE.exec(story);
  if (title?.groups) return `${title.groups.title}.\n\n${story.slice(title[0].length)}`;

  // A title that hasn't finished arriving.
  if (story.startsWith('━')) return undefined;

  return story;
}
