<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/applygo-logo-dark.png">
    <img src="docs/assets/applygo-logo.png" alt="ApplyGo" width="520">
  </picture>
</h1>

<p align="center"><strong>A job-search service run by your own AI assistant, on your own private database.</strong></p>

ApplyGo turns the AI assistant you already use (Claude, ChatGPT, Gemini or another) into a careful job searcher that works for you every day. It reads official employer job boards, screens each posting against a career profile it builds with you, tailors a one-page résumé, and applies only to the jobs you approve.

Everything about you lives in your own private database, with a private dashboard in front of it. Nothing personal is ever written into this repository.

> Let the model do the judgment. Let plain software and a database do the exact work.

## Who it's for

- **Job seekers** who want a steady, thorough search without living on job sites, and who want to stay in control of every application.
- **People comfortable with a little setup.** You fork this repository and create a few free or cheap accounts; your assistant walks you through each step.
- **Builders** who want a worked example of an agent system with durable state, scheduled work and a human approval step.

ApplyGo is not a mass-apply bot. Nothing is submitted unless you approve it, and auto-apply stays off until you turn it on.

## How you'd use it

Once it is set up, a normal day looks like this:

- **It searches while you sleep.** A scheduled sweep reads the job boards of the companies you watch, and fixed rules drop jobs that break your hard requirements (for example location or pay) before any model reads them.
- **Your assistant reviews the rest.** Scheduled tasks screen each candidate, read the promising ones closely, check the employer's own page, and recommend only real fits, each with a score and the reasons.
- **You decide on the dashboard.** Open your private dashboard, read the recommendations, and press **Approve to apply**, **Not now** or **Pass**. Your feedback shapes the next search.
- **It prepares and applies.** For approved jobs it builds a tailored one-page résumé and, once you turn auto-apply on, fills in the application on supported job boards. A CAPTCHA or a question it cannot answer is handed back to you.
- **It keeps track.** If you connect Gmail, confirmations, replies and interview invites update each application's stage, so the dashboard shows where everything stands.

More detail, with who runs each step: [the daily loop](docs/architecture/daily-loop.md).

![ApplyGo job matches with fictional companies and fit scores](docs/assets/job-matches.jpg)

*Screenshots use made-up sample data.*

## What it costs

About **$10–20 a month** for one person, almost all of it the Neon database. GitHub Actions is free on a public fork, the Vercel dashboard is free, and your assistant runs on the subscription you already have (no API key). Details and the settings that keep it low: [costs.md](docs/getting-started/costs.md).

## How it works

Four services, all in your own accounts: your fork on GitHub, a Neon project (database, functions, file storage), a Vercel site for the dashboard, and your AI assistant connected to ApplyGo through MCP (the Model Context Protocol, a standard way for an assistant to use outside tools).

```mermaid
flowchart LR
  YOU([You])
  AI["Your AI assistant"]
  WEB["Private dashboard (Vercel)"]
  GH["Your fork (GitHub): code, playbooks, scheduled sweep"]
  subgraph NEON["Your Neon project"]
    FN["ApplyGo functions"]
    DB[("Your database")]
  end
  ATS["Employer job boards"]

  YOU -->|chat| AI
  YOU -->|approve, pass| WEB
  AI -->|"ApplyGo connector (MCP)"| FN
  AI -.->|reads playbooks| GH
  GH -->|sweep| FN
  WEB --> FN
  FN --> DB
  FN --> ATS
```

The full set of diagrams (data, security, setup, the daily loop): [architecture overview](docs/architecture/overview.md).

## How it's built

The design choices behind the diagram, each with its reason. The longer version is in [design decisions](docs/architecture/design-decisions.md).

