/**
 * The Cloudflare Worker. Static files are served by Cloudflare before this runs; only /api/*
 * reaches it (see `run_worker_first` in wrangler.jsonc).
 */
import type { StoryEvent, StoryRequest } from '../shared/types.ts';
import { enrich, gatherSurroundings, geocode } from './context.ts';
import { handleInspect } from './inspect.ts';
import { scoreCandidates, TUNING } from './select.ts';
import { tellStory } from './story.ts';
import { synthesize, TTS_VOICES, ttsAvailable } from './tts.ts';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;

    // Confirms a deployment is up and its Worker is answering.
    if (pathname === '/api/health') return Response.json({ ok: true });

    // For trying the server's steps by hand: see server/inspect.ts.
    if (pathname === '/api/inspect' || pathname.startsWith('/api/inspect/')) return handleInspect(url, tellStory);

    if (request.method === 'POST' && pathname === '/api/story') return handleStory(await request.json());

    if (pathname === '/api/geocode') return handleGeocode(url.searchParams.get('q') ?? '');

    if (request.method === 'POST' && pathname === '/api/tts') return handleTts(await request.json());

    if (pathname === '/api/config') return Response.json({ tts: ttsAvailable(), voices: TTS_VOICES });

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/** Pick a subject near the traveler and stream a story about it as newline-delimited JSON. */
function handleStory(body: StoryRequest): Response {
  // Aborted when the listener skips or stops, which cancels the response stream.
  const abort = new AbortController();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: StoryEvent) => controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));

      try {
        const { place, candidates } = await gatherSurroundings(body.position, TUNING.searchRadiusM[body.mode]);
        const scored = scoreCandidates(candidates, body);
        send({ type: 'context', placeLine: place.line, candidates: scored.slice(0, 15) });

        const chosen = scored.find((candidate) => candidate.id === body.subjectId) ?? scored[0];
        if (!chosen) throw new Error('Nothing nearby to talk about yet.');

        const subject = { ...chosen, ...(await enrich(chosen)) };
        send({ type: 'subject', subject: { ...subject, extract: undefined } });

        for await (const event of tellStory(body, place, subject, abort.signal)) send(event);
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error('[story]', error);
          send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }

      if (!abort.signal.aborted) controller.close();
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' },
  });
}

/** A place name → where it is, for trying the app at a spot of the listener's choosing. */
async function handleGeocode(query: string): Promise<Response> {
  if (!query.trim()) return new Response('Missing q', { status: 400 });

  try {
    const spot = await geocode(query);
    return spot ? Response.json(spot) : new Response('Not found', { status: 404 });
  } catch (error) {
    console.error('[geocode]', error);
    return new Response('Geocoding failed', { status: 502 });
  }
}

/** Text → mp3, via OpenAI. */
async function handleTts({ text, voice }: { text: string; voice: string }): Promise<Response> {
  if (!ttsAvailable()) return new Response('TTS not configured', { status: 404 });

  const upstream = await synthesize(text, voice);
  if (!upstream.ok || !upstream.body) {
    console.error('[tts]', upstream.status, await upstream.text());
    return new Response('TTS failed', { status: 502 });
  }

  return new Response(upstream.body, { headers: { 'Content-Type': 'audio/mpeg' } });
}
