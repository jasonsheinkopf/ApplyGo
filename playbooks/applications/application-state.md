---
id: applygo.application-state
version: 10
requires: [applygo.shared]
parameter: person_id
---

# Maintain application and recruiting state

This playbook defines when ApplyGo may say an application was submitted and how each later event (reply, interview, rejection, offer) is recorded. The Gmail Lifecycle + Leads routine follows it on every run; any assistant follows it when the person says they applied, or when an apply attempt needs the person to finish it.

Application state is person-scoped even when multiple profiles share one assistant account or infrastructure.

## Submission truth contract

There are only two authoritative ways ApplyGo may conclude that `{person_id}` actually submitted an application:

1. the user explicitly says they applied/submitted; or
2. reliable evidence appears in the connected Gmail account, such as an ATS/application confirmation or a later recruiting-lifecycle message that clearly presupposes submission.

The dashboard **Applied** button is form 1: the user's own statement, recorded through the device-authorized `applygo_dashboard_job_feedback_for_device` RPC as an `application` (status `applied`, `applied_at` set), an `application_event` with `source_type='dashboard'` and `source_external_id='dashboard:<job_id>:applied'`, `job_posting.status='applied'` and a `job_feedback` row of type `applied`. It matches applications by person + job like `record_application_event`, so a later Gmail confirmation for the same job adds its event to that application instead of creating another.

Resume generation, cover-letter generation, document export, `materials_ready`, chat approval to prepare materials, opening a posting, saving a job, or merely intending to apply are **not** submission evidence and must never move a job out of the unapplied Jobs hopper.

Legacy pre-application rows such as `planned`, `materials_ready`, `draft`, `resume_ready`, or `cover_letter_ready` may remain for provenance, but they are not Applications in the product sense and must not be presented as confirmed applications.

1. Resolve `{person_id}` before reading Gmail or writing application state.
2. Match external messages/events to an existing application/job using reliable identifiers and context. Do not attach ambiguous evidence to the wrong job or person.
3. Persist application transitions and immutable-ish event history; use `application_event` for acknowledgements, recruiter replies, assessments, interview requests, rejections, offers, and submission evidence.
4. Deduplicate external events by person + source type + external ID where available. One message creates one event at its strongest supported lifecycle stage; exact retries return that event.
5. Keep `applied_at` NULL until explicit user confirmation or reliable Gmail submission/lifecycle evidence exists.
6. When asked for unapplied jobs, pre-application/materials states remain unapplied.
7. If an external event conflicts with stored state, preserve the event and update the current application state with a traceable rationale.
8. Re-read the application and latest events before reporting a state change.

## Canonical recruiting lifecycle

For the normal positive recruiting path, keep the current `career.application.status` deliberately simple:

`applied -> response -> interview -> offer`

- **applied** — submission is confirmed, but there has been no substantive employer/recruiter response yet.
- **response** — the employer or recruiter has substantively replied or indicated interest, but an interview has not yet been confirmed. A recruiter asking to arrange an intro call belongs here until the interview/call is actually scheduled or confirmed.
- **interview** — any live recruiting interview/screen/call has been scheduled, confirmed, or completed. Do not create separate current-status categories for recruiter screen, phone screen, technical interview, panel, onsite, final round, etc.; preserve those details in `application_event.event_type`, `subject`, `summary`, and metadata while the current application status stays `interview`.
- **offer** — a genuine employment offer has been made.

Negative/terminal outcomes such as `rejected` or `withdrawn` remain valid lifecycle statuses. `ghosted` is a reporting classification derived from elapsed time without response, not a reason to erase the underlying event history.

Status progression must be monotonic unless later reliable evidence proves a terminal outcome. Do not downgrade `offer` to `interview`, `interview` to `response`, or `response` to `applied` because an older email is discovered later.

## Product semantics

- **Jobs** is the unapplied inbox. A job stays there until application submission is confirmed by the user or Gmail evidence.
- **Applications** contains confirmed submitted applications and later lifecycle states.
- Once a stored job is reliably matched to a confirmed application, it must not appear in the Jobs/unapplied recommendation set.
- A later state such as response, interview, rejection, offer, or withdrawal still belongs in Applications because submission has already been established.
- If Gmail proves an application but the exact stored job cannot be safely matched, preserve the application/event with `job_id` NULL and do not hide an unrelated job merely because the company name resembles it.

## Gmail reconciliation

Every scheduled production-search run that is responsible for application reconciliation must reconcile recent relevant Gmail evidence for the explicit `{person_id}` before producing the final unapplied recommendation set.

