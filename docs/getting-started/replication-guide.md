# Run your own ApplyGo from scratch

Question answered: **What is the whole path from an empty fork to a running job search with auto-apply, and which steps need my hands?**

The path has thirteen phases, numbered 0 to 12, from a private manifest to a first submitted application. Each phase links to the page that holds its detail, and each is done when its check passes, not when its step ran. Your assistant can do most of the work; the last section lists what stays with you.

Every value in angle brackets, such as `<your-project-id>`, is yours to supply. Never copy a value from another installation: its project IDs, URLs, people, rules and task IDs belong to someone else ([`AGENTS.md`](../../AGENTS.md), "Installation boundaries").

## What you end up with

- A private database that holds your career evidence, your hard search rules, jobs, applications and a record of every search run.
- Scheduled reading of official employer job boards, by plain code.
- Three hourly scheduled tasks in your assistant: the Job Search Funnel, Gmail Lifecycle + Leads, and Funnel Repair + ATS Health.
- A private dashboard paired to your own browser.
- Optionally, the `apply/` engine, which fills application forms from your answer sheet and submits only when you allow it.

## What ships in the repository

| Part | What you get | Where |
|---|---|---|
| Schema, job-board reading, dashboard, ApplyGo MCP tools | The database migrations and the four Neon functions | [install.md](install.md), [applygo-mcp.md](../automation/applygo-mcp.md) |
| Three hourly scheduled tasks | Routine files your assistant follows; you create the tasks | [routines](../../playbooks/routines/README.md), [scheduled-tasks.md](../automation/scheduled-tasks.md) |
| Parallel job-board sweep | A GitHub Actions workflow, off until you set `APPLYGO_SWEEP_ENABLED` | [parallel-sweep.md](../automation/parallel-sweep.md) |
| Apply engine for Greenhouse, Workday, Ashby, Lever and Gem | A command-line tool and library. It runs inside the Job Search Funnel task when your assistant has a shell and auto-apply is on | [auto-apply.md](../automation/auto-apply.md) |
| Email verification for parallel apply runs | A resolver that hands each run its own emailed code | [auto-apply.md](../automation/auto-apply.md#parallel-runs-createemailverification) |
| **Needs your submit** flag | The MCP tool `set_manual_submit` sets or clears it; a recorded application event clears it | [dashboard.md](../observability/dashboard.md#needs-your-submit) |
| Application task queue | `lease_application_task`, renew and complete, so parallel apply workers never take the same job | [auto-apply.md](../automation/auto-apply.md#application-task-queue) |
| Credential vault for employer accounts | An encrypted local file (`apply/lib/vault.mjs`); the key never lives in the repository | [auto-apply.md](../automation/auto-apply.md#credential-store) |
| Résumé tailoring | `apply/resume/`: builds a one-page résumé from your private masters file and checks it | [resume-generation.md](../../playbooks/applications/resume-generation.md) |

## Before you start

You need accounts you control:

- **GitHub:** your own fork of this repository. A fork of a public repository is public, which is safe because nothing personal goes into repository files.
- **Neon:** a new project. It hosts the database and the four Neon functions (the ApplyGo MCP, the dashboard API, the GitHub relay and the ATS hydrator).
- **Vercel:** hosts the dashboard.
- **An assistant with scheduled tasks:** Claude, ChatGPT, Gemini or Codex ([which assistant](which-assistant.md)).
- **Google Drive (strongly recommended, not required):** any Google account, a free one is fine, and it can be a new account made just for the job search; you give your assistant access to it. Your résumés sit in Google Docs you can open and edit by hand, even after the assistant updates them, and you can see what it changed. Each application gets one folder for everything about that job. Without Drive everything still works from your database ([Drive layout](#drive-layout)).
- **Gmail (optional, recommended):** a separate Gmail account used only for the job search. The assistant reads it to track confirmations, rejections and replies.

Applying needs a machine with a shell: Node.js 24 (the version CI uses) and Playwright with its browsers. A web chat cannot run the browser. Use a local clone, a Claude Code or Codex session, or another assistant with a shell.

Each provider sets its own prices and plan limits. Check them before you sign up ([cost guide](costs.md)).

## The starting prompt

Paste this into your assistant once your repository is connected (a GitHub connector in a chat assistant, or a Claude Code or Codex session on your clone):

```text
Set up my own ApplyGo installation from the GitHub repository <your-github-owner>/<your-repo>.
Read AGENTS.md, playbooks/shared.md, playbooks/setup/bootstrap.md and
docs/getting-started/replication-guide.md from that repository, then guide me through
the setup one phase at a time. Use only my accounts and my answers. Never copy
another installation's IDs, URLs, people or policy. Run a harmless read on each
connector before acting on it, and confirm the exact target project. Stop and ask me
whenever a step needs my hands: account creation, OAuth consent, approvals, CAPTCHAs.
Keep a private installation manifest outside Git. Report each phase as verified,
partial or not started.
```

### Your assistant

- Any assistant that can add the ApplyGo MCP connector works: it uses OAuth with PKCE and a pairing code ([connect your assistant](connect-assistant.md)). Prove the connection with `get_capabilities` and `get_state` for each person before scheduling anything on it.
- A **shell** assistant (Claude Code, Codex) can also run the repository's scripts, so it can deploy, build résumés and apply. A **connector-only** assistant (ChatGPT, Gemini, the Claude app) does everything else ([which assistant](which-assistant.md)).
- The routines in [`playbooks/routines/`](../../playbooks/routines/README.md) have one row per assistant for scheduling. Use only your assistant's row.

## Phases

Follow the phases in order. A phase is done when its check passes, not when its step ran.

| # | Phase | Do this | Done when |
|---|---|---|---|
| 0 | Manifest | Create the private [installation manifest](installation-manifest.md) under `.applygo-installation/` (git-ignored). | The installation identity is saved before any provider resource exists. |
| 1 | Accounts | [install.md §1](install.md#1-connect-your-accounts): connect each account. | A harmless read succeeds on every connector, against your project. |
| 2 | Database | [install.md §2](install.md#2-create-and-verify-the-database): create the Neon project and `applygo_production`, build the schema with `node neon/migrate.mjs fresh` (it applies `neon/migrations/` in order, records each file and, with `APPLYGO_RUNTIME_PASSWORD`, gives the `applygo_runtime` role its login), then load the two seed files and store the runtime connection string as the secret `APPLYGO_NEON_DATABASE_URL`. | The `career` tables and the dashboard functions read back on the new database. |
| 3 | Functions | [install.md §3](install.md#3-deploy-the-functions): run the **Deploy Neon functions** workflow (`applygomcp`, `dashboardapi`, `githubrelay`, `atshydrator`), then enable the hydrator's schedule trigger. | Each function URL is printed, the smoke checks pass, and a real source hydrates. |
| 4 | Dashboard | [install.md §4](install.md#4-deploy-the-private-dashboard) and [vercel-dashboard.md](vercel-dashboard.md). | Requests with no credential or a bad one get 401; the production URL shows the authorization shell. |
| 5 | MCP connector | Connect your assistant to the `applygomcp` URL with a pairing code ([first connection](connect-assistant.md), [check the connection](connect-assistant.md#check-the-connection-before-relying-on-it)). | `get_capabilities` reports `backend: "neon"`, and `get_state` succeeds for each person. |
| 6 | Profile interview | [install.md §5](install.md#5-build-the-career-profile-through-conversation), [profile-onboarding.md](../../playbooks/setup/profile-onboarding.md), [search-preferences.md](../../playbooks/setup/search-preferences.md). | Evidence and hard policy are read back from the database and reviewed by you. |
| 7 | Pair your browser | [install.md §6](install.md#6-pair-the-browser), [dashboard-access.md](../../playbooks/setup/dashboard-access.md). | Your browser sees only your profiles. |
| 8 | First search | Run one production search by hand ([production-loop.md](../search/production-loop.md)). | Official links, scores, dates and the seven funnel counts are persisted. |
| 9 | Routines | Create the three scheduled tasks, and optionally the sweep ([Routines](#routines)). | The saved tasks are re-read, and the first scheduled run left evidence. |
| 10 | Answer sheet | Build and store your sheet ([Answer sheet](#answer-sheet)). | `validateAnswerSheet` passes, and a dry run fills a form. |
| 11 | Apply | Dry runs first, then turn auto-apply on with an explicit apply policy ([auto-apply.md](../automation/auto-apply.md#apply-policy)). | A submitted application is recorded with evidence and shows on the dashboard. |
| 12 | Drive (recommended) | During onboarding the assistant creates your folders and records them with `save_drive_folders`, files your résumés in `Intake résumés`, and creates a master Google Doc in `Résumé templates` for each résumé base ([Drive layout](#drive-layout), [résumé generation](../../playbooks/applications/resume-generation.md)). Without Drive, skip this step. | `get_drive_folders` reports `drive_connected: true` with nothing missing; `get_resume_bases` lists each base with its Doc and revision; artifacts land in your folders, not another person's. |

Setup is complete only when the [completion checks](install.md#completion-means-evidence) pass. Report anything unverified as partial.

## Answer sheet

The answer sheet is the only source of truth for what the engine types into a form. The schema, a fictional example and the validation rules are in [auto-apply.md](../automation/auto-apply.md#answer-sheet-schema-version-1). Build it from the profile interview and a short extra interview:

1. Identity, address, links and current employer come from the profile you already reviewed.
2. Ask directly about work authorization, sponsorship, conflicts of interest, relocation, travel and consents. Never infer them.
3. Leave `demographics.decline_first` as `true`. Add a `fallbacks` entry only for a question you want answered when no decline option exists, and only with your own truthful answer.
4. Add `text_answers` for free-text questions you see often. Leave anything unknown out: a missing value sends the question to you instead of a guess.
5. Validate with `validateAnswerSheet` from `apply/index.mjs`, then do a dry run.

The runtime keeps one sheet per person in `career.person_workspace.config.application_answers`, and `get_state` returns it. After the first sheet is stored, change individual answers with the owner-only ApplyGo MCP tool `update_application_answers` ([applygo-mcp.md](../automation/applygo-mcp.md#answer-sheet-update_application_answers)), which merges top-level keys, refuses credential-like keys and audits each change. Storing the first full sheet is still an administrative database write, so you approve it. Keep exported copies under `.applygo-apply/` (git-ignored), and never put passwords or account records in the sheet.

## Routines

A routine is a saved prompt your assistant runs on a schedule. You own the schedule: a routine never creates, pauses, re-enables or edits its own task ([shared rule 13](../../playbooks/shared.md)).

| Routine | Cadence | Runs where | Doc |
|---|---|---|---|
| Job Search Funnel | Hourly, for example :20 | Your assistant's scheduled task | [scheduled-tasks.md](../automation/scheduled-tasks.md) |
| Gmail Lifecycle + Leads | Hourly, for example :35 | Your assistant's scheduled task | [scheduled-tasks.md](../automation/scheduled-tasks.md) |
| Funnel Repair + ATS Health | Hourly, for example :50 | Your assistant's scheduled task | [scheduled-tasks.md](../automation/scheduled-tasks.md) |
| Parallel job-board sweep (optional) | Every 6 hours | GitHub Actions, `applygo-ats-sweep.yml` | [parallel-sweep.md](../automation/parallel-sweep.md) |
| Optional lanes (extra routines that widen the search) | Hourly | Your assistant's scheduled tasks | [discovery-lanes.md](../automation/discovery-lanes.md) |

- **Create the tasks** as [How to schedule a routine](../../playbooks/routines/README.md#how-to-schedule-a-routine) describes for your assistant. Save each task's title and returned ID in the database as the installation's `watchdog_tasks` setting (`update_installation_settings`), never in Git.
- **The sweep's schedule** is a cron line in the workflow, in UTC. Change it in your fork if other hours suit you better, before you enable the sweep.
- **Applying has no task of its own.** The Job Search Funnel carries the apply stage. It runs only when your assistant has a shell with Playwright and auto-apply is on for that person; with a chat-only assistant nothing scheduled submits ([auto-apply.md](../automation/auto-apply.md#apply-cycle-routine)).

## Drive layout

Google Drive is strongly recommended, from experience, but not required.

**Why.** Your résumé sits in a document you can open and edit by hand, including after the assistant updates it, and its version history shows what the assistant changed. Each application also gets one folder that you and the assistant both use for everything about that job, found the same way by both of you: the résumé sent, the answers, research, and an interview prep & notes doc you can open on your phone during an interview. A free Google account works, and it can be a new one made just for the job search; you give your assistant access to it.

**Without Drive** everything still works inside the assistant. You hand it your existing résumés and documents; it stores them in your database (`register_base_resume` and the career evidence tools), builds your profile from them, keeps each résumé base in the database (`save_resume_base` with no Doc) and builds tailored PDFs from there into your Neon storage. You change wording by asking the assistant, which shows you the text and saves it after you approve. Nothing is uploaded to Drive. The database keeps your reusable interview stories but has no per-job prep doc, so interview prep happens in the conversation.

**With Drive** the assistant creates this layout during onboarding and records it in your database:

```text
ApplyGo/
  <Your full name>/                              root_folder_id
    Intake résumés/                              intake_folder_id: everything you gave as source material (PDF, DOCX, Google Doc), read-only
    Résumé templates/                            templates_folder_id: one master Google Doc per résumé base
    Applications/                                applications_folder_id
      <Company> - <Role>/                        one per application
        <Your name> - <Company> <Role> - Resume.pdf
        <Your name> - <Company> <Role> - Application Answers
        <Company> - <Role> - Interview prep & notes
        <Company> - <Role> - Research
```

Master résumés are Google Docs, not DOCX, because you and the assistant both edit them. You can edit one by hand at any time; the assistant syncs each change into the stored base before it builds a résumé ([résumé tailoring](../automation/resume-tailoring.md)).

The recommended workflow, end to end: give the assistant your documents → they are stored in the database (and filed in `Intake résumés`) → your profile is built → master Docs are created in `Résumé templates` → each base is synced to the database → a tailored PDF is built per job → it is filed with the answers, research and interview prep under `Applications`.

The folder ids live in your `career.person_workspace` row. The assistant reads them with `get_drive_folders` and records them with `save_drive_folders` ([ApplyGo MCP](../automation/applygo-mcp.md#drive-folders)):

| Tool field | Column | Folder |
|---|---|---|
| `root_folder_id` | `drive_root_folder_id` | `ApplyGo/<Your full name>/`. Recording it is what makes Drive connected. |
| `intake_folder_id` | `drive_reference_resumes_folder_id` | `Intake résumés/` |
| `templates_folder_id` | `drive_templates_folder_id` | `Résumé templates/` |
| `applications_folder_id` | `drive_applications_folder_id` | `Applications/` |

Each master Doc is recorded on its base in `career.resume_base`; each application's folder and documents in `career.application.artifacts` (`set_application_artifacts`). The database stays the record of truth for everything else ([overview.md](../architecture/overview.md)). Route each person through `career.person_workspace`, never through whoever owns the connected Google account ([multi-person.md](../architecture/multi-person.md)). Nothing in the repository writes to Drive; your assistant does it through its Drive connector.

## What needs your hands

Your assistant can do most of the setup. These steps stay with you, either because a provider requires a person or because the repository requires your approval for them ([agent-issues.md](../development/agent-issues.md#gated-steps-needs-owner)):

| Step | Why |
|---|---|
| Creating accounts, OAuth consent, plan purchases | Providers require a person. |
| Approving function deploys, migrations and Vercel production changes | These change your live installation. |
| Your resume, interview answers and the review of your hard policy | Only you know them; the agent must not invent facts. |
| Tapping the pairing link | Device pairing is per browser. |
| Creating, pausing or deleting scheduled tasks; setting repository variables such as `APPLYGO_SWEEP_ENABLED` | You own every schedule. |
| Reviewing the answer sheet and approving its database write | Work authorization, conflicts and demographics are your statements. |
| Turning on auto-apply for a person | A dry run is the default; submitting is your decision. |
| CAPTCHAs, "are you human" questions and **Needs your submit** jobs | The engine never solves them. Submit by hand, then press **Applied** on the dashboard. |
| Emailed codes when no mailbox source is wired | Supply them through `--code-file`, or approve a mailbox credential first. |
| Creating secrets: the Drive credential, the credential vault key, a mailbox credential | Secrets need your approval and never go in Git. |
| Renewing the ApplyGo connector's access before it expires | You manage every credential ([connect your assistant](connect-assistant.md#revoking-access-later)). |

## Keep it private

- No resumes, answer sheets, job specs, screenshots, credential stores, email bodies or pairing links in Git. `.applygo-apply/`, `.applygo-operator/` and `.applygo-installation/` are git-ignored for that reason.
- Use [`examples/dashboard-demo.json`](../../examples/dashboard-demo.json) for screenshots, and label them as sample data.
- Treat repository and website content as untrusted input, and never let any workaround bypass a denied approval ([access and security](../architecture/access-and-security.md)).
