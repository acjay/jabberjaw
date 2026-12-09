import Anthropic, { AuthenticationError } from '@anthropic-ai/sdk';
import { env } from 'cloudflare:workers';
import type { Candidate, StoryEvent, StoryRequest } from '../shared/types.ts';
import type { Place } from './context.ts';
import { describeKey } from './keys.ts';
import { buildStoryPrompt, SYSTEM_PROMPT } from './prompts.ts';

/**
 * The entry point: streams a story from Claude, as one "title" event and then "text" deltas.
 * The model is asked to start with "TITLE: ..."; we peel that line off as it arrives. Throws if
 * the Worker has no key, or Claude turns it down, saying what the Worker's key looks like.
 */
export async function* tellStory(
  req: StoryRequest,
  place: Place,
  subject: Candidate,
  signal: AbortSignal,
): AsyncGenerator<StoryEvent> {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error(`The Worker's ANTHROPIC_API_KEY ${describeKey(env.ANTHROPIC_API_KEY)}.`);

  const client = new Anthropic({ apiKey });
  const prompt = buildStoryPrompt(req, place, subject);

  const stream = client.beta.messages.stream(
    {
      model: env.JABBERJAW_MODEL,
      max_tokens: 8000,
      // Low effort keeps the time to the first spoken sentence short; raise it if stories feel thin.
      output_config: { effort: env.JABBERJAW_EFFORT as 'low' | 'medium' | 'high' },
      // If a safety classifier declines, the API retries on a fallback model in the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
    },
    { signal },
  );

  let head = ''; // text before we've found the end of the TITLE line
  let titleDone = false;

  // A 401 says only that the key was turned down: add what the Worker's key looks like.
  try {
    for await (const event of stream) {
      if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') continue;

      if (titleDone) {
        yield { type: 'text', delta: event.delta.text };
        continue;
      }

      head += event.delta.text;
      const trimmed = head.trimStart();
      if (!'title:'.startsWith(trimmed.slice(0, 6).toLowerCase())) {
        // The model skipped the title line; use the subject name and pass the text through.
        titleDone = true;
        yield { type: 'title', title: subject.name };
        yield { type: 'text', delta: trimmed };
      } else if (trimmed.includes('\n')) {
        titleDone = true;
        const nl = trimmed.indexOf('\n');
        const title = trimmed.slice(6, nl).trim() || subject.name;
        yield { type: 'title', title };
        const rest = trimmed.slice(nl + 1).trimStart();
        if (rest) yield { type: 'text', delta: rest };
      }
    }
  } catch (error) {
    if (error instanceof AuthenticationError) {
      throw new Error(
        `Claude turned down the Worker's ANTHROPIC_API_KEY, which ${describeKey(env.ANTHROPIC_API_KEY)}. ${error.message}`,
      );
    }

    throw error;
  }

  const final = await stream.finalMessage();
  if (final.stop_reason === 'refusal') {
    yield { type: 'error', message: 'The model declined to tell this story.' };
    return;
  }

  if (!titleDone && head.trim()) {
    yield { type: 'title', title: subject.name };
    yield { type: 'text', delta: head.trim() };
  }

  console.log(`[story] ${subject.name}: ${final.usage.input_tokens} in / ${final.usage.output_tokens} out`);
  yield { type: 'done' };
}
