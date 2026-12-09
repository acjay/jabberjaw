/**
 * Describing the Worker's Claude key without revealing it, so that when Claude turns it down the
 * error says what the Worker was actually given: nothing, an empty value, stray whitespace, or
 * something that isn't an API key.
 */

/** How every Claude API key starts. */
const API_KEY_PREFIX = 'sk-ant-api';

/**
 * The entry point: a short description of `key`, safe to show anyone. It gives the key's length
 * and whether it looks like an API key, never any of the key itself.
 */
export function describeKey(key: string | undefined): string {
  if (key === undefined) return "isn't set for this deployment";

  const trimmed = key.trim();
  if (!trimmed) return 'is set, but empty';

  const notes: string[] = [];
  if (trimmed !== key) notes.push('has spaces or line breaks around it (ignored)');

  if (trimmed.startsWith(API_KEY_PREFIX)) notes.push(`looks like an API key, ${trimmed.length} characters long`);
  else notes.push(`doesn't look like an API key (those start with "${API_KEY_PREFIX}")`);

  return notes.join(', and ');
}
