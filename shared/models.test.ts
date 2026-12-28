import { describe, expect, it } from 'vitest';
import { costUsd, describeConfig, STORY_MODELS, storyModel } from './models.ts';

describe('costUsd', () => {
  it('prices input and output tokens at the model’s list prices', () => {
    // Opus 5.5: $4 a million in, $20 a million out.
    expect(costUsd('claude-opus-5-5', { inputTokens: 1000, outputTokens: 500 })).toBeCloseTo(0.004 + 0.01);
    expect(costUsd('claude-haiku-5-5', { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.6);
  });

  it('gives no price for a model not in the list', () => {
    expect(costUsd('claude-unknown', { inputTokens: 1000, outputTokens: 1000 })).toBeUndefined();
  });
});

describe('the models', () => {
  it('have unique ids and labels', () => {
    expect(new Set(STORY_MODELS.map((model) => model.id)).size).toBe(STORY_MODELS.length);
    expect(new Set(STORY_MODELS.map((model) => model.label)).size).toBe(STORY_MODELS.length);
  });

  it('are found by id, and describe a choice in words', () => {
    expect(storyModel('claude-sonnet-5-5')?.label).toBe('Sonnet 5.5');
    expect(describeConfig({ model: 'claude-sonnet-5-5', effort: 'low' })).toBe('Sonnet 5.5, low effort');
    expect(describeConfig({ model: 'claude-other', effort: 'high' })).toBe('claude-other, high effort');
  });
});