- Search new/relevant mail since the last successful reconciliation window. If no reliable checkpoint exists, inspect a bounded recent window rather than the entire mailbox.
- Treat messages such as **application received**, **thank you for applying**, **we received your application**, ATS submission confirmations, substantive recruiter replies, interview invitations, recruiter follow-ups clearly tied to a submitted application, rejection notices, and offer messages as application-state evidence.
- Do **not** infer an application from job alerts, recruiter cold outreach, saved-job mail, newsletters, generic company mail, security codes that only prove an application form was opened, or incomplete-application reminders.
- Match by the strongest available combination of company, job title, requisition/external job ID, official posting URL, ATS identity, recipient identity, and message context.
- A reliable Gmail submission confirmation is sufficient evidence to create/update `career.application` to `status='applied'` and set `applied_at` from the evidence timestamp when the application is not already at a later lifecycle state.
- A substantive recruiter/employer reply should move `applied -> response` when it is clearly tied to the application and does not yet prove a scheduled/confirmed interview.
- A scheduled or confirmed live interview/screen/call should move the current application status to `interview`; keep round/type details in `application_event` rather than inventing additional current-status categories.
- A genuine offer should move the current application status to `offer`.
- A reliable later-stage Gmail message may establish that an application existed even when the original confirmation is missing. Record that strongest observed event once, create the application with `applied_at` NULL, and advance to the supported current state; do not fabricate a separate `applied` event or submission timestamp.
- Persist Gmail evidence as `career.application_event` with `source_type='gmail'`, the Gmail message/thread identifier as `source_external_id` when available, the observed event timestamp, and concise provenance in `raw_metadata`.
- If the application exists but its job is not yet linked, link it only when the job match is reliable. If the email proves an application but the exact stored job cannot be resolved, preserve the application/event with `job_id` NULL and enough company/title/requisition context to reconcile later.
- Never downgrade a later state such as response/interview/offer/rejected back to `applied` merely because an older confirmation message is found.
- Deduplicate Gmail evidence and re-read the resulting application/event rows before reporting success.


## Applications created outside ApplyGo

When reliable user confirmation or Gmail evidence refers to an application whose job is not yet stored, first match an existing job by stable identity or use `upsert_job_posting` to create the person-scoped job. Re-read the job, then call `record_application_event` with the verified job ID and a stable source external ID. The upsert path refuses to downgrade a job that already has application lifecycle state, and exact event retries are idempotent. A later-stage event can establish the application directly with unknown `applied_at`; do not invent or suffix source IDs to force a second event.

## Apply gates and owner approval

