import { describe, expect, it } from 'vitest';
import { readUsage } from './usage.ts';

/** The usage fields the API sends, all empty but the ones a test sets. */
function usage(fields: Record<string, unknown>) {
  return {
    cache_creation: null,
    cache_creation_input_tokens: null,
    cache_read_input_tokens: null,
    fallback_credit: null,
    inference_geo: null,
    iterations: null,
    output_tokens_details: null,
    server_tool_use: null,
    service_tier: null,
    speed: null,
    input_tokens: 0,
    output_tokens: 0,
    ...fields,
  } as never;
}

describe('readUsage', () => {
  it('reads the tokens, the details and the timing, and prices them', () => {
    const read = readUsage(
      {
        model: 'claude-opus-5-5',
        stop_reason: 'end_turn',
        usage: usage({
          input_tokens: 1000,
          output_tokens: 500,
          cache_read_input_tokens: 2000,
          output_tokens_details: { thinking_tokens: 200 },
          service_tier: 'standard',
          speed: 'standard',
          inference_geo: 'us',
        }),
      },
      { model: 'claude-opus-5-5', effort: 'low' },
      { msToFirstText: 1500, msTotal: 6000 },
    );

    expect(read).toMatchObject({
      model: 'claude-opus-5-5',
      servedBy: 'claude-opus-5-5',
      effort: 'low',
      inputTokens: 1000,
      outputTokens: 500,
      thinkingTokens: 200,
      cacheWriteTokens: 0,
      cacheReadTokens: 2000,
      serviceTier: 'standard',
      inferenceGeo: 'us',
      stopReason: 'end_turn',
      msToFirstText: 1500,
      msTotal: 6000,
    });

    // $4 a million in, $20 out, $0.20 to read from the cache.
    expect(read.costUsd).toBeCloseTo(0.004 + 0.01 + 0.0004);
    expect(read.attempts).toBeUndefined();
  });

  it('prices each model that answered at its own rates, after a fallback', () => {
    const read = readUsage(
      {
        model: 'claude-opus-4-8',
        stop_reason: 'end_turn',
        usage: usage({
          input_tokens: 2000,
          output_tokens: 600,
          iterations: [
            {
              type: 'message',
              model: 'claude-opus-5-5',
              input_tokens: 1000,
              output_tokens: 100,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
            {
              type: 'fallback_message',
              model: 'claude-sonnet-5-5',
              input_tokens: 1000,
              output_tokens: 500,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          ],
        }),
      },
      { model: 'claude-opus-5-5', effort: 'low' },
      { msTotal: 9000 },
    );

    expect(read.servedBy).toBe('claude-opus-4-8');
    expect(read.attempts?.map((attempt) => attempt.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);

    // Opus 5.5's share at $4 in and $20 out, then Sonnet 5.5's at $2 and $10.
    expect(read.costUsd).toBeCloseTo(0.004 + 0.002 + 0.002 + 0.005);
  });

  it('gives no cost when a model that answered has no listed price', () => {
    const read = readUsage(
      {
        model: 'claude-mystery',
        stop_reason: 'end_turn',
        usage: usage({ input_tokens: 10, output_tokens: 10 }),
      },
      { model: 'claude-mystery', effort: 'low' },
      { msTotal: 1 },
    );

    expect(read.costUsd).toBeUndefined();
  });
});
