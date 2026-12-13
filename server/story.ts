import Anthropic, { AuthenticationError } from '@anthropic-ai/sdk';
import { env } from 'cloudflare:workers';
import { type Effort, storyModel } from '../shared/models.ts';
import type { Candidate, StoryEvent, StoryRequest, StoryUsage } from '../shared/types.ts';
import type { Place } from './context.ts';
import { isHistoryAvailable, saveStory } from './history.ts';
import { describeKey } from './keys.ts';
import { buildStoryPrompt, SYSTEM_PROMPT } from './prompts.ts';
import { logStory, readUsage } from './usage.ts';

/** The model and effort the deployment tells stories with, unless a request asks for others. */
export function defaultStoryConfig(): { model: string; effort: Effort } {
  return { model: env.JABBERJAW_MODEL, effort: env.JABBERJAW_EFFORT as Effort };
}

/**
 * The entry point: streams a story from Claude, as one "title" event, "text" deltas, and a
 * "usage" event saying what it took and cost.
 * The model is asked to start with "TITLE: ..."; we peel that line off as it arrives. Throws if
 * the Worker has no key, or Claude turns it down, saying what the Worker's key looks like.
 */
export async function* tellStory(
  req: StoryRequest,
  place: Place,
  subject: Candidate,
  signal: AbortSignal,
): AsyncGenerator<StoryEvent> {
  // Passes the story through, and logs a record of it once it's told, for analysis. A story for a
  // trip is kept, too (history.ts).
  let title = '';
  let text = '';
  let usage: StoryUsage | undefined;
  for await (const event of streamStory(req, place, subject, signal)) {
    if (event.type === 'title') title = event.title;
    else if (event.type === 'text') text += event.delta;
    else if (event.type === 'usage') usage = event.usage;
    yield event;
  }

  if (usage) logStory(req, subject, { title, words: text.split(/\s+/).filter(Boolean).length }, usage);

  if (req.tripId && req.storyId && isHistoryAvailable()) {
    try {
      await saveStory({
        request: req,
        subject,
        title,
        text,
        placeLine: place.line,
        prompt: buildStoryPrompt(req, place, subject),
        usage,
      });
    } catch (error) {
      // The story was told all the same; only the record is missing.
      console.error('[history] saving a story', error);
    }
  }
}

/** Asks Claude for the story, and streams it in as events. */
async function* streamStory(
  req: StoryRequest,
  place: Place,
  subject: Candidate,
  signal: AbortSignal,
): AsyncGenerator<StoryEvent> {
  const startedAt = Date.now();
  let firstTextAt: number | undefined;
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new Error(`The Worker's ANTHROPIC_API_KEY ${describeKey(env.ANTHROPIC_API_KEY)}.`);

  const client = new Anthropic({ apiKey });
  const prompt = buildStoryPrompt(req, place, subject);

  const defaults = defaultStoryConfig();
  const model = req.model ?? defaults.model;
  const effort = req.effort ?? defaults.effort;

  // Claude's Messages API, streamed (https://platform.claude.com/docs/en/api/messages): the story,
  // as it's written. Low effort keeps the time to the first spoken sentence short.
  const stream = client.beta.messages.stream(
    {
      model,
      max_tokens: 8000,
      output_config: { effort },
      // If a safety classifier declines, the API retries on a fallback model in the same call,
      // where the model offers that.
      ...(storyModel(model)?.canFallBack === false
        ? {}
        : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
    },
    { signal },
  );

  let head = ''; // text before we've found the end of the TITLE line
  let isTitleDone = false;

  // A 401 says only that the key was turned down: add what the Worker's key looks like.
  try {
    for await (const event of stream) {
      if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') continue;

      firstTextAt ??= Date.now();

      if (isTitleDone) {
        yield { type: 'text', delta: event.delta.text };
        continue;
      }

      head += event.delta.text;
      const trimmed = head.trimStart();
      if (!'title:'.startsWith(trimmed.slice(0, 6).toLowerCase())) {
        // The model skipped the title line; use the subject name and pass the text through.
        isTitleDone = true;
        yield { type: 'title', title: subject.name };
        yield { type: 'text', delta: trimmed };
      } else if (trimmed.includes('\n')) {
        isTitleDone = true;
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
  const timing = {
    msToFirstText: firstTextAt === undefined ? undefined : firstTextAt - startedAt,
    msTotal: Date.now() - startedAt,
  };
  yield { type: 'usage', usage: readUsage(final, { model, effort }, timing) };

  if (final.stop_reason === 'refusal') {
    yield { type: 'error', message: 'The model declined to tell this story.' };
    return;
  }

  if (!isTitleDone && head.trim()) {
    yield { type: 'title', title: subject.name };
    yield { type: 'text', delta: head.trim() };
  }

  yield { type: 'done' };
}
