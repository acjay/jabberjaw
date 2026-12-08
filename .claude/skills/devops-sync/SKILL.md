---
name: devops-sync
description: Update this project's copy of the shared workflow and skills from the acjay/devops repository, and open a pull request with the result. Use when asked to update or sync the shared workflow, or after a change to acjay/devops. To start a new project, use new-project instead.
---

# Sync the shared workflow

To set up a new project, follow `new-project` instead. It runs this sync as one of its steps.

This project's `.claude/devops/WORKFLOW.md`, and its shared skills, are copies from [acjay/devops](https://github.com/acjay/devops). The list of shared skills is in `.claude/devops/skills.txt`.

**Change them there, not here.** A change made here is overwritten by the next sync.

## Steps

1. **Get acjay/devops.**
   - In a cloud session, attach it to the session first (read access is enough).
   - Clone it shallowly to `/home/user/devops`, or update the clone you have.
2. **Branch in the project** from the latest default branch (see `open-pr`).
3. **Run the sync:**
   ```bash
   bash /home/user/devops/sync.sh <project-dir>
   ```
   - It replaces the copies, and removes skills that devops no longer has.
   - If `CLAUDE.md` didn't import the workflow yet, it adds the import. If there was no `CLAUDE.md`, it creates one with a **Project settings** section to fill in.
4. **Look at the diff.** If `CLAUDE.md` has rules that `WORKFLOW.md` now covers, remove them from `CLAUDE.md`, keeping only what's particular to this project.
5. **Commit and open a pull request** (see `open-pr`). Say which devops version it brings: it's in `.claude/devops/SOURCE`.

## Improving the shared workflow

When you learn something in a project that would help in every project (a check that caught a bug, a rule that saved a mistake), offer to add it to acjay/devops:

1. Branch there and edit `WORKFLOW.md` or a skill. Keep it generic: projects' particulars belong in their own `CLAUDE.md`.
2. Open a pull request there.
3. Once it merges, sync each project.
