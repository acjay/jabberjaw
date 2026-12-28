/**
 * The Android app's download: `GET /api/android.apk` answers with the latest build of the app
 * (android/), behind the same sign-in as the rest, so testers can install it from a link.
 *
 * GitHub Actions builds the app and puts each branch's latest APK in R2, at
 * `downloads/android/<branch>.apk` (.github/workflows/android.yml); this serves it from there
 * (the `DOWNLOADS` binding in wrangler.jsonc). A 404 says when there's no build yet.
 */
import { env } from 'cloudflare:workers';
import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { AppEnv } from './api.ts';
import { ErrorSchema } from './schemas.ts';

const route = createRoute({
  method: 'get',
  path: '/api/android.apk',
  tags: ['The app'],
  summary: 'Download the Android app',
  description:
    "The latest build of the Android app, for live mode with the phone locked: open this on the phone to install it. Builds for a branch's pull request are there too, with `branch`.",
  request: {
    query: z.object({
      branch: z.string().max(200).default('main').openapi({ description: 'Whose build: main, or a branch.' }),
    }),
  },
  responses: {
    200: {
      description: 'The app',
      content: { 'application/vnd.android.package-archive': { schema: z.string().openapi({ format: 'binary' }) } },
    },
    404: { description: 'No build of that branch yet', content: { 'application/json': { schema: ErrorSchema } } },
  },
});

/** A branch as its build is kept: as in preview URLs, lowercase, with anything but letters and digits as "-". */
export const branchKey = (branch: string) => branch.toLowerCase().replace(/[^a-z0-9]/g, '-');

/** The entry point: adds the download route to the app. */
export function addAndroidRoutes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (context) => {
    const { branch } = context.req.valid('query');
    const key = `downloads/android/${branchKey(branch)}.apk`;
    const bucket = (env as { DOWNLOADS?: R2Bucket }).DOWNLOADS;
    const apk = await bucket?.get(key);
    if (!apk) return context.json({ error: `No Android build of ${branch} yet.`, help: '/api/playground' }, 404);

    return new Response(apk.body, {
      headers: {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': `attachment; filename="jabberjaw-${branchKey(branch)}.apk"`,
        'Content-Length': String(apk.size),
        'Cache-Control': 'no-store',
      },
    });
  });
}
