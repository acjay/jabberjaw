/**
 * Reading the story stream that POST /api/story answers with: one JSON event a line. Used by the
 * app's trip and by the trip preview.
 */
import { z } from 'zod';
import { StoryEventSchema } from '../shared/schemas.ts';
import type { StoryEvent } from '../shared/types.ts';
import { errorMessage } from './responses.ts';

/** The event types this app knows. A newer Worker may send others, which are skipped. */
const KNOWN_TYPES: ReadonlySet<string> = new Set(StoryEventSchema.options.map((option) => option.shape.type.value));
const EventType = z.object({ type: z.string() });

/** A line of the stream as an event, or undefined for a type this app doesn't know. Throws on a known type that doesn't fit. */
function readEvent(line: string): StoryEvent | undefined {
  const json: unknown = JSON.parse(line);
  const typed = EventType.safeParse(json);
  if (typed.success && !KNOWN_TYPES.has(typed.data.type)) return undefined;

  return StoryEventSchema.parse(json);
}

/** The story stream's events, one JSON object a line, until it ends or the signal aborts. */
export async function* readEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        const event = line ? readEvent(line) : undefined;
        if (event) yield event;
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

/** Why the server turned a request down: what it said, e.g. that today's limit is used up, or else its status. */
export async function serverRefusal(response: Response): Promise<Error> {
  return new Error((await errorMessage(response)) ?? `The server said ${response.status}.`);
}
