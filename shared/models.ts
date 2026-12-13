/**
 * The Claude models a story can be told with, what each costs, and the effort levels they take.
 * Shared by the Worker, which checks a request's choice and works out what a story cost, and the
 * app, which offers the choices.
 *
 * Prices are Anthropic's list prices in US dollars per million tokens
 * (https://platform.claude.com/docs/en/about-claude/pricing). Update them here when they change.
 */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export type StoryModel = {
  id: string;
  label: string;
  inputPerMillion: number;
  outputPerMillion: number;

  /** Reading a cached prompt. */
  cacheReadPerMillion: number;

  /** Whether the API can retry a declined story on another model in the same call. */
  canFallBack: boolean;
};

export const STORY_MODELS = [
  {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    inputPerMillion: 4,
    outputPerMillion: 20,
    cacheReadPerMillion: 0.2,
    canFallBack: true,
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Sonnet 5.5',
    inputPerMillion: 2,
    outputPerMillion: 10,
    cacheReadPerMillion: 0.1,
    canFallBack: true,
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Haiku 5.5',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    // Not listed with the others: assumed at a tenth of its input price, like most models.
    cacheReadPerMillion: 0.01,
    canFallBack: false,
  },
  {
    id: 'claude-fable-5-2',
    label: 'Fable 5.2',
    inputPerMillion: 8,
    outputPerMillion: 40,
    cacheReadPerMillion: 0.2,
    canFallBack: true,
  },
] as const satisfies readonly StoryModel[];

export type StoryModelId = (typeof STORY_MODELS)[number]['id'];

export const STORY_MODEL_IDS = STORY_MODELS.map((model) => model.id) as [StoryModelId, ...StoryModelId[]];

/** Writing a prompt to the cache for five minutes costs this many times its input price. */
const CACHE_WRITE_FACTOR = 1.25;

/** A model by id, or undefined for one not in the list. */
export function storyModel(id: string): StoryModel | undefined {
  return STORY_MODELS.find((model) => model.id === id);
}

/** The tokens of one call to a model, as billed. */
export type TokenCounts = {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
};

/** What a call cost in dollars, at a model's list prices; undefined for a model not in the list. */
export function costUsd(modelId: string, tokens: TokenCounts): number | undefined {
  const model = storyModel(modelId);
  if (!model) return undefined;

  const { inputTokens, outputTokens, cacheWriteTokens = 0, cacheReadTokens = 0 } = tokens;
  const perMillion =
    inputTokens * model.inputPerMillion +
    outputTokens * model.outputPerMillion +
    cacheWriteTokens * model.inputPerMillion * CACHE_WRITE_FACTOR +
    cacheReadTokens * model.cacheReadPerMillion;
  return perMillion / 1_000_000;
}

/** A model and effort as a short label, e.g. "Sonnet 5.5, low effort". */
export function describeConfig(config: { model: string; effort: string }): string {
  return `${storyModel(config.model)?.label ?? config.model}, ${config.effort} effort`;
}
