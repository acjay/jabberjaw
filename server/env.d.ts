// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them: declare them here.
declare namespace Cloudflare {
  interface Env {
    ANTHROPIC_API_KEY: string;
    OPENAI_API_KEY?: string;
  }
}
