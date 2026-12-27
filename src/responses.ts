/**
 * Schemas for reading the Worker's answers in the app, so a response that isn't what the app
 * expects fails with a message that names the field, rather than being cast and breaking later.
 * The Worker's own schemas (server/schemas.ts) generate its OpenAPI spec; these check the same
 * shapes without loading the OpenAPI library into the app.
 */
import { z } from 'zod';
import type { LatLon } from '../shared/geo.ts';
import type { Route, Spot } from '../shared/types.ts';

const LatLonResponse = z.object({ lat: z.number(), lon: z.number() }) satisfies z.ZodType<LatLon>;

/** A place found by GET /api/geocode. */
export const SpotResponse = LatLonResponse.extend({ label: z.string() }) satisfies z.ZodType<Spot>;

/** A route from GET /api/route. */
export const RouteResponse = z.object({
  mode: z.enum(['driving', 'walking']),
  distanceM: z.number(),
  durationS: z.number(),
  points: z.array(LatLonResponse.extend({ t: z.number(), d: z.number() })),
  steps: z.array(
    z.object({ instruction: z.string(), road: z.string(), location: LatLonResponse, t: z.number(), d: z.number() }),
  ),
}) satisfies z.ZodType<Route>;

/** The body of a failed request: a sentence to show, when the Worker gives one. */
export const ErrorResponse = z.object({ error: z.string() });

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
