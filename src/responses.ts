/**
 * Reading the Worker's answers in the app with the shared schemas (shared/schemas.ts), so an answer
 * that isn't what the app expects fails with a message that names the field, rather than being
 * cast and breaking later.
 */
import { z } from 'zod';
import { CapabilitiesSchema } from '../shared/schemas.ts';
import type { Capabilities } from '../shared/types.ts';

/** The body of a failed request: a sentence to show, when the Worker gives one. */
const ErrorResponse = z.object({ error: z.string() });

/**
 * Reads a response's JSON with a schema. Throws with `what` and the first field that doesn't fit,
 * e.g. "The route came back unreadable (steps.0.road: expected string)".
 */
export async function readResponse<Output>(
  response: Response,
  schema: z.ZodType<Output>,
  what: string,
): Promise<Output> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (parsed.success) return parsed.data;

  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.');
  throw new Error(`${what} came back unreadable (${field ? `${field}: ` : ''}${issue?.message ?? 'not JSON'}).`);
}

/** The sentence in a failed request's body, if it has one. */
export async function errorMessage(response: Response): Promise<string | undefined> {
  const parsed = ErrorResponse.safeParse(await response.json().catch(() => undefined));

  return parsed.success ? parsed.data.error : undefined;
}

/**
 * GETs JSON and reads it with a schema. Throws with the Worker's sentence when it turns the
 * request down, or else its status; and as readResponse does when the answer doesn't fit.
 */
export async function getJson<Output>(
  url: string,
  schema: z.ZodType<Output>,
  what: string,
  signal?: AbortSignal,
): Promise<Output> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error((await errorMessage(response)) ?? `The server said ${response.status}.`);

  return readResponse(response, schema, what);
}

/** What the deployment can do (GET /api/capabilities). */
export const fetchCapabilities = (): Promise<Capabilities> =>
  getJson('/api/capabilities', CapabilitiesSchema, "The deployment's capabilities");
