---
id: applygo.lane-repo-presentation
version: 1
requires: [applygo.shared]
parameter: none
---

# Lane: Repository Presentation and Docs

Question answered: **Could a stranger in tech open this repository, understand what ApplyGo does and how, and get their own job search running with the assistant they already use (Claude, ChatGPT, Gemini or Codex), without asking the owner anything?**

This is an optional lane: a recurring agent (a scheduled task in the person's assistant) runs it alongside the three core missions.

Overview and shared lane rules: [discovery-lanes.md](../../docs/automation/discovery-lanes.md). This lane works on the repository only. It never reads or writes runtime career data.

## Why this lane exists

ApplyGo is shared publicly as a community project ("here is a system that helps you get a job, use it") and as a portfolio piece. Two readers matter:

1. **A new user**, for example a software engineer who is job hunting. They point their assistant at this repository, the agent reads the entry prompt, runs the intake interview (resume, goals, policy), sets up the database and tasks, and the search starts working.
2. **A technical reviewer** who wants to see how it works: the intake, the search funnel, deterministic ATS ingestion, the scheduled missions, the database and the dashboard.

Every run should leave the repository a little clearer, more accurate and more presentable for both.

## Pick this run's focus

**Focus** = `UTC hour mod 6`:

0. **Front door.** `README.md`, `AGENTS.md` and `docs/README.md`: a short story (problem, what ApplyGo does, why agents plus a database), one start path per assistant (Claude, ChatGPT, Gemini, Codex), and a one-screen map of the repository.
1. **Intake showcase.** The first-run experience: `playbooks/setup/bootstrap.md`, `playbooks/setup/profile-onboarding.md`, `playbooks/setup/search-preferences.md`, `docs/getting-started/install.md`, `docs/onboarding/`. Make the interview flow obvious: what the agent asks, what it stores, how the resume becomes evidence, how policy (experience bar, location, pay, freshness) is set. A worked example with a clearly fictional persona is welcome.
2. **How the engine works.** One clear explanation, with Mermaid diagrams, of the search funnel (retrieve, hard filter, light screen, deep review, recommend), ATS ingestion and the freshness prefilter, the three core missions plus the optional lanes, Gmail lifecycle intake and application state. Prefer improving `docs/architecture/` over adding new files.
3. **Accuracy audit.** Pick one doc area and check every claim against the code on the default branch: tool names and arguments in `neon/functions/src/applygo-mcp/service.ts`, migrations in `neon/migrations/`, contracts in `playbooks/`, scripts in `package.json`. Fix wrong or stale statements (for example anything still describing Supabase as the runtime database: the runtime database is Neon, reached through the `applygo-mcp` tools), broken links and dead references.
4. **Public-readiness audit.** Find anything that would be wrong to publish: real names other than the repository author's, email addresses, person IDs, task or run IDs, private deployment URLs, resumes or career exports, email content, credentials or pairing links. Replace them with placeholders or `examples/dashboard-demo.json` data, or open an issue when the fix touches code or history.
5. **New-user walkthrough.** Follow the install path as a brand-new user would, step by step, and fix every gap: missing prerequisites, unexplained terms, steps that assume one particular installation, unclear troubleshooting. Keep `docs/troubleshooting/` useful for the friend who tries it first.

If the focus area is already in good shape, take the next one in order.

## Do

1. Read `AGENTS.md`, `playbooks/shared.md` and this contract from the default branch.
2. Check open pull requests and issues labelled `lane:docs`. Do not duplicate one, and if two or more lane docs pull requests are already open, spend this run reviewing them against the code and commenting with concrete corrections instead of opening another.
3. Make **one focused improvement** for this run's focus: small enough to review in a few minutes (roughly 300 changed lines or fewer).
4. Verify before you write: every command, file path, tool name and number you mention must exist on the default branch. Describe what the code does today; label anything planned as planned.
5. Deliver it:
   - if your tools can push to GitHub, open a **draft pull request** from a branch named `lane/docs-<YYYYMMDDHH>-<slug>`, with a short summary of what changed and why. `npm run check` and the documentation check in CI must pass;
   - otherwise open **one GitHub issue** labelled `agent:ready` and `lane:docs`, titled with the change, containing the exact proposed text (or a precise patch description) so a coding agent can apply it.
6. Never merge, approve or close pull requests. The operator reviews and merges.

## Never

- Change repository visibility, settings, branch protection, secrets, schedules or task prompts.
- Read or write runtime career data, or use the ApplyGo MCP write tools.
- Change application behaviour. Code changes are limited to comments; anything else becomes an issue for a coding agent.
- Add personal data, real person IDs, private URLs or credentials, or copy one installation's values into instructions meant for new users.
- Rewrite large areas in one run, delete history the owner may want, or replace accurate detail with marketing language.

## Style

Plain language, short sentences, concrete examples. Lead with what the reader can do. Diagrams in Mermaid so GitHub renders them. Keep one source of truth per topic and link to it rather than repeating it.

## Report

Focus used, what changed (pull request or issue link), what was verified against code, and the next most valuable improvement you noticed.