An apply agent never picks its own jobs. It takes each job from `lease_application_task`, and the server leases only a job that passes every careful-apply gate ([auto-apply.md](../../docs/automation/auto-apply.md#apply-gates)). Applying stays off until the owner sets `auto_apply.enabled`, and agents never change it.

1. The funnel recommends and scores jobs. Recommending a job is not approving it for applying.
2. The owner approves at most about five jobs a day in the dashboard. The dashboard stores `description_snapshot._apply_approved_at` and `_apply_approved_by`. A rejection stores `_apply_rejected_at`, and a rejected job is never leased. Agents never write these keys.
3. The lease also requires the following, with these defaults in `person_workspace.config.auto_apply`:
   - fit of at least 85
   - a posting at most 60 days old
   - a stored description of at least 800 characters
   - no senior-level title (Senior, Sr, Staff, Lead, Principal, Manager, Director, Head) unless the job stores a minimum of 3 years or fewer
   - no prior application or live lease for the same job, or for the same company, title and location within 180 days
   - at most 1 application per company in 14 days and 2 in 90 days
   - no rejection from the same company within 60 days (`rejection_cooldown_days`; a rejection event or a `rejected` status counts)
   - no recorded reason not to apply (`description_snapshot._apply_block_reason`, a non-empty string)
   - at most 3 a day and 10 in 7 days
4. When the owner gives a reason not to apply to a specific job (for example "they don't sponsor visas"), record it as `description_snapshot._apply_block_reason` only through an owner-authorized write; the dashboard shows it verbatim as a "Don't apply" warning, and the job is never leased. Never infer a block reason yourself, and never remove one the owner recorded.
5. Applications from every source count toward the duplicate check, the company limits, the rejection cooldown and the caps: Gmail-recorded applications, dashboard **Applied** clicks and apply-agent submissions all count. Live leases count too. That is one more reason to record Gmail evidence promptly and accurately.
6. When the lease returns `task: null`, report `blocked_summary.by_reason` and the cap use, and stop. Never work around a refusal by applying to a job from `get_jobs`, a chat request or memory.
7. Only the owner changes a gate, with `update_auto_apply` and `gates`. Each gate is checked for type and range, and the change is audited.

## Blocked apply attempts (needs your submit)

When an apply attempt for `{person_id}` stops because a human must act, flag the job with `set_manual_submit` instead of writing the snapshot with SQL. The flag drives the dashboard **Needs your submit** badge. It is not submission evidence, and the job stays in the unapplied Jobs hopper.

| Blocker | `reason` |
| --- | --- |
| Visible CAPTCHA, challenge frame or bot-score rejection (`captcha_blocked`) | `captcha` |
| "Verify you are human" step or question (`needs_human:human_verification`, `needs_human:human_verification_question`) | `human_verification` |
| Sign-in needed or failed (for example `needs_human:workday_sign_in_failed`) | `login_required` |
| An account must be created or verified first (for example `needs_human:workday_account_verification`) | `account_required` |
| A required factual question the answer sheet does not cover (`needs_human:unanswered_required`, `needs_human:missing_required`) | `unanswerable_question` |
| Anything else a human must finish | `other` |

`needs_human:resume_qa_failed` is not a manual-submit blocker: the resume itself is wrong. Rebuild it with the template builder ([resume-generation.md](resume-generation.md)) and retry; if it still fails, leave the job unflagged and report the failed QA checks as broken. Never hand the owner, or upload anywhere, a resume that failed QA.

1. Re-read the job and confirm it has no submitted application. The tool refuses an applied job with `manual_submit_job_already_applied`.
2. Call `set_manual_submit(person_id, request_id, job_id, reason, detail?)` with a stable `request_id`. Put a short, factual `detail` (at most 160 characters), such as `Workday account needed`. Never put credentials, verification codes, links or email text in it.
3. Read the job back and check that `description_snapshot._manual_submit_reason` is set.
4. When the person says they submitted, record it with `record_application_event` (`applied`). That clears the flag. When the blocker is gone for another reason, or the flag was set by mistake, call `set_manual_submit` with `clear: true`.

## Application artifacts (the application folder)

Only when `get_drive_folders` reports `drive_connected: true`. Each application has one Drive folder, `Applications/<Company> - <Role>/`, that the person and you both use for everything about that job: the résumé PDF used, the Application Answers doc, the Interview prep & notes doc and the Research doc ([résumé generation](resume-generation.md#the-application-folder-with-drive)). It is made when the person decides to apply.

After an application for `{person_id}` is confirmed, record the Drive references with `set_application_artifacts(person_id, request_id, application_id | job_id, drive_folder_id?, resume_doc_id?, resume_file_type?, answers_doc_id?, notes_doc_id?)`: the folder, the resume used, the Application Answers doc and the Interview prep & notes doc. The resume is the builder's PDF uploaded byte for byte, so pass its Drive file ID with `resume_file_type: pdf`; `doc` is only for older applications whose resume was a Google Doc. Pass IDs or Drive/Docs links only, never document contents. The dashboard shows them as links on the application row. Re-read the application with `get_applications` and check `artifacts`. Backfilling older applications is an owner-approved step.

Without Drive nothing is uploaded and nothing is recorded here: the résumé PDF stays in Neon storage and the dashboard links it from the job.

## Interview prep and notes

**When.** As soon as you learn of an interview for `{person_id}`, from Gmail ([Gmail lifecycle intake](gmail-lifecycle-intake.md)) or because the person tells you, and whenever the person asks to prepare:

1. Record the interview as an `application_event` (status `interview`, as above).
2. With Drive (`get_drive_folders`): make sure the job's application folder and its `<Company> - <Role> - Interview prep & notes` Google Doc exist (create them from the template below if not), record the ids with `set_application_artifacts` (`drive_folder_id`, `notes_doc_id`), and fill the status section with the stage and the date.
3. Start preparing, in the doc.

**Read the doc first.** Before every prep session, read the whole prep doc: the earlier rounds, the person's own notes and what has already been reviewed. Build the next round's prep from them (questions they were asked, follow-ups they promised, things they said to prepare next time).

**Template.** A light Google Doc with these sections, in this order:

1. **Status**: the current stage, interview dates, and a checklist of what has been reviewed (for example "stories for the system design round: reviewed"). Keep it current.
2. **Company and role notes**: a short summary, with a link to the Research doc.
3. **Likely questions**: each mapped to one of the person's stories and evidence from `get_career_evidence` (claims, metrics, interview stories). Never invent a fact; mark a question with no evidence as a gap to talk through.
4. **Questions to ask**: the person's general questions for this employer.
5. **Rounds**: one block per interview round, newest last, each with:
    - date, round or stage, interviewer names and roles;
    - questions to ask in this round, prepared beforehand;
    - live notes (the person writes these during the interview);
    - after the interview: how it went, what they asked, follow-ups, what to prepare next time.

**Research.** Research you do for the job (company, team, the interviewers' public background, role analysis) goes in one Google Doc in the same folder, `<Company> - <Role> - Research`, so the person can find it later; the prep doc links to it and summarizes it. Use only public sources and cite them.

**Ownership.** You only add to the doc or update your own sections (Status, Company and role notes, Likely questions, Questions to ask, and the prepared part of each round). Never delete or rewrite the person's notes; if something in them looks wrong, ask.

**Without Drive.** There is no shared prep doc. The database keeps the reusable interview stories (`interview_story`, through `save_career_evidence`) and the interview events, but no per-job prep or notes. Prepare with the person in the conversation, save any new story or fact they give you as evidence, and tell them once that a Drive folder would keep the prep and their interview notes in one place for both of you.
