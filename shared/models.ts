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

  /** Whether the API can retry a declined story on another model in the same call. */
  fallbacks: boolean;
};

export const STORY_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', inputPerMillion: 4, outputPerMillion: 20, fallbacks: true },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', inputPerMillion: 2, outputPerMillion: 10, fallbacks: true },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', inputPerMillion: 0.1, outputPerMillion: 0.5, fallbacks: false },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', inputPerMillion: 8, outputPerMillion: 40, fallbacks: true },
] as const satisfies readonly StoryModel[];

export type StoryModelId = (typeof STORY_MODELS)[number]['id'];

export const STORY_MODEL_IDS = STORY_MODELS.map((model) => model.id) as [StoryModelId, ...StoryModelId[]];

/** A model by id, or undefined for one not in the list. */
export function storyModel(id: string): StoryModel | undefined {
  return STORY_MODELS.find((model) => model.id === id);
}

/** What a call cost in dollars, at a model's list prices; undefined for a model not in the list. */
export function costUsd(modelId: string, inputTokens: number, outputTokens: number): number | undefined {
  const model = storyModel(modelId);
  if (!model) return undefined;

  return (inputTokens * model.inputPerMillion + outputTokens * model.outputPerMillion) / 1_000_000;
}

/** A model and effort as a short label, e.g. "Sonnet 5.5, low effort". */
export function describeConfig(config: { model: string; effort: string }): string {
  return `${storyModel(config.model)?.label ?? config.model}, ${config.effort} effort`;
}
