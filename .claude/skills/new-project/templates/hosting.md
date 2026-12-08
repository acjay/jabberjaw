# Hosting and preview builds

> 🤖 **Agent-written.** This document was written by an AI agent.

The site is a static Cloudflare Worker: no server code, just the files `{{BUILD_COMMAND}}` produces in `{{OUTPUT_DIR}}/`, served by Cloudflare. [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) connects it to GitHub:

- **`{{DEFAULT_BRANCH}}` deploys to production,** at `https://{{PROJECT}}.{{ACCOUNT}}.workers.dev`.
- **Every other branch gets a preview build** at `https://<branch>-{{PROJECT}}.{{ACCOUNT}}.workers.dev`. The URL stays the same as the branch gets new commits, and pull requests get a comment linking to it. Previews are open to anyone with the link, unless they're protected with Cloudflare Access (below).

## What's in the repository

- `wrangler.jsonc`: the Worker. Its `name` must match the Worker's name in Cloudflare (`{{PROJECT}}`).
- `.node-version`: the Node version Cloudflare's builds use.
- `wrangler` in `devDependencies`, for the deploy and preview commands.

## One-time setup in Cloudflare

You need a Cloudflare account; the free plan is enough (see Costs below).

1. In the Cloudflare dashboard, go to **Workers & Pages** → **Create** → **Import a repository**. Connect GitHub if asked, and choose this repository.
2. On **Set up your application**:
   - **Project name:** `{{PROJECT}}` (must match `name` in `wrangler.jsonc`).
   - **Build command:** `{{BUILD_COMMAND}}`
   - **Deploy command:** `npx wrangler deploy` (production, from `{{DEFAULT_BRANCH}}`).
   - **Preview command:** `npx wrangler preview`, the default. It creates one named preview per branch, whose URL stays the same as the branch gets new commits. If it misbehaves, `npx wrangler versions upload` is the older alternative, with a new URL for every upload.
   - **Enable Preview builds:** on.
   - **Protect with Cloudflare Access:** optional. Leave it off for open previews, or turn it on to require sign-in (free for up to 50 users), and limit the policy to your email address.
3. Don't add build variables or secrets the build doesn't need.
4. Deploy. The first production build runs from `{{DEFAULT_BRANCH}}`.

**Don't import the screenshots repository** (`{{SCREENSHOTS_REPO}}`): it holds pull requests' screenshots, and builds of it would only use up build quota.

## A custom domain (optional)

Cloudflare can attach a domain to the Worker once the domain's DNS is on Cloudflare, in the same account:

1. **Add the domain to Cloudflare** (**Add a domain**, Free plan).
2. **Delete imported `A`, `AAAA` or `CNAME` records for the domain itself,** e.g. a registrar's parking page. Keep the rest, like `MX` records for email.
3. **At the registrar, switch the nameservers** to the two Cloudflare shows. Wait until Cloudflare marks the domain **Active**.
4. **Attach it in `wrangler.jsonc`:** `"routes": [{ "pattern": "<domain>", "custom_domain": true }]`. Merge that to `{{DEFAULT_BRANCH}}`. The deploy attaches the domain, and Cloudflare creates its DNS record and certificate. Previews stay on workers.dev.

## Day to day

- **Open a pull request:** Cloudflare builds it and comments with the preview URL.
- **Merge to `{{DEFAULT_BRANCH}}`:** production updates.
- **A failed build** doesn't replace what's live.

## Checking locally

Run `{{BUILD_COMMAND}}`, then `npx wrangler dev`. It serves the build as Cloudflare will.

## Costs

The free plans cover this (check Cloudflare's current pricing pages):

- **Workers:** requests for static files are free and unlimited.
- **Builds:** 500 a month across the account, one at a time. Every push to a branch of a connected repository is one build.
- **Access** (optional sign-in for previews): free for up to 50 users.
