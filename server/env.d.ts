// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them: declare them here.
declare namespace Cloudflare {
  interface Env {
    ANTHROPIC_API_KEY: string;
    OPENAI_API_KEY?: string;

    // Who's signed in (server/identity.ts): Cloudflare Access's team domain, e.g.
    // "myteam.cloudflareaccess.com", and its application's audience tag (or several, comma-separated).
    ACCESS_TEAM_DOMAIN?: string;
    ACCESS_AUD?: string;

    // Comma-separated email addresses of the people who see everyone's trips and have no daily limit.
    JABBERJAW_ADMINS?: string;
  }
}
