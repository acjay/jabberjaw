/**
 * The Worker's query parameters as Zod schemas: strings in the URL, read into what the server works
 * with. Each validates a request (turning a bad one into a 400 that says what was wrong) and
 * describes itself in the OpenAPI spec that the playground at /api/playground is built from. The
 * shapes of JSON bodies and answers are in shared/schemas.ts, which the app uses too; they're
 * re-exported here.
 */
import { z } from '@hono/zod-openapi';
import type { LatLon } from '../shared/geo.ts';
import { describeIssues, ListenerPreferenceSchema } from '../shared/schemas.ts';
import { NO_PREFERENCE, type ListenerPreference, type Told } from '../shared/types.ts';

export * from '../shared/schemas.ts';

/** Wikipedia's geosearch goes no farther. */
export const MAX_RADIUS_M = 10_000;

// ---------------------------------------------------------------------------------------------
// Query parameters: strings in the URL, read into what the server works with.

/** A point as maps copy it, `<lat>,<lon>`. */
export const At = z
  .string()
  .transform((text, context): LatLon => {
    const [lat, lon] = text.split(',').map((part) => Number(part.trim()));
    if (text.split(',').length !== 2 || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      context.addIssue({ code: 'custom', message: 'Give a point as at=<lat>,<lon>, e.g. at=36.3715,-121.9018.' });
      return z.NEVER;
    }

    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      context.addIssue({ code: 'custom', message: `${lat}, ${lon} isn't on the globe.` });
      return z.NEVER;
    }

    return { lat, lon };
  })
  .openapi({ description: 'A point, as maps copy it: latitude, then longitude.', example: '36.3715,-121.9018' });

/** Meters to search around the point, capped at Wikipedia's 10 km. */
export const Radius = z.coerce
  .number({ message: "The radius isn't a distance in meters." })
  .positive({ message: "The radius isn't a distance in meters." })
  .transform((meters) => Math.min(meters, MAX_RADIUS_M))
  .openapi({ description: 'Meters to search around the point, up to 10 km.', example: 2000 });

/** Subject ids, comma-separated, as if each had already been told once. */
export const ToldIds = z
  .string()
  .transform((text): Told[] =>
    text
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .map((subjectId) => ({ subjectId, subjectName: subjectId, title: '', at: 0 })),
  )
  .openapi({
    description: 'Subject ids already told about, comma-separated, e.g. place:town:Metuchen,wiki:12345.',
    example: '',
  });

/** A listener's preference, as the JSON that POST /api/preference answers with. */
export const PreferenceParam = z
  .string()
  .transform((text, context): ListenerPreference => {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      context.addIssue({ code: 'custom', message: "The preference isn't JSON." });
      return z.NEVER;
    }

    const parsed = ListenerPreferenceSchema.safeParse(json);
    if (!parsed.success) {
      context.addIssue({ code: 'custom', message: `The preference isn't valid: ${describeIssues(parsed.error)}` });
      return z.NEVER;
    }

    return parsed.data;
  })
  .openapi({
    description:
      'What the listener asked for, as the `preference` that POST /api/preference answers with, as JSON. Changes ' +
      'the scores, and the prompt.',
    example: JSON.stringify({
      ...NO_PREFERENCE,
      requests: ['fewer people'],
      kindWeights: { ...NO_PREFERENCE.kindWeights, person: 0.3 },
    }),
  });
