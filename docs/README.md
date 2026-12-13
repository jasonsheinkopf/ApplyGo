# ApplyGo documentation

This is the map of the ApplyGo guides: every page, with the question it answers. It has the same six sections, in the same order, as the documentation site, which [`mkdocs.yml`](../mkdocs.yml) builds from these files ([build and verify](development/verification.md#the-documentation-site)).

The scheduled routines and the other playbooks (instructions written for your assistant) live in [`../playbooks/`](../playbooks/README.md); the site includes them under **Run it**.

New here? Read the [README](../README.md), then [what it costs](getting-started/costs.md), then [install](getting-started/install.md). Judging how it is built? Read [design decisions](architecture/design-decisions.md) and the [architecture overview](architecture/overview.md).

When a page and the code disagree, the code wins; please open an issue or a pull request for the page.

## Get started

| Page | What it answers |
| --- | --- |
| [README](../README.md) | What ApplyGo is, who it is for, what it costs, in five minutes. |
| [What it costs](getting-started/costs.md) | The monthly bill and the settings that keep it low. |
| [Which assistant](getting-started/which-assistant.md) | What your assistant can do, and where its scheduled routines are. |
| [Install](getting-started/install.md) | The core installation, step by step: database, functions, dashboard. |
| [Setup from scratch](getting-started/replication-guide.md) | The whole path, setup and auto-apply, with the steps that need your hands. |
| [Installation manifest](getting-started/installation-manifest.md) | The private file that lets a half-finished setup resume without duplicates. |
| [Connect your assistant](getting-started/connect-assistant.md) | What the ApplyGo connector is and how to connect it. |
| [Deploy the dashboard](getting-started/vercel-dashboard.md) | The Vercel dashboard and pairing a browser. |
| [Build your profile](onboarding/profile.md) | The onboarding interview that builds your career profile. |
| [Responsible use](responsible-use.md) | What ApplyGo does on other sites, where it stops, and what you are responsible for. |
| [`AGENTS.md`](../AGENTS.md) | The entry point every assistant reads first: the setup checklist and onboarding. |

## How it works

| Page | What it answers |
| --- | --- |
| [Overview](architecture/overview.md) | The pieces of an installation and how they talk, with diagrams. |
| [Design decisions](architecture/design-decisions.md) | The main design choices and the reason for each. |
| [The daily loop](architecture/daily-loop.md) | What happens every day once it runs, and who does each step. |
| [Setup and onboarding](architecture/setup-and-onboarding.md) | Who does what from a fresh fork to the first search. |
| [Where data lives](architecture/where-data-lives.md) | What is in Git, in each service's secret store, and only in your database. |
| [Access and security](architecture/access-and-security.md) | Who can reach your data, with which credential; the security model. |
| [Several people](architecture/multi-person.md) | Running more than one person on one installation. |
| [Database map](architecture/database-map.md) | The main tables and how they connect. |
| [Open-source model](architecture/open-source-model.md) | Upstream, your fork, and how changes move between them. |
| [The search loop](search/production-loop.md) | How the search decides what to recommend. |
| [Hard filters before saving](architecture/pre-persistence-hard-filters.md) | Rules that drop postings before they are saved. |
| [Job boards (ATS)](ats/hydration.md) | Which employer boards ApplyGo reads, and how the cache stays fresh. |
| [Open jobs dataset](ats/open-jobs-dataset.md) | The optional third-party dataset, its license, and what is read from it. |
| [Job tags](search/job-tags.md) | The built-in Remote filter and your own labels on recommended jobs, added in the dashboard or through your agent. |
| [The optimizer](optimizer/feedback-loop.md) | How the search learns without changing your rules. |
| [The dashboard](observability/dashboard.md) | What each dashboard view shows. |

## Run it

| Page | What it answers |
| --- | --- |
| [Scheduled tasks](automation/scheduled-tasks.md) | The three core scheduled tasks (the missions): what each may do and the rules they share. |
| [Routines](../playbooks/routines/README.md) | How to schedule each task in your assistant, and the routines themselves. |
| [Discovery lanes](automation/discovery-lanes.md) | Optional extra routines that widen the search. |
| [Parallel job-board sweep](automation/parallel-sweep.md) | The GitHub Actions sweep that speeds up retrieval. |
| [Operator sweep runner](automation/operator-sweep.md) | The command-line driver for a run's job-board sweep. |
| [Worker issue queue](automation/worker-queue.md) | How routines hand problems to each other. |
| [Auto-apply](automation/auto-apply.md) | The apply engine and its safety rules. |
| [Résumé tailoring](automation/resume-tailoring.md) | One-page tailored résumés and their checks. |
| [Prompt versioning](automation/prompt-versioning.md) | Where every prompt is versioned. |
| [Playbooks](../playbooks/README.md) | Every instruction file your assistant follows, by job. |

## Operate and fix

| Page | What it answers |
| --- | --- |
| [Health checks and incidents](troubleshooting/health-checks.md) | What to check when something breaks, and how to record it. |
| [Whole-pipeline verification](troubleshooting/pipeline-verification.md) | Proving the code offline and one installation live. |
| [Fresh operator session](operator/fresh-session.md) | Giving a new cloud session access without copied tokens. |
| [Operator cycle helpers](operator/cycle-helpers.md) | The commands a review cycle runs. |
| [Deploy the functions](development/deploy-functions.md) | Deploying the Neon functions, the hydrator trigger and rollback. |
| [Dashboard deploys from GitHub](automation/vercel-production-sync.md) | How `main` reaches the Vercel dashboard. |

## Reference

| Page | What it answers |
| --- | --- |
| [ApplyGo MCP tools](automation/applygo-mcp.md) | Every connector tool, who may call it, and how it behaves. |
| [Database tables](database/schema.md) | Every table: what it holds, who writes and reads it. |
| [`neon/`](../neon/README.md) | Migrations, seeds and the functions' source, build and deploy. |
| [ATS hydrator function](../neon/functions/src/career-ats-hydrator/README.md) | The hydrator's own notes. |

## Contribute

| Page | What it answers |
| --- | --- |
| [`CONTRIBUTING.md`](../CONTRIBUTING.md) | Branches, checks and what a pull request needs. |
| [Build and verify](development/verification.md) | The local checks, the demo and the documentation site. |
| [Schema changes](development/schema-evolution.md) | How to change the database safely. |
| [Parallel agent work](development/agent-issues.md) | How several coding agents share work through issues. |
| Code folders | [`apply/`](../apply/README.md), [`api/`](../api/README.md), [`web/`](../web/README.md), [`scripts/`](../scripts/README.md), [`examples/`](../examples/README.md) |
| [`SECURITY.md`](../SECURITY.md), [Code of Conduct](../CODE_OF_CONDUCT.md), [Changelog](../CHANGELOG.md) | Reporting security problems, community rules, release notes. |

## Moved pages

These older paths hold a one-line pointer to the page that replaced them, so existing links keep working. They will be removed in the next release.

| Old path | Now |
| --- | --- |
| `security/model.md` | [Access and security](architecture/access-and-security.md) |
| `troubleshooting/error-log.md` | [Health checks and incidents](troubleshooting/health-checks.md) |
| `database/identity-evidence.md`, `database/jobs-ats.md`, `database/applications-documents.md`, `database/search-optimization.md` | [Database tables](database/schema.md) |
| `automation/routines/*` | [`playbooks/routines/`](../playbooks/routines/README.md) |
| [`START_HERE.md`](../START_HERE.md) | [README](../README.md) |

## Other files in this folder

- [`assets/`](assets/): the logo files, the site stylesheet and the dashboard screenshots (made-up sample data). [`scripts/docs/screenshots.mjs`](../scripts/docs/screenshots.mjs) takes the screenshots from the demo build.
- [`mkdocs-hooks.py`](mkdocs-hooks.py): part of the site build. It chooses the published files and turns links to code into links to the file on GitHub.
