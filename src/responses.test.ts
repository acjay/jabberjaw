import { describe, expect, it } from 'vitest';
import { RouteSchema, SpotSchema } from '../shared/schemas.ts';
import { errorMessage, readResponse } from './responses.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('readResponse', () => {
  it('gives the data when it fits', async () => {
    const spot = { lat: 40.54, lon: -74.36, label: 'Metuchen' };

    await expect(readResponse(json(spot), SpotSchema, 'The place')).resolves.toEqual(spot);
  });

  it('names the field that does not fit', async () => {
    const route = { mode: 'driving', distanceM: 1, durationS: 1, points: [], steps: [{ instruction: 'Go' }] };

    await expect(readResponse(json(route), RouteSchema, 'The route')).rejects.toThrow(
      /^The route came back unreadable \(steps\.0\.road: /,
    );
  });

  it('says so when the body is not JSON', async () => {
    await expect(readResponse(new Response('<html>'), SpotSchema, 'The place')).rejects.toThrow(
      'The place came back unreadable (',
    );
  });
});

describe('errorMessage', () => {
  it("reads the Worker's sentence, or nothing", async () => {
    await expect(errorMessage(json({ error: 'No route.' }, 404))).resolves.toBe('No route.');
    await expect(errorMessage(new Response('Bad gateway', { status: 502 }))).resolves.toBeUndefined();
  });
});
