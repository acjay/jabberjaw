/**
 * Asking the Worker to take in a listener's request for the stories to come (POST
 * /api/preference). Throws with a sentence to show when the Worker turns it down or cannot work it
 * out, and as readResponse does when the answer does not fit.
 */
import { PreferenceAnswerSchema } from '../shared/schemas.ts';
import type { ListenerPreference, PreferenceAnswer } from '../shared/types.ts';
import { errorMessage, readResponse } from './responses.ts';

export async function askForPreference(
  request: string,
  current: ListenerPreference | undefined,
  signal?: AbortSignal,
): Promise<PreferenceAnswer> {
  const response = await fetch('/api/preference', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request, current }),
    signal,
  });
  if (!response.ok) throw new Error((await errorMessage(response)) ?? `Couldn't take that in (${response.status}).`);

  return readResponse(response, PreferenceAnswerSchema, 'The answer to your request');
}
