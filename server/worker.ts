/**
 * The Cloudflare Worker. Static files are served by Cloudflare before this runs; only /api/*
 * reaches it (see `run_worker_first` in wrangler.jsonc).
 */
import { handleInspect } from './inspect.ts';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const { pathname } = url;

    // Confirms a deployment is up and its Worker is answering.
    if (pathname === '/api/health') return Response.json({ ok: true });

    // For trying the server's steps by hand: see server/inspect.ts.
    if (pathname === '/api/inspect' || pathname.startsWith('/api/inspect/')) return handleInspect(url);

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
