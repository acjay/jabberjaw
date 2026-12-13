/**
 * Story lengths in words: what the narrator is asked for, and what the trip preview times stories by.
 * At a speaking pace of about 160 words a minute, a medium story lasts a minute or so, short enough that
 * the traveler hasn't moved far from what it's about by the time it ends.
 */
import type { StoryLength } from './types.ts';

export const STORY_WORDS: Record<StoryLength, number> = { short: 90, medium: 180, long: 280 };
