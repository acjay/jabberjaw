---
name: new-project
description: The playbook for starting a new project in the shared workflow - its repositories, the shared rules and skills, hosting on Cloudflare Workers with a preview build for every branch, and the project's settings - split into what the user does and what the agent does. Use when the user starts a new project, or asks to set one up with acjay/devops.
---

# Set up a new project

Every project in the shared workflow has:

- **its own repository;**
- **a sibling screenshots repository,** `<project>-screenshots`;
- **the shared rules and skills**, synced in from acjay/devops;
- **hosting on Cloudflare Workers:** production from the default branch, and a preview build at its own URL for every other branch.

Some steps happen in the user's browser (GitHub, Cloudflare's dashboard) and some in the session. Walk the user through theirs, with the exact values to enter, and do the rest.

## Before the session: the user

1. **Create the project's repository** on GitHub.
2. **Create `<project>-screenshots`** next to it, with a README, so it has a `main` branch to push to.
3. **Start a session** with both repositories attached, and acjay/devops too, and ask: "set this project up with acjay/devops".

If a repository is missing in the session, attach it, or ask the user to create it.

**For an existing project,** skip what it already has: the repositories, the app, the empty first commit.

## In the session: the agent

### 1. Settle the basics

Confirm with the user, in one question:

- **The project's name:** the repository's name, unless they want another. It becomes the Worker's name and part of every URL.
- **The Cloudflare account's workers.dev subdomain:** `alanjay1`, unless they say otherwise.
- **What it's built with,** if the repository has no app yet.
  - The default for a web app is fakestory's stack: Vite, React and TypeScript, with Vitest and Prettier.
  - Whatever it is, its build has to write static files to a folder.

### 2. Branch

- **An empty repository** has no default branch yet. Start it with an empty commit on `main`, so a pull request has something to merge into:
  ```bash
  git commit --allow-empty -m "Start <project>"
  git -c push.negotiate=true push -u origin main
  ```
- **Otherwise**, branch from the latest default branch.

Then branch for the setup, e.g. `project-setup`.

### 3. The app, if there's none yet

Scaffold it with the chosen stack, so `npm run build` works and writes to an output folder, e.g. `dist/`. Add the type checker and tests the stack uses. Keep it minimal: one page that builds.

### 3b. Coding practices

These apply to every project, new or existing, that's missing them (see Code style in `WORKFLOW.md`). Copy them from `templates/code/`:

1. **Prettier:**
   - Copy `.prettierrc.json` and `.prettierignore` to the repository's root, and add the build's output folder to `.prettierignore` if it isn't `dist/`.
   - Add the package: `npm install -D prettier`.
   - Add the scripts to `package.json`: `"format": "prettier --write ."` and `"format:check": "prettier --check ."`.
   - Run `npm run format` once, in a commit of its own, so later diffs show only real changes.
2. **The regex helpers**, for a TypeScript project:
   - Copy `src/regex.ts`, and `tests/regex-examples.test.ts`.
   - The test uses Vitest, and looks for patterns in `src/` and `scripts/`; adjust those folders to the project's.
   - Run the tests. The test checks it finds at least one pattern with examples, so it fails until the project has one.
   - **If the project has no patterns yet,** add the files with the first one. Note in the pull request that the helpers come with it.

### 4. The shared workflow

Run `devops-sync`. It copies the rules and skills in and adds the import to `CLAUDE.md`, creating `CLAUDE.md` if there's none.

Fill in `CLAUDE.md`'s **Project settings**:

- **Preview URL:** `https://<branch>-<project>.<account>.workers.dev`
- **Screenshots repository:** `<owner>/<project>-screenshots`
- **Default branch**, and the **build, serve, format, type-check and test** commands.

### 5. Hosting

1. **Copy the templates** from `templates/` next to this file, filling in every `{{…}}`. It's `${CLAUDE_SKILL_DIR}/templates/` when this runs as a skill, and `skills/new-project/templates/` in acjay/devops.
   - Copy `wrangler.jsonc` to the repository's root.
   - Copy `hosting.md` to `docs/hosting.md`.
   - Fill in these placeholders:
     - `{{PROJECT}}`, `{{ACCOUNT}}`, `{{DEFAULT_BRANCH}}`
     - `{{TODAY}}`: today's date, YYYY-MM-DD
     - `{{OUTPUT_DIR}}`: the build's output folder
     - `{{BUILD_COMMAND}}`
     - `{{SCREENSHOTS_REPO}}`
2. **Unknown paths:**
   - If the build writes a `404.html`, keep `"not_found_handling": "404-page"`.
   - For a single-page app that routes in the browser, use `"single-page-application"`.
3. **Add wrangler:** `npm install -D wrangler`.
4. **Add `.node-version`** with the Node version the project builds with, e.g. `22.18`.
5. **Check the configuration:** build, then run `npx wrangler deploy --dry-run`. It validates `wrangler.jsonc` and the build's output without uploading anything.
   - If it asks to log in, or can't reach Cloudflare from here, say so in the pull request instead.

### 6. The screenshots repository

Make sure it has a `main` branch. If it's empty, give it a README, with the agent-written header, saying what it's for:

- screenshots for the project's pull requests, one folder per pull request (`pr-<number>/`), linked from their descriptions;
- not connected to Cloudflare, so it uses no build quota.

### 7. Open the pull request

Use `open-pr`.

- **The Preview line:** give the URL the branch will have. Note that it works once the user has connected Cloudflare (next).
- **Under Verification:** the build, the dry run, `npm run format:check`, the type checker and tests.

## In Cloudflare: the user

Give the user these steps with the values filled in. They're also in the project's `docs/hosting.md`.

1. In the Cloudflare dashboard, go to **Workers & Pages** → **Create** → **Import a repository**. Connect GitHub if asked, and choose the project's repository. **Not the screenshots repository.**
2. On **Set up your application**:
   - **Project name:** `<project>`, as in `wrangler.jsonc`.
   - **Build command:** the project's, e.g. `npm run build`.
   - **Deploy command:** `npx wrangler deploy`
   - **Preview command:** `npx wrangler preview`
   - **Enable Preview builds:** on.
   - **Protect with Cloudflare Access:** their choice. Leave it off for open previews.
3. Deploy.

## Confirm it works

1. **Get a preview build of the setup pull request.** Push a commit to its branch, or ask the user to re-run its build in Cloudflare. Cloudflare's bot should comment the preview URL on the pull request.
2. **Load the preview URL.**
   - If this session's network can't reach workers.dev, ask the user to open it and confirm.
   - Check it serves the app, and that an unknown path gets the 404 page.
3. **Merge.** Once the user merges, production deploys from the default branch, to `https://<project>.<account>.workers.dev`.

## Done

The project is set up when:

- [ ] `CLAUDE.md` imports the shared workflow, and its Project settings are filled in.
- [ ] `wrangler.jsonc`, `docs/hosting.md` and `.node-version` are in place, and the dry run passes.
- [ ] Prettier is set up with the shared settings, and the code is formatted. In TypeScript, the regex helpers are in place, or will come with the first pattern.
- [ ] The screenshots repository has a `main` branch, and isn't connected to Cloudflare.
- [ ] Branches get preview builds, and the default branch deploys to production.

A custom domain is optional and can come later; `docs/hosting.md` has the steps.
