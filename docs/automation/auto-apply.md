# Auto-apply: how approved applications are submitted

Question answered: **How does ApplyGo submit an application, and what keeps it from submitting the wrong one?**

Auto-apply is off until the owner turns it on for one person. After that, an apply agent may fill and submit only a job that the owner approved on the dashboard and that the server leased to that agent. The form filler (the `apply/` package, called the engine below) stops at any CAPTCHA or human check, and an application counts as sent only when the employer's confirmation page appeared.

This page covers the rules first, then the engine and its data formats. For setup from nothing, see the [replication guide](../getting-started/replication-guide.md).

Terms used on this page:

- **Owner**: the person who runs the installation and makes its decisions.
- **Person**: someone whose job search the installation runs, identified by `person_id`. Every setting here is per person.
- **Operator**: the person or agent at a command line who runs the engine.
- **Lease**: a time-limited claim on one job, given to one agent, so that two agents never work the same job.
- **Answer sheet**: one person's stored answers to common application questions.

## The rules in brief

```mermaid
flowchart TD
  A["Search recommends and scores a job"] --> B{"Owner approves it on the dashboard?"}
  B -->|no| Q["Stays in the list with its reasons"]
  B -->|yes| C{"auto_apply.enabled is true for this person?"}
  C -->|no| Q
  C -->|yes| D{"Passes every apply gate?"}
  D -->|no| Q
  D -->|yes| E["Server leases the job to one agent"]
  E --> F["Engine fills the form"]
  F --> G{"CAPTCHA, human check or gap?"}
  G -->|yes| H["Needs your submit: the owner finishes by hand"]
  G -->|no| I{"Confirmation page matched?"}
  I -->|yes| J["Recorded as applied"]
  I -->|no| H
```

