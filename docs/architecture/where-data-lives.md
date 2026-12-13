# Where data lives

Question answered: **Which things live in Git, which live in each service's secret store, and which live only in the person's own database and storage?**

The rule: **Git holds code and templates only. Everything about a person lives in that person's database and storage. Each credential lives in the one service that uses it.**

Nothing personal and no secret value is ever written to a repository file, even in a person's own fork, because a fork of a public repository is public. Keeping each credential in one place also limits what a leak of any single service exposes.

Back to the [architecture overview](overview.md). Why: [design decision 9](design-decisions.md#9-personal-data-never-enters-the-repository).

## 2. Where data lives

```mermaid
flowchart TB
  subgraph GIT["Git: your fork, public"]
    CODE["Code, functions, migrations"]
    DOCS["Docs, diagrams, playbooks"]
    TPL["Templates, fictional examples"]
  end

  subgraph SEC["Each service's own secret store"]
    GHS["GitHub Actions secrets and variables"]
    NFE["Neon function environment"]
    VCE["Vercel project environment"]
    CON["Assistant connector sign-in"]
    BRW["Browser: device credential"]
  end

  subgraph MINE["Your Neon project, private"]
    DB[("Database applygo_production")]
    FILES[("Storage: resume files")]
  end

  CODE -->|"deploy workflow"| NFE
  GHS -->|"NEON_API_KEY"| NFE
  NFE -->|"runtime connection"| DB
  NFE -.->|"storage keys from Neon"| FILES
  VCE -->|"dashboardapi address"| NFE
  CON -->|"OAuth token"| NFE
  BRW -->|"device token, via Vercel"| NFE
```

## What lives where

| Kind of data | Lives in | Never in |
| --- | --- | --- |
| Code, migrations, function sources, workflows | Git | — |
| Docs, diagrams, agent playbooks, routine templates | Git | — |
| Example data | Git, fictional only (`alex`, `blair`, `example.com`) | real names, employers, schools, places |
| Profile, career evidence, resume content, preferences, screening rules | Database | Git, issues, Actions logs |
| Jobs, search runs, decisions, applications, events, follow-ups | Database | Git, issues, Actions logs |
| Installation settings (public MCP URL, playbooks in the database) | Database (`mcp_setting`, `agent_playbook`) | Git |
| Pairing codes, device credentials, OAuth tokens | Database stores **hashes only**. The browser keeps its device credential, the assistant keeps its OAuth tokens, and a pairing code expires five minutes after it is made. | Git, chat, issues |
| Master résumé wording | With Google Drive (recommended): one Google Doc per résumé base in the person's own Drive, and the database keeps the structured copy the builder uses (`resume_base`). Without Drive: only `resume_base` | Git, files in the repository |
| Resume PDFs | Neon Storage, bucket `applygo-resumes`, key prefix = person ID | Git, public links |
| Local operator session (scripted connections) | `$APPLYGO_OPERATOR_DIR/config.json`, mode `0600`, outside the repository | Git |
| Apply credentials and browser sessions for employer sites | `.applygo-apply/` (git-ignored, mode `0600`) or the encrypted vault | Git |

## Which credential lives in which store

| Credential or setting | Used for | Lives in |
| --- | --- | --- |
| `NEON_API_KEY` (secret), `NEON_PROJECT_ID` (variable) | Deploying the functions through the Neon API | GitHub Actions secret and variable, environment `neon-functions` |
| Database connection for the functions | Each function's runtime connection as role `applygo_runtime` | Each Neon function's encrypted environment (`APPLYGO_DATABASE_URL`). By default the deploy fetches it from the Neon API with `NEON_API_KEY`; the optional secret `APPLYGO_NEON_DATABASE_URL` overrides it. |
| Relay's trusted repository | `githubrelay` accepting only this fork's workflows | `githubrelay` environment (`APPLYGO_GITHUB_REPOSITORY`, `_REPOSITORY_ID`, `_OWNER`, `_OWNER_ID`), copied from the GitHub context by the deploy workflow; not secret, never typed by hand |
| Relay-to-MCP internal token | `githubrelay` proving itself to `applygomcp` | Neon environment of both functions (`APPLYGO_INTERNAL_TOKEN`). Derived from `NEON_API_KEY` at deploy unless the optional secret `APPLYGO_NEON_INTERNAL_TOKEN` is set. |
| Hydrator token (optional) | Manual hydrator runs; the schedule trigger needs none | Optional GitHub secret `APPLYGO_HYDRATOR_TOKEN`, copied into the `atshydrator` environment |
| Parallel Search key (optional) | Higher limits for `resolve_company_ats` | Optional GitHub secret `APPLYGO_PARALLEL_API_KEY`, copied into the `applygomcp` environment |
| Storage keys | Signing resume links | Injected by Neon into the function (`AWS_*`); nothing to configure |
| Sweep identity | The sweep calling the relay | **No stored secret.** A short-lived GitHub OIDC token minted per run |
| Sweep wiring | The relay address and the on switch | GitHub Actions secret `APPLYGO_RELAY_URL` (preferred, masked in the public log; a same-named variable also works) and the variable `APPLYGO_SWEEP_ENABLED`. Which people to sweep and the run cap are database settings (`scheduled_sweep`, `sweep_policy`). |
| Cost check wiring | The daily price alert | GitHub Actions secret `NEON_API_KEY`, variable `APPLYGO_COST_CHECK_ENABLED`, and the optional overrides `APPLYGO_COST_THRESHOLDS` and `APPLYGO_COST_SPIKE_GB` (the workflow cannot reach the database; keep them equal to the `cost_alerts` setting) |
| Dashboard API address | The Vercel page and proxy finding `dashboardapi` | Vercel project environment `APPLYGO_DASHBOARD_API_URL` (an address, not a secret) |
| ApplyGo connector sign-in | The assistant calling ApplyGo tools | The assistant's connector settings (OAuth access and refresh token) |
| Dashboard device credential | A browser reading the dashboard | That browser's `localStorage` |

GitHub keeps only deployment wiring and schedules: the secrets and variables above and the workflows' cron lines. Policy lives in the database, where agents and the dashboard read it:

- which people the sweep covers (`scheduled_sweep`), its run cap and concurrency (`sweep_policy`), the cost alert thresholds (`cost_alerts`), the scheduled tasks the watchdog checks (`watchdog_tasks`), the owner (`default_person_id`) and the application log sheet: [installation settings](../automation/applygo-mcp.md#installation-settings);
- each person's recommendation threshold, excluded employers and pay floor: their search profile (`get_search_preferences`).

The variables `APPLYGO_SWEEP_PERSON_IDS`, `APPLYGO_SWEEP_CONCURRENCY`, `APPLYGO_SWEEP_MAX_RUNS_PER_DAY` and `APPLYGO_SWEEP_MIN_RUN_GAP_HOURS` still work as overrides for the sweep workflow; leave them unset so the database is the one source. `APPLYGO_SMOKE_PERSON_ID` is optional; without it the deploy smoke reads the default person.

Secret values are masked in Actions logs and never printed. Actions logs on a public fork are public, so scripts print counts and opaque IDs only.

`npm run check` and CI run a guard (`scripts/checks/check-private-data.mjs`) that fails when a tracked file gains personal or installation-specific data.

See [access and security](access-and-security.md) for how each credential is checked.
