/**
 * Past trips as a Markdown document, for reading or for pasting into a conversation about how the
 * stories could be better: each story's text, what it was about, where it was told, what it cost,
 * the listener's feedback, and the prompt Claude was sent.
 *
 * `tripsAsMarkdown` is the entry point. It takes trips as `getTrip` gives them, and doesn't fail.
 */
import { describeConfig } from '../shared/models.ts';
import type { Feedback, StoredStory, StoredTrip } from '../shared/types.ts';

export function tripsAsMarkdown(trips: StoredTrip[]): string {
  const header = '# Jabberjaw trips\n\nExported ' + new Date().toISOString() + '.';
  return [header, ...trips.map(tripAsMarkdown)].join('\n\n');
}

function tripAsMarkdown(trip: StoredTrip): string {
  const told = trip.stories.filter((story) => story.isPlayed).sort((first, second) => first.number! - second.number!);
  const dropped = trip.stories.filter((story) => !story.isPlayed);
  const facts = [
    `- **When:** ${new Date(trip.startedAt).toISOString()}` +
      (trip.endedAt ? `, for ${Math.round((trip.endedAt - trip.startedAt) / 60_000)} min` : ''),
    `- **How:** ${trip.mode}, ${trip.source === 'gps' ? 'live (GPS)' : `test (${trip.source})`}`,
    `- **Stories:** ${trip.storyCount} told, ${dropped.length} asked for ahead of time and dropped`,
    `- **Cost:** ${dollars(trip.costUsd)} for Claude, about ${dollars(trip.speechCostUsd)} for speech`,
    `- **Trip id:** ${trip.id}`,
  ];
  return [
    `## ${trip.label}`,
    facts.join('\n'),
    describeFeedback('The trip', trip.feedback),
    ...told.map((story) => storyAsMarkdown(story, `### ${story.number}. ${story.title}`)),
    ...dropped.map((story) => storyAsMarkdown(story, `### Dropped: ${story.title}`)),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function storyAsMarkdown(story: StoredStory, heading: string): string {
  const { subject, usage, speech } = story;
  const facts = [
    `- **About:** ${subject.name} (${subject.kind}${subject.description ? `: ${subject.description}` : ''})` +
      (subject.url ? `, ${subject.url}` : ''),
    `- **Where:** ${story.placeLine}`,
    story.request.preference?.requests.length &&
      `- **Listener had asked:** ${story.request.preference.requests.map((request) => `"${request}"`).join('; ')}`,
    story.startedPos &&
      `- **Told:** from ${point(story.startedPos)}` +
        (story.endedPos ? ` to ${point(story.endedPos)}` : '') +
        (story.startedAt && story.endedAt ? `, ${Math.round((story.endedAt - story.startedAt) / 1000)} s` : ''),
    usage &&
      `- **Asked:** ${describeConfig(usage)}, ${usage.inputTokens} tokens in, ${usage.outputTokens} out, ` +
        `${usage.costUsd !== undefined ? dollars(usage.costUsd) : 'price unknown'}`,
    speech &&
      `- **Speech:** about ${dollars(speech.costUsd)}, ${speech.cachedRequests} of ${speech.requests} parts saved`,
    `- **Story id:** ${story.id}`,
  ];
  return [
    heading,
    facts.filter(Boolean).join('\n'),
    describeFeedback('Feedback', story.feedback),
    story.text,
    `<details><summary>Prompt</summary>\n\n\`\`\`\`text\n${story.prompt}\n\`\`\`\`\n\n</details>`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function describeFeedback(label: string, feedback?: Feedback): string | undefined {
  if (!feedback || (!feedback.rating && !feedback.note)) return undefined;

  const rating = feedback.rating === 'good' ? '👍' : feedback.rating === 'bad' ? '👎' : '';
  const note = feedback.note ? feedback.note.replace(/\n/g, '\n> ') : '';
  return `> **${label}:** ${[rating, note].filter(Boolean).join(' ')}`;
}

const point = ({ lat, lon }: { lat: number; lon: number }) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

const dollars = (amount: number) => `$${amount < 0.1 ? amount.toFixed(4) : amount.toFixed(2)}`;