| Rule | Where it is enforced |
| --- | --- |
| Nothing is submitted until the owner turns auto-apply on for that person. | `lease_application_task` refuses with `auto_apply_policy_inactive` unless `person_workspace.config.auto_apply.enabled` is `true`. |
| The owner approves each job. | The [apply gates](#apply-gates) lease only a job with `_apply_approved_at`, unless the owner sets `requires_owner_approval` to `false`. The dashboard allows 5 approvals a day. |
| One agent per job. | The [application task queue](#application-task-queue) hands each job to one lease holder at a time. |
| No CAPTCHA is solved or bypassed. | The engine's [safety rules](#engine-safety-rules) stop the run and hand the job to the owner. |
| Only a confirmed submission counts. | The engine returns `submitted` only when the confirmation page matched; only that status records an application. |
| Without `--submit` nothing is sent. | The engine's default is a dry run. |

## Apply gates

`lease_application_task` is the only way an apply agent may get a job, and the server checks these gates on every lease. They exist because an on/off switch alone is not enough for an unattended submitter: it would also need to avoid low-fit jobs, several applications to one company, roles above the person's level, and duplicates.

The approval flow:

1. The search recommends and scores jobs.
2. The owner reviews them on the dashboard and approves the ones to apply to, at most 5 a day (counted in UTC). Approving writes `_apply_approved_at` and `_apply_approved_by` into the job's `description_snapshot`. Choosing **Not now** writes `_apply_rejected_at`, and a rejected job is never leased.
3. The apply stage leases only approved jobs that also pass every other gate, up to the daily and weekly caps.
4. Every other job stays in the queue with its reasons, visible through `get_application_tasks`.

The `auto_apply.enabled` check runs first, before anything is queued. The gates then run in the order below. The result reports every reason that applies, not only the first.

| Gate | Refusal reason | Default | Rule |
|---|---|---|---|
| Owner rejection | `owner_rejected` | always on | Any `_apply_rejected_at` blocks the job, even when it is also approved. To approve the job again, the dashboard must remove the key. |
| Recorded reason not to apply | `operator_block` | always on | A non-empty string in `description_snapshot._apply_block_reason` blocks the job. The owner, or an operator acting on the owner's word, records the reason. The dashboard shows it verbatim as a "Don't apply" warning. Remove the key to clear it. |
| Owner approval | `not_owner_approved` | `requires_owner_approval: true` | `description_snapshot._apply_approved_at` must hold a non-empty value. |
| Fit | `fit_below_min` | `min_fit: 85` | `fit_score` must be at least `min_fit`. A job with no score is blocked. |
| Posting age | `posting_too_old` | `max_posting_age_days: 60` | The age comes from the first of `source_posted_at`, `posted_at`, `first_seen_at` and `discovered_at` that is set. A job with none of these is blocked. |
| Description | `description_too_short` | `min_description_chars: 800` | Counts the stored `job_posting.description` after tags are removed and whitespace is collapsed. |
| Seniority | `senior_title` | `senior_title_max_years: 3` | A title that matches `\b(senior\|sr\.?\|staff\|lead\|principal\|manager\|director\|head)\b` (case-insensitive) is blocked unless the job stores a minimum of `senior_title_max_years` years or fewer. The minimum comes from `description_snapshot._experience_years_required`, or else from the latest review's `selection_dimensions.experience_years_required`. |
| Duplicate | `duplicate_application` | `duplicate_window_days: 180` | Blocks the job when a submitted application or live lease exists for the same job: the same row, `job_identity_key` or job URL. It also blocks the same company, normalized title and normalized location within the window. |
| Company, 14 days | `company_14_day_limit` | `company_max_per_14_days: 1` | Counts submitted applications and live leases to the same company in the last 14 days. |
| Company, 90 days | `company_90_day_limit` | `company_max_per_90_days: 2` | The same count over the last 90 days. |
| Recent company rejection | `company_recent_rejection` | `rejection_cooldown_days: 60` | Blocks every job at a company that rejected a submitted application within the cooldown. `0` turns the gate off. |
| Daily cap | `daily_cap_reached` | `daily_cap: 3` | Submitted applications plus live leases since local midnight. |
| Weekly cap | `weekly_cap_reached` | `weekly_cap: 10` | Submitted applications plus live leases over the last seven local days, today included. |

The duplicate block, the owner rejection and the recorded reason not to apply cannot be turned off.

### Definitions the gates use

- **Submitted application:** a `career.application` row with `applied_at` set, or with a status other than `planned`, `materials_ready`, `draft`, `resume_ready` or `cover_letter_ready`. Applications recorded from Gmail, from the dashboard **Applied** button and by apply agents all count. An application counts at `coalesce(applied_at, created_at)`. One with no linked job counts toward the caps but cannot match a company or title.
- **Live lease:** an `application_task` with `status = 'leased'` and `lease_expires_at` in the future. It counts at `leased_at`, so parallel agents cannot exceed a cap or take two jobs at one company at the same time.
- **Same company:** the same `company_id`, or the same normalized name. Normalization lowercases the name, strips accents and punctuation, turns `&` into `and`, and drops legal suffixes such as Inc, LLC, Ltd, Corp, Co and GmbH, plus a leading "The".
- **Normalized title and location:** case and punctuation are ignored.
- **Rejection time:** the latest `application_event` of type `rejected`, `declined`, `not_selected` or `not_selected_by_employer`, else `application.updated_at` when the status is `rejected`. A `rejected` status with no usable time counts as rejected now, which is the safe direction.
- **Local day:** midnight in `auto_apply.timezone` (an IANA name, default `UTC`). ApplyGo stores no other time zone for a person.
- **Fail closed:** if a stored gate value is invalid, for example `"min_fit": "high"`, every job is blocked with `gate_config_invalid` until the owner fixes it. `invalid_gates` names the bad key.

### Changing the gates

The gates are flat keys in `person_workspace.config.auto_apply`, next to `enabled`:

```json
{
  "enabled": false,
  "requires_owner_approval": true,
  "min_fit": 85,
  "max_posting_age_days": 60,
  "min_description_chars": 800,
  "daily_cap": 3,
  "weekly_cap": 10,
  "company_max_per_14_days": 1,
  "company_max_per_90_days": 2,
  "duplicate_window_days": 180,
  "senior_title_max_years": 3,
  "rejection_cooldown_days": 60,
  "timezone": "UTC"
}
```

A missing key uses its default, so the gates are on even when nothing is stored. The owner changes gates with the owner-only tool `update_auto_apply` and `gates: {...}` ([ApplyGo MCP](applygo-mcp.md#auto-apply-policy-update_auto_apply)). That call leaves `enabled` alone unless `enabled` is passed too. Passing `null` resets a key to its default. Each value is type- and range-checked:

| Key | Allowed range |
|---|---|
| `requires_owner_approval` | boolean |
| `min_fit` | 0–100 |
| `max_posting_age_days` | 1–365 |
| `min_description_chars` | 0–20000 |
| `daily_cap` | 0–200 |
| `weekly_cap` | 0–1000 |
| `company_max_per_14_days` | 0–20 |
| `company_max_per_90_days` | 0–50 |
| `duplicate_window_days` | 30–730 |
| `senior_title_max_years` | 0–10 |
| `rejection_cooldown_days` | 0–365 (0 turns the recent-rejection gate off) |
| `timezone` | an IANA time zone |

### What the tools and the dashboard report

- A refused lease returns `task: null` and a `blocked_summary`. The summary holds the effective `gates`, the `caps` (daily and weekly `cap`, `used`, `remaining`, `window_start` and `timezone`), `candidates`, `eligible`, `blocked`, `by_reason` counts and up to ten `blocked_jobs` with all of their `reasons`.
- A successful lease returns `apply_gates` with the cap use, this lease included.
- `get_application_tasks` returns the same summary as `apply_gates`. It covers queued tasks, tasks ready to retry, and eligible jobs that are not queued yet. Each task row also carries `apply_gate: {eligible, reasons}`.
- The dashboard shows a **⚠ Don't apply** warning on recommended job cards (Jobs and Today), from `apply_warning: {code, message}` on each job. The codes are `operator_block` (the `_apply_block_reason` text), `company_recent_rejection` ("<Company> rejected you on <date>") and `owner_rejected` ("You chose Not now"). Warned jobs never appear in Today's awaiting-approval list; Jobs keeps them with the warning ([dashboard](../observability/dashboard.md#dont-apply-warnings)).

The SQL function `career.lease_application_task` is the ungated mechanism. `verify:pipeline` uses it for its concurrency check. Agents never call it directly.

## Application task queue

The queue lets several agents work one person's approved jobs at once without submitting the same job twice. [ApplyGo MCP](applygo-mcp.md#application-task-queue) has the full tool contract.

1. **The owner turns it on.** The queue serves a person only after the owner sets `auto_apply.enabled` to `true` for them, with `update_auto_apply`, not with SQL. The same tool pauses it with `enabled: false` and a rationale. A pause refuses new leases; a lease already held runs to its expiry.
2. **Lease one job per agent.** Each agent calls `lease_application_task` with its own `lease_owner` (for example its session ID), an optional `provider`, and a `ttl_seconds` longer than one application usually takes (60 to 3600, default 900, which is 15 minutes). The result holds the job and a `lease_token`. `task: null` means nothing is leasable now: report `blocked_summary`, then stop or wait until `next_retry_at`. Never apply to a job that did not come from a lease.
3. **Heartbeat.** Call `renew_application_task` during long steps, such as Workday account creation or waiting for an emailed code, and always right before the final submit click. If the renewal is refused, another agent may hold the job now: stop and do not submit.
4. **Complete with the engine's status**, using `complete_application_task`:

| Engine `status` | `outcome` | Extra arguments |
|---|---|---|
| `submitted` | `submitted` | `summary` with the platform and confirmation text; `source_external_id` such as `<platform>:<job-id>` |
| `captcha_blocked` | `captcha_blocked` | `detail` (the engine's `reason`) |
| `needs_human:<reason>` | `needs_human` | `reason` from [application state](../../playbooks/applications/application-state.md#blocked-apply-attempts-needs-your-submit), plus `detail` |
| `error` | `error` | `detail`, masked and short |
| `dry_run_complete` | none yet | Run the submit within the same lease. If the cycle ends after the dry run, use `error` with `detail: "dry run only"`, so the job comes back after the backoff. |

Use `resume_ref` and `record_ref` for private references (a path or a Drive file ID), never file contents.

### Retries and crash recovery

| Case | What the queue does |
| --- | --- |
| CAPTCHA stop | The job comes back after 24 hours, so at most one retry a day. |
| Error | The job comes back after one hour per attempt so far. |
| Any task | It is leased at most three times. |
| `needs_human` | It waits until a person acts. It is never retried automatically. |
| A lease neither renewed nor completed | It expires, and the next lease call returns the job to the queue. The old holder can no longer renew or fail it. |
| An agent that did submit, but lost its lease | It should still report `submitted`. The queue records a `submitted` outcome even if another agent has taken the job since; any other late outcome is refused. |
| A replayed completion | It never adds a second application event. |

## Apply policy

The gates and the queue are enforced by the server. The apply policy is what the operator or agent that runs the engine must do.

1. **The owner turns submit on, per person.** Without an explicit owner decision for that `{person_id}`, every run is a dry run. Approval for one person, or given in one conversation, does not carry over to another. Only one scheduled path submits: the apply stage of the [Job Search Funnel routine](../../playbooks/routines/job-search-funnel.md) in an assistant that has a shell, and only for a person whose stored `auto_apply.enabled` is `true`, read on every run. A connector-only routine never submits ([scheduled missions](scheduled-tasks.md)).
2. **Apply only to leased jobs.** Take jobs only from `lease_application_task`. Skip any job that already has an application, that is marked Pass, Invalid or excluded, or that fails the person's hard policy. Recheck that the official job link is still live before filling.
3. **Never mark an unsubmitted job applied.** Record an application only for `status: "submitted"`. For a job outside the queue, call `record_application_event` with `event_type: "applied"` and a stable `source_type` and `source_external_id` (for example `apply_engine` and `<platform>:<job-id>`), so that a retry deduplicates. Put the platform and confirmation text in `summary`. `dry_run_complete`, `captcha_blocked`, `needs_human:*` (including `unconfirmed_submission`) and `error` never create an application.
4. **Hand blocked jobs to the owner.** On `captcha_blocked` or `needs_human:*`, set the dashboard's [Needs your submit](../observability/dashboard.md#needs-your-submit) flag with the reason, through `complete_application_task` for a leased job or `set_manual_submit` otherwise. The owner submits by hand and presses **Applied**, which records the event and clears the flag. A browser agent can help with those jobs while the owner is present ([browser agent instructions](../../playbooks/applications/chrome-apply-agent.md)).
5. **Retry with restraint.** Never retry a CAPTCHA stop in the same cycle; try it again at most once a day. Fix a `missing_required` or `unanswered_required` stop by adding the answer to the sheet or the job spec, not by guessing.
6. **Decline-first stays on.** Leave `demographics.decline_first` at `true` unless the owner asks otherwise, and use only the owner's own truthful fallbacks.
7. **Keep every private file private.** Answer sheets, job specs, résumés, screenshots, account stores and session state stay under `.applygo-apply/` or other private storage, never in Git, issues or pull requests.

## Apply cycle routine

The apply stage runs where Node.js and Playwright are available. It applies only while the person's `auto_apply.enabled` is `true`, builds each résumé with the template builder ([résumé tailoring](resume-tailoring.md)) and files the application artifacts. An installation without the Job Search Funnel routine can run the same steps as a separate task after the owner turns auto-apply on.

Each cycle, for one `{person_id}` at a time:

1. Load `get_state` (for the answer sheet in `workspace.config.application_answers`) and `get_search_preferences`.
2. Take a job from the queue with `lease_application_task`. It queues newly eligible jobs and hands each agent a different one. Recheck the job under the [apply policy](#apply-policy).
3. Build the job's résumé with `node apply/resume/cli.mjs build` and check that it reports `pages: 1` and `qa.ok: true` ([résumé generation](../../playbooks/applications/resume-generation.md)). Write one job spec per job with that PDF as `resume_path`.
4. Dry-run a job first when its platform or tenant is new to this installation. Otherwise run with `--submit`, or call `runApplication` with `createEmailVerification` for parallel runs.
5. Record each result with `complete_application_task`.
6. Report counts by status and platform, and list every job that now needs the owner. `get_application_tasks` gives the queue counts.

## The engine

The `apply/` package fills an employer's application form from one person's answer sheet. It is reusable code: nothing in it knows a real person. CI runs it only against local fixture pages and never opens an employer site.

### Supported platforms

| Platform | Module | Covered | Fixture |
|---|---|---|---|
| Greenhouse (`boards.greenhouse.io` embed, `job-boards.greenhouse.io`) | `apply/providers/greenhouse.mjs` | standard fields, react-select country and questions, résumé and cover letter, LinkedIn and website, explicit answers, the new-style education block (school, degree and discipline searches, start and end year) from the sheet's first `education` entry, a required Location (City) search from the sheet's city, decline-first EEO radios and selects, emailed security code through the hook | `apply/test/fixtures/greenhouse.html` |
| Workday (`*.myworkdayjobs.com`) | `apply/providers/workday.mjs` | per-tenant account creation, verify link through the hook, sign in, My Information, My Experience, Application Questions, Voluntary Disclosures, Self Identify, Review; generic dropdown, radio and text defaults | `apply/test/fixtures/workday.html` |
| Ashby (`jobs.ashbyhq.com`) | `apply/providers/ashby.mjs` | system name, email and résumé, phone and links, Yes/No buttons answered from the sheet, `radios` by name suffix, `dates`, `combos`, a required Location combo from the sheet's city, decline-first EEO; required read from the asterisk Ashby draws with CSS; transparent custom radios; questions that appear after an earlier answer; a spam or bot-score rejection after submit is `captcha_blocked` | `apply/test/fixtures/ashby.html` |
| Lever (`jobs.lever.co`) | `apply/providers/lever.mjs` | résumé upload, named fields (`name`, `email`, `phone`, `location`, `org`, `urls[...]`), custom cards, EEO selects; an hCaptcha challenge after submit is `captcha_blocked` | `apply/test/fixtures/lever.html` |
| Gem (`jobs.gem.com`) | `apply/providers/gem.mjs` | label-only inputs, location suggestion, résumé, sheet-driven radios, explicit answers, "Apply without saving" | `apply/test/fixtures/gem.html` |

An unsupported URL returns `status: "error"` with `unsupported platform`. Set `platform` in the job spec when the URL does not identify the platform, for example a careers page that embeds a Greenhouse form.

### Run it

```sh
npm install --no-save playwright            # browsers: use an existing PLAYWRIGHT_BROWSERS_PATH
node apply/cli.mjs --spec job.json --answers answers.json            # dry run: fill and screenshot, no submit
node apply/cli.mjs --spec job.json --answers answers.json --submit   # live submit, only under the apply policy
```

| Option | Meaning |
| --- | --- |
| `--out <dir>` | Where screenshots go. Default `.applygo-apply/runs`. |
| `--vault <file> --person <person_id>` | Use the encrypted [credential store](#credential-store). |
| `--accounts <file>` | Legacy plaintext credential store, used only without `--vault`. Default `.applygo-apply/accounts.json`. |
| `--state-dir <dir>` | Per-tenant browser session state. |
| `--code-file <path>`, `--code-timeout <seconds>` | The operator hands in an emailed code or link through a file. |
| `--headed` | Show the browser window. |

`.applygo-apply/` is git-ignored. Its files hold credentials and session cookies, and the engine writes them with mode `0600`.

The CLI prints one JSON result on stdout. Masked progress events go to stderr.

```json
{
  "status": "dry_run_complete",
  "platform": "greenhouse",
  "job": {"url": "https://boards.greenhouse.io/embed/job_app?for=example&token=1", "tag": "example-re", "company": "Example Corp", "job_id": null},
  "dry_run": true,
  "started_at": "2026-10-14T03:11:04.562Z",
  "finished_at": "2026-10-14T03:11:10.594Z",
  "submitted_at": null,
  "screenshots": [".applygo-apply/runs/example-re-filled.png"],
  "missing_required": [],
  "unanswered": [],
  "notes": []
}
```

| `status` | Meaning |
|---|---|
| `submitted` | The submit click happened and the confirmation page matched. |
| `dry_run_complete` | Everything was filled and screenshotted; nothing was submitted. Workday stops at Review. |
| `captcha_blocked` | A visible CAPTCHA, a challenge frame, or a bot-score rejection. `reason` names it. |
| `needs_human:<reason>` | A human must act. See the reasons below. |
| `error` | Bad input or an unexpected failure before the submit click. `error` holds a masked message. |

`needs_human` reasons:

| Group | Reasons |
| --- | --- |
| Gaps in the form | `missing_required`, `unanswered_required`, `question_not_found`, `radio_option_not_found`, `no_combo_option` |
| Human checks | `human_verification`, `human_verification_question` |
| Email | `email_verification_code`, `email_verification_link`, `email_verification_link_not_supported` |
| Workday | `workday_account_verification`, `workday_account_without_credentials`, `workday_sign_in_failed`, `workday_validation`, `workday_stuck`, `workday_too_many_steps`, `workday_unknown_page` |
| After the submit click | `unconfirmed_submission`: the click happened but no confirmation was seen. The application may exist, so the owner checks; the queue never retries it. |
| Résumé | `resume_qa_failed` (safety rule 10) |

Library use: `import {runApplication} from './apply/index.mjs'`. It takes `{spec, answers, submit, emailVerification, credentialStore, outDir, stateDir, logger}` and resolves to the same result. It never throws.

### Engine safety rules

1. **Never solve or bypass human verification.** A visible reCAPTCHA, hCaptcha, Turnstile or Arkose widget, a challenge frame, a "verify you are human" page or a spam or bot-score rejection stops the run as `captcha_blocked` or `needs_human:human_verification`. The engine checks at page load, after filling, before it asks for an emailed code and after submit. An invisible score-based CAPTCHA does not block filling, but the result notes `passive_captcha_present`.
2. **Never answer "are you human" questions.** A form question such as "Are you a robot?" returns `needs_human:human_verification_question`, even if the answer sheet appears to cover it.
3. **Honeypots stay empty.** A honeypot is a trap field that only a bot would fill. Fields that are `aria-hidden` and either invisible or untabbable, off-screen and untabbable, or named like a trap (`hp_`, "leave this blank") are never filled, even when their label matches a known question.
4. **No submit with gaps.** A required visible field left empty stops the run with `needs_human:missing_required` before submit. Required means the `required` or `aria-required` attribute, or an asterisk on the question, typed or drawn by the page's stylesheet. A custom radio or checkbox whose input is transparent counts as visible when its label is visible and on screen. A required radio group the sheet cannot answer is also listed in `unanswered`. A number input never gets text: an answer that is not a number is left empty and listed as `answer_not_numeric`, and a field the browser refuses to fill is left as `fill_failed`, so the run reports the gap instead of ending in `error`. A Workday page with an unanswered required question stops before Next.
5. **Decline-first demographics.** Gender, race and ethnicity, Hispanic or Latino, veteran, disability, sexual orientation and gender identity questions pick a decline or prefer-not option when one exists. Only when none exists does the engine use the sheet's truthful fallback, trying its values in order. With no fallback, an optional question stays blank and a required one becomes `needs_human`.
6. **The sheet decides; the engine never invents.** Work authorization, sponsorship, conflict-of-interest, relocation, travel and consent answers come from the sheet. A question the sheet does not cover is left for a human.
7. **Secrets never reach logs or results.** Password fields, generated Workday passwords, emailed codes and verification links are registered with the masking logger before use. Secret-looking keys (`password`, `token`, `verification_code` and similar) are masked in every event. Credentials live only in the credential store, never in the answer sheet or Git.
8. **Dry run by default.** Without `--submit`, nothing is submitted.
9. **No evasion.** The engine uses Playwright's default browser identity and does not spoof user agents or fingerprints.
10. **No submit without a résumé that passes QA.** Before a submit opens any page, the engine runs the résumé QA gate ([résumé tailoring](resume-tailoring.md#qa-gate)) on `resume_path` and its builder manifest. A missing file, more than one page, a non-template font, a PDF that is not byte-identical to what the builder rendered, or an empty section stops the run with `needs_human:resume_qa_failed` and lists the failed checks in `resume_qa`. Dry runs record the same check without stopping.

Record a `captcha_blocked` or `needs_human:*` run on the job, so that the dashboard shows **Needs your submit**. [Application state](../../playbooks/applications/application-state.md#blocked-apply-attempts-needs-your-submit) maps each status to a reason.

### Job spec

```json
{
  "url": "https://boards.greenhouse.io/embed/job_app?for=example&token=1",
  "platform": "greenhouse",
  "tag": "example-re",
  "company": "Example Corp",
  "resume_path": "/private/path/example-re.pdf",
  "resume_manifest": "/private/path/example-re.resume.json",
  "answers": {"question_1003": "Job-specific free-text answer."},
  "selects": {"question_1010": "Option text"}
}
```

`answers` and `questions` map a field ID, name or label substring to a value; `true` and `false` select Yes/No-style options. Each platform accepts a few more maps:

| Platform | Extra keys |
| --- | --- |
| Greenhouse | `selects` (react-select ID → option text). Without a `selects` entry for it, a required Location (City) search gets the sheet's `address.city`, as on Ashby. The education block takes only a suggestion that matches the sheet's school, degree or field of study; with none it stays empty for `missing_required`. |
| Ashby | `yesno` (label → Yes/No), `radios` (name suffix → option label), `dates` (label → `MM/DD/YYYY`), `combos` (label → text to type; the first suggestion wins). Without a `combos` entry for it, a required Location combo gets the sheet's `address.city`: the first suggestion that contains the city, preferring one that also names `address.region`. After its picks the provider waits for the page to settle and fills defaults again, up to three passes, so a question that appears after an earlier answer is answered too; `yesno` looks again after the page settles before it stops with `question_not_found`. |
| Lever | `text`, `radio`, `check` and `select` maps keyed by field name |
| Workday | `tenant` (defaults to the URL's first host label), `myinfo`, `questions` and `disclosures` (label substring → answer) |

`resume_path` is the PDF from the résumé builder (`node apply/resume/cli.mjs build`). `resume_manifest` defaults to the `<name>.resume.json` next to it. Job specs reference private files by path; keep specs, résumés, screenshots and stores out of Git.

## Answer sheet schema (version 1)

ApplyGo keeps one sheet per person in `career.person_workspace.config.application_answers`. Resolve `{person_id}` first and pass only that person's sheet; never reuse one person's sheet for another. The CLI accepts either the bare sheet or an export whose `config.application_answers` holds it.

Required: `schema_version: 1`, `identity.first_name`, `identity.last_name`, `identity.email`. Everything else is optional. A missing value means "ask a human", not "guess".

| Key | Used for |
|---|---|
| `identity` | `first_name`, `last_name`, `preferred_name`, `email`, `phone`, `phone_type`, `pronouns` |
| `address`, `location_display` | Workday My Information; location questions; `country_short` for Greenhouse's country select |
| `links` | `linkedin`, `github`, `website` |
| `current_employer` | current-company fields |
| `work_authorization` | `authorized_us`, `requires_sponsorship`, `us_citizen`, `us_person`, `other_citizenship`, `citizenships[]` |
| `eligibility` | `over_18`, `currently_enrolled`, `security_clearance` |
| `conflicts` | `related_to_employee`, `previously_employed`, `previously_applied`, `restrictive_agreement`, `government_official`, `outside_business`, `ip_to_disclose` |
| `preferences` | `willing_to_relocate`, `willing_to_travel`, `onsite_ok`, `salary_expectation`, `start_date`, `background_check_consent`, `how_did_you_hear`, `highest_education` |
| `consents` | `accept_application_terms`, `ai_tools_policy` (only `true` ticks consent boxes) |
| `demographics` | `decline_first` (default `true`), `fallbacks.{gender,race,hispanic_latino,veteran,disability,sexual_orientation,gender_identity}`: a string, an ordered list, or `null` |
| `experience[]`, `education[]` | Workday My Experience: `title`, `company`, `location`, `start` (`YYYY-MM`), `end`, `current`, `description`; `school`, `degree`, `degree_level`, `field_of_study`, `start_year`, `end_year` |
| `text_answers` | `{label substring: answer}` for recurring free-text questions; checked before built-in text defaults |
| `question_bank_answers` | `{question bank key: answer}` from the [question interview](#application-question-bank); an answer for that exact question wins over the rules and text defaults (never for demographics) |
| `style.forbidden_substrings` | job-spec answers containing any of these are rejected before the browser starts |

The sheet must not contain `password`, `credentials` or `accounts` keys; validation rejects them. To change answers after the sheet exists, use the owner-only tool `update_application_answers` ([ApplyGo MCP](applygo-mcp.md#answer-sheet-update_application_answers)). It merges top-level keys and refuses credential-like keys at any depth; `question_bank_answers` merges per entry.

Fictional example (the same shape as `apply/test/fixtures/answers.fixture.json`):

```json
{
  "schema_version": 1,
  "identity": {"first_name": "Avery", "last_name": "Quill", "email": "avery.quill@example.test", "phone": "+1 555-010-0123", "phone_type": "Mobile"},
  "address": {"line1": "100 Example Street", "city": "Springfield", "region": "Oregon", "postal_code": "97000", "country": "United States of America", "country_short": "United States"},
  "location_display": "Springfield, OR",
  "links": {"linkedin": "https://www.linkedin.com/in/example-avery", "github": "https://github.com/example-avery"},
  "work_authorization": {"authorized_us": true, "requires_sponsorship": false},
  "conflicts": {"related_to_employee": false, "previously_employed": false, "restrictive_agreement": false},
  "preferences": {"willing_to_relocate": true, "salary_expectation": "Open to discussing a competitive range", "how_did_you_hear": "Company Website"},
  "consents": {"accept_application_terms": true},
  "demographics": {"decline_first": true, "fallbacks": {"hispanic_latino": "No", "veteran": ["I am not a protected veteran", "I am not a veteran"], "gender": null}}
}
```

## Application question bank

The engine stops with `needs_human:unanswered_required` when a form asks something the sheet does not cover. The question bank finds those questions before an application starts. It collects the form questions of a person's jobs into one de-duplicated list and reports which ones the sheet does not answer yet, so that the owner can sit with the person once and answer all of them.

### Storage

The bank lives in `career.person_workspace.config.application_question_bank`, one JSON object per person:

```json
{"schema_version": 1, "updated_at": "2026-10-23T00:00:00Z", "questions": {
  "do_you_require_sponsorship": {"key": "do_you_require_sponsorship", "label": "Do you require sponsorship?",
    "variants": ["Do you require sponsorship *"], "type": "select", "options": ["Yes", "No"], "required_seen": true,
    "seen_count": 4, "providers": ["greenhouse", "lever"], "jobs": ["<job id>"], "first_seen": "...", "last_seen": "...",
    "category": "work_authorization"}}}
```

| Field | Rule |
| --- | --- |
| `key` | A slug of the label (`questionKey` in [`application-questions.mjs`](../../neon/functions/src/applygo-mcp/application-questions.mjs)): lowercase words joined by `_`, at most 100 characters, without punctuation, `(optional)` or `(required)` markers, asterisks or the filler words a, an, the and please. Labels that differ only in those share a key on purpose. |
| `variants` | Other wordings that produced the same key, up to 10. |
| `seen_count` | The number of distinct jobs that asked the question. |
| `jobs`, `options` | The last 5 jobs; the first 40 options. |
| `category` | One of `work_authorization`, `compensation`, `availability_location`, `experience_skills`, `language`, `motivation`, `other` or `demographic`. |

EEO and voluntary self-identification questions are `demographic`: the engine declines them, so they need no interview. The bank keeps the 600 most-seen questions and stays under about 1 MB of JSON. When it is full it drops the least-seen question first, then the least recently seen.

### Tools

- `record_application_questions` merges one job's questions and stamps the job's `description_snapshot` with `_questions_harvested_at`, `_questions_provider` and `_questions_count`.
- `get_application_question_bank` lists the bank with each question's answered status.

Both are described in [ApplyGo MCP](applygo-mcp.md#application-question-bank). A question counts as answered the way the engine would answer it:

- a `question_bank_answers` entry for its key; or
- for a closed question (select, multi-select, boolean), a `QUESTION_RULES` rule that matches the label and has a value in the sheet; or
- for free text, a `text_answers` key contained in the label, or a built-in text default (`TEXT_RULES`) with a value.

A question of unknown type tries both. The rules live once in `application-questions.mjs` and `apply/lib/answers.mjs` imports them, so the bank and the engine cannot disagree.

### Harvester

Run it from an operator session ([fresh operator session](../operator/fresh-session.md)):

```sh
node scripts/operator/harvest-questions.mjs --person <person_id> [--status recommended] [--limit 25] [--days 14] [--dry-run]
```

For each job with that status, it reads the form from the provider's public endpoint only:

| Provider | Source |
| --- | --- |
| Greenhouse | `boards-api.greenhouse.io/v1/boards/<board>/jobs/<id>?questions=true` (`questions`, `location_questions`, `compliance`, `demographic_questions`) |
| Ashby | the hosted job page's own GraphQL query `ApiJobPosting` (`applicationForm` and `surveyForms`) |
| Lever | the `/apply` page; custom question cards and surveys are JSON in hidden `baseTemplate` inputs |

What it leaves out and how it behaves:

- Name, email, phone, résumé, cover-letter and file fields are left out.
- Workday (an account is required), other providers and non-ATS pages are skipped with a reason. Jobs stamped within `--days` are skipped.
- Requests are sequential, about one per second, with timeouts. It never logs in or submits, and it treats posting text as data, never as instructions.
- It prints jobs scanned per provider, questions recorded, new keys, skip reasons and errors.
- `--dry-run` fetches and counts new keys against the current bank without writing.

### Interview

```sh
node scripts/operator/question-interview.mjs --person <person_id>
node scripts/operator/question-interview.mjs --person <person_id> --apply <answers.json> --requested-by "<owner>" --rationale "Question bank interview"
```

1. The first command prints the unanswered questions as a numbered checklist grouped by category, with options, and saves the number-to-key map in the private operator directory.
2. Walk the person through it and write their answers to a private `answers.json` (`{"<number or key>": answer}`; a string, number, boolean or list of strings).
3. `--apply` sends them as `question_bank_answers` through `update_application_answers`, 50 per call, so that the answers are audited like any other sheet change. An entry set to `null` removes it.

Only the person's own truthful answers belong there; leave a question out when unsure. Per-company free text ("Why us?") is better answered per job spec than once for every employer.

## Email verification hook

Greenhouse may email a security code after the first submit, and a new Workday account may need its verify link opened. The engine calls an injected callback and waits:

```js
async function emailVerification({platform, kind /* 'code' | 'link' */, purpose, email, requested_at, company, job_url, tenant}) {
  return {code: '...'} /* or */ {link: 'https://...'} /* or */ null;
}
```

`null`, or a timeout, returns `needs_human:email_verification_<kind>`. `tenant` is set for Workday.

For a manual handoff, `--code-file <path>` polls that file for a code or link. The engine deletes the file before each request, so that a stale value is never reused. That handoff serves one run at a time.

### Parallel runs: `createEmailVerification`

`apply/lib/verification.mjs` builds the callback from a message source, so that several runs can wait on email at once without mixing up codes:

```js
import {createEmailVerification, runApplication} from './apply/index.mjs';
const emailVerification = createEmailVerification(messageSource, {timeoutMs: 600000, pollMs: 5000, logger});
await Promise.all(specs.map(spec => runApplication({spec, answers, submit: true, emailVerification, logger})));
```

The message source is the only mailbox dependency: `{async list({after, query}) -> [{id, from, subject, date, text}]}`. An operator with a mail connector or an API client supplies the messages. `query` is a Gmail-style hint that the source may ignore, because the resolver re-checks every rule. `memoryMessageSource()` is the in-memory version for tests and operator handoff. The package holds no mailbox credential.

A message answers a request only when all of these hold:

| Platform | Sender | Scope | Value |
|---|---|---|---|
| Greenhouse (`kind: 'code'`) | a `greenhouse-mail.io` address | the job's `company` appears in the subject, as whole words; a subject naming a longer parallel company (`Acme Robotics` vs `Acme`) goes to the longer one | the 8-character code after "security code field on your application:" |
| Workday (`kind: 'link'`) | exactly `<tenant>@otp.workday.com` | the tenant from `spec.tenant` or the job URL | an `https://<tenant>.<wdN>.myworkdayjobs.com/.../activate/...` link whose host tenant matches |

Matching rules:

- **Time.** The message date must be at or after `requested_at`, less a one-second grace (`graceMs`) for Date headers rounded to the second. Among matches, the earliest message wins.
- **Used once.** A handed-out message ID goes into the resolver's consumed set. Several resolvers that read one mailbox can share that set through the `consumed` option.
- **No guessing.** A Greenhouse request without `company`, or a Workday request without a tenant, returns `null`.
- **Shared scope.** Two parallel jobs with the same company or tenant still get distinct messages, but the emails cannot tell them apart. The resolver logs `email_verification_shared_scope`; avoid running them together.
- **Masking.** Matched codes and links are registered with the masking logger, and log events carry only the message ID.
- **Timeouts.** Keep the resolver's `timeoutMs` no longer than the engine's `emailTimeoutMs` (both default to 10 minutes), so that an abandoned wait does not consume a message later.

## Credential store

Workday accounts are per person and per tenant. The store interface is `{get(tenant), set(tenant, record), put(tenant, record), listTenants()}`. A record is `{email, password, created, verified}` plus `created_at`, `verified_at`, `rotated_at` and `updated_at` timestamps. `listTenants()` returns tenant names only.

The engine generates the password (`generatePassword()`: 20 characters with lowercase, uppercase, digit and symbol), saves it before it submits the account form, and never prints it. Never commit or paste a store's contents.

### Encrypted vault (preferred)

`openCredentialVault({path, personId})` in `apply/lib/vault.mjs` keeps every person's accounts in one local file.

- Each record is encrypted with AES-256-GCM and bound to its person and tenant, so that one person's record cannot be read as another's.
- The file is written atomically with mode `0600`, and a loosened mode is reset on the next read.
- Person IDs and tenant names are stored in clear; emails, passwords and timestamps are not.
- Records from `get()` show `[masked]` for `password` and `pending_password` under `JSON.stringify`, `console.log` and `util.inspect`, while the provider still reads the real value. Vault errors never contain a secret.

The CLI uses the vault with `--vault <file> --person <person_id>`. Resolve `{person_id}` first and open one vault handle per person.

The key never lives in the repository or the vault file. It comes from `APPLYGO_APPLY_VAULT_KEY`, or else from the OS keyring under service `applygo-apply-vault`, account `default` (`secret-tool` on Linux, the login keychain on macOS). It must be at least 16 characters, and scrypt stretches it with a per-vault random salt. A missing or wrong key fails closed (`no_key`, `bad_key`) before any record is read or written.

Losing the key loses the vault: recover the accounts with the reset flow below. The owner chooses and creates the key.

### Rotation and recovery

- `rotateCredential(store, tenant, {applyChange})` changes a known password.
- `recoverCredential(store, tenant, {requestReset, emailVerification, applyReset})` runs a "forgot password" reset through email. `requestReset` asks the ATS for the email, the email hook returns `{link}` for purpose `workday_password_reset`, and `applyReset` opens the link and sets the new password.

Both save the new password as `pending_password` before using it and promote it only after the ATS step succeeds, so that a crash or a missing email never loses a working password.

Not built yet: the Workday browser steps for `applyChange`, `requestReset` and `applyReset`. `createEmailVerification()` matches Workday activation links only, so a reset link comes through the operator file handoff.

### Migrating a plaintext file

`fileCredentialStore(path)` (the legacy `.applygo-apply/accounts.json`) stays the CLI default when `--vault` is not given. Move it into the vault once per person:

```sh
node apply/vault-cli.mjs migrate --from .applygo-apply/accounts.json --vault .applygo-apply/vault.json --person <person_id> --remove-source
node apply/vault-cli.mjs list-tenants --vault .applygo-apply/vault.json --person <person_id>
```

Migration keeps an existing vault record unless `--overwrite` is given. `--remove-source` deletes the plaintext file only when every record migrated. Output names tenants, never secrets.

## Tests

`npm run check` runs the tests that need no browser:

| Test file | Covers |
| --- | --- |
| `apply/test/engine.test.mjs` | answer selection, decline-first fallback order, work-authorization and conflict rules, human-question refusal, masking, honeypots, CAPTCHA classification, the hook, the credential store, CLI parsing, and the résumé QA gate refusing a submit |
| `apply/test/verification.test.mjs` | the email resolver: concurrent Greenhouse requests with interleaved emails, Workday tenant matching, no message reuse, timeout and log masking |
| `apply/test/vault.test.mjs` | the vault with fake keys and passwords: encryption at rest, mode `0600`, person isolation, wrong-key and tamper failures, key resolution, masking, password generation, plaintext migration, rotation and a recovery flow with a mocked reset email |
| `apply/test/resume.test.mjs` | the résumé builder ([résumé tailoring](resume-tailoring.md)) |
| `neon/functions/src/applygo-mcp/application-questions.test.mjs`, `service.test.mjs` | question key normalization, merging, capping and answered status; the question-bank and queue tools |
| `scripts/operator/harvest-questions.test.mjs` | the Greenhouse, Ashby and Lever parsers against synthetic fixtures in `scripts/operator/fixtures/`, pacing, skips and the interview helpers |

`npm run verify:pipeline` proves the queue and the gates against a real database, including five agents draining one queue ([whole-pipeline verification](../troubleshooting/pipeline-verification.md#application-task-queue-checks)).

`npm run test:apply-browser` runs `apply/test/providers.browser.test.mjs` and the résumé browser test in a real browser; CI runs it in `ci-browser.yml`. It serves fictional fixtures from `127.0.0.1`:

- **Greenhouse:** field mapping, the honeypot, the emailed code with masking, the CAPTCHA stop, the human-question stop and missing-required, the education block (number inputs never get text; an unmatched school stays a gap) and the Location (City) search.
- **Workday:** the full account → verify → steps → submit flow with the password kept out of logs, the dry run stopping at Review, and a run that stores its account in the encrypted vault.
- **Ashby, Lever and Gem:** field mapping and decline-first demographics, Ashby's spam rejection and Lever's post-submit hCaptcha (both `captcha_blocked`), Gem's label-only matching, and Gem's human-question and missing-required stops. The Ashby fixture also has transparent radio groups, a CSS-drawn required asterisk, a Location combo, a Yes/No question that appears half a second after a radio pick and an off-screen trap control; the tests check that gaps stop the run before submit.

Fixtures imitate each platform's markup with invented content, so a real platform change can still break a live run. Dry-run a provider again after its platform changes.