- **Code does the exact work; the model does the judgment.** Reading job boards, matching a posting to one already seen, and date, title and country rules are plain code with tests. The model reads what is left and decides fit, because exact work has to give the same answer every time and judgment does not. ([Job boards](docs/ats/hydration.md), [the search loop](docs/search/production-loop.md))
- **Hard filters run before a job is saved.** A new posting that breaks one of your fixed rules is recorded in a small audit table and never reaches review, so the model spends nothing on jobs that cannot match. A posting with missing or unclear evidence is kept for review, not dropped. ([Hard filters before saving](docs/architecture/pre-persistence-hard-filters.md))
- **The assistant never runs SQL.** It calls named tools on one MCP server, each scoped to one person. Every write carries a `request_id` and commits together with its receipt, so a retried call returns the first result and writes nothing twice. ([ApplyGo MCP tools](docs/automation/applygo-mcp.md))
- **A failed job board is "unknown", never "zero jobs".** A source that errors or answers incompletely is recorded as failed, and its cached jobs stay. A run cannot be marked complete until every assigned source has an outcome. ([Job boards](docs/ats/hydration.md))
- **Nothing is submitted without your approval.** Auto-apply is off until you turn it on, and by default the apply queue hands out only jobs you approved one by one on the dashboard. Each apply worker takes a lease with a time limit (`FOR UPDATE SKIP LOCKED`), so two workers cannot take the same job, and a crashed worker's job returns to the queue. The engine stops at a CAPTCHA and never solves one. ([Auto-apply](docs/automation/auto-apply.md))
- **Personal data lives only in your own database and storage.** The repository holds code and made-up examples. A check in CI fails any change that adds a real email address, an installation ID or a listed private term, which is what makes a public fork safe. ([Where data lives](docs/architecture/where-data-lives.md))
- **Access uses short-lived codes and stored hashes.** Your assistant connects through OAuth with PKCE and a five-minute pairing code; your browser trades the same kind of code for its own revocable credential. The database stores only SHA-256 hashes of codes and credentials. ([Access and security](docs/architecture/access-and-security.md))
- **Schema changes are numbered migrations.** The runner records a checksum for each applied file and refuses a file that changed afterwards. CI applies the whole chain to an empty PostgreSQL 16 database on every change under `neon/`. ([Schema changes](docs/development/schema-evolution.md))
- **Over 800 automated tests run offline.** Unit tests cover the job-board adapters, the MCP contracts, the apply engine and the dashboard. Separate CI jobs replay a two-person search against a throwaway PostgreSQL database and drive the dashboard and the apply engine in a real browser against local fixtures. No test touches an employer site. ([Build and verify](docs/development/verification.md))

## Get started

Fork this repository, open your fork with your AI assistant, and say **"set me up"**. Setup takes about an hour including the profile interview. The assistant explains each step, asks for each account when it needs it, and keeps a checklist you can resume any time.

If your assistant needs more to go on, paste this:

```text
Set me up. Read AGENTS.md in this repository and follow it: explain what ApplyGo is
and what it costs, then take me through the setup checklist one step at a time,
showing done / now / next. Use only my accounts and my answers, stop whenever a step
needs my hands, and never write my private information into repository files.
```

| Step | Minutes | What happens |
|---|---|---|
| Setup checklist | about 50 | Accounts, database, keys, functions, dashboard, connector and a setup test, each verified ([checklist](AGENTS.md#setup-checklist-about-50-minutes)) |
| Onboarding | the rest of the hour | Upload your résumés, short interviews about your work, your requirements and the job types that fit you ([flow](AGENTS.md#onboarding-after-setup)) |
| First search | a few | One supervised search; you check the results before anything is scheduled |
| Every day after | 0 | Scheduled searches fill your dashboard; you approve what to apply to |

- Which assistant suits which part: [which-assistant.md](docs/getting-started/which-assistant.md).
- Doing it by hand instead: the [install guide](docs/getting-started/install.md) and the [replication guide](docs/getting-started/replication-guide.md).

Rules that keep you safe:

- Your profile, résumés, applications and email stay in your database and private storage, never in git. Forks are public, so nothing personal goes into repository files.
- Nothing is submitted unless you approve it.
- Values in angle brackets, such as `<your-github-owner>`, are yours to fill in. The people in examples (Alex, Blair) are fictional.

## Responsible use

ApplyGo reads employers' own job boards through their public endpoints, with no login. It never solves a CAPTCHA: it stops and hands the form to you. It submits an application only after you turn auto-apply on, by default only for jobs you approved one by one, and it sends no message on its own.

You are responsible for following the terms of the sites and services you use it with, and for the truth of everything submitted in your name. The details, including the optional LinkedIn and email outreach playbooks: [responsible use](docs/responsible-use.md).

## Map of the repository

| Folder | What's in it |
|---|---|
| [`playbooks/`](playbooks/README.md) | Playbooks: plain-language instructions your assistant follows for setup, onboarding, searching, applying and outreach, and the scheduled [routines](playbooks/routines/README.md). |
| [`apply/`](apply/README.md) | The apply engine and the résumé builder. |
| [`api/`](api/README.md) | The dashboard's small server endpoint on Vercel. |
| [`web/`](web/README.md) | The dashboard page. |
| [`neon/`](neon/README.md) | Database migrations, seed data, and the source, build and deploy of the ApplyGo functions. |
| [`scripts/`](scripts/README.md) | Build steps, checks, tests and the command-line helpers your assistant runs. |
| [`examples/`](examples/README.md) | Made-up sample data for the demo dashboard and the tests. |
| [`docs/`](docs/README.md) | Guides: getting started, architecture, automation, operations and troubleshooting. |

Also at the top level: [`AGENTS.md`](AGENTS.md) (the entry point every assistant reads first), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`SECURITY.md`](SECURITY.md) and the [changelog](CHANGELOG.md).

## License and contributing

ApplyGo is open source under the [MIT License](LICENSE), with no warranty. Improvements come back as pull requests from your fork: [CONTRIBUTING.md](CONTRIBUTING.md) covers the branch, the checks to run and what a pull request needs. Report security problems privately as described in [SECURITY.md](SECURITY.md), never in a public issue. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
