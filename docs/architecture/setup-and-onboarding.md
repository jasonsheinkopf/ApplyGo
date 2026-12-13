# Setup and onboarding

Question answered: **Who does what, in which order, from a fresh fork to the first search, and how does onboarding turn resumes into a career database?**

Setup takes about 50 minutes and eight steps: the agent creates the database, deploys the functions and the dashboard, and connects itself, verifying each step before the next. Onboarding then turns the person's résumés and a few short interviews into a private career database, and ends with one supervised search. The person does only what needs their hands: signing in, pasting two keys and answering questions.

Back to the [architecture overview](overview.md). The step-by-step guides are the checklist in [`AGENTS.md`](../../AGENTS.md), the [install guide](../getting-started/install.md), [connect your assistant](../getting-started/connect-assistant.md) and [costs](../getting-started/costs.md).

## 3. Setup sequence

The person forks ApplyGo, opens the fork with their AI assistant and says "set me up". Each step follows the same pattern: explain, do, verify, report. The agent asks for each account or connector only when its step comes, so the person never grants access before it is needed.

```mermaid
sequenceDiagram
  participant P as You
  participant A as Agent
  participant G as GitHub fork
  participant N as Neon
  participant V as Vercel

  Note over P,V: 1. Explain ApplyGo and cost (5 min)
  A->>P: What ApplyGo is, cost, pin this chat
  A->>G: Check it can read the fork
  Note over P,V: 2. Accounts and connectors (10 min)
  P->>A: Connect Neon, GitHub, Vercel when asked
  Note over P,V: 3. Database (5 min)
  A->>N: Create project and applygo_production
  A->>N: Apply migrations, read the schema back
  Note over P,V: 4. Keys and secrets (5 min)
  A->>P: Explain where each key lives
  P->>G: Set NEON_API_KEY and NEON_PROJECT_ID
  Note over P,V: 5. Functions (10 min)
  A->>G: Run "Deploy Neon functions"
  G->>N: Deploy 4 functions, smoke checks
  Note over P,V: 6. Dashboard (5 min)
  P->>V: Import fork, set APPLYGO_DASHBOARD_API_URL
  V->>V: npm run build, deploy
  Note over P,V: 7. Connect the assistant (5 min)
  A->>N: Store a pairing code hash
  P->>A: Add ApplyGo connector, enter code
  Note over P,V: 8. Setup test (2 min)
  A->>N: Check database, functions, connector
  A->>V: Check the dashboard answers
  A->>P: Pass or fail per piece
```

| Step | Who | What gets created | Where it is recorded |
| --- | --- | --- | --- |
| 1. Explain | Agent | Nothing | — |
| 2. Accounts | You (sign-ins, OAuth consent), agent (verifies a harmless read) | Connector sign-ins | Each assistant's connector settings |
| 3. Database | Agent | Neon project, database `applygo_production`, schema from `neon/migrations/` (migration 033 creates the role `applygo_runtime` that the functions use) | Your Neon project |
| 4. Keys | You (paste secrets in GitHub settings), agent (explains) | `NEON_API_KEY` secret, `NEON_PROJECT_ID` variable | GitHub Actions ([where data lives](where-data-lives.md)) |
| 5. Functions | Agent starts the workflow, GitHub runs it | `applygomcp`, `dashboardapi`, `githubrelay`, `atshydrator` | Neon function environments |
| 6. Dashboard | You (import into Vercel), agent (checks it) | Vercel project from the fork, auto-deploying from `main` | Vercel project environment |
| 7. Connect | You (add the connector, enter the code), agent (makes the code) | An OAuth grant for the assistant | `mcp_grant` (hashes) and the assistant |
| 8. Setup test | Agent | Nothing | Pass or fail per piece |

### Progress survives across sessions

Setup can stop and resume in a new chat, because its state is stored outside the conversation:

