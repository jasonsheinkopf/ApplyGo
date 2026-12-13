---
id: applygo.profile-onboarding
version: 9
requires: [applygo.shared, applygo.evidence-capture]
---

# Build a person's Career Intelligence profile

This playbook builds a person's evidence-backed career profile from their résumés and a guided interview. The person's assistant runs it in conversation after setup, once for each person, and returns to it on every later visit until the profile is ready for a first search.

## Product goal

Onboarding should feel like a capable career guide who already knows what has been learned, explains what happens next, and does the taxonomy/analysis work for the user. It must not feel like a database questionnaire or an endless interview.

The user is not expected to know US job-title taxonomy, ApplyGo stages, database fields, or what information is missing. ApplyGo owns the structure and guides the next useful decision.

The purpose of onboarding is not to collect every fact from a person's life. It is to collect a **reasonable, evidence-backed profile for the kinds of jobs the person actually wants**, sufficient to search credibly and generate truthful targeted application materials.

## Entry contract

Before beginning or resuming onboarding, verify the operating context in text mode:

1. Read the ApplyGo repository, especially `README.md`, `playbooks/README.md`, this file, `playbooks/setup/evidence-capture.md`, and `playbooks/setup/search-preferences.md`. Do not rely on remembered copies of the playbooks.
2. Verify that your assistant can read the intended GitHub repository and can access the intended ApplyGo installation's canonical state (normally through the ApplyGo MCP tools). Capabilities vary by assistant, plan, interface and mode; test them rather than assuming them.
3. **Know which assistant the person uses**, so you point them only at that assistant's steps (scheduling, connecting, applying). Read it from `get_setup_progress`: the `connector` step's `detail.assistant` and `detail.routine_kind`. If it is missing, ask once ("Which assistant will run your daily search: Claude Code, the Claude app, ChatGPT, Gemini or Codex?") and record it as [`bootstrap.md`](bootstrap.md#which-assistant) describes. From then on name only that assistant's steps, for example only the ChatGPT Tasks row of [routines](../routines/README.md#how-to-schedule-a-routine).
4. Resolve the intended person explicitly. Never infer identity merely from the assistant account, device, chat thread, voice, language, or household relationship.
5. Resolve or create exactly one `{person_id}` and `career.person_workspace` with a unique profile slug. If a stub already exists, use it rather than creating a duplicate.
6. Read the existing person-scoped state before asking onboarding questions: workspace onboarding status/checkpoint, profile evidence, open fact issues, and any current `job_search_profile`.
7. Before persistence, verify that the target person/workspace still matches the person interviewed.

## Google Drive (recommended)

At the start of onboarding, once the person is resolved, call `get_drive_folders`. If `drive_connected` is true, use the recorded folders and do not ask again. Otherwise recommend Google Drive once, in plain words, and let the person choose. Never assume Drive.

- **Why recommend it:** from experience, it works better. Each résumé sits in a Google Doc the person can open and edit by hand, including after you update it, and the version history shows exactly what you changed. Each application also gets one folder that the person and you both use for that job: the résumé sent, the answers, research, and an interview prep & notes doc they can open on any device during an interview.
- **What it takes:** any Google account, a free one is fine. It can be a brand-new account made just for the job search. The person gives you access to it through your Google Drive connector (and the Google Docs connector, if your assistant has a separate one).
- **Without it, everything still works:** the person hands you their résumés and documents, you store them in their database, build the profile from them, keep each résumé base in the database and build tailored PDFs into their Neon storage. They change wording by asking you. What they lose is a document to edit themselves and a shared interview prep doc: you prepare with them in the conversation instead.

**If yes:** create this layout through the Drive connector, then record the ids with `save_drive_folders` and read them back with `get_drive_folders` (`drive_connected: true`, nothing `missing`):

```text
ApplyGo/
  <Person full name>/                  root_folder_id
    Intake résumés/                    intake_folder_id
    Résumé templates/                  templates_folder_id
    Applications/                      applications_folder_id
      <Company> - <Role>/              one per application (made later, when the person applies)
```

Reuse a `ApplyGo/` folder that already exists in their Drive; never create a second one. File every résumé or document the person gives you as source material in `Intake résumés`, in its original format (PDF, DOCX, Google Doc); it is read-only reference, never edited. Later, the master Google Doc for each résumé base goes in `Résumé templates` ([résumé generation](../applications/resume-generation.md#with-drive-drive_connected-true)).

**If no:** say that everything works without it, record the choice in the onboarding checkpoint note, and continue with the database. Do not ask again unless the person brings it up.

If connectors needed for durable persistence are unavailable in the current mode, the interview may continue conversationally, but do not pretend that facts were written to GitHub, ApplyGo canonical state, Drive, or another connector.

For a true first visit with no résumé, ask for the current résumé. If a résumé or prior onboarding state already exists, do **not** restart with “Give me your current résumé.” Resume from what is already known.

## First visit vs. return visit

### First visit

Keep the opening short and human. Explain the immediate plan in plain language, for example: review the résumé, understand what the person actually wants next, fill only the highest-value gaps, then show the role directions ApplyGo thinks fit.

Do not front-load an explanation of the schema or every future step.

### Return visit

A return visit is a continuation, not a new onboarding.

1. Briefly greet the person and optionally make one natural human check-in appropriate to the context (for example, how they are doing or how they feel about the job search). Do not force small talk.
2. State what ApplyGo already has in 2–4 concrete points.
3. State what remains unresolved and what you want to accomplish in this session.
4. Continue from the highest-value unresolved item. Do not re-ask answered questions.

A good re-entry sounds like: “Welcome back. I already have your recent roles, the direction you want to move, and your main location/pay constraints. I still need to validate a few role directions and one or two factual gaps. I’ll show you concrete options rather than make you invent job titles.”

## Conversational / voice-mode contract

The interview is deliberately conversational. Optimize for a natural career-guidance conversation rather than database administration:

- Ask one coherent question or small cluster at a time.
- Explain why a question matters when the reason is not obvious.
- Follow useful threads when they reveal evidence that a rigid questionnaire would miss.
- Keep an internal distinction between confirmed facts, estimates, interpretations, unresolved conflicts, and follow-up questions.
- Do not interrupt the interview merely because the current interface cannot use a connector.
- Do not tell the interviewee about internal QA/test bookkeeping unless it is relevant to them.
- Never silently attribute one person's evidence to another person.
- Match the interviewee's preferred language and conversational register.
- If the user is distracted, pauses, or wants to use another app, make the stopping point explicit and reassure them that the next session will continue from the stored checkpoint when persistence is available.

### Pacing rule

Do not run an indefinite chain of questions. After a small number of questions or a meaningful topic, give the user value back: summarize what you learned, show a hypothesis, explain progress, or present the next decision.

If the interviewee asks “Is that it?”, “Are we done?”, or equivalent, do not answer with another unexplained question. Give a clear progress statement: what is complete, what remains, and why the next step is useful.

When the interview occurs in a mode that cannot safely use the required connectors, finish with an explicit text-mode handoff. Tell the user to return to a connector-capable text chat and say: **“Update my ApplyGo profile from the onboarding conversation.”** The text-mode continuation must re-read the canonical ApplyGo instructions, resolve the person/workspace again, reconcile the interview against existing state, persist verified facts, and report what changed and what remains uncertain.

## Assistant-led role discovery

Do **not** require the candidate to know the correct job titles.

Avoid questions such as “What job titles can you think of?” when the person has already described the work they want. That pushes ApplyGo taxonomy work onto the user.

Instead:

1. Infer a small set of provisional role families from evidence + stated preferences.
2. Explain each in plain language and why it may fit.
3. Show concrete title examples or, when appropriate, real job examples.
4. Ask for reactions: “more like this / less like this / definitely not this.”
5. Persist validated preferences; keep unvalidated role families marked provisional.

ApplyGo should also identify adjacent lanes the user may not know exist. Adjacent suggestions are hypotheses, not claims about what the user wants.

## Target-role-driven evidence pass

Once the candidate has reacted positively to one or more representative jobs or role types, **change the purpose of the interview**. Stop asking broad generic career questions. Use the validated target roles to decide what evidence is still needed.

This is the core onboarding evidence loop:

1. Select 1–3 representative target jobs or clearly defined role archetypes the candidate likes.
2. Decompose them into:
   - critical requirements;
   - differentiators / preferred qualifications;
   - recurring tools, systems, methods, stakeholders, and work outputs;
   - likely résumé vocabulary;
   - gaps or unknowns in the current Career Intelligence profile.
3. Build an internal requirement-to-evidence map using existing `claim`, `metric`, `skill`, `experience`, `education`, project/publication evidence, and unresolved fact issues.
4. Mark each important requirement as one of:
   - strong existing evidence;
   - partial / weak evidence;
   - plausible but unconfirmed;
   - unsupported / true gap;
   - not relevant enough to pursue.
5. Then walk the person's employment history **chronologically**, using the target-role gaps to drive specific questions for each role.
6. Ask concrete, memory-jogging questions rather than broad prompts. Examples:
   - “This target role asks for advanced Excel. At Example Logistics, did you use Pivot Tables, VLOOKUP/XLOOKUP, formulas, macros, Power Query, joins/merges, mail merge, or anything similar? What did you use them for?”
   - “It asks for 3PL warehouse coordination. In your current role, have you compared warehouse vendors, reviewed cost/service proposals, helped select a warehouse, tracked KPIs, handled inventory discrepancies, or participated in warehouse changes? Give me a specific example.”
   - “It asks for supplier management. Which suppliers did you coordinate with, what decisions were you responsible for, and what happened when something went wrong?”
   - “It asks for cross-functional planning. Tell me about one time you and Sales had to decide when or how much to procure.”
7. For every useful answer, capture the narrowest defensible claim, attach it to the correct role, add metrics when available, and link actual skill evidence.
8. Do not lead the candidate into claiming experience they did not have. “No, I never did that” is useful evidence and should prevent misleading résumé language.

The chronological walk is therefore **not generic autobiography**. It is targeted evidence mining: “What would we need to prove if we were making a strong, truthful résumé for the kinds of jobs this person has said they want?”

## Bounded evidence cycles and readiness reassessment

This target-driven pass is iterative but **not indefinite**.

After one focused chronological pass against representative target jobs:

1. Rebuild the requirement-to-evidence map.
2. Ask whether material high-value gaps remain that could realistically be filled by another short conversation.
3. If yes, do another focused pass only on those gaps or another materially different validated job archetype.
4. If most important requirements now have credible evidence or are known true gaps, stop onboarding for now and proceed to initial search.

Use diminishing returns. Do not keep interviewing merely because more facts could theoretically be collected.

A practical default is:

- one initial résumé + goals pass;
- one concrete-job / role-validation pass;
- one chronological target-driven evidence pass;
- optionally one additional focused pass if it would materially improve search or résumé quality;
- then make an explicit readiness decision.

The system may continue enriching evidence later during applications and normal conversation; initial onboarding does not need to be perfect.

## Interview order

Use this as a priority map, not a rigid questionnaire.

1. Parse the résumé into candidate education, experience, projects, publications, skills, accomplishments, and open questions. Preserve source/provenance.
2. Establish the person's desired direction in plain language: work they want more of, work they want less of, industries/company types, compensation, geography, work mode, and seniority boundaries. Capture preferences whenever they naturally arise even if the evidence interview is not finished.
3. Generate provisional role-family hypotheses and validate them using concrete jobs/examples and candidate reactions.
4. Build the first target-role requirement-to-evidence gap map.
5. Walk employment history chronologically using **specific target-driven questions**, not a generic questionnaire. Prioritize recent/relevant roles, but still inspect older roles for evidence that may support current targets.
6. Walk projects/research/publications where relevant. Probe architecture, individual contribution, evaluation, constraints, users/stakeholders, external validation, and defensible metrics.
7. Probe cross-cutting evidence only where it can materially strengthen likely target applications: leadership, mentoring/teaching, customer/supplier-facing work, presentations, writing, awards/certifications, domain expertise, and interview stories.
8. Resolve uncertain or conflicting facts. Do not upgrade uncertainty merely because a statement sounds plausible.
9. Build/link skills to actual claims/evidence rather than maintaining an unsupported keyword list.
10. Reassess the target-role evidence map and decide whether another focused evidence pass is worthwhile.
11. Finalize hard search policy through `playbooks/setup/search-preferences.md` and decide whether the profile is ready for initial search/automation.

## Progress model

Maintain a resumable checkpoint in the person workspace/config or equivalent person-scoped state (with only the ApplyGo connector: `save_onboarding_checkpoint` for the step statuses and `next_action`, with the detail below in the step notes or as evidence). At minimum track:

- résumé/source import status;
- evidence coverage for major roles;
- initial career direction;
- role-family validation status;
- representative target jobs/archetypes used for evidence mining;
- current target-role requirement/evidence gaps;
- chronological evidence-pass status;
- compensation/geography/work-mode/seniority policy;
- hard exclusions;
- unresolved fact issues;
- work authorization/legal constraints;
- readiness for initial search;
- the next best onboarding action.

Use this checkpoint to orient every return visit. Chat history is not the source of truth.

## Multi-person and language safety

ApplyGo installations may contain multiple people, including people sharing one assistant account or conversation history.

- Explicit person identity is authoritative; conversational context is not.
- Use the interviewee's preferred language for the interview when known or requested, while persisting normalized facts without changing their meaning.
- A language change is not evidence of identity by itself.
- Before every persistence/reconciliation phase, re-confirm the target `{person_id}` and workspace.
- Never use another person's résumé, career facts, preferences, applications, Drive folders, or search strategy as defaults for the current person.

## Persistence rules

### With only the ApplyGo connector (any connector-only assistant)

A person who connected only the ApplyGo MCP connector can still be onboarded end to end. When no database connector (Neon) is attached, persist through these ApplyGo tools, never by asking the person to run SQL:

1. **Résumés.** With Drive, first file the original in `Intake résumés` (see [Google Drive](#google-drive-recommended)). With or without Drive, for each résumé the person shares, call `register_base_resume` with the file name, content type, `as_of` (when it was current), a short `label`, and the résumé text as you read it (`text`, up to 40,000 characters). It records the résumé once (the same name or the same file is updated, not duplicated) and returns a `source_name`. If the result carries `upload.available: true` and you can run a shell, upload the file with the presigned PUT URL (valid 15 minutes) to the person's private storage; in a plain chat, skip the upload: the registered text is enough for onboarding. The file never goes into the repository. `get_base_resumes` lists what is registered.
2. **Evidence.** Call `save_career_evidence` with up to 25 records per call (education, experience, project, publication, skill, claim, metric, interview_story, fact_issue) and `source: {name: <source_name>, source_type: "resume"}` for résumé facts (`"interview"` for facts from the conversation). Use `ref` to link records in the same call (an experience with `ref: "acme"`, then its claims with `experience_ref: "acme"`). Give claims their `skills` so the skill rows and `claim_skill` links are made together.
3. **Duplicates are checked for you.** Each record is matched to the person's existing row of the same kind first (same role, same statement, same skill or alias); a match is merged and reported `updated` or `unchanged`. To correct a specific row, pass its `id` from `get_career_evidence`. Never pass another person's IDs; they are refused.
4. **Résumé safety.** New claims are `resume_safe: false` unless you set it; set it only for verified or supported claims. Record gaps and conflicts as `fact_issue` records.
5. **Read back.** After each batch, call `get_career_evidence` and tell the person what was saved. Every created or changed row also leaves a `change_log` entry.
6. **Profile fields.** Save the person's own profile with `update_person_profile` and `fields` holding only what changes: `full_name`, `email`, `phone`, `location`, `headline_options`, `core_narrative`, `career_threads`, `work_authorization` and `links` (`linkedin`, `github`, `website`, `portfolio`, `scholar`; https only; `null` removes one, links not named are kept). `phone` and `location` are what the résumé contact line shows (for example `Springfield, ST`); ask for them as the person wants them printed. A list replaces the stored list, so read the current one with `get_onboarding_progress` first. Any other field is refused: where to search, remote and pay preferences are search policy (`playbooks/setup/search-preferences.md`), not profile fields.
7. **Checkpoint.** After each meaningful step, and before the person leaves, call `save_onboarding_checkpoint` with the steps that changed (`upload_resumes`, `deconstruct`, `interviews`, `requirements`, `job_types`, `search_setup`, `dashboard`, `apply`, `email`; each `pending`, `in_progress`, `done` or `skipped` with a short `note`) and a `next_action`. It returns the "done / now / next" checklist to show. It lives in `person_workspace.config.onboarding` and leaves the other config keys alone.
8. **Resume.** At the start of every return visit, call `get_onboarding_progress` before asking anything: it returns the checklist, `next_action`, the profile and which fields are still empty, and live counts of evidence rows per kind and registered résumés. Continue from there.

These tools are owner writes: a viewer connection is refused. With a database connector attached, the same rules apply to direct writes.

### General rules

Use normalized rows where the schema supports them. Link evidence to its source. Update matching existing rows rather than duplicating the same fact under slightly different wording. Quantitative facts retain value, unit, timeframe, interpretation, confidence, and provenance.

When persistence is deferred until after a long conversation, reconcile before writing: detect contradictions, preserve uncertainty, avoid duplicate claims, and make the write person-scoped and auditable.

Persist useful partial onboarding state. A user should be able to leave after ten minutes and return later without losing the product's understanding of what is complete and what comes next.

## Onboarding QA / dogfood logging

A live onboarding may also be a product test. Keep product-process observations separate from the person's private career evidence. Record shortcomings only in the repository's onboarding QA log or issue tracker; never mix QA notes into the person's career profile.

Useful QA categories include:

- setup/connector friction;
- unclear entry instructions;
- identity/workspace ambiguity;
- poor return-visit continuity;
- questions that were confusing, repetitive, leading, or badly ordered;
- asking users to supply taxonomy ApplyGo should infer;
- failing to convert validated target jobs into a requirement-driven evidence interview;
- important evidence the interview failed to elicit;
- résumé parsing mistakes;
- voice-to-text or language problems;
- connector-mode handoff failures;
- persistence/reconciliation errors;
- excessive interview length or poor pacing;
- unclear completion/handoff;
- readiness criteria that proved too weak, too strict, or encouraged endless enrichment.

Do not degrade the interview experience to collect QA data. After the test, convert concrete observations into repository improvements.

## Initial-search readiness

Readiness means: **ApplyGo reasonably has enough onboarding evidence to begin searching for the validated kinds of jobs and to build credible, truthful targeted résumés when a promising job appears.** It does not mean every possible career fact has been collected.

A profile is sufficiently complete for an initial search when it has:

- current/major prior roles with dates and clear scope;
- education relevant to career positioning;
- several evidence-backed capabilities/skills;
- the strongest recent accomplishments with defensible outcomes where available;
- important projects/publications where relevant;
- known work authorization/constraints;
- explicit enough compensation/geography/work-mode/hard-negative policy to filter safely;
- at least one validated role family or concrete job archetype;
- a target-role evidence pass showing reasonable coverage of recurring critical requirements;
- known true gaps separated from merely unasked questions;
- no unresolved contradiction that would materially change role targeting.

If the remaining unknowns are unlikely to change which jobs should be surfaced or materially improve a targeted résumé, onboarding is ready enough for now.

Readiness does not mean “finished forever.” Evidence capture continues during normal conversation, job review, and application work.

## Completion / handoff contract

Never let onboarding simply trail off after the last question.

Before ending a meaningful onboarding session, tell the person:

1. **What I know now** — a concise profile/targeting recap.
2. **What I think fits** — validated role families plus clearly labeled provisional adjacent lanes.
3. **What evidence we strengthened** — concrete experience/skills now available for future résumés.
4. **What I will avoid / deprioritize** — important hard exclusions and preferences.
5. **What is still open** — only material unresolved facts or decisions.
6. **Readiness** — whether ApplyGo thinks there is enough evidence to begin initial search now, and why.
7. **What happens next** — e.g. one more evidence pass, initial search, reviewing real jobs, or activating recurring search.

If the person leaves before full readiness, save a checkpoint and make the next visit feel continuous rather than incomplete.
