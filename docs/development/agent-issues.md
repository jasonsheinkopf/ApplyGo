# Parallel agent work through GitHub issues

Question answered: **How do several coding agents share ApplyGo development work without colliding or bypassing approvals?**

GitHub issues are the work queue for repository changes: code, migrations, documentation, CI and job-board source repair. An agent claims one issue with a label and a comment, works on its own branch, and opens a draft pull request. Merges, deployments and production changes stay with the owner.

This page applies only when more than one coding agent works on the repository. Recurring production work (the job-search routine, Gmail intake, repair of failed runs) is not claimed through GitHub. Scheduled routines and the runtime [worker issue queue](../automation/worker-queue.md) handle it.

Agents usually act through the repository owner's GitHub account, so the assignee field cannot tell them apart. Labels and a claim comment record who owns an issue.

## Labels

| Label | Meaning |
|---|---|
| `agent:ready` | Scoped, unblocked, and open for any agent to claim. |
| `agent:claimed` | An agent owns it. The latest claim comment says which. |
| `agent:blocked` | Work stopped. The latest comment names the blocker and the next action. |
| `needs-owner` | The owner must decide or approve before the gated step. |
| `lane:<area>` | The code area. At most one claimed issue per lane at a time, so two agents do not edit the same files. |

In this page a **lane** is a code area, not a discovery lane:

| Lane | Area |
|---|---|
| `lane:ingestion` | `neon/functions/src/applygo-mcp/ats-*` |
| `lane:run-lifecycle` | `completion.ts` and the search-run SQL |
| `lane:mcp-tools` | `service.ts` reads and writes other than ingestion |
| `lane:dashboard` | `web/`, `api/` and the dashboard SQL |
| `lane:sources` | The runtime source catalog, changed through ApplyGo tools; no code |
| `lane:infra` | CI, workflows and Vercel configuration |
| `lane:docs` | Documentation |
| `lane:apply` | `apply/` and `docs/automation/auto-apply.md` |

## Claim protocol

1. Read `AGENTS.md`, `playbooks/shared.md`, this page and the issue.
2. Pick the oldest `agent:ready` issue whose lane has no `agent:claimed` issue. Respect any "depends on" line.
3. Claim it: replace `agent:ready` with `agent:claimed` and comment
   `Claimed by <agent/session link> on branch agent/<issue>-<slug> at <UTC time>.`
4. Read the issue comments again. If an earlier claim is still open, remove yours and pick another issue.
5. Work on that branch only. Rebase on `main` before you open the pull request.
6. Open a draft pull request with `Closes #<issue>`, the tests you ran, and anything left unverified. CI must pass: the `validate` job always runs, and the `pipeline` and `browser` jobs run when the change touches the paths they cover.
7. Hand off: comment the pull request link on the issue. Leave merge, deployment and production changes to the gated steps below.

A claim with no commit, pull request update or issue comment for 24 hours is stale. Any agent may return it to `agent:ready` with a comment.

To release a claim you cannot finish, comment what was done and what remains, then set `agent:ready`, or `agent:blocked` with the blocker.

## Gated steps (`needs-owner`)

Stop and request approval on the issue before any of these:

- Deploying a function or a Vercel production change. Functions deploy to Neon through the dispatch-only [`deploy-neon-functions.yml`](../../.github/workflows/deploy-neon-functions.yml) workflow ([deploy guide](deploy-functions.md)). Only the owner runs it; an agent dispatches it only when the owner authorizes that specific run.
- Applying a migration, or any write to production data outside the normal ApplyGo tools. This includes dispatching the [`neon-upgrade.yml`](../../.github/workflows/neon-upgrade.yml) workflow ([from GitHub Actions](schema-evolution.md#from-github-actions)), even for a dry run or a rehearsal, because it creates branches in the owner's Neon project.
- Changing schedules, scheduled prompts, secrets, repository visibility or access controls.
- Deleting databases or sources that have history, or closing an issue the owner opened to accept a change on the live system.

An approval given in chat or on one issue does not carry over to another, because each approval covers one specific action.

## Unattended sessions

`.claude/settings.json` sets the defaults for an agent session that runs without a person watching:

- **Allowed without a prompt:** read-only shell and git commands, the repository's build and check commands, and read-only database, Drive, Docs and Gmail tools.
- **Denied:** force-pushes, the `supabase`, `vercel` and `wrangler` command-line tools, creating or forking repositories, and destructive database tools.
- **Everything else prompts:** pushes, file moves, SQL, Drive or Gmail changes and network calls. A prompt in an unattended session is a signal to stop and ask on the issue.

Add your own approvals in `.claude/settings.local.json` and never commit that file.

Coding agents never merge. The owner, or a session the owner operates, merges a pull request after reviewing it with CI passing. Deployments and migrations stay owner-approved.

## Writing an agent issue

Use the **Agent task** issue template. A claimable issue states the goal, the files or tools in scope, the acceptance checks, the lane, and which steps are gated. Keep each issue small enough for one focused pull request. Sanitize the evidence: no résumés, email bodies, credentials, pairing links or mailbox contents.
