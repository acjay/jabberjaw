/** Story lengths in words: what the narrator is asked for, and what the trip preview times stories by. */
import type { StoryLength } from './types.ts';

export const STORY_WORDS: Record<StoryLength, number> = { short: 130, medium: 280, long: 430 };
