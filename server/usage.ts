/**
 * What a story took: everything Claude's API says about a call's tokens, read into a StoryUsage
 * with its cost at list prices, and the record the Worker logs for each story, for analysis.
 *
 * The record goes to the Worker's logs as one JSON line, `{"event":"story", …}`. With
 * observability on (wrangler.jsonc), Cloudflare keeps them and can query them by field: the
 * Worker's Observability tab in the dashboard.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { costUsd, type Effort } from '../shared/models.ts';
import type { StoryRequest, StoryUsage, TokenCountsByModel } from '../shared/types.ts';

type Timing = { msToFirstText?: number; msTotal: number };

/** Reads a finished call's usage. Each model that answered is priced at its own rates. */
export function readUsage(
  final: Pick<Anthropic.Beta.BetaMessage, 'model' | 'usage' | 'stop_reason'>,
  asked: { model: string; effort: Effort },
  timing: Timing,
): StoryUsage {
  const usage = final.usage;
  const total: TokenCountsByModel = {
    model: asked.model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
  };

  // A fallback after a decline shows up as more than one sampling attempt, each with its model.
  const attempts = (usage.iterations ?? [])
    .filter((iteration) => iteration.type === 'message' || iteration.type === 'fallback_message')
    .map((iteration) => ({
      type: iteration.type,
      model: ('model' in iteration && iteration.model) || asked.model,
      inputTokens: iteration.input_tokens,
      outputTokens: iteration.output_tokens,
      cacheWriteTokens: iteration.cache_creation_input_tokens ?? 0,
      cacheReadTokens: iteration.cache_read_input_tokens ?? 0,
    }));
  const priced = attempts.length > 1 ? attempts : [total];
  const costs = priced.map((part) => costUsd(part.model, part));

  return {
    model: asked.model,
    servedBy: final.model,
    effort: asked.effort,
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    thinkingTokens: usage.output_tokens_details?.thinking_tokens,
    cacheWriteTokens: total.cacheWriteTokens,
    cacheReadTokens: total.cacheReadTokens,
    attempts: attempts.length > 1 ? attempts : undefined,
    serviceTier: usage.service_tier ?? undefined,
    speed: usage.speed ?? undefined,
    inferenceGeo: usage.inference_geo ?? undefined,
    stopReason: final.stop_reason ?? undefined,
    ...timing,
    costUsd: costs.some((cost) => cost === undefined)
      ? undefined
      : costs.reduce((sum: number, cost) => sum + (cost ?? 0), 0),
  };
}

/** Logs one story's record: what was asked for, what was told, and what it took. */
export function logStory(
  request: StoryRequest,
  subject: { id: string; name: string },
  told: { title: string; words: number },
  usage: StoryUsage,
) {
  console.log(
    JSON.stringify({
      event: 'story',
      at: new Date().toISOString(),
      subjectId: subject.id,
      subjectName: subject.name,
      title: told.title,
      words: told.words,
      mode: request.mode,
      length: request.length,
      styleNotes: request.styleNotes,
      position: request.position,
      ...usage,
    }),
  );
}
