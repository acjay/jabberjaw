/**
 * The Cloudflare Worker. Static files are served by Cloudflare before this runs; only /api/*
 * reaches it (see `run_worker_first` in wrangler.jsonc).
 */
export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);

    // Confirms a deployment is up and its Worker is answering.
    if (pathname === '/api/health') return Response.json({ ok: true });

    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
