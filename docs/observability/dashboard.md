# Private dashboard

Question answered: **What does the dashboard show, what can you do on it, and how is each number defined?**

The dashboard is a private web page where you read the search's recommendations and decide what to apply to. It also shows whether the search itself is working: which job boards were read, how many jobs passed each stage and where applications stand. Your assistant stays the place for onboarding, policy changes and running the system; the dashboard is for reading and for a small set of decisions.

This page describes each view first, then the API and security details behind them.

![The Pipeline view's application funnel, drawn from the fictional sample data](../assets/application-pipeline.jpg)

## How a request reaches your data

```mermaid
flowchart LR
  B["Your browser"] -->|"device token"| P["Vercel: static page and /api/dashboard"]
  P -->|"same request, forwarded"| A["dashboardapi function"]
  A -->|"checks device and person"| DB[("Your database")]
```

Vercel serves a static page and one small proxy, `/api/dashboard`. The proxy forwards each request to the `dashboardapi` function next to the database, which checks the browser's device token and returns only the people that device was granted. The page holds no data and no secret of its own. Code: [`web/index.html`](../../web/README.md), [`api/dashboard.mjs`](../../api/README.md) and [`neon/functions/src/applygo-dashboard-api/`](../../neon/functions/src/applygo-dashboard-api/).

## Views

| View | What it shows |
| --- | --- |
| [Today](#today) (default) | What needs you now: replies and interviews, jobs awaiting approval, jobs you must submit yourself, networking follow-ups and a status line. |
| [Jobs](#jobs) | Rated jobs you have not applied to, with fit score, posting date, source and the official posting link. |
| [Near Misses](#near-misses) | High-fit jobs the search held back, which you can move to Jobs or dismiss. |
| [Applications](#applications) | Confirmed applications with their current stage and links. |
| [Networking](#networking) | Contacts at the companies you applied to, the invite queue and follow-ups due. |
| [Pipeline](#pipeline) | Day-to-day counts, then a flow chart from rated jobs through applications to their outcomes. |
| [Timeline](#timeline) | How the search grew: companies watched and jobs recommended per day. |
| Companies, Sourcing, Sources | Employer and job-board coverage, retrieval health and search throughput. |
| Gaps, Improvements, System | Open search gaps, recorded strategy changes and run telemetry. |

The menu lists Today, Jobs, Near Misses, Applications, Networking, Pipeline, Timeline and Companies. Sourcing, Sources, Gaps, Improvements and System sit under **More**. The address bar names the open view (`#today`, `#jobs`, `#networking` and so on), so a reload or a bookmark reopens it.

## What you can change

The dashboard is not read-only. Each button below writes through one database function, and each needs a device paired as an **owner** for that person. A viewer device sees the same lists without the buttons ([owner and viewer](../architecture/access-and-security.md#owner-and-viewer)).

| Button | Where | Effect |
| --- | --- | --- |
| **Approve to apply**, **Not now** | Today, Jobs | Records or withdraws your approval for the apply agent ([Approve to apply](#approve-to-apply)). |
| **Applied** | Jobs | Records that you applied yourself. |
| **Pass**, **Invalid** | Jobs | Removes the job from your list, with an optional [reason](#pass-and-invalid-reasons). |
| **Move to Jobs**, **Dismiss** | Near Misses | Promotes a held-back job to a recommendation, or removes it. |
| **Mark invited**, **Mark accepted**, **Mark heads-up sent** | Networking, Today, Applications | Records a networking step you took by hand ([Networking](#networking)). |

A repeated click is safe: the function returns `already: true` and writes nothing.

## Today

One screen of what needs you now, in five sections. Each section is read separately, so if one query fails that section shows "Not available right now" and the rest still render.

| Section | Field | Contents |
| --- | --- | --- |
| Replies & interviews | `replies` | Confirmed applications whose current stage is a response or an interview, with a signal in the last 21 days: company, role, the latest employer event (type, time, a summary cut to 200 characters) and the [application links](#application-links). Up to 10, newest signal first, with `total`. |
| Approve to apply | `approvals` | Recommended jobs with no approval, no Not now, no manual-submit flag and no [Don't apply warning](#dont-apply-warnings). Up to 10. Fit 85 or higher comes first, then jobs added since your last visit (shown as **New**), then fit and newest. |
| Needs your submit | `manual_submit` | Up to 10 jobs with a [manual-submit flag](#needs-your-submit), newest flag first, with `total`. |
| Networking | `networking` | Heads-ups due (`heads_up_due`) with up to 5 of those contacts and **Mark heads-up sent**, plus `queued`, `due_today` and `invited` counts. |
| Status line | `status` | The open search run (`search_status`), the last sweep (`last_sweep`) and whether applying is paused (`applying_paused`). |

The `approvals` object also carries `total`, `new_since_last_visit`, `approved_today`, `daily_limit` (5), `remaining_today`, `warned_total` (jobs held back by a warning, shown as a link to Jobs) and `approved`, up to 10 approved jobs still open, listed as "Approved, waiting for applying".

Request: `view=today`, with two optional values from the browser. `today=YYYY-MM-DD` is the browser's local date. `since` is the time of the browser's previous Today visit, accepted when it is within the last 90 days; the browser keeps it in its own storage and holds it fixed for the browser session, so **New** does not vanish on a reload.

## Jobs

Each card shows the company, title, fit score on a 0–100 scale, posting date, source and the official posting link. A fit score is an assessment of relevance, not a calibrated probability of being hired.

Cards can also carry:

- your [job tags](#job-tags);
- a **Resume: …** badge naming the résumé version the review recommended, and a **Resume PDF** link when a tailored résumé is stored for the job (the API signs a fresh 15-minute link on each click);
- an orange [**Needs your submit**](#needs-your-submit) badge when an apply attempt was blocked;
- a [**Don't apply** warning](#dont-apply-warnings);
- a "People you know" badge when you have [contacts at the company](#networking);
- **✓ Approved to apply** with the time and device, once approved.

The list can be sorted by New, Posting date or Best fit, filtered by posting age, and paged 25 at a time. **Hide don't-apply jobs** is checked by default and hides jobs that carry a warning.

### Job tags

Today, Jobs and Near Misses show a row of tag buttons above the list: **All** to clear, the built-in **Remote**, the person's own tags, and **+ Add tag**.

- **Remote** is built in for everyone. A job is Remote when its location says so (every job board adapter writes "Remote" into a remote posting's location), or when the reviewer marked it because the posting offers fully remote work. "Not remote" does not count.
- Each person also has a short list of their own tags, for example Agentic, Physical AI or Teaching, which the reviewing agent puts on recommendations and near misses. The list belongs to that person and is stored in their database.
- **+ Add tag** opens a dialog: type a short name and one line on what earns the tag, for example "Jobs where teaching or training others is a core part of the role". A note under the form says that the agent tags new and recommended jobs with it on its next review. The same dialog edits a tag's name or description, and removes a tag after a confirmation inside the dialog. After each save a short message confirms it and says the tags can be edited or removed anytime. A person has at most 8 tags of their own; at 8 the dialog says so and only edits or removals are possible. Only an owner device sees **+ Add tag**.
- Several tags can be checked at once. The list then shows the jobs that carry every checked tag, for example Teaching and Remote.
- Clicking a tag on a job card checks or unchecks it.
- The choice is remembered in that browser and carries across the three views.
- On Today the filter narrows only the job lists.

Setting tags up, and the reviewer's rules: [job tags](../search/job-tags.md). API fields: [tag filter](#tag-filter).

### Approve to apply

Recommended jobs show **Approve to apply** and **Not now** on Today and on Jobs cards. The apply agent never takes a job without this approval: `lease_application_task` requires `_apply_approved_at` as well as the auto-apply policy ([auto-apply](../automation/auto-apply.md)).

The `apply_approval` action (`person_id`, `job_id`, `decision`) calls `public.applygo_dashboard_apply_approval_for_device`, which writes these keys in `career.job_posting.description_snapshot`:

| Decision | Snapshot keys |
| --- | --- |
| `approve` | `_apply_approved_at` (ISO 8601 UTC, microseconds) and `_apply_approved_by` (the device's label, or `owner`); removes `_apply_rejected_at`. |
| `not_now` | `_apply_rejected_at` (ISO 8601 UTC). An earlier approval moves to `_apply_last_approved_at` and its two keys are removed. |

**Daily limit.** The database allows at most 5 approvals per person per UTC calendar day.

- A job counts when its `_apply_approved_at` or `_apply_last_approved_at` is today. Withdrawing an approval with Not now does not free a slot, and re-approving that job is not counted twice.
- A per-person lock serializes concurrent clicks.
- A sixth approval returns HTTP 429 with `error: daily_approval_limit`, and the card says "Daily limit reached: at most 5 approvals per day (UTC)."

**Errors.**

| Situation | Response |
| --- | --- |
| The job is not a rated, still-open job with status `recommended` | 409 `job_not_actionable` |
| The job belongs to another person | 404 `job_not_found` |
| The device has no active grant for the person | 401 `device_not_authorized` |
| The device's grant for the person is `viewer` | 403 `owner_required` |

**While applying is paused.** Applying stays paused while `person_workspace.config.auto_apply.enabled` is not `true`. Approved cards then show **✓ Approved to apply**, and Today's status line says **Applying paused**.

The Jobs API returns `apply_approved_at`, `apply_approved_by` and `apply_rejected_at` with each job.

### Don't apply warnings

Recommended job cards show **⚠ Don't apply: <reason>** when the apply gates will never lease the job ([apply gates](../automation/auto-apply.md#apply-gates)). The API returns `apply_warning: {code, message}` (or `null`) with each Jobs and Today job. The first match wins:

| Code | Source | Message |
|---|---|---|
| `operator_block` | `description_snapshot._apply_block_reason` (a non-empty string) | The reason, verbatim (up to 300 characters). |
| `company_recent_rejection` | A rejection of an application at the same company (same `company_id` or normalized name) within `auto_apply.rejection_cooldown_days` (default 60; 0 turns it off) | "<Company> rejected you on <date>", plus `rejected_at`. |
| `owner_rejected` | `_apply_rejected_at` (Not now) | "You chose Not now". |

The API still returns warned jobs to the Jobs view, and the page hides them until you clear **Hide don't-apply jobs**. Today's awaiting-approval list leaves them out. If the rejection lookup fails, only the company warning is dropped.

### Pass and Invalid reasons

Pass and Invalid open a dialog with one-tap reason chips and an optional note of up to 1,000 characters. A reason is optional. Reasons matter because the reviewer loads your feedback on every run.

| Chip | `reason_code` |
| --- | --- |
| Too senior | `too_senior` |
| Wrong field / not AI | `wrong_field` |
| Location | `location` |
| Pay too low | `pay_too_low` |
| Company not a fit | `company_not_fit` |
| Already applied / duplicate | `already_applied` |
| Stale / closed | `stale_closed` |
| Other | `other` |

Invalid lists Stale / closed and Already applied / duplicate first.

The `job_feedback` action carries `reason_code` and `note`. The API passes them to `public.applygo_dashboard_job_feedback_with_reason_for_device`, which validates the code, calls `applygo_dashboard_job_feedback_for_device` (the device check, the status change and the history row) and stores the code in `career.job_feedback.reason_code`. `job_feedback.reason` keeps the readable form, `<label>` or `<label>: <note>`. An unknown code, or a code on Applied, is refused with `invalid_reason_code`.

**Applied** creates (or reuses) the application for that person and job with a `dashboard` applied event, keyed `dashboard:<job_id>:applied`. A repeat, or a job that already has a confirmed application, is a successful no-op, and a later Gmail confirmation attaches to the same application.

### Needs your submit

An apply agent that is blocked hands the job back to you. The block can be a CAPTCHA, a human-verification step, a login or account requirement, or a factual question it could not answer. The agent records it with the tool `set_manual_submit` ([reference](../automation/applygo-mcp.md#manual-submit-flag)), which writes these keys in the job's `description_snapshot`:

| Snapshot key | Value |
| --- | --- |
| `_manual_submit_reason` | Short text, at most 200 characters: the reason's label, then `: <detail>` when a detail was given, for example `CAPTCHA at submit` or `Account required: Workday account needed`. |
| `_manual_submit_at` | ISO 8601 timestamp (server time) when the flag was set. |
| `_manual_submit_code` | The reason code: `captcha`, `human_verification`, `login_required`, `account_required`, `unanswerable_question` or `other`. |

A job flagged by hand with only the first two keys works the same way.

On the page:

- The card shows the orange **Needs your submit** badge with the reason as a tooltip and as small visible text.
- The Jobs header counts the jobs on the current page that need your submit.
- The flag never changes which jobs are listed or their order.

In the API, each job carries `manual_submit_reason` (cut to 200 characters; a blank reason is `null`) and `manual_submit_at`.

To clear the flag, call `set_manual_submit` with `clear: true`. Any application event recorded with `record_application_event`, an `applied` confirmation included, clears it too. The dashboard's **Applied** button leaves the keys in place, but an applied job leaves the Jobs list and the Pipeline count anyway.

## Near Misses

Near misses are jobs the review scored well but did not recommend. The view lists a job when all of these hold ([`near-misses.mjs`](../../neon/functions/src/applygo-dashboard-api/near-misses.mjs)):

- its fit score is 75 or higher and its status is still a held-back (`shadow_*`) status;
- it was first seen in the last 30 days and last seen on its board in the last 7 days;
- its employer is not one you excluded, and no strict policy archived it;
- you have not passed, dismissed or applied to it, or to the same company and title.

Each row shows a short reason the search held it back, taken from the review note, and the first line of that note. **Relocation** means the note says the job needs a move, or the job's location names a place outside the `geography` of your active search profile; remote jobs and vague locations such as "Multiple locations" never get it, and with no geography the location is not compared. **Move to Jobs** (`near_miss_promote`, with an optional reason) makes the job a recommendation, records who moved it, when and why, and queues a tailored résumé. **Dismiss** records a pass. The view is sorted by fit, then by most recently seen.

## Applications

Each row shows the company, role, applied date and current stage (`stage`: waiting, ghosted, response, interview, offer, rejected or other, classified the same way as the Pipeline chart).

### Application links

Rows on the Applications page and in the [drill-down lists](#drill-down-lists) carry up to five links in `links`:

| Field | Link |
| --- | --- |
| `links.posting` | The job's original posting URL. |
| `links.resume` | The résumé used: `https://docs.google.com/document/d/<id>`, or `https://drive.google.com/file/d/<id>/view` for a PDF. |
| `links.answers` | The Application Answers document (what was answered on the form): `https://docs.google.com/document/d/<id>`. |
| `links.notes` | The Interview prep & notes document for the job: `https://docs.google.com/document/d/<id>`. |
| `links.folder` | The job's Drive folder: `https://drive.google.com/drive/folders/<id>`. |

The links come from Drive IDs stored in `career.application.artifacts` by the tool `set_application_artifacts` ([reference](../automation/applygo-mcp.md#application-artifacts)). Only IDs are stored. Document contents never enter the database or the API. A row without artifacts shows the posting link only.

## Networking

The dashboard shows your networking ledger (`career.network_contact`, `career.network_touch`) and records the status changes you make by hand. ApplyGo never contacts anyone on LinkedIn: the dashboard only shows profile links and copy buttons.

Where contacts appear:

| Place | What it shows |
| --- | --- |
| Job cards | `network` on each listed job with contacts at its company (`career.v_job_contacts`): counts plus up to 12 contacts, best status first. The card shows a "People you know" badge, for example "2 connected · 3 pending", that expands to names, status chips and profile links. |
| Applications | `outreach` on each application: contacts at that company with no heads-up or referral ask sent yet (`career.v_network_outreach_due`), with the next step. Connected contacts offer **Mark heads-up sent**. |
| Networking view | Status counts; today's invite queue (queued contacts whose planned send date is today or earlier, up to 50); invited contacts awaiting acceptance (up to 50); the number of heads-ups due; and the top 20 high-fit companies that still need a contact search (`career.v_network_companies_to_search`). |

The Networking view takes `view=networking` and an optional `today=YYYY-MM-DD` from the browser, accepted within a day of the server's UTC date.

A queue row shows the contact's region as it is stored. The dashboard has no list of regions or segments of its own: they are the person's [networking settings](../automation/applygo-mcp.md#networking-settings), which the outreach tools check when a contact is added.

### Invite messages

A queued contact either has a drafted note or gets its message written when it is sent.

- **Drafted note.** Queue and invited rows carry `outreach` from `metadata.outreach`, written by `record_outreach_draft` ([network outreach](../../playbooks/outreach/network-outreach.md)): `hook_type`, `evidence` (kind, snippet, `https` URL only), `needs_post_check` and `followup_dm`. The row shows **Hook: …** with evidence links, **Needs post check** when the contact's posts have not been read, and a collapsible **Follow-up DM after they accept** with its own copy button.
- **Written at send time.** Most queued contacts have no note, because the person's browser agent writes the message when it sends it ([LinkedIn outreach agent](../../playbooks/outreach/linkedin-outreach-agent.md)). Such a row has `write_at_send_time: true`, shows **Write at send time**, keeps **Mark invited** and shows no hook or follow-up. When the agent logs a connection request with `record_outreach_sent`, the contact moves to **Waiting on acceptance** with the sent note.
- **Note without an outreach record.** A queued note that has no `outreach` record has `legacy_draft: true`. It is shown as **Old draft · rewrite before sending** with no copy button.

### Networking actions

Writes are POST actions handled by `public.applygo_dashboard_network_action_for_device`:

| Action | Body | Effect |
| --- | --- | --- |
| `network_mark_invited` | `person_id`, `contact_id` | A queued contact becomes `invited` with `invited_at`, and one sent `connect_note` touch is recorded with the drafted note (empty when the note was written at send time). |
| `network_mark_accepted` | `person_id`, `contact_id` | An invited contact becomes `accepted` with `accepted_at`. |
| `network_mark_heads_up` | `person_id`, `contact_id`, `application_id`, optional `job_id` | One sent `applied_heads_up` touch for that application and job; the contact becomes `messaged` (`met` is kept). |

The function checks that the contact belongs to the person. For a heads-up it also checks that the application and its job belong to the person, that the job ID (when sent) matches the application, and that the contact is connected and at that job's company. An unknown contact or application returns 404; a contact in the wrong stage returns 409.

## Pipeline

The Pipeline view has two parts: a panel of day-to-day counts, and a flow chart that joins rated-job decisions with applications and their outcomes (Waiting, Response, Rejected, Ghosted).

### Pipeline panel

The `stats` view returns `pipeline_metrics` next to `stats`. It is read-only and contains counts only: no titles, company names or reason text. If its queries fail, `pipeline_metrics` is `null` and the flow chart still renders. With no data the panel shows zeros and "No search run yet".

| Field | Definition |
| --- | --- |
| `submitted.today`, `submitted.last_7_days`, `submitted.by_provider` | Applications with `applied_at` since 00:00 UTC today, and in the last 7 × 24 hours. The provider is the latest `agent_submission` event's `raw_metadata.provider`; otherwise it comes from the job URL's host. |
| `manual_submit.by_reason` | Recommended jobs with a non-blank `_manual_submit_reason` that the Jobs list can show. Each job goes into `captcha`, `human_verification`, `login_required`, `account_required` or `other`: by `_manual_submit_code` when present (`unanswerable_question` counts as `other`), otherwise by the reason text. |
| `still_open` | Rated, unapplied, still actionable jobs: exactly the Jobs list with **No limit**. |
| `waiting` | Confirmed applications with a submitted-type status, applied (or last updated) less than 30 days ago, with no response, assessment, interview, offer or rejection in the status or events. After 30 days the application counts as Ghosted. Equals `stats.waiting`. |
| `responses`, `rejections` | Applications whose current status is a response or a rejection (lists below). The 7-day count uses the application's `updated_at`. |
| `applying_paused` | `true` unless the person's `person_workspace.config.auto_apply.enabled` is `true`; `null` when it could not be read. While it is `true`, the **Submitted by provider** table is folded under a summary marked **Applying paused**. |
| `last_sweep` | The person's latest `search_run`. `timing_source` says where the times came from. |

More detail on four of these fields:

- **Provider buckets.** greenhouse (`greenhouse.io`), ashby (`ashbyhq.com`), lever (`lever.co`), workday (`myworkdayjobs.com`, `myworkdaysite.com`, `workday.com`), gem (`gem.com`) and other. A careers page on the employer's own domain counts as other.
- **`still_open`.** It uses the Jobs query's own rules: a fit score is set; the status is not shadow, passed or invalid; there is no pass, invalid or applied feedback and no submitted application; and the posting link is verified (`career.dashboard_job_link_verified`). The age filter you pick on the page is not part of it. The `stats` view also writes it into `stats.recommended_open`, so the chart's **Still open** node shows the same number. `stats.recommended_open_unlisted` counts rated, undecided jobs that Jobs does not list (posting link not verified, or marked applied without a confirmed application).
- **Response and rejection statuses.** A response is `response`, `responded`, `replied`, `recruiter_reply`, `recruiter_response`, a screening status or any `*interview*` status. A rejection is `rejected`, `declined`, `not_selected` or `not_selected_by_employer`.
- **`last_sweep`.** When `summary.sweep_timing` is present, start, finish and duration are the first and last ingest receipts and `receipt_span_ms`, and sources are `sources_timed + sources_untimed`. Otherwise they come from the run's `started_at` and `completed_at`. Candidates are `summary.funnel.retrieved`, and recommended is `summary.funnel.recommended`.

The API exposes no person time zone, so `timezone` is `UTC` and "today" is the UTC calendar day.

### Drill-down lists

Still open, Needs your submit, Waiting and the lifecycle nodes open the jobs or applications they count in a dialog. The lifecycle nodes are Reached response, Response active, Reached interview, In interview, Rejected directly, Rejected after response, Rejected after interview, Offer / hired and Ghosted. Each list comes from an existing view with the same device token and person scope:

| Tile | Request |
| --- | --- |
| Still open | `view=jobs&age=all&sort=date` |
| Needs your submit | `view=jobs&age=all&sort=date&filter=needs_submit` |
| Waiting and lifecycle nodes | `view=applications&filter=<stage>`, where stage is `waiting`, `ghosted`, `reached_response`, `response_active`, `reached_interview`, `in_interview`, `rejected_direct`, `rejected_after_response`, `rejected_after_interview` or `offer_hired`. |

The filter is a fixed list of keys; anything else lists all confirmed applications. Each count and its list share one piece of SQL ([`job-visibility.mjs`](../../neon/functions/src/applygo-dashboard-api/job-visibility.mjs)), so a tile always equals the total of the list it opens. Job rows show company, title, posted date and the posting link; application rows show the [application links](#application-links).

## Timeline

The Timeline shows how the search grew: companies watched and jobs recommended per UTC day. `view=timeline` takes no paging and no filters. [`timeline.mjs`](../../neon/functions/src/applygo-dashboard-api/timeline.mjs) computes it read-only for the selected person. Days run from the day of the person's first search run (the earliest `career.search_run.started_at`, as a UTC day) through today. A person with no search runs yet starts 90 days before today. If the query fails, `timeline` is `null` and the tab shows "not available".

Three definitions:

- **Companies**, per day: the running count of the person's `career.person_company_watch` rows created on or before that day. Every company ever added counts, including ones later deactivated. `companies_active_now` counts the active watches today.
- **Recommendation date** of a job: its earliest `career.search_candidate_decision` row with `decision='selected'` in one of the person's search runs. A job with no selected decision whose current status is a kept status counts from `coalesce(first_seen_at, discovered_at)`, and only when that is on or after the start date, so applications imported from earlier stay out.
- **Kept and retired.** A recommendation is **kept** when the job's current status is `recommended`, `applied`, `interview`, `rejected`, `passed` or `withdrawn`: it stayed a recommendation, or you acted on it. It is **retired** with any other current status (for example `shadow_rejected` or `invalid`): it was recommended at the time and removed later when the search rules got stricter. This split keeps a week of recommendations that a stricter rule archived a day later from counting as recommendations you saw.

| Field | Contents |
| --- | --- |
| `daily` | `{day, companies, kept, recommended_all}` per day, as running totals (`recommended_all` = kept + retired). Items dated before the first day seed the totals. |
| `weekly` | `{week, kept, retired, companies_added}` per Monday week (`week` is the Monday): new recommendations and companies added in that week. |
| `summary` | `companies_active_now`, `companies_total`, `kept_total`, `retired_total`, `kept_per_week`, `kept_last_30_days` (kept recommendations dated in the 30 UTC days ending today) and `recommended_now` (current status `recommended`). |
| `markers` | `{day, label}` change markers drawn on both charts. |

- **`kept_per_week`** is the average of the last 4 full Monday weeks, to one decimal. It never includes the current partial week or the partial first week, and it is `null` before a full week exists. `kept_per_week_weeks` names the weeks used.
- **Markers** are read from the person's `person_workspace.config.dashboard.timeline_markers`, for example `[{"day":"2026-01-15","label":"Auto-apply paused"}]`. Entries without a `YYYY-MM-DD` day or a label are dropped. At most 8 are kept, and labels are cut to 60 characters. The value is `[]` when none are stored or the read fails.

The tab shows the six headline numbers and two charts:

- a daily line chart on two axes: companies on the left; kept recommendations on the right, with a faint dashed line for all recommendations including retired ones;
- a weekly stacked bar chart: kept solid, retired muted, the 4-week average of kept as a dashed line, and the current week drawn lighter.

Hovering or tapping a chart reads out that day or week under it. The charts are inline SVG drawn by the page, with no chart library, and are laid out again for the screen width.

## Count definitions

A **shadow candidate** is a job row saved by a job-board sweep that was never individually rated: it has no fit score and a `shadow_*` status. Most of a person's job rows are shadow candidates. They are kept so the same posting is recognized the next time it is seen.

| Count | Shadow candidates |
| --- | --- |
| Jobs list | Excluded. Rated, non-shadow, unapplied, not passed or invalid, link-verified. |
| Pipeline: rated jobs, still open, pass, invalid, applied from ApplyGo | Excluded. Only jobs with a fit score and a non-shadow status. |
| Sourcing: surfaced jobs · 7d; Companies: Rated, Surfaced | Excluded. |
| Companies: Ingested | **Included.** Every job row saved for the person in 7 days, rated or not; the column header says so on hover. Compare it with Surfaced to see how many rows were never rated. |
| ATS seen, ATS new, active ATS jobs | Not job rows. These count the shared job-board cache (ATS: applicant tracking system, the software behind an employer's job board). |

Two more rules for reading the numbers:

- A source that failed is not zero jobs.
- Search-run throughput can count one job on several runs, so it is not a count of unique jobs.

## API reference

### Reading

`GET /api/dashboard?view=<view>` returns one view. Views: `today`, `jobs`, `near_misses`, `applications`, `networking`, `stats` (Pipeline), `timeline`, `companies`, `sources`, `sourcing`, `gaps`, `improvements` and `system`. An unknown view is refused with `invalid_dashboard_view`.

- **Person.** `person_id` selects one of the people the device was granted. Each profile in the response carries the device's `role` for that person.
- **Paging.** Lists return 25 rows per page. Each paged list returns `pagination.total` and `total_pages`, counted with the same filters as its rows (`null` when unknown, for example a page past the end). The page shows "Page 2 of 8 · Showing 26–50 of 179 jobs".
- **Jobs filters.** `age`, `sort`, `query`, `filter` and `recommended=exclude`, which leaves recommended jobs out of the list and its totals.

### Tag filter

On `view=jobs`, `today` and `near_misses` the response carries:

- `job_tags`: the built-in `{key: "remote", label: "Remote", description, builtin: true}`, then the selected person's own `[{key, label, description}]`;
- `tag_filter`: the active keys, comma-joined, or `null`;
- `tag_filters`: the same keys as an array;
- `tags` on each job row: keys from that list, in its order. `remote` is there when the job's `location` matches the word "remote" (not "not remote" or "non-remote") or `_tags` holds it.

`&tag=<key>` or `&tag=<key>,<key>` filters those views to the jobs that carry every listed tag. Keys that are not on the person's list are ignored, and when none is left there is no filter. Other views carry none of these fields.

### Writing

`POST /api/dashboard` with a JSON body whose `action` is one of:

| Action | Purpose |
| --- | --- |
| `pair` | Exchange a pairing code for a device token ([Authorization](#authorization)). |
| `job_feedback` | Applied, Pass, Invalid and Dismiss. |
| `apply_approval` | Approve to apply and Not now. |
| `near_miss_promote` | Move to Jobs. |
| `resume_pdf` | Return a fresh signed link to the résumé PDF stored for a job, valid for 15 minutes. |
| `network_mark_invited`, `network_mark_accepted`, `network_mark_heads_up` | Networking marks. |
| `job_tag_add`, `job_tag_edit`, `job_tag_remove` | Change the person's own job tags ([job tag actions](#job-tag-actions)). |

Any other action is refused with `unsupported_action`. Every response is sent with `Cache-Control: no-store`.

### Job tag actions

The **+ Add tag** dialog changes one of the person's own tags per request:

| Action | Body | Effect |
| --- | --- | --- |
| `job_tag_add` | `person_id`, `label` (at most 24 characters), `description` (at most 300) | Adds a tag. Its key is made from the label ("Physical AI" becomes `physical-ai`). |
| `job_tag_edit` | `person_id`, `key`, `label`, `description` | Changes a tag's name or description; the key stays, so tagged jobs keep it. |
| `job_tag_remove` | `person_id`, `key` | Removes a tag. Jobs keep the key in their stored data, so adding the tag back with the same name restores it. |

The checks match the other dashboard writes: the device token must belong to an active device with an active grant for the person (otherwise 401 `device_not_authorized`), and only an owner grant may write (403 `owner_required`). The dashboard API makes the change itself, in one transaction, with the same code as the MCP tool `update_job_tags`: under the search profile's row lock, with a new profile version, a `strategy_change` row (`owner_job_tags`, before and after) and a `change_log` row whose source is `dashboard job_tag_<action>`. A new tag, or a changed description, is stamped `changed_at`, which tells the reviewer to [re-check recommended jobs](../search/job-tags.md#how-jobs-get-tagged). The response is `{ok, op, key, version, job_tags}`.

Refusals carry a readable `message`:

| Error | Status | Meaning |
| --- | --- | --- |
| `job_tag_label_required`, `job_tag_description_required`, `job_tag_too_long`, `invalid_job_tag_request` | 400 | A field is missing, too long or malformed. |
| `job_tag_builtin` | 409 | The name or key is Remote, which is built in. |
| `job_tag_exists` | 409 | The person already has a tag with that name. |
| `job_tag_limit` | 409 | The person already has 8 tags of their own. |
| `job_tag_not_found` | 404 | The tag to edit or remove is not in the list. |
| `search_profile_not_found` | 404 | The person has no active search profile. |

### Single-call snapshot

`public.applygo_dashboard_snapshot_for_device` returns a bounded summary in one call. The MCP tool `get_dashboard_status` and the [whole-pipeline verification](../troubleshooting/pipeline-verification.md) use it; the page uses the paged views instead.

It follows the [count definitions](#count-definitions): its `recent_jobs` never contains unrated or shadow rows. Its larger lists are bounded to 100 `applications`, 50 `open_gaps`, 100 `recent_strategy_changes`, and 25 rows each of `sourcing.companies_7d` and `sourcing.source_log`, in their usual order. `section_totals` reports the full count of each bounded list.

### Databases without the latest migrations

The API checks for a few newer database objects and degrades when one is missing, so the page keeps working on an installation that has not applied every migration:

| Missing | Behaviour |
| --- | --- |
| Reason-code function (migration 015) | Feedback is stored through the earlier function with the readable reason text. |
| Move to Jobs function (migration 021) | `near_miss_promote` answers 503 `promote_unavailable`. |
| Owner checks (migrations 029 and 030) | Any active grant can write, because the database functions are the only check. |
| `application.artifacts` column | Rows show the posting link only. |

Apply every file in `neon/migrations/` to get the behaviour this page describes.

## Authorization

A browser gets access through [device pairing](../../playbooks/setup/dashboard-access.md):

1. Your assistant makes a pairing link that is valid for five minutes. The link is a credential: keep it private.
2. The page removes the code from the address bar and exchanges it for a credential of its own for that device.
3. The browser keeps the device credential in `localStorage` and sends it as a bearer token on every request.
4. The database stores only hashes, with the people and role the device was granted.

The API does its own authorization on every request: it hashes the token, finds the active device and returns only the people that device may see. Browsers never get a database role, and they never call the database's service functions or query tables directly.

Things to know:

- A device can see every profile it was granted. Sharing a pairing link that names several people shares all of those profiles.
- Revoke a device on the server to cut it off. **Forget this browser** only clears that browser's stored credential.
- Whoever administers the installation, and any assistant connected as owner, can read all of its data. A person ID separates people's data; it is not an account login.

The full model, including owner and viewer roles: [access and security](../architecture/access-and-security.md).

## Security headers

The page runs under a strict Content Security Policy, so injected script cannot run and the page can call only its own origin.

`scripts/build/add-csp.mjs` runs last in `npm run build` and adds a `Content-Security-Policy` meta tag to `index.html` and `full.html`:

| Directive | Value |
| --- | --- |
| `default-src` | `'none'` |
| `script-src` | `'self'` plus the SHA-256 hash of the page's single inline script, computed from the built file. No nonce and no `'unsafe-inline'` for scripts. |
| `style-src` | `'self' 'unsafe-inline'` |
| `img-src` | `'self' data:` |
| `connect-src` | `'self'` (the page calls only the same-origin `/api/dashboard` proxy) |
| `manifest-src` | `'self'` |
| `base-uri`, `form-action`, `object-src` | `'none'` |

The build fails if a page has more or fewer inline scripts than that one.

`vercel.json` sends the parts that only work as headers:

- a `Content-Security-Policy` header with `frame-ancestors 'none'; base-uri 'none'; object-src 'none'` (a meta tag cannot set `frame-ancestors`);
- a `Permissions-Policy` that turns off camera, microphone, geolocation, payment, USB and the other device features, and allows only `clipboard-write=(self)` for the copy buttons.

`scripts/verify/verify-dashboard-browser.mjs` renders the built pages in WebKit and Chromium under this policy and fails on a violation. The demo build removes the production meta tag and sets its own stricter policy.

## Build and deploy

Build from the repository root with `npm run build`. The build runs `scripts/build/build-dashboard.mjs`, `cache-bust-dashboard-assets.mjs` and `add-csp.mjs`. `web/index.html` is the whole page; the build only inlines the search-status script and the logo and adds the Content Security Policy.

- The `dashboardapi` address is configuration that the proxy reads at run time (`APPLYGO_DASHBOARD_API_URL`). Career data and server credentials never enter the static files.
- An unpaired browser sees only the pairing screen.
- Deploying: [deploy the dashboard](../getting-started/vercel-dashboard.md).

The screenshots in this repository come from the same built page with fictional data from `examples/dashboard-demo.json` and a visible demo label. They are not screenshots of anyone's real results. [Reproduce them](../development/verification.md).

## What the dashboard cannot tell you

The System view infers activity from stored `search_run`, `optimizer_run` and hydration timestamps. It does not read your assistant's scheduled tasks, so "recent activity" on the page is a display hint, not proof that every scheduled run succeeded. To diagnose the schedule, read the run results and the [health checks](../troubleshooting/health-checks.md).