- **Before the database exists** (steps 1 and 2), a git-ignored local file holds only step names and status.
- **From step 3 on**, the checklist lives in the database: `career.setup_step`, with the install error log in `career.install_error`.
- **Once the connector works** (step 7), the agent writes them with the tools `record_setup_step` and `record_install_error` and reads the checklist back with `get_setup_progress`.

Step 3 applies the migrations with `node neon/migrate.mjs fresh`. Step 8 has no single command yet: the agent runs the checks listed under "Completion means evidence" in the [install guide](../getting-started/install.md).

### Turning the sweep on

Enabling the scheduled sweep comes during onboarding, after the first supervised search ("First search, then the schedule" in the next diagram), so that nothing runs unattended before one search has been checked.

1. Enable Actions once on the fork's Actions tab. GitHub starts workflows disabled on a fork.
2. Set the secret `APPLYGO_RELAY_URL`, and mark each person to sweep with `scheduled_sweep` (`update_installation_settings`).
3. Set the variable `APPLYGO_SWEEP_ENABLED=true`.

The agent explains each one before you set it.

## 4. Onboarding flow

Onboarding builds a private database of everything behind the resume: every role, project, skill and tool, and how each went. Tailored resumes, application answers and interview preparation all draw on it, and only claims backed by that evidence are used.

```mermaid
flowchart TD
  A["Upload past resumes"] --> B["Extract into career tables"]
  B --> C["Interviews: each role and project"]
  C --> D["Requirements: pay, place, direction"]
  D --> E["Agent proposes job types"]
  E --> F["You confirm or edit"]
  F --> G["Find companies, connect job boards"]
  G --> H["First search, then the schedule"]
  H --> J["Pair your browser with the dashboard"]
  J --> I["Optional: job-search email"]
```

| Step | Playbook | Where it lands |
| --- | --- | --- |
| Upload resumes | `playbooks/setup/profile-onboarding.md` | Neon Storage (private, per-person prefix), registered with `register_base_resume` |
| Extract | `playbooks/setup/evidence-capture.md` | `person`, `experience`, `project`, `education`, `publication`, `claim`, `metric`, `skill`, `skill_alias`, `claim_skill`, `source`, written with `save_career_evidence` |
| Interviews | `playbooks/setup/profile-onboarding.md` | More `claim` and `metric` rows, `interview_story`, `fact_issue` for gaps and conflicts. Only `resume_safe`, evidence-backed claims are used later. |
| Requirements | `playbooks/setup/search-preferences.md` | `job_search_profile` (hard policy: pay, location or remote, work mode, deal-breakers). The salary gate has a tool, `update_hard_filters`; the other hard-policy fields have none and are written through a database connector after the person confirms. Work authorization goes on `person` (`update_person_profile`). |
| Job types | `playbooks/setup/search-preferences.md` | `job_search_profile.role_families` through `update_search_preferences`, after the person confirms |
| Companies and boards | `playbooks/discovery/company-discovery.md`, `playbooks/discovery/ats-investigation.md` | `company`, `company_job_source`, `person_company_watch` (`resolve_company_ats`, `promote_known_ats_boards`) |
| First search | `playbooks/search/scheduled-job-search.md` | `search_run`, `job_posting`, then the [daily loop](daily-loop.md) |
| Dashboard | `playbooks/setup/dashboard-access.md` | `dashboard_pairing_code`, `dashboard_device`, `dashboard_access` (hashes only) |
| Job-search email | `playbooks/applications/gmail-lifecycle-intake.md` | `person_workspace` (which mailbox to read), then application events |

The [database map](database-map.md) shows how these tables connect.

An assistant with only the ApplyGo connector can do most of onboarding through its tools: `register_base_resume` and `save_career_evidence` write, `get_career_evidence` reads back, and `get_onboarding_progress` and `save_onboarding_checkpoint` track where the interview stopped. Uploading the resume file itself needs something that can send an HTTP request with the file, such as a shell; without one, the assistant registers the resume with its text, which is what onboarding works from.
