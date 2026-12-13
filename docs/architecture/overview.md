# ApplyGo architecture

Question answered: **What are the pieces of a ApplyGo installation, where does each one run, and how do they talk to each other?**

A ApplyGo installation is four services in your own accounts: your fork on GitHub, a Neon project (database, functions and file storage), a Vercel site for the dashboard, and your AI assistant. The assistant reaches ApplyGo through MCP (the Model Context Protocol, a standard way for an assistant to use outside tools). Plain code reads job boards and stores data; the assistant judges fit and writes; you approve what gets sent.

This page maps the pieces. The pages below each answer one question with a diagram. Every diagram is Mermaid text, so it renders on GitHub and changes in the same pull request as the code it describes.

| # | Diagram | Page |
| --- | --- | --- |
| 1 | System map | [below](#1-system-map) |
| 2 | Where data lives | [where-data-lives.md](where-data-lives.md) |
| 3 | Setup sequence | [setup-and-onboarding.md](setup-and-onboarding.md#3-setup-sequence) |
| 4 | Onboarding flow | [setup-and-onboarding.md](setup-and-onboarding.md#4-onboarding-flow) |
| 5 | Daily loop | [daily-loop.md](daily-loop.md) |
| 6 | Access and security | [access-and-security.md](access-and-security.md) |
| 7 | Database map | [database-map.md](database-map.md) |
| 8 | Open-source model | [open-source-model.md](open-source-model.md) |

Why the system is built this way, with the cost of each choice: [design decisions](design-decisions.md). Also related: [several people on one installation](multi-person.md), [hard filters before saving](pre-persistence-hard-filters.md) and the [install guide](../getting-started/install.md).

## 1. System map

```mermaid
flowchart TB
  YOU([You])
  AI["Your AI assistant"]

  subgraph GH["GitHub: your fork"]
    REPO["Code, docs, playbooks"]
    SWEEP["Actions: job-board sweep every 6 h"]
    DEPLOY["Actions: deploy functions"]
  end

  subgraph NEON["Neon: your project"]
    MCP["MCP server (applygomcp)"]
    DAPI["Dashboard API (dashboardapi)"]
    RELAY["GitHub relay (githubrelay)"]
    HYD["Job-cache refresher (atshydrator)"]
    DB[("Database applygo_production")]
    FILES[("Storage: resume files")]
  end

  subgraph VC["Vercel"]
    WEB["Dashboard page and /api/dashboard"]
  end

  GM["Gmail, optional"]
  ATS["Employer job boards"]

  YOU -->|chat| AI
  YOU -->|browser| WEB
  AI -->|"MCP, OAuth"| MCP
  AI -.->|reads playbooks| REPO
  AI -.->|own connector| GM
  WEB --> DAPI
  SWEEP -->|"OIDC token"| RELAY
  RELAY --> MCP
  DEPLOY -->|"Neon API"| NEON
  REPO -->|"push to main"| VC
  MCP --> DB
  DAPI --> DB
  HYD --> DB
  DAPI -.->|"signed download links"| FILES
  MCP -.->|"signed upload links"| FILES
  MCP --> ATS
  HYD --> ATS
```

Plain-text version:

```text
You ── chat ──> your AI assistant ── MCP + OAuth ──> applygomcp ──┐
                    │  └─ optional Gmail connector                │
                    └─ reads playbooks from your fork             │
You ── browser ──> Vercel dashboard ──> dashboardapi ─────────────┤
GitHub Actions sweep ── OIDC ──> githubrelay ──> applygomcp ──────┤
Neon schedule ──> atshydrator ────────────────────────────────────┤
                                                                  v
                                     Neon Postgres applygo_production
                                     Neon Storage (resume files)
applygomcp and atshydrator ──> employer job boards (Greenhouse, Lever, Ashby, ...)
```

Terms used in the diagram and on the other architecture pages:

| Term | Meaning |
| --- | --- |
| ATS | Applicant tracking system: the software behind an employer's job board (Greenhouse, Lever, Ashby, Workday and others). |
| Sweep | The scheduled job that reads every watched job board for a person. |
| Hydrator | The function that refreshes the shared cache of job-board postings. |
| OIDC token | A short-lived identity token that GitHub mints for one workflow run, so the sweep needs no stored secret. |
| Playbook | A Markdown file of instructions the assistant follows for one job. |

## What each piece does

| Piece | Where it runs | What it does | Source |
| --- | --- | --- | --- |
| Your fork | GitHub | Code, migrations, docs, agent playbooks, workflows. Nothing personal. | the whole repository |
| `applygomcp` | Neon Function | The ApplyGo MCP server: every tool the assistant uses (search runs, job-board ingestion, review, jobs, applications, preferences). It is its own OAuth server and grants access through pairing codes. It refuses writes from viewer connections, and it never sends mail or submits applications. | `neon/functions/src/applygo-mcp/` |
| `dashboardapi` | Neon Function | Returns dashboard data and accepts the dashboard's few writes (feedback, approve to apply, moving a near miss to Jobs, networking marks). Pairs devices. Signs 15-minute resume links. | `neon/functions/src/applygo-dashboard-api/` |
| `githubrelay` | Neon Function | Accepts a GitHub OIDC token from the sweep workflow and forwards allowlisted tool calls to `applygomcp` with an internal token. | `neon/functions/src/applygo-github-relay/` |
| `atshydrator` | Neon Function | Refreshes the shared job-board cache (`ats_job_snapshot`), eight boards per run, least recently attempted first. Started by an optional Neon schedule trigger (hourly at :17 UTC) or a manual call. | `neon/functions/src/career-ats-hydrator/` |
| Database | Neon Postgres, database `applygo_production`, schema `career` | Everything about the person and the search: profile, evidence, preferences, jobs, runs, applications, access hashes, playbooks. | `neon/migrations/` |
| Resume storage | Neon Object Storage, bucket `applygo-resumes` | Resume files, under a per-person key prefix. Private; read and written only through short-lived signed links. | `neon/functions/src/applygo-dashboard-api/resume-link.mjs`, `neon/functions/src/applygo-mcp/resume-upload.mjs` |
| Dashboard | Vercel | Static page built by `npm run build` from `web/`, plus one small proxy function `/api/dashboard` that forwards to `dashboardapi`. | `web/`, `scripts/build/build-dashboard.mjs`, `api/dashboard.mjs`, `vercel.json` |
| Job-board sweep | GitHub Actions, `applygo-ats-sweep.yml` | Every 6 hours (when `APPLYGO_SWEEP_ENABLED` is `true`), fetches every watched job board for each person in parallel through the relay and applies the fixed hard filters. It never recommends. | `scripts/sweep/parallel-sweep.mjs` |
| Function deploy | GitHub Actions, `deploy-neon-functions.yml` | Manual. Builds the four functions and deploys them through the Neon API, then runs read-only smoke checks. | `neon/functions/build.mjs`, `deploy.mjs`, `smoke.mjs` |
| Database upgrade | GitHub Actions, `neon-upgrade.yml` | Manual, for an owner whose machine cannot reach the database. Gets the database owner's direct connection through the Neon API and runs `node neon/migrate.mjs upgrade`: a dry run by default, optionally on a rehearsal copy of the branch, with a backup branch before it applies. | `scripts/operator/neon-owner-url.mjs`, `neon/migrate.mjs` |
| Cost check | GitHub Actions, `applygo-cost-check.yml` | Daily (when `APPLYGO_COST_CHECK_ENABLED` is `true`), reads the Neon project's usage counters, projects the month's cost and fails the run when the projection crosses a threshold, so GitHub emails you. | `scripts/cost/neon-cost-check.mjs` |
| Assistant | Claude, ChatGPT, Gemini or Codex | Onboarding, review, resumes, follow-up. Connects to `applygomcp` as a custom MCP connector. The three scheduled missions (Job Search Funnel, Gmail Lifecycle + Leads, Funnel Repair + ATS Health) run as the assistant's own scheduled tasks. | `AGENTS.md`, `playbooks/`, `docs/automation/` |
| Gmail | The assistant's own Gmail connector, optional | Lets the assistant reconcile application confirmations, replies and rejections. ApplyGo stores only the resulting events and per-message checkpoints. | `playbooks/applications/gmail-lifecycle-intake.md` |
| Employer job boards | Greenhouse, Lever, Ashby, SmartRecruiters, Workday and others | Public job feeds. Read only. | `neon/functions/src/applygo-mcp/ats-fetch.mjs` |

### How the functions are built

The function sources live in `neon/functions/src/`, and `neon/functions/build.mjs` bundles each one for Node.js 24. Every handler reaches the database through `neon/functions/runtime-db.mjs`, which connects only to a `*.neon.tech` host and the `applygo_production` database. With any other target it refuses to connect, so a misconfigured function cannot write to the wrong database.

### Earlier backend (historical)

Installations created before ApplyGo moved to Neon ran the database and the functions on Supabase. That backend is retired and its files were removed from the repository; git history keeps them. To move an old installation, see [Historical: installations that used Supabase](../development/deploy-functions.md#historical-installations-that-used-supabase).

## Design invariants

These rules hold everywhere in the system. [Design decisions](design-decisions.md) gives the reason and the cost of each.

- Every call about a person names one explicit `person_id`.
- Employers and job boards are shared; career, search and application state belongs to one person ([several people](multi-person.md)).
- A person's hard policy (pay, place, deal-breakers) is separate from the adaptive search strategy, and a search or optimizer run never changes it.
- A source that failed is unknown, never "zero jobs".
- The schema changes only through reviewed, numbered migrations in `neon/migrations/`.
- Nothing personal is written to the repository. It lives in the person's database and storage; credentials live in the service that uses them ([where data lives](where-data-lives.md)).
- The agent applies only to jobs the person approved.
