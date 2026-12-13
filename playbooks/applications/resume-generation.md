---
id: applygo.resume-generation
version: 5
requires: [applygo.shared, applygo.evidence-capture]
parameter: person_id
---

# Resume and cover-letter generation

This workflow keeps the person's résumé bases current (synced from their master Google Docs when they use Google Drive, kept in the database when they do not) and produces the resume for one target job. It does not submit an external application.

The Job Search Funnel routine runs it in its apply stage, and an assistant runs it when the person asks for a résumé. Building needs a shell, because the builder is a script in this repository; syncing a base needs only the ApplyGo connector, plus the Google Docs (or Drive) connector when the person uses Drive.

**Agents choose words; the template does the formatting.** Every resume is built by the one template pipeline in `apply/resume/` ([resume-tailoring.md](../../docs/automation/resume-tailoring.md)): the tailoring step writes structured content, and the builder renders it in the product's one layout, guarantees one page and exports the PDF. Never hand-format a resume: do not copy and edit a Google Doc for a job, write DOCX/HTML yourself, change fonts, sizes, margins, spacing or section names, or upload a converted file.

## Preflight

1. Resolve `{person_id}` and that person's `person_workspace`; never use another profile's master Docs, bases, template values or artifact folder. Call `get_drive_folders`: `drive_connected` decides which path below applies. Never assume Drive, and never stall waiting for it.
2. Re-fetch the live official job posting immediately before tailoring. Reconcile material changes with `career.job_posting`.
3. Decompose the posting into Critical, Differentiator, and Gap requirements.
4. Build a requirement-to-evidence map from résumé-safe claims, skills, metrics, projects, publications, education, and experience. Never use a stale résumé as factual authority.
5. Extract exact target vocabulary and compare with `keyword`, aliases, evidence, job keywords, and prior ATS observations. Exact phrases are vocabulary signals, not evidence by themselves.

## Résumé bases: with Drive and without

A person keeps one or more résumé bases, for example one per career direction. The builder never reads a Google Doc: it reads the structured base stored in the person's database. Where the wording lives depends on whether the person uses Google Drive (`get_drive_folders`).

- `get_resume_bases` lists the bases: `base_key`, `label`, `version`, and with Drive the Doc (`master_doc_id`, `master_doc_url`) and the Drive revision the stored content was read from (`master_doc_revision`). `include_content: true` adds the content and the headline rule.
- The name and contact line under it come from the person's profile (`full_name`, `email`, `phone`, `links`, `location`; change them with `update_person_profile`), never from a Doc.

### With Drive (`drive_connected: true`)

Each base has a **master Google Doc** in the person's `Résumé templates` folder (`folders.templates`). Masters are Google Docs, not DOCX, because the person and you both edit them. The person can edit a master by hand at any time and see what you changed in its version history; the Doc is the source of truth for the wording, and you keep the stored base in sync with it.

**Sync before every build** (and when the person says they changed a Doc):

1. For each active base, read the Doc's current revision with the Drive connector (the file's latest revision id, or the Doc's `revisionId`). If it equals the stored `master_doc_revision`, the base is current.
2. If it differs, or the base has no Doc revision yet, read the Doc with the Google Docs connector and turn it into the structured base: `headline`, `skills_first` (true only when Skills comes before Experience in the Doc), and `sections` in the Doc's order, each `{title, kind, items}`. Titles are the template's (HIGHLIGHTS, SUMMARY, EXPERIENCE, SKILLS, PROJECTS, EDUCATION and their listed aliases); a labeled line is `[label, text]`; a role is `[heading, dates, [bullets]]`. Copy the wording exactly: never reword, merge or improve it here.
3. Save it with `save_resume_base` (`base_key`, `content`, `master_doc_id`, `master_doc_revision`). The version goes up; re-read with `get_resume_bases`.
4. A Doc that cannot be read (no access, deleted, not a Doc) is a stop for that base: tell the person; do not build from a stale base without saying so.

**Never edit a master Doc** unless the person asked for that change or approved the exact edit. Suggest wording changes to the person instead. After an approved edit, re-sync the base.

**A new base.** When the person wants a new direction, or has no bases yet: create a Google Doc in `Résumé templates` (titled `<Full name> - <Direction> - Master Résumé`), either by copying one of their files in `Intake résumés` or by drafting it from their evidence after talking it through with them, and fill it only with what they approve. Then sync it as above. A person who has bases stored from before they connected Drive: create the Doc from the stored content, show it to them, and record its id and revision with `save_resume_base`.

### Without Drive (`drive_connected: false`)

The stored base is the only copy. Everything still works: the person's résumés are registered in the database (`register_base_resume`), their profile is built from them, and PDFs are stored in Neon storage.

