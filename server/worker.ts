/**
 * The Cloudflare Worker. Static files are served by Cloudflare before this runs; only /api/*
 * reaches it (see `run_worker_first` in wrangler.jsonc), and the API in server/api.ts handles it.
 */
import { api } from './api.ts';

export default {
  fetch: (request, env, context) => api.fetch(request, env, context),
} satisfies ExportedHandler<Env>;
