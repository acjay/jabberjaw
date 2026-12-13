/**
 * Reading the story stream that POST /api/story answers with: one JSON event a line. Used by the
 * app's trip and by the trip preview.
 */
import type { StoryEvent } from '../shared/types.ts';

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
        if (line) yield JSON.parse(line) as StoryEvent;
      }
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

/** Why the server turned a request down: what it said, e.g. that today's limit is used up, or else its status. */
export async function serverRefusal(response: Response): Promise<Error> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return new Error(body.error);
  } catch {
    // Not JSON: say what we know.
  }

  return new Error(`The server said ${response.status}.`);
}