1. **A new base:** draft it from the registered résumés (`get_base_resumes`) and the person's evidence (`get_career_evidence`), show the person the full text, and after they approve it save it with `save_resume_base` (`base_key`, `content`, no `master_doc_id` or `master_doc_revision`).
2. **A wording change:** the person asks you. Show the changed text, and save it with `save_resume_base` only after they approve it. Never change wording they did not approve.
3. There is nothing to sync before a build: the stored base is current.
4. Do not ask for Drive again on every visit. If the person later wants Drive, set it up as [profile onboarding](../setup/profile-onboarding.md#google-drive-recommended) describes and create a master Doc from each stored base.

A base may carry a `headline_rule`: the person's real title plus one true focus phrase per job family. The families and their `match` patterns are the person's own; agree them with the person and save them with `save_resume_base`.

## Choosing the base

A recommended job carries the base to start from in `job_posting.description_snapshot._recommended_resume` (one of the person's base keys, chosen by their canonical `ranking_policy.resume_routing`). Start from that base unless the person picks another. A built resume is material, not a submission: never claim it was submitted.

## Tailoring: the content model

Tailoring selects, orders and prioritizes base content. Store it for the job with `save_resume_tailoring` (`job_id`, `base_key`, `tailoring`), as one of:

- **A tailoring entry**: `{"headline", "lead": [label, text], "keep_highlights"}`. The headline names the target role; the lead is one highlight written for this job from the base's facts. `get_resume_tailoring` shows what is stored; reuse a fitting entry from a job for the same role.
- **A content document**: `{"content": <applygo.resume.content/v1 document>}` (schema at the top of `apply/resume/content.mjs`) when the job needs more than a headline and lead: reorder bullets, drop weak items, or set `priority` (1 keeps longest, 9 drops first) and `required: true` on what must stay. Every item must be base text copied exactly; at most two items may be new prose, marked `tailored: true`. Print a starting document with `node apply/resume/cli.mjs content --person {person_id} --base <base_key>`.

Choose one coherent target-specific story. Rank evidence by relevance × evidence strength × outcome/scope strength × differentiation; professional evidence normally outranks side projects. Put the strongest evidence first and give weaker items higher priority numbers so the one-page fit drops them first. Do not fabricate tools, products, outcomes, dates, scope, seniority, or keywords, and do not disguise a real gap with misleading wording.

Per-person rules (each person's own, never in this file):
- Tailoring rules that are true only for this person, such as when an older or unrelated role stays in, belong in their master Doc's wording and item order, or in their evidence notes. Without such a rule, keep an item unrelated to the target role only when the posting asks for its skills, and give it priority 9 so it is the first the one-page fit drops.
- The headline under the name is never the job's title. With a `headline_rule` on the base, write the headline as the target role if you like; the builder replaces it with the rule's output for tailoring entries and content documents.
- Dates are right-aligned and rendered in one style (`Jul 2020 – Present`) by the builder; write them however the base has them.

## Build and QA

After syncing the bases and saving the tailoring, build with exactly one command and keep its JSON result:

```sh
node apply/resume/cli.mjs build --person {person_id} --job <job_id> --out <private dir> --name <key>
```

The builder reads the bases, the contact line and the job's tailoring over the ApplyGo MCP tools. The result must report `"status": "ok"`, `"pages": 1` and `"qa": {"ok": true}`, and `source` names the `base`, `base_version` and `master_doc_revision` it used. It writes `<key>.pdf` (the resume), `<key>.html` and `<key>.resume.json` (the manifest: template fingerprint, PDF hash, final content, source and anything dropped). Read `dropped`: if the fit removed something important, raise its priority or lower another item's, save the tailoring again and rebuild. A build that fails (`OnePageError`, a trace or fact-check error, a QA failure such as a missing template font) is a stop: fix the content and rebuild, or report it. Never work around it by editing the PDF or formatting a document by hand.

`node apply/resume/cli.mjs qa --pdf <key>.pdf` re-runs the gate the apply engine runs before every submit. The engine refuses to submit a resume that fails it.

## Storing the PDF

The PDF is the artifact.

1. Store it byte for byte in the person's Neon storage as `<person_id>/<job_id>/Resume.pdf` and check its sha256 after upload ([upload steps](../../docs/operator/cycle-helpers.md)).
2. Record it with `save_resume_tailoring` (`job_id`, `base_key`, `pdf: {key, sha256, base_version}` with `base_version` from the build's `source`). This records which base version and Doc revision the PDF used and sets the job's `_resume_pdf_*` keys for the dashboard link. `resume_base_changed` means the base was re-synced after the build: rebuild and store again.
3. **Only when `get_drive_folders` reports `drive_connected: true`**, file it in the job's application folder (below) as `<Person full name> - <Company> <Role> - Resume.pdf`, the same bytes. Without Drive, the PDF in Neon storage is the only copy and nothing is uploaded; the dashboard links it from the job card.

## The application folder (with Drive)

With Drive, each application has one folder that the person and you both use for everything about that job: `Applications/<Company> - <Role>/` inside `folders.applications`. Create it when the person decides to apply, that is when you build the résumé for a job they approved, not only after submission. It holds:

- the résumé PDF used (`<Person full name> - <Company> <Role> - Resume.pdf`);
- the Application Answers doc (`<Person full name> - <Company> <Role> - Application Answers`), when there was a form;
- the **Interview prep & notes** Google Doc (`<Company> - <Role> - Interview prep & notes`), made from the template in [application state](application-state.md#interview-prep-and-notes);
- the **Research** Google Doc (`<Company> - <Role> - Research`) as soon as you research the company, team, interviewers or role for this job.

Once the application row exists (after submission), record the ids with `set_application_artifacts` (`drive_folder_id`, `resume_doc_id` with `resume_file_type: "pdf"`, `answers_doc_id`, `notes_doc_id`). Without Drive there is no folder: the PDF stays in Neon storage, and interview prep happens in the conversation.

Record claim/skill/keyword usage for the stored version. If a cover letter is requested/supported, ground it in the same target posting and evidence set and persist a version rather than inventing new evidence.

When the user says “apply,” create materials and set/create `application.status='materials_ready'` with `applied_at` NULL. Do not claim submission until the person confirms it or reliable external evidence establishes it.
