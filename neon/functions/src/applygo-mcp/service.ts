import {sql,hash,error,backend} from './db.ts';
import {runControl} from './control.ts';
import {controls} from './catalog.ts';
import {prepareCompletion} from './completion.ts';
import {prepareIngestion,persistIngestion,readIngestion,assignRunSources,freezePrefilterPolicy,RECEIPT_CONTRACT,PREFILTER_FRESHNESS_GATE} from './ats-ingestion.ts';
import {normalizeSearchPreferences,updateSearchPreferences,normalizeHardFilters,updateHardFilters,normalizeListingPrefilter,updateListingPrefilter,normalizeApplicationAnswers,updateApplicationAnswers,normalizeAutoApply,updateAutoApply,ROLE_FAMILY_LIMITS} from './owner-policy.ts';
export {normalizeSearchPreferences,mergeRoleFamilies,planCompensation,planListingPrefilter,planApplicationAnswers,planAutoApply,isCredentialKey,normalizeHardFilters,normalizeListingPrefilter,normalizeApplicationAnswers,normalizeAutoApply} from './owner-policy.ts';
import {ingestLeadEmail,leadRequestId,planLeadEmail,linkLeadJobs,planLeadLink,LEAD_INTAKE_CONTRACT,LEAD_LINK_CONTRACT} from './lead-intake.ts';
import {normalizeJobTagDefinitions,jobTagsFromPolicy,normalizeJobTagAssignment,JOB_TAG_LIMITS,BUILTIN_JOB_TAGS,saveJobTags,jobTagRecheck,jobsPendingTagCheck} from './job-tags.mjs';
import {normalizeOutreachDraft,checkOutreachSent,normalizeOutreachSent,normalizeNetworkContact,OUTREACH_CONTRACT,OUTREACH_HOOK_TYPES,OUTREACH_LIMITS,NETWORK_CONTACT_SOURCES,NETWORK_CONTACT_LIMITS} from './outreach.mjs';
export {checkOutreachDraft,checkOutreachSent,scanOutreachText,checkNetworkContact,normalizeLinkedInProfileUrl,OUTREACH_CONTRACT,OUTREACH_LIMITS} from './outreach.mjs';
import {normalizeEmailContact,checkEmailMessage,normalizeEmailMessage,emailStageRefusal,normalizeEmailAddress,emailDailyLimit,EMAIL_OUTREACH_CONTRACT,EMAIL_CONTACT_SOURCES,EMAIL_STAGES,EMAIL_HOOK_TYPES,EMAIL_LIMITS} from './email-outreach.mjs';
export {checkEmailContact,checkEmailMessage,emailStageRefusal,EMAIL_LIMITS} from './email-outreach.mjs';
import {evaluateApplyGates,gateSummary,resolveApplyGates,APPLY_GATES_CONTRACT} from './apply-gates.mjs';
export {evaluateApplyGates,gateSummary,resolveApplyGates,normalizeCompany,normalizeText,sameCompany,sameJob,APPLY_GATE_DEFAULTS,APPLY_GATE_SPECS,APPLY_GATE_REASONS,SENIOR_TITLE_RE} from './apply-gates.mjs';
import {normalizeHarvest,mergeQuestionBank,questionBankView,QUESTION_BANK_STATUSES,QUESTION_BANK_LIMITS} from './application-questions.mjs';
export {normalizeHarvest,mergeQuestionBank,questionBankView,questionKey,questionAnswer,questionCategory,QUESTION_BANK_LIMITS} from './application-questions.mjs';
import {ATS_RESOLVE_TOOLS,ATS_RESOLVE_CONTRACT,RESOLVE_LIMITS,normalizeResolveInput,normalizePromoteInput,prepareResolveCompany,persistResolution,preparePromoteKnown,promoteDryRun,persistPromoteKnown} from './ats-resolve.mjs';
import {compensationHolds} from './compensation-hold.mjs';
import {normalizeEvidenceRequest,saveCareerEvidence,EVIDENCE_KINDS,EVIDENCE_LIMITS,EVIDENCE_SOURCE_TYPES} from './career-evidence.mjs';
import {normalizeBaseResume,registerBaseResume,readBaseResumes,attachUploadLink,BASE_RESUME_TYPES,BASE_RESUME_LIMITS} from './resume-upload.mjs';
import {normalizeSaveResumeBase,saveResumeBase,normalizeResumeBasesRead,readResumeBases,readResumeTailoring,normalizeSaveTailoring,saveResumeTailoring,assertResumeKey,RESUME_BASE_KEY_RE,RESUME_BASE_LIMITS} from './resume-bases.mjs';
import {normalizeProfileUpdate,updatePersonProfile,normalizeCheckpoint,saveOnboardingCheckpoint,readOnboardingProgress,PROFILE_LINK_KEYS,PROFILE_LIMITS,ONBOARDING_STEP_KEYS,ONBOARDING_STEP_STATUSES,CHECKPOINT_LIMITS} from './onboarding-profile.mjs';
import {normalizeDriveFolders,readDriveFolders,saveDriveFolders} from './drive-folders.mjs';
import {normalizeNetworkingSettingsUpdate,readNetworkingSettings,updateNetworkingSettings,loadNetworkingSettings,NETWORKING_DEFAULTS,NETWORKING_LIMITS} from './networking-settings.mjs';
export {resolveNetworkingSettings,checkRegion,checkSegment,planNetworkingSettings,NETWORKING_DEFAULTS} from './networking-settings.mjs';
import {normalizeScreeningUpdate,readScreeningRules,updateScreeningRules,SCREENING_LIMITS} from './screening-pack.mjs';
import {normalizeSetupStep,normalizeInstallError,normalizeResolveError,normalizeProgressRead,readSetupProgress,recordSetupStep,recordInstallError,resolveInstallError,SETUP_STEP_KEYS,SETUP_STATUSES,SETUP_LIMITS} from './setup-records.mjs';
import {normalizeInstallationSettings,readInstallationSettings,updateInstallationSettings,SETTING_KEYS,SETTING_LIMITS,INSTALLATION_DEFAULTS} from './installation-settings.mjs';
import {normalizeRecommendationPolicy,updateRecommendationPolicy,recommendationPolicy,employerExclusions,RECOMMENDATION_LIMITS} from './recommendation-policy.mjs';
const S={type:'string'}, O={type:'object'}, N={type:'integer',minimum:0};
const reads:any[]=[
 ['get_state','Load current person policy, strategy, workspace, operational health, and state counts.',{}],
 ['get_search_preferences','Read the current person-scoped job_tags (the person\'s own dashboard tag list: {key,label,description,changed_at?}; put matching keys on recommended and near-miss reviews), builtin_job_tags (Remote, built in for everyone: the dashboard derives it from the job location; add remote to a job\'s tags only when the posting text offers fully remote work but the location names a place), job_tags_recheck ({since, pending_jobs}: open recommended jobs last checked before a tag was added or its description changed; list them with get_jobs tag_check_pending=true and re-tag each with set_job_tags), target role families, stretch exceptions, immutable hard filters (experience, negative, compensation salary gate), the listing prefilter, recommendation_policy (recommend_min_fit, fresh_recommend_min_fit, fresh_days and a summary; null when the person set no number) and employer_exclusions (names from negative_filters), version, and recent owner-change audit history.',{}],
 ['get_screening_rules','Read this person\'s screening rules and discovery filters, stored on the active search profile (versioned with it). screening_rules is the ordered screening pack the operator review scripts apply before any reviewer reads a job ({schema_version:1, label?, preferred_days?, tags?, rules:[...], default?}; scripts/operator/screen-rules.mjs runs it), or null when none is stored: then nothing is screened out and every saved job goes to review. discovery_filters is {text_any, location_any?, exclude_any?, exclude_company_any?, getro_networks?, getro_queries?} for scripts/operator/startup-leads.mjs, or null. Also returns version, summary counts and notes. Change them with update_screening_rules.',{}],
 ['get_career_evidence','Page canonical experience, projects, education, publications, claims, skills, and metrics for truthful fit review.',{}],
 ['get_jobs','Page canonical jobs; include application state to prevent already applied jobs reentering the hopper. Optional filters combine with AND: company (case-insensitive name), url (normalized like the ATS identity matcher), external_job_id, job_source_id, pending_review (true lists unreviewed ATS candidates across all runs). tag_check_pending=true instead lists only the open recommended jobs whose tags were last checked before the person\'s newest job tag change (get_search_preferences job_tags_recheck), oldest check first; the other filters are ignored with it.',{job_id:S,status:S,company:S,url:S,external_job_id:S,job_source_id:S,pending_review:{type:'boolean'},tag_check_pending:{type:'boolean'}}],
 ['lookup_job_identities','Batch-match current live ATS observations against canonical ApplyGo jobs and ATS memory without paging history.',{identities:{type:'array',items:O,maxItems:100}}],
 ['get_applications','Page applications and evidence; company filter is optional.',{company:S}],
 ['get_sources','Page the person watch/source catalog for repair, discovery, and audits. Never a production run work set: use get_run.source_coverage.',{}],
 ['get_candidates','Page active ATS snapshots for watched employers; inspect original source dates.',{company_id:S}],
 ['get_run_ingestion','Read same-run API coverage and page canonical new/changed postings saved before screening. pending_only=true pages only this run\'s postings still awaiting review.',{run_id:S,pending_only:{type:'boolean'}}],
 ['get_issues','Page due repair issues for this person and shared infrastructure.',{}],
 ['get_run','Read a search run (run_id optional: defaults to the person\'s open run, else the most recent run) with its frozen source assignment and coverage (source_coverage.unaccounted_source_ids is the remaining ATS work set), funnel metrics, candidate decisions, and source methods.',{run_id:S}],
 ['get_candidate_decisions','Page selected and deferred decisions for a person-scoped search run.',{run_id:S}],
 ['get_search_methods','Read the configured official-source search method catalog.',{}],
 ['get_email_checkpoints','Read durable Gmail processing checkpoints by immutable message IDs.',{message_ids:{type:'array',items:S,maxItems:100}}],
 ['get_ats_context','Read verified provider and reusable resolution knowledge.',{}],
 ['get_company_context','Read shared company/source facts without private person data.',{normalized_name:S}],
 ['get_dashboard_status','Check exact jobs through the deployed dashboard snapshot SQL contract.',{job_ids:{type:'array',items:S,maxItems:100}}],
 ['get_capabilities','Report service contract, backend, read/write tools, and person access.',{}],
 ['get_application_tasks','Read this person\'s application task queue (#1336): whether auto-apply is on, counts by status, expired leases, eligible jobs not yet queued, apply_gates (the careful-apply gates as the next lease would apply them: effective gates, daily/weekly cap use, eligible and blocked counts, by_reason and a sample of blocked jobs with every reason), and a page of tasks with job, attempts, retry time, last result and apply_gate {eligible, reasons}. Lease tokens are never returned. Optional status and task_id filters.',{status:{type:'string',enum:['queued','leased','submitted','captcha_blocked','needs_human','error']},task_id:S}],
 ['plan_identity_recovery','Dry run: plan reversible recovery of historically collapsed job identities for one source. Reports ambiguity, never writes; returns plan_hash for apply.',{job_source_id:S}],
 ['get_network_contacts','The LinkedIn outreach work list (playbooks/outreach/linkedin-outreach-agent.md). Without status: contacts to work now, accepted ones (stage followup: send the first message) then queued ones (stage connection: send the request), queued by planned_send_date. status (queued, invited, accepted, messaged, met, ignored, withdrawn, skipped) or contact_id narrows it. Each row: contact_id, full_name, headline, company_name, region, linkedin_url, segment, source, status, stage, due, planned_send_date, invited/accepted/last-touch times, note_draft (the sent note once invited), outreach (latest hook record), the last 5 touches with their text, and up to 3 of this person\'s jobs at that company (relevant_jobs). sent_last_24h counts connect_note and first_message touches sent in the last 24 hours; linkedin_daily_limit is the person\'s limit for each (networking settings, default '+NETWORKING_DEFAULTS.linkedin_daily_limit+') and remaining_today what is left of it. Default limit 20.',{status:S,contact_id:S}],
 ['check_outreach_message','Check a LinkedIn message BEFORE sending it, with the exact rules record_outreach_sent applies (playbooks/outreach/linkedin-outreach-agent.md). stage is connection (<=300 characters) or followup (<=600); hook_type and hook_evidence as in record_outreach_sent. Returns ok, errors and warnings (each with code, field, matched phrase), the character count and, with contact_id, whether that contact can take this stage now. Writes nothing.',{contact_id:S,stage:{type:'string',enum:['connection','followup']},message:{type:'string',maxLength:3000},hook_type:{type:'string',enum:OUTREACH_HOOK_TYPES},hook_evidence:{type:'array',items:O,minItems:1,maxItems:5}}],
 ['get_email_contacts','The email outreach work list (playbooks/outreach/email-outreach.md): contacts with channel email and an address the person or their company published. Without status: queued contacts (stage first) and contacts whose first email is at least 7 days old with no reply (stage followup), oldest first. Each row has email, email_source_url, role_url, title, company and the last email touches. first_emails_last_24h and first_email_limit give the daily pace (email_daily_limit in the person\'s networking settings, default '+NETWORKING_DEFAULTS.email_daily_limit+').',{status:{type:'string',enum:['queued','invited','accepted','messaged','met','ignored','withdrawn','skipped']},contact_id:S}],
 ['get_application_question_bank','The person\'s application question bank (person_workspace.config.application_question_bank, docs/automation/auto-apply.md#application-question-bank): de-duplicated form questions harvested from their jobs by record_application_questions, each marked answered or not by the current answer sheet: answered_by is question_bank_answers (an interview answer for that key), rule:<key> (a QUESTION_RULES rule with a value), text_answers:<key> or text_rule:<key>. status unanswered (default), answered or all; demographic questions are declined by the apply engine and listed only with include_demographic=true. Returns counts (total, demographic, answered, unanswered, required_unanswered) and items sorted by seen_count. Default limit 100.',{status:{type:'string',enum:QUESTION_BANK_STATUSES},include_demographic:{type:'boolean'}}],
 ['get_base_resumes','List this person\'s registered base résumés (register_base_resume): source name, storage bucket and key, file name, content type, label, as_of, sha256 and text length. include_text=true also returns the text that was registered. Writes nothing.',{include_text:{type:'boolean'}}],
 ['get_resume_bases','The person\'s résumé bases (playbooks/applications/resume-generation.md): one per base key, each with label, active, version, and, when the person uses Google Drive (get_drive_folders), its master Google Doc (master_doc_id, master_doc_url) and the Drive revision the stored content was read from (master_doc_revision, synced_at; compare it with the Doc\'s current revision to know when to re-sync). Without Drive the stored base is the only copy and the Doc fields are null. include_content=true (or base_key) also returns the structured content {headline, skills_first, sections} and the headline_rule. contact is the name, email and links from the person\'s profile, which the builder puts under the name. With no bases stored, routing_keys lists the keys the person\'s ranking_policy.resume_routing names. Writes nothing.',{base_key:{type:'string',maxLength:40},include_content:{type:'boolean'},include_inactive:{type:'boolean'}}],
 ['get_resume_tailoring','The latest résumé tailoring stored for one of this person\'s jobs (save_resume_tailoring): base_key, the tailoring entry, status (draft or built), and for a built résumé the stored PDF (bucket, key, sha256, built_at) with the base version and master Doc revision it was built from. base.pdf_is_current says whether the PDF was built from the base\'s current version. tailoring is null when none is stored. Writes nothing.',{job_id:S}],
 ['get_drive_folders','This person\'s Google Drive folders (person_workspace; playbooks/setup/profile-onboarding.md). Drive is recommended, not required. drive_connected is true when a root folder is recorded; false means work without Drive (résumé bases only in the database, PDFs only in Neon storage). folders: root (ApplyGo/<full name>, drive_root_folder_id), intake (Intake résumés, drive_reference_resumes_folder_id), templates (Résumé templates, drive_templates_folder_id) and applications (Applications, drive_applications_folder_id), each with name, folder_id and url (null when not recorded). missing lists unrecorded fields; next_action says what to do when something is missing. Writes nothing.',{}],
 ['get_networking_settings','This person\'s networking settings (person_workspace.config.networking; playbooks/outreach/network-outreach.md): regions and segments their contacts are sorted by, and their daily outreach limits. settings is what the tools apply: regions and segments ([] means free text: any short place name, any snake_case slug), linkedin_daily_limit (connection requests, and separately first messages, per 24 hours; default '+NETWORKING_DEFAULTS.linkedin_daily_limit+') and email_daily_limit (first emails per 24 hours; default '+NETWORKING_DEFAULTS.email_daily_limit+'), with configured saying which were set. Also returns stored (the raw object), defaults, limits, built_in_segments, and in_use: the regions and segments already on this person\'s contacts with counts, most used first. Writes nothing.',{}],
 ['get_onboarding_progress','Where this person\'s onboarding stands, to resume it (AGENTS.md "Onboarding", playbooks/setup/profile-onboarding.md): the saved checkpoint (save_onboarding_checkpoint) as a "done / now / next" checklist of the nine onboarding steps (steps, with status, note and the tools for each; text, ready to show), next_action, the workspace onboarding_status, the profile fields (update_person_profile; full_name, email, phone and location are the résumé contact line) and which are still empty (profile_missing), live counts of the person\'s evidence rows per kind (education, experience, project, publication, skill, claim, resume_safe_claims, metric, interview_story, fact_issue, open_fact_issues) and registered base résumés (base_resumes), and the active search profile version. Writes nothing.',{}],
 ['get_setup_progress','Installation setup progress and error log (AGENTS.md "Setup checklist"; neon/migrations/031). Returns the checklist steps in order ('+SETUP_STEP_KEYS.join(', ')+'), each with status (pending when never recorded), detail, attempts, timestamps and its open error count; now and next (the first two steps not done or skipped), complete, minutes_left and display (the "done / now / next" lines to show the person); and the open install errors, newest first (limit, default '+SETUP_LIMITS.errors_default+'), with open_error_count. include_resolved=true also returns recently resolved errors. Installation-level: the same for every person of this installation. Call it at the start of every setup session and resume at now. Writes nothing.',{include_resolved:{type:'boolean'}}],
 ['get_installation_settings','Installation-wide settings the routines and the scheduled sweep read from the database (career.meta; neon/migrations/036), never from GitHub variables, private files or a scheduled-task prompt. Returns effective (what routines use: sweep_policy {max_runs_per_day, min_run_gap_hours, concurrency}, cost_alerts {thresholds_usd, spike_gb}, application_log_sheet_id or null, watchdog_tasks [{title, id?}], default_person_id, default_timezone), stored (each key\'s stored value and updated_at, null when not set), defaults (the product defaults: '+JSON.stringify(INSTALLATION_DEFAULTS.sweep_policy).replaceAll('"','')+' and '+JSON.stringify(INSTALLATION_DEFAULTS.cost_alerts).replaceAll('"','')+'), owner (the installation owner\'s person_id and full_name, whom routines report to), scheduled_sweep (for the people of this connection: active, scheduled_sweep and the list swept) and watchdog (the tasks to report on, or a note that none are configured). Per-person recommendation thresholds and exclusions are in get_search_preferences. Writes nothing.',{}],
 ['check_email_message','Check a first email or follow-up BEFORE the owner approves it, with the exact rules record_email_sent applies (playbooks/outreach/email-outreach.md). stage first|followup; subject 5-90 characters; body at most 1,500 characters and at most 3 links; hook_type published_invite|open_role|post|company_news|event|shared_background|alumni with matching hook_evidence (1-5 of {kind: invite|role|post|company_news|event|education|experience|profile, snippet <=240, url?, observed_at?}; invite, role, post, company_news and event items need their https url, post and company_news a date). Refuses mass-template openers, calendar links, pressure, referral asks, flattery, too-personal detail, placeholders and claims without evidence; an attachment is allowed only for a published_invite hook. With contact_id, also says whether that contact can take this stage now and how many first emails remain today. Writes nothing.',{contact_id:S,stage:{type:'string',enum:['first','followup']},subject:{type:'string',maxLength:200},body:{type:'string',maxLength:4000},hook_type:{type:'string',enum:['published_invite','open_role','post','company_news','event','shared_background','alumni']},hook_evidence:{type:'array',items:O,minItems:1,maxItems:5}}]
];
const writes:any[]=[
 ['ingest_ats_sources','Fetch up to eight explicit source IDs from this run\'s frozen assignment (get_run.source_coverage.unaccounted_source_ids) using canonical configuration, dedupe in the database, save new postings before screening, and record source outcomes. Unassigned sources are rejected. For a board too large for one call (resource-limit failure), pass exactly one source_id with source_slice_size (1-1000) and repeat with source_cursor=next_cursor (fresh request_id each) until complete=true; the source counts as attempted only after its final slice. get_run_ingestion.in_progress_sources shows resumable cursors. Refused with review_backlog_blocks_ingestion while more than 25 of the run\'s saved candidates await review; N workers sweeping one run in parallel pass parallel_workers=N (1-8) for 25 per worker.',{run_id:S,source_ids:{type:'array',items:S,minItems:1,maxItems:8},source_slice_size:{type:'integer',minimum:1,maximum:1000},source_cursor:{type:'string',maxLength:200},parallel_workers:{type:'integer',minimum:1,maximum:8}}],
 ['review_candidates_batch','Persist a bounded batch of real same-run candidate reviews, clear ATS pending-review flags, and record selected/deferred decisions without bypassing application state. Every recommended review needs fit_score (0-100) unless the job already has one; otherwise the whole batch is refused with recommended_review_requires_fit_score before any write. Optional selection_dimensions.recommended_resume (one of the person\'s résumé base keys, get_resume_bases) and resume_reason (<=200 chars) are kept on the decision and the job. Optional selection_dimensions.tags is an array of keys from the person\'s job_tags (get_search_preferences), plus the built-in remote; it is checked against that list and stored on the job for the dashboard tag filter.',{run_id:S,reviews:{type:'array',items:O,minItems:1,maxItems:50}}],
 ['update_search_preferences','Owner-confirmed role preference change. role_families items are a name string or {name, notes?, priority? (0-9)}. mode=replace (default) sets the complete list; mode=merge adds or updates the named families and keeps every other stored family. Either way a name matching a stored family keeps its notes and priority unless the object sets them (null clears one). role_exceptions is the complete ranked stretch list: required for replace, optional for merge (omitted keeps it). Hard filters are untouched. Versioned and audited; reuse request_id for retries.',{mode:{type:'string',enum:['replace','merge']},role_families:{type:'array',items:{anyOf:[S,{type:'object',properties:{name:{type:'string',minLength:1,maxLength:160},notes:{type:['string','null'],maxLength:2000},priority:{type:['integer','null'],minimum:0,maximum:9}},required:['name'],additionalProperties:false}]},minItems:1,maxItems:ROLE_FAMILY_LIMITS.max_families},role_exceptions:{type:'array',items:S,maxItems:20},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['update_hard_filters','Owner-only change to the salary hard filter in job_search_profile.compensation: range_max_min_usd (minimum posted range maximum), target_base_usd, regional_overrides [{region, range_max_min_usd?, target_base_usd?, note?}] (complete list, max 10; [] clears), and the range_gate_rule, missing_salary_rule and notes texts. When only range_max_min_usd changes, both rule texts are regenerated to the new amount. Every other hard filter is immutable here. Versioned, audited, with the prior values kept in compensation.policy_history; an unchanged call writes nothing.',{range_max_min_usd:{type:'integer',minimum:0,maximum:1000000},target_base_usd:{type:'integer',minimum:0,maximum:1000000},regional_overrides:{type:'array',items:{type:'object',properties:{region:{type:'string',minLength:1,maxLength:80},range_max_min_usd:{type:'integer',minimum:0,maximum:1000000},target_base_usd:{type:'integer',minimum:0,maximum:1000000},note:{type:'string',maxLength:300}},required:['region'],additionalProperties:false},maxItems:10},range_gate_rule:{type:'string',minLength:1,maxLength:600},missing_salary_rule:{type:'string',minLength:1,maxLength:600},notes:{type:'string',minLength:1,maxLength:1000},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['update_listing_prefilter','Owner-only patch of source_policy.listing_prefilter (listing_prefilter_v1). Lists: title_include, title_exclude, location_include, title_keep; patterns are case-insensitive JavaScript regular expressions (max 200 per list, 300 characters each). set replaces a list, remove drops exact patterns, add appends missing ones (set cannot combine with add/remove on one list). mode is report (shadow: count and mark would-rejects, persist everything), enforce (genuinely new postings whose title fails title_exclude/title_include, after title_keep, are recorded in the prefilter ledger and not persisted; location stays report-only) or off. The result must be a usable policy. prefilter_freshness and the rest of source_policy are untouched. Versioned and audited; an unchanged call writes nothing.',{mode:{type:'string',enum:['report','enforce','off']},set:{type:'object'},add:{type:'object'},remove:{type:'object'},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['update_screening_rules','Owner-only replacement of this person\'s screening rules and/or discovery filters (read them first with get_screening_rules). screening_rules is the whole ordered pack (schema_version 1; at most '+SCREENING_LIMITS.rules+' rules, '+SCREENING_LIMITS.pack_json+' characters of JSON); it is checked with the same compiler the operator screening engine runs and refused with invalid_screening_rules naming the first bad rule or pattern. discovery_filters is the whole filter object {text_any (at least one pattern), location_any?, exclude_any?, exclude_company_any?, getro_networks?, getro_queries?}; patterns are case-insensitive JavaScript regular expressions. null removes a stored value; an omitted one is kept. A routine may add a rule only for what the person\'s canonical policy already decides; never loosen a hard gate the canonical policy sets. Versioned with the search profile, audited (strategy_change and change_log); an unchanged value is not written.',{screening_rules:{type:['object','null']},discovery_filters:{type:['object','null']},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['update_application_answers','Owner-only shallow merge of top-level keys into this person\'s application answer sheet (person_workspace.config.application_answers). answers maps up to 25 lowercase snake_case keys to a string (<=4000 chars), number, boolean, or a small object/array (depth 4, 8000 JSON chars); null removes a key. Credential-like keys (password, token, secret, credential, api key, session, OTP and similar) are refused at any depth. The result returns before/after values for changed keys only. Audited.',{answers:{type:'object'},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['update_auto_apply','Owner-only change to this person\'s auto-apply policy (person_workspace.config.auto_apply), which lease_application_task reads on every lease. Pass at least one of enabled, until, gates. gates sets careful-apply gates (null resets one to its default): requires_owner_approval (boolean, default true), min_fit (0-100, 85), max_posting_age_days (1-365, 60), min_description_chars (0-20000, 800), daily_cap (0-200, 3), weekly_cap (0-1000, 10), company_max_per_14_days (0-20, 1), company_max_per_90_days (0-50, 2), duplicate_window_days (30-730, 180), senior_title_max_years (0-10, 3), rejection_cooldown_days (0-365, 60; no lease for a company that rejected the person within that many days, 0 turns it off), timezone (IANA, UTC); omitting gates leaves them unchanged. enabled=false pauses it (new leases are refused with auto_apply_policy_inactive; leases already held run to their TTL); enabled=true resumes it. until is an optional ISO 8601 timestamp (null clears it), stored for owners and agents but not enforced by the lease. Merges into the existing object and keeps unknown keys; sets updated_at/updated_by, and on a change of enabled also enabled_at/enabled_by or disabled_at/disabled_by/disabled_reason (the rationale). Returns the resulting auto_apply object, effective_gates and previous_enabled. An unchanged call writes nothing. Audited.',{enabled:{type:'boolean'},until:{type:['string','null'],format:'date-time',maxLength:80},gates:{type:'object'},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['record_application_questions','Merge one job\'s application-form questions into this person\'s question bank (person_workspace.config.application_question_bank). questions (0-200) are {label (<=500 chars), type? (text|textarea|select|multi_select|boolean|number|date|location|file|other), required?, options? (strings; the first 40 are kept), demographic? (true for a voluntary self-identification survey)}. Each label becomes a normalized key (case, punctuation, a trailing "?", "(optional)" and asterisks do not matter); a known key gains the variant label, options, provider and job, and seen_count counts distinct jobs. EEO/demographic questions are kept with category demographic. The bank keeps the 600 most-seen questions. Also stamps the job\'s description_snapshot with _questions_harvested_at, _questions_provider and _questions_count, so an empty list records that the job was checked. Never submits anything. Returns recorded, new_keys, updated_keys, dropped_keys and bank_size.',{job_id:S,provider:{type:'string',minLength:1,maxLength:40},questions:{type:'array',items:O,maxItems:QUESTION_BANK_LIMITS.per_call}}],
 ...controls.map(c=>[c.name,`Perform bounded ApplyGo ${c.name}. Reuse request_id for identical retries.`,c.fields]),
 ['save_career_evidence','Onboarding and evidence capture without a database connector (playbooks/setup/profile-onboarding.md, playbooks/setup/evidence-capture.md). Saves 1-'+EVIDENCE_LIMITS.records+' career evidence records for this person, in order, checking for duplicates first: each record is matched to the person\'s existing row of the same kind (education: institution, degree, field; experience: organization, title, start_date; project and publication: name/title; skill: name or alias; claim: statement; metric: name, timeframe and links; interview_story: title; fact_issue: topic and detail; case, spacing and trailing punctuation do not matter). A match is updated (lists merged, new values for the given fields; the fields that identified the match keep their stored spelling) or reported unchanged; otherwise a row is created. Pass id (from get_career_evidence) to correct one existing row of this person; an id that is not this person\'s is refused (evidence_not_found_for_person) and nothing is written. Each record is {kind, id?, ref?, ...fields}. kind education {institution, degree?, field?, specialization?, start_date?, end_date?, honors?[], confidence?}; experience {organization, title, alternate_titles?[], start_date?, end_date?, is_current?, domain?, summary?, confidence?}; project {name, categories?[], status?, summary?, confidence?}; publication {title, venue?, role?, topic?, authors?[], confidence?}; skill {name, category?, skill_type?, confidence?, notes?, aliases?[]}; claim {statement (<=1000 chars), claim_type?, confidence?, resume_safe?, source_note?, experience_id|experience_ref?, project_id|project_ref?, education_id|education_ref?, publication_id|publication_ref?, skills?: [name or {name, evidence_strength? direct|strong|contextual, notes?}] (finds or creates each skill and links it through claim_skill)}; metric {name, value_numeric? or value_text?, unit?, timeframe?, confidence?, interpretation?, claim_id|claim_ref?, experience_id|experience_ref?, project_id|project_ref?}; interview_story {title, situation?, task?, actions?[], result?, keywords?[]}; fact_issue {topic, detail, status? open|resolved, resolved_value?}. ref is a short label (a-z, 0-9, _ -) a later record in the same call can use, e.g. a claim with experience_ref. Dates are YYYY, YYYY-MM or YYYY-MM-DD. confidence is verified, supported (default), estimated or uncertain. A new claim is resume_safe=false unless set; resume_safe=true needs confidence verified or supported (resume_safe_requires_support). Text fields are at most 300 characters (summaries, notes and story parts 4000), lists at most 30 items. source {name, source_type resume|interview|conversation|linkedin|document|other, locator?} records provenance (use the source_name from register_base_resume for résumé facts). Every created or changed row gets a change_log entry. Returns counts and, per record, id, action (created, updated, unchanged), changed_fields and also_matches (other existing duplicates). Re-read with get_career_evidence.',{records:{type:'array',items:{type:'object',properties:{kind:{type:'string',enum:Object.keys(EVIDENCE_KINDS)}},required:['kind']},minItems:1,maxItems:EVIDENCE_LIMITS.records},source:{type:'object',properties:{name:{type:'string',minLength:1,maxLength:EVIDENCE_LIMITS.short},source_type:{type:'string',enum:EVIDENCE_SOURCE_TYPES},locator:{type:'string',maxLength:EVIDENCE_LIMITS.short}},required:['name','source_type'],additionalProperties:false}}],
 ['register_base_resume','Register one of this person\'s existing résumés (old or new) for onboarding (#1465). Stores a career.source row (source_type resume, name resume:<file name>) with file_name, content_type (application/pdf, a .docx type, text/plain or text/markdown), optional label, as_of (YYYY or YYYY-MM), byte_size (<=10 MB), sha256 and the résumé text as you read it (text, <=40,000 characters; the whole request must stay under 100 KB), so later sessions can re-read it. The same name, or the same sha256 under another name, is updated instead of duplicated. Unless upload=false, the result also carries a 15-minute presigned PUT URL for the private storage key <person_id>/base-resumes/<file name> when the function has storage credentials (Neon); with a shell, upload the file with it; in a chat without a shell, skip the upload, the text is enough. upload.available=false says storage is not configured. The file never goes into the repository. Then extract the facts with save_career_evidence using source {name: <source_name>, source_type: resume}.',{file_name:{type:'string',minLength:1,maxLength:BASE_RESUME_LIMITS.file_name},content_type:{type:'string',enum:Object.keys(BASE_RESUME_TYPES)},label:{type:'string',maxLength:BASE_RESUME_LIMITS.label},as_of:{type:'string',maxLength:7},byte_size:{type:'integer',minimum:1,maximum:BASE_RESUME_LIMITS.bytes},sha256:{type:'string',maxLength:64},text:{type:'string',maxLength:BASE_RESUME_LIMITS.text},upload:{type:'boolean'}}],
 ['save_resume_base','Owner-only save of one résumé base (playbooks/applications/resume-generation.md). With Google Drive (get_drive_folders) the master wording lives in a Google Doc in the person\'s Résumé templates folder: read the Doc, turn it into content {headline, skills_first?, sections: [{title, kind, items}]} (titles '+'HIGHLIGHTS, KEY HIGHLIGHTS, SUMMARY, PROFILE, EXPERIENCE, SKILLS, PROJECTS, SELECTED PROJECTS, EDUCATION; kind labeled, roles or plain; items as in apply/resume/masters.mjs) and save it with master_doc_id (the Doc id or its docs.google.com link) and master_doc_revision (the Drive revision you read). Without Drive, save the content the person approved and no Doc fields. base_key is 1-40 lower-case letters, digits, _ or -. Optional label (<='+RESUME_BASE_LIMITS.label+' chars), headline_rule {title, joiner?, focus?: {<family>: phrase or {phrase, match: [case-insensitive regex]}, default?: phrase}} (null clears it; a family without match patterns matches its own name), active (false retires the base). A new base needs content; an existing one changes only the fields given. A change to content, headline_rule, master_doc_id or master_doc_revision bumps version; every change writes a change_log row. Returns action created, updated or unchanged and the base.',{base_key:{type:'string',maxLength:40},label:{type:['string','null']},master_doc_id:{type:['string','null'],maxLength:500},master_doc_revision:{type:['string','null']},content:O,headline_rule:{type:['object','null']},active:{type:'boolean'}}],
 ['save_resume_tailoring','Save the résumé tailoring for one of this person\'s jobs, and record the built PDF (playbooks/applications/resume-generation.md). base_key names an active base (get_resume_bases). tailoring is {headline?, lead?: [label, text], keep_highlights?} (the builder replaces the headline by the base\'s headline_rule output) or {content: <applygo.resume.content/v1 document>}; {} builds the base as it is. The same entry as the latest one is unchanged; a different one is a new version (career.resume_version). After storing the built PDF in the résumé bucket, call again with pdf {key (<person_id>/..., .pdf), sha256, bucket? (default applygo-resumes), base_version (source.base_version from the build)}; tailoring may be omitted then. A pdf whose base_version is not the base\'s current version is refused (resume_base_changed): rebuild. Recording a PDF also sets the job\'s description_snapshot _resume_pdf_bucket, _resume_pdf_key, _resume_pdf_sha256, _resume_pdf_built_at, _resume_base_key, _resume_base_version and _resume_version_id, which the dashboard link reads. Each change writes a change_log row.',{job_id:S,base_key:{type:'string',maxLength:40},tailoring:O,pdf:O}],
 ['update_person_profile','Owner-only edit of this person\'s own profile (career.person) during onboarding, without a database connector (playbooks/setup/profile-onboarding.md). fields holds only the fields to change: full_name (<='+PROFILE_LIMITS.full_name+' chars), email (one address; null clears), phone (<='+PROFILE_LIMITS.phone+' chars, as it should appear on the résumé contact line; null clears), location (<='+PROFILE_LIMITS.location+' chars, the place shown on the résumé contact line, e.g. "Springfield, ST"; null clears), headline_options (<=10 short headlines), core_narrative (<='+PROFILE_LIMITS.narrative+' chars; null clears), career_threads (<=15), work_authorization (<=10 short statements, e.g. "Authorized to work in the US; no sponsorship needed"), links ({'+PROFILE_LINK_KEYS.join(', ')+'}: an https URL, or null to remove one; links not named are kept). A list replaces the stored list (read it first with get_onboarding_progress); null or [] clears it. Any other field is refused with the allowed list: where to search, remote and pay preferences are search policy (playbooks/setup/search-preferences.md), not profile fields. A call that changes nothing writes nothing; a change leaves one change_log row naming the fields. Returns changed_fields and the profile.',{fields:{type:'object',properties:{full_name:{type:'string',maxLength:PROFILE_LIMITS.full_name},email:{type:['string','null'],maxLength:PROFILE_LIMITS.email},phone:{type:['string','null'],maxLength:PROFILE_LIMITS.phone},location:{type:['string','null'],maxLength:PROFILE_LIMITS.location},headline_options:{type:['array','null'],items:{type:'string'},maxItems:PROFILE_LIMITS.lists.headline_options.items},core_narrative:{type:['string','null'],maxLength:PROFILE_LIMITS.narrative},career_threads:{type:['array','null'],items:{type:'string'},maxItems:PROFILE_LIMITS.lists.career_threads.items},work_authorization:{type:['array','null'],items:{type:'string'},maxItems:PROFILE_LIMITS.lists.work_authorization.items},links:{type:'object',properties:Object.fromEntries(PROFILE_LINK_KEYS.map(k=>[k,{type:['string','null'],maxLength:PROFILE_LIMITS.url}])),additionalProperties:false}},additionalProperties:false}}],
 ['save_onboarding_checkpoint','Owner-only save of this person\'s onboarding progress (the "done / now / next" checklist, AGENTS.md "Onboarding") in person_workspace.config.onboarding; other config keys are never touched. steps (1-9) are {step, status, note?}: step is one of '+ONBOARDING_STEP_KEYS.join(', ')+' (the AGENTS.md onboarding steps in order); status is '+ONBOARDING_STEP_STATUSES.join('|')+'; note is short text (<='+CHECKPOINT_LIMITS.note+' chars) kept when omitted and cleared with null. Steps not named keep their stored state. next_action (<='+CHECKPOINT_LIMITS.next_action+' chars; null clears) is the next best onboarding action for the next session. Give at least one step or next_action. An unknown step is refused with the allowed list. A call that changes nothing writes nothing; a change leaves one change_log row. Returns the checklist (steps and text) to show the person; get_onboarding_progress reads it back with live counts.',{steps:{type:'array',maxItems:ONBOARDING_STEP_KEYS.length,items:{type:'object',properties:{step:{type:'string',enum:ONBOARDING_STEP_KEYS},status:{type:'string',enum:ONBOARDING_STEP_STATUSES},note:{type:['string','null'],maxLength:CHECKPOINT_LIMITS.note}},required:['step','status'],additionalProperties:false}},next_action:{type:['string','null'],maxLength:CHECKPOINT_LIMITS.next_action}}],
 ['save_drive_folders','Owner-only record of this person\'s Google Drive folder ids after you create the layout with the Drive connector (get_drive_folders): root_folder_id (the person\'s folder ApplyGo/<full name>), intake_folder_id (Intake résumés), templates_folder_id (Résumé templates), applications_folder_id (Applications). Each is a folder id or a drive.google.com/drive/folders/<id> link; null clears it; a field left out keeps its stored value. Two fields may not name the same folder. Only ids are stored. A call that changes nothing writes nothing; a change leaves one change_log row. Returns changed_fields and the folders as get_drive_folders shows them.',{root_folder_id:{type:['string','null'],maxLength:500},intake_folder_id:{type:['string','null'],maxLength:500},templates_folder_id:{type:['string','null'],maxLength:500},applications_folder_id:{type:['string','null'],maxLength:500}}],
 ['update_networking_settings','Owner-only change to this person\'s networking settings (person_workspace.config.networking); other config keys are never touched. Give at least one of: regions (1-'+NETWORKING_LIMITS.regions+' place names of <='+NETWORKING_LIMITS.region_max+' chars, case-insensitively unique; add_network_contact and add_email_contact then accept only these), segments (1-'+NETWORKING_LIMITS.segments+' lowercase snake_case slugs; then only these plus existing_connection, email_outreach and event_organizer), linkedin_daily_limit ('+NETWORKING_LIMITS.linkedin_daily_limit.min+'-'+NETWORKING_LIMITS.linkedin_daily_limit.max+'), email_daily_limit ('+NETWORKING_LIMITS.email_daily_limit.min+'-'+NETWORKING_LIMITS.email_daily_limit.max+'). Each field given replaces the stored value; null (or [] for a list) clears it: a list goes back to free text, a limit to its default. Existing contacts are never changed. requested_by and rationale are required. A call that changes nothing writes nothing; a change leaves one change_log row. Returns changed_fields and the effective settings.',{regions:{type:['array','null'],items:S,maxItems:NETWORKING_LIMITS.regions},segments:{type:['array','null'],items:S,maxItems:NETWORKING_LIMITS.segments},linkedin_daily_limit:{type:['number','null'],minimum:NETWORKING_LIMITS.linkedin_daily_limit.min,maximum:NETWORKING_LIMITS.linkedin_daily_limit.max},email_daily_limit:{type:['number','null'],minimum:NETWORKING_LIMITS.email_daily_limit.min,maximum:NETWORKING_LIMITS.email_daily_limit.max},requested_by:{type:'string',minLength:1,maxLength:NETWORKING_LIMITS.requested_by},rationale:{type:'string',minLength:1,maxLength:NETWORKING_LIMITS.rationale}}],
 ['record_setup_step','Record one setup checklist step for this installation (AGENTS.md "Setup checklist"), creating its row or updating it. step is one of '+SETUP_STEP_KEYS.join(', ')+' (any other key is refused with unknown_setup_step and the allowed list). status is '+SETUP_STATUSES.join(', ')+': in_progress when the step starts (counts an attempt), done only after you read back the provider state the checklist names, blocked when it waits on the person, failed when an attempt failed (also call record_install_error), skipped when the person chose to skip it. detail is an optional JSON object (<='+SETUP_LIMITS.detail_json+' characters) of short non-secret facts, e.g. {verified:"schema readback, 31 migrations"}; omit it to keep the stored detail, null clears it. Never put credentials, connection strings or personal data in it: values that look like secrets are replaced with <redacted> (the result counts them). updated_by names the agent (<='+SETUP_LIMITS.actor+' chars, default applygo-mcp). Timestamps and attempts are kept by the database. Returns action (created, updated, unchanged), previous_status, the step, now, next and complete. Owner only.',{step:{type:'string',enum:SETUP_STEP_KEYS,maxLength:40},status:{type:'string',enum:SETUP_STATUSES},detail:{type:['object','null']},updated_by:{type:'string',minLength:1,maxLength:SETUP_LIMITS.actor}}],
 ['record_install_error','Add an entry to this installation\'s error log (career.install_error) when a setup or operating step fails, so a later session sees it. component is a short lower-case name (database, migrations, functions, dashboard, connector, github, neon, vercel, sweep, ...; <='+SETUP_LIMITS.component+' chars); code a short code (HTTP_401, 42P01, deploy_failed; <='+SETUP_LIMITS.code+' chars); message what happened (<='+SETUP_LIMITS.message+' chars); step the checklist step it belongs to, if any; context an optional JSON object (<='+SETUP_LIMITS.context_json+' characters) such as the workflow run or HTTP status. Connection strings, tokens, passwords and keys are replaced with <redacted> before writing; still never paste them. An open error with the same step, component and code is counted again (occurrences, last_occurred_at, latest message) instead of a new row. Returns action (recorded or repeated), the error with its id, redacted and open_error_count. Owner only.',{component:{type:'string',minLength:1,maxLength:SETUP_LIMITS.component},code:{type:'string',minLength:1,maxLength:SETUP_LIMITS.code},message:{type:'string',minLength:1,maxLength:SETUP_LIMITS.message},step:{type:'string',enum:SETUP_STEP_KEYS,maxLength:40},context:{type:'object'},recorded_by:{type:'string',minLength:1,maxLength:SETUP_LIMITS.actor}}],
 ['resolve_install_error','Mark one install error resolved once the fix is verified. error_id is an id from get_setup_progress open_errors or record_install_error; resolution says what fixed it (<='+SETUP_LIMITS.resolution+' chars, secrets redacted). An unknown id is refused (install_error_not_found); an error already resolved keeps its first resolution (action already_resolved). Returns the error and open_error_count. Owner only.',{error_id:{type:'string',minLength:36,maxLength:36},resolution:{type:'string',minLength:1,maxLength:SETUP_LIMITS.resolution},resolved_by:{type:'string',minLength:1,maxLength:SETUP_LIMITS.actor}}],
 ['update_installation_settings','Owner-only change to installation-wide settings (career.meta; read them with get_installation_settings). settings holds only the keys to change, each a value or null (null removes it, so the default applies): sweep_policy {max_runs_per_day 0-'+SETTING_LIMITS.max_runs_per_day+', min_run_gap_hours 0-'+SETTING_LIMITS.min_run_gap_hours+' (0 turns a limit off), concurrency 1-'+SETTING_LIMITS.concurrency+'} (fields left out keep the default); cost_alerts {thresholds_usd: 1-'+SETTING_LIMITS.thresholds+' projected monthly dollar amounts, spike_gb: the 24-hour transfer jump}; application_log_sheet_id (a spreadsheet ID); watchdog_tasks (the complete list, at most '+SETTING_LIMITS.watchdog_tasks+', of {title, id?} for the scheduled tasks the watchdog reports on; [] for none); default_person_id (the installation owner, one of this connection\'s people); default_timezone (an IANA time zone). scheduled_sweep {"<person_id>": true|false} sets which of this connection\'s people the scheduled job-board sweep covers (person_workspace.config.search.scheduled_sweep). Any other key is refused with the allowed list ('+SETTING_KEYS.join(', ')+'). requested_by and rationale are optional audit text. Every change leaves a change_log row; a value equal to the stored one is unchanged. Returns changed_settings, scheduled_sweep_changes, stored and effective.',{settings:{type:'object'},scheduled_sweep:{type:'object'},requested_by:{type:'string',maxLength:SETTING_LIMITS.actor},rationale:{type:'string',maxLength:SETTING_LIMITS.rationale}}],
 ['update_recommendation_policy','Owner-confirmed change to this person\'s recommendation policy on the active search profile (read it with get_search_preferences recommendation_policy and employer_exclusions). recommend_min_fit (0-100): the fit a job needs to be recommended; fresh_recommend_min_fit (0-100) with fresh_days (1-'+RECOMMENDATION_LIMITS.fresh_days+'): a different fit for a job first published within fresh_days; null clears one. employer_exclusions {add: [{name, note?}] or names, remove: [names]} edits the employers this person excluded (stored in negative_filters as "employer exclusion: <name> (<note>)", which the dashboard\'s Near Misses and reviewers honour; names have no ( or ;). requested_by and rationale are required. A change writes a new profile version and an owner_recommendation_policy audit; a call that changes nothing writes nothing. Returns changed_fields, version, recommendation_policy and employer_exclusions.',{recommend_min_fit:{type:['number','null'],minimum:0,maximum:100},fresh_recommend_min_fit:{type:['number','null'],minimum:0,maximum:100},fresh_days:{type:['number','null'],minimum:1,maximum:RECOMMENDATION_LIMITS.fresh_days},employer_exclusions:{type:'object'},requested_by:{type:'string',maxLength:RECOMMENDATION_LIMITS.actor},rationale:{type:'string',maxLength:RECOMMENDATION_LIMITS.rationale}}],
 ['set_manual_submit','Flag one of this person\'s jobs as needing a human to submit the application (the dashboard "Needs your submit" badge), or clear the flag with clear=true. reason is one of captcha, human_verification, login_required, account_required, unanswerable_question, other; detail is optional short text (<=160 chars). Setting refuses a job that already has a submitted application. Never submits or records an application; record_application_event clears the flag.',{job_id:S,reason:{type:'string',enum:['captcha','human_verification','login_required','account_required','unanswerable_question','other']},detail:{type:'string',minLength:1,maxLength:160},clear:{type:'boolean'}}],
 ['update_job_tags','Owner-confirmed replacement of this person\'s job tags: the short labels the dashboard filters by (e.g. Agentic, Physical AI, Teaching). job_tags is the complete list, at most '+JOB_TAG_LIMITS.max_tags+' items of {label (<=24 chars), description (<=300 chars: what makes a job get this tag), key? (slug; derived from label when omitted; keep a tag\'s key when renaming it)}. [] turns tags off. Remote is built in for everyone and does not count: an entry with the key or label Remote is merged into it (merged_into_builtin). A new tag, or a changed description, is stamped changed_at, and get_search_preferences job_tags_recheck then asks the reviewer to re-check open recommended jobs for it. Reviewers read the list from get_search_preferences and put matching keys on recommended and near-miss jobs (review_candidates_batch selection_dimensions.tags, or set_job_tags). The dashboard\'s Add tag dialog changes the same list. Versioned and audited (strategy_change and change_log).',{job_tags:{type:'array',items:{type:'object',properties:{key:{type:'string',minLength:1,maxLength:32},label:{type:'string',minLength:1,maxLength:24},description:{type:'string',minLength:1,maxLength:300}},required:['label','description'],additionalProperties:false},maxItems:JOB_TAG_LIMITS.max_tags},requested_by:{type:'string',minLength:1,maxLength:200},rationale:{type:'string',minLength:1,maxLength:1000}}],
 ['set_job_tags','Replace the tags on one of this person\'s jobs with keys (or labels) from their job_tags list (get_search_preferences), plus the built-in remote; [] removes them. Send the job\'s complete tag set. Use it to tag jobs reviewed earlier, to re-check the jobs get_jobs tag_check_pending=true lists, or to correct a tag; it stamps the job as checked against the current list. Unknown tags are refused with the allowed list.',{job_id:S,tags:{type:'array',items:{type:'string',minLength:1,maxLength:40},maxItems:JOB_TAG_LIMITS.max_tags+BUILTIN_JOB_TAGS.length}}],
 ['set_application_artifacts','Record Drive references for one of this person\'s confirmed applications (#1370): the per-job Drive folder, the resume used (a Google Doc, or a PDF with resume_file_type=pdf), the Application Answers doc and the Interview prep & notes doc (notes_doc_id). Identify the application by application_id, or by job_id (its confirmed application). Pass a Drive ID or a Drive/Docs URL; only the ID is stored, never contents. A field passed as null is removed; omitted fields are kept. The dashboard shows them as links on Applications rows.',{application_id:S,job_id:S,drive_folder_id:S,resume_doc_id:S,resume_file_type:{type:'string',enum:['doc','pdf']},answers_doc_id:S,notes_doc_id:S}],
 ['record_outreach_draft','Store a first-contact LinkedIn draft for one of this person\'s network contacts (playbooks/outreach/network-outreach.md). Never sends, drafts mail or contacts anyone: the person copies it from the dashboard. A queued contact takes connection_note (<=300 characters, becomes note_draft) and optional followup_dm (<=600); a contact already invited, connected or messaged takes followup_dm only. hook_type is alumni, shared_background, same_field, post or company_news, and hook_evidence (1-5 of {kind: education|experience|profile|post|company_news|mutual_connection, snippet <=240, url?, observed_at?}) must back it; a post or company_news item needs its https url and date, at most 180 days old. Refused with outreach_draft_rejected (every reason listed, nothing written) for travel or relocation lines, meeting/call/coffee asks, referral or job asks, links or attachments, flattery, personal detail, placeholders, or post, alumni or mutual-connection claims without evidence. needs_post_check stays true until a post is cited or posts_checked_at records that recent posts were read. The previous draft is kept in metadata.outreach_previous.',{contact_id:S,hook_type:{type:'string',enum:OUTREACH_HOOK_TYPES},hook_evidence:{type:'array',items:O,minItems:1,maxItems:5},connection_note:{type:'string',maxLength:1000},followup_dm:{type:'string',maxLength:3000},needs_post_check:{type:'boolean'},posts_checked_at:{type:'string',maxLength:80},planned_send_date:{type:'string',maxLength:10}}],
 ['record_outreach_sent','Log a LinkedIn message the person or their browser agent ALREADY SENT (playbooks/outreach/linkedin-outreach-agent.md). ApplyGo never sends anything. stage connection: the contact must be queued; it becomes invited (invited_at=sent_at) and message becomes note_draft (<=300 characters). stage followup: the contact must be accepted (or invited when LinkedIn let the message through); it becomes messaged. Either way one sent network_touch is recorded (connect_note or first_message, channel linkedin, body=message) and metadata.outreach keeps {stage, hook_type, hook_evidence, sent:true, sent_at}. message is checked with the record_outreach_draft rules (outreach_message_rejected lists every reason; nothing is written), so run check_outreach_message before sending. hook_type alumni|shared_background|same_field|post|company_news|event with matching hook_evidence (1-5 of {kind, snippet <=240, url?, observed_at?}; a post or company_news item needs its https url and date; an event item needs the organizer or event page url, and only an event message may say the person plans to be in the area). A pending event organizer (no LinkedIn profile yet) is refused (outreach_profile_pending). sent_at is optional ISO 8601 (default now, at most 30 days old); notes optional. Refused: closed contacts (outreach_contact_closed), a second connection request (outreach_already_invited), a second first message (outreach_already_messaged), a follow-up before the request (outreach_not_connected).',{contact_id:S,stage:{type:'string',enum:['connection','followup']},message:{type:'string',maxLength:3000},hook_type:{type:'string',enum:OUTREACH_HOOK_TYPES},hook_evidence:{type:'array',items:O,minItems:1,maxItems:5},sent_at:{type:'string',maxLength:80},notes:{type:'string',maxLength:1000}}],
 ['add_network_contact','Add one person the browser agent found on LinkedIn to this person\'s network contacts (playbooks/outreach/linkedin-outreach-agent.md, Finding people). Writes no message: messages are written at send time. linkedin_url is normalized to https://www.linkedin.com/in/<slug>/ and deduplicated per person on that slug; a contact that already exists is returned with existing:true and nothing is written. source is linkedin_alumni_search (needs an education item showing the shared school), linkedin_people_search, linkedin_connections (1st-degree only), linkedin_profile, or event_organizer (someone who organizes a community or event the person plans to attend: needs an event item with the organizer or event page url; linkedin_url and connection_degree may be omitted until the profile is found). To fill in a pending event organizer once the browser agent finds their profile, call again with contact_id, linkedin_url and connection_degree. connection_degree 1|2|3 as LinkedIn shows it: 2 or 3 makes a queued contact (stage connection; planned_send_date optional), 1 makes an accepted one (an existing connection: stage followup, a reconnect message). relationship_evidence is 1-5 of {kind: education|experience|profile|mutual_connections|event, snippet <=240, url?}; a mutual_connections snippet is the count only, as LinkedIn shows it ("3 mutual connections"). region is one of the person\'s networking regions (get_networking_settings) when they set a list, otherwise a short place name (<='+NETWORKING_LIMITS.region_max+' chars); omit it for someone outside them and say where in location. segment is a lowercase snake_case slug, one of the person\'s networking segments when they set a list (existing_connection, email_outreach and event_organizer are always accepted; default existing_connection for 1st-degree). At most 50 contacts added per person in 24 hours (network_contact_add_limit). Refused with network_contact_rejected (every reason listed, nothing written).',{contact_id:S,full_name:{type:'string',minLength:1,maxLength:NETWORK_CONTACT_LIMITS.full_name_max},linkedin_url:{type:'string',minLength:1,maxLength:500},headline:{type:'string',maxLength:NETWORK_CONTACT_LIMITS.headline_max},company_name:{type:'string',maxLength:NETWORK_CONTACT_LIMITS.company_name_max},region:{type:'string',maxLength:NETWORK_CONTACT_LIMITS.region_max},location:{type:'string',maxLength:NETWORK_CONTACT_LIMITS.location_max},segment:{type:'string',maxLength:40},source:{type:'string',enum:NETWORK_CONTACT_SOURCES},connection_degree:{type:'integer',minimum:1,maximum:3},relationship_evidence:{type:'array',items:O,minItems:1,maxItems:NETWORK_CONTACT_LIMITS.evidence_max},planned_send_date:{type:'string',maxLength:10},notes:{type:'string',maxLength:NETWORK_CONTACT_LIMITS.notes_max}}],
 ['add_email_contact','Add one person to email (playbooks/outreach/email-outreach.md). email must be the address exactly as published and email_source_url the https page that shows it (a Who is hiring post, job post, company or personal site, GitHub, paper or talk); addresses are never guessed from a name pattern or probed. source hn_whos_hiring|job_post|company_site|personal_site|github|paper_or_talk|owner_supplied (owner_supplied needs no source url). A shared inbox (jobs@ is fine, info@/hello@/sales@ and similar are not) is accepted only from a job or hiring post. Deduplicated per person on the address: an existing contact is returned with existing:true and nothing is written. Stored as a queued network contact with metadata.channel email; it never enters the LinkedIn work list. region and segment follow the add_network_contact rules (the person\'s networking settings; segment default email_outreach). At most 25 added per 24 hours. Writes no message.',{full_name:{type:'string',minLength:1,maxLength:200},email:{type:'string',minLength:3,maxLength:254},email_source_url:{type:'string',maxLength:500},source:{type:'string',enum:['hn_whos_hiring','job_post','company_site','personal_site','github','paper_or_talk','owner_supplied']},title:{type:'string',maxLength:300},company_name:{type:'string',minLength:1,maxLength:200},location:{type:'string',maxLength:120},region:{type:'string',maxLength:NETWORKING_LIMITS.region_max},role_url:{type:'string',maxLength:500},segment:{type:'string',maxLength:40},relationship_evidence:{type:'array',items:O,maxItems:5},notes:{type:'string',maxLength:1000}}],
 ['record_email_sent','Log an email that was ALREADY SENT from the owner\'s Gmail after the owner approved that exact text (playbooks/outreach/email-outreach.md). ApplyGo records; it does not send. stage first: the contact must be an email contact with no email yet, and at most email_daily_limit first emails (the person\'s networking settings, default '+NETWORKING_DEFAULTS.email_daily_limit+') are recorded per 24 hours. stage followup: exactly one earlier email at least 7 days old and no reply. At most 2 emails per contact. The subject and body are checked with the check_email_message rules (email_message_rejected lists every reason; nothing is written). Records one sent network_touch (channel email; first_message or check_in; body is the subject line plus the body) and keeps metadata.email_outreach {first_sent_at, gmail_message_id, gmail_thread_id, approved_by, hook}. gmail_message_id is required; approved_by says who approved the text (owner in chat).',{contact_id:S,stage:{type:'string',enum:['first','followup']},subject:{type:'string',maxLength:200},body:{type:'string',maxLength:4000},hook_type:{type:'string',enum:['published_invite','open_role','post','company_news','event','shared_background','alumni']},hook_evidence:{type:'array',items:O,minItems:1,maxItems:5},gmail_message_id:{type:'string',minLength:1,maxLength:200},gmail_thread_id:{type:'string',maxLength:200},approved_by:{type:'string',minLength:1,maxLength:120},sent_at:{type:'string',maxLength:80},notes:{type:'string',maxLength:1000}}],
 ['record_email_reply','Log a reply from an email contact, seen in the owner\'s Gmail. Marks the latest sent email touch replied (replied_at) and keeps metadata.email_outreach.reply {replied_at, gmail_message_id, summary}; the contact gets next_action "Reply received: owner answers" and no further workflow emails. Idempotent on gmail_message_id. summary is a short neutral description (at most 300 characters), never the email body.',{contact_id:S,gmail_message_id:{type:'string',minLength:1,maxLength:200},replied_at:{type:'string',maxLength:80},summary:{type:'string',minLength:1,maxLength:300}}],
 ['lease_application_task','Lease one of this person\'s recommended jobs for an apply agent (#1336). Requires the owner\'s auto-apply policy (workspace config auto_apply.enabled). Queues newly eligible recommended jobs, returns expired leases to the queue, then claims the highest-fit leasable task with FOR UPDATE SKIP LOCKED, so parallel agents never get the same job. Only a job that passes every careful-apply gate is leased (person_workspace.config.auto_apply; docs/automation/auto-apply.md#apply-gates): owner approval (_apply_approved_at, never _apply_rejected_at), never a job with an operator/owner _apply_block_reason, min_fit, max_posting_age_days, min_description_chars, daily_cap and weekly_cap (submitted applications plus live leases, person timezone), per-company limits (14 and 90 days), the recent company rejection block (rejection_cooldown_days), the senior-title block and the duplicate block. Returns task (with lease_token and lease_expires_at), job and apply_gates (cap use after this lease), or task=null with blocked_summary (eligible/blocked counts, by_reason, caps, blocked jobs with reasons) when nothing is leasable. ttl_seconds 60-3600 (default 900); provider limits the lease to one apply platform. An exact retry with the same request_id returns the same lease. Never submits an application.',{lease_owner:{type:'string',minLength:1,maxLength:200},ttl_seconds:{type:'integer',minimum:60,maximum:3600},provider:{type:'string',enum:['greenhouse','workday','ashby','lever','gem','other']}}],
 ['renew_application_task','Heartbeat: extend a live lease from now by ttl_seconds (60-3600, default 900). Refused with application_task_lease_lost, application_task_not_leased or application_task_lease_expired when this agent no longer holds the task; stop work on it then. Renew right before the final submit click. Use a fresh request_id per heartbeat.',{task_id:S,lease_token:S,ttl_seconds:{type:'integer',minimum:60,maximum:3600}}],
 ['complete_application_task','Release a leased task with its outcome, in one transaction. submitted: records the applied event through record_application_event (which clears the manual-submit flag). captcha_blocked / needs_human: sets the manual-submit flag through set_manual_submit (reason, detail); a CAPTCHA stop is retried at most once a day, needs_human waits for a human. error: retried later with backoff until attempts are exhausted. A replayed completion never duplicates an application event. A submitted outcome is recorded even if the lease was lost; any other outcome then is refused.',{task_id:S,lease_token:S,outcome:{type:'string',enum:['submitted','captcha_blocked','needs_human','error']},reason:{type:'string',enum:['captcha','human_verification','login_required','account_required','unanswerable_question','other']},detail:{type:'string',minLength:1,maxLength:160},summary:{type:'string',minLength:1,maxLength:2000},event_at:{type:'string',maxLength:80},source_external_id:{type:'string',minLength:1,maxLength:200},resume_ref:{type:'string',minLength:1,maxLength:500},record_ref:{type:'string',minLength:1,maxLength:500}}],
 ['record_application_event','Record evidence and advance application lifecycle atomically. Later-stage evidence may establish an application with unknown applied_at. Clears the job\'s manual-submit flag. Does not submit an application. event_type owner_replied records the person\'s own sent reply on an employer thread (Gmail Sent): it needs an existing application, never changes its status, and tells Today the latest employer message is answered.',{job_id:S,event_type:S,event_at:S,source_type:S,source_external_id:S,subject:S,summary:S,raw_metadata:O}],
 ['record_email_checkpoint','Checkpoint a Gmail message only after its related writes are verified; failures stay retryable.',{message_id:S,thread_id:S,classification:S,status:S,evidence:O}],
 ['record_lead','Preserve a user/AI/recruiter lead without inventing an application or recommendation.',{message_id:S,thread_id:S,lead_key:S,subject:S,description:S,evidence:O}],
 ['ingest_lead_email','Apply one "These jobs are for ApplyGo" lead email deterministically. Pass the plain-text body (or pre-parsed companies). For each company: upserts the person watch; upserts a public_api source only for a supported provider (Ashby, Greenhouse, Lever, Gem, SmartRecruiters, Workday) whose tenant comes from a board or job URL and when the company has no other active API source; otherwise enqueues one ats_resolution issue. Job URLs come back as unverified job_candidates for review, never recommended. Records the company_lead checkpoint (processed, citing operation_request_ids; partial when a job has no company). request_id defaults to lead-email:<message_id>; sub-operations derive from it, so retries replay.',{message_id:{type:'string',minLength:1,maxLength:200},thread_id:{type:'string',maxLength:200},received_at:{type:'string',maxLength:80},body:{type:'string',maxLength:60000},companies:{type:'array',items:O,minItems:1,maxItems:40}}],
 ['link_lead_jobs','Backfill: link this person\'s manual/Gmail lead jobs (source or discovered_via gmail, email, manual, chat, user_supplied) that have a supported-ATS job URL but no job_source_id/external_job_id to the active source for that board, with external_job_id from the URL. Never marks a lead verified: it reaches the dashboard only after an ATS sweep of that source observes the posting. Skips rows with no supported job URL, no active source, a conflicting link or company, or a requisition another row already holds; each is reported with its status. dry_run=true reports the plan without writing. Idempotent: linked rows are never candidates again. upsert_job_posting applies the same link to new leads.',{dry_run:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:500}}],
 ['resolve_company_ats','Connect one watched company to a verified public ATS board; call it FIRST for every ATS-resolution item. Candidate board URLs come from candidate_urls, the company\'s recorded non-API source URLs, then (use_search, default true, only when none of those verified) one Parallel Search web_search call. Provider and tenant are normalized from the URL (Workday as <tenant>.wdN/<site>), the board is verified live through its public API listing (posting_count; 0 is flagged), and a strict identity check must tie it to this employer: its careers page links the board, board metadata names it, postings cite its domain, or the tenant equals its name with corroboration. A name resemblance alone is rejected. Verified and dry_run not true: saves the public_api source through upsert_company_job_source (converting a same-board official_page row in place, deactivating other non-API rows for the same board) and resolves this person\'s open ats_resolution issue. Unverified: returns per-candidate reasons and changes no source or issue; investigate by hand. dry_run=true writes nothing, not even a request receipt. Identify the company by company_id or company (canonical name); the person must watch it.',{company_id:S,company:{type:'string',minLength:1,maxLength:300},candidate_urls:{type:'array',items:{type:'string',maxLength:1000},maxItems:RESOLVE_LIMITS.candidate_urls},use_search:{type:'boolean'},dry_run:{type:'boolean'}}],
 ['promote_known_ats_boards','Backfill: run the resolve_company_ats verification (no search) for this person\'s watched companies that have no active public_api source but an active non-API source whose URL is a supported ATS board (Greenhouse, Ashby, Lever, Gem, SmartRecruiters, Workday). dry_run defaults to TRUE: it reports would_create / would_convert_in_place and per-company reasons and writes nothing. dry_run=false saves every verified board exactly as resolve_company_ats does, in one transaction (owner-approved step). limit 1-40 (default 10); offset pages the set and next_offset continues it.',{dry_run:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:RESOLVE_LIMITS.batch_max},offset:{type:'integer',minimum:0}}],
 ['apply_identity_recovery','Apply a reviewed identity recovery plan for one source. Requires the plan_hash from plan_identity_recovery; refuses if the plan changed. Never changes sources, decisions or user state; reversible by batch.',{job_source_id:S,expected_plan_hash:S}],
 ['rollback_identity_recovery','Reverse one identity recovery batch where its rows are untouched; returns conflicts for anything changed since.',{batch_id:S}]
];
export const tools=[...reads.map(([name,description,p])=>({name,description,inputSchema:{type:'object',properties:{person_id:S,limit:{type:'integer',minimum:1,maximum:200},offset:N,...p},required:['person_id'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}})),...writes.map(([name,description,p])=>({name,description,inputSchema:{type:'object',properties:{...p,person_id:S,request_id:{type:'string',minLength:1,maxLength:200}},required:['person_id',...(name==='ingest_lead_email'?['message_id']:['request_id']),...(name==='record_application_event'?['job_id','event_type','source_type','source_external_id']:name==='set_manual_submit'?['job_id']:name==='update_job_tags'?['job_tags','requested_by','rationale']:name==='set_job_tags'?['job_id','tags']:name==='record_outreach_draft'?['contact_id','hook_type']:name==='record_outreach_sent'?['contact_id','stage','message','hook_type','hook_evidence']:name==='add_network_contact'?['full_name','source','relationship_evidence']:name==='add_email_contact'?['full_name','email','source','company_name']:name==='record_email_sent'?['contact_id','stage','subject','body','hook_type','hook_evidence','gmail_message_id','approved_by']:name==='record_email_reply'?['contact_id','gmail_message_id','summary']:name==='lease_application_task'?['lease_owner']:name==='renew_application_task'?['task_id','lease_token']:name==='complete_application_task'?['task_id','lease_token','outcome']:name==='record_email_checkpoint'?['message_id','classification','status']:name==='record_lead'?['lead_key','subject','description']:name==='apply_identity_recovery'?['job_source_id','expected_plan_hash']:name==='rollback_identity_recovery'?['batch_id']:name==='ingest_ats_sources'?['run_id','source_ids']:name==='review_candidates_batch'?['run_id','reviews']:name==='update_search_preferences'?['role_families','requested_by','rationale']:name==='update_application_answers'?['answers','requested_by','rationale']:name==='record_application_questions'?['job_id','provider','questions']:name==='save_career_evidence'?['records']:name==='register_base_resume'?['file_name','content_type']:name==='save_resume_base'?['base_key']:name==='save_resume_tailoring'?['job_id','base_key']:name==='record_setup_step'?['step','status']:name==='record_install_error'?['component','code','message']:name==='resolve_install_error'?['error_id','resolution']:name==='update_person_profile'?['fields']:name==='update_auto_apply'||name==='update_networking_settings'?['requested_by','rationale']:['update_hard_filters','update_listing_prefilter','update_screening_rules','update_recommendation_policy'].includes(name)?['requested_by','rationale']:[])],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:ATS_RESOLVE_TOOLS.includes(name)}}))];
const writeNames=new Set(writes.map(x=>x[0]));
export const canonical=(x:any):string => x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?`[${x.map(canonical).join(',')}]`:`{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
export function validate(name:string,args:any,grant:any) {
 const t=tools.find(x=>x.name===name);if(!t)error('unknown_tool',404);
 if(!args||typeof args!=='object'||Array.isArray(args))error('invalid_arguments');
 const schema:any=t.inputSchema;
 for(const k of schema.required)if(args[k]===undefined||args[k]==='')error(`required_${k}`);
 for(const [key,val] of Object.entries(args)) {
  const p=schema.properties[key];if(!p)error(`unknown_argument_${key}`);
  const type=Array.isArray(val)?'array':typeof val;
  if(val!==null && (p.type==='integer'?!(typeof val==='number'&&Number.isInteger(val)):Array.isArray(p.type)?!p.type.includes(type):type!==p.type))error(`invalid_${key}`);
  if(val===null&&schema.required.includes(key))error(`invalid_${key}`);
  if(typeof val==='string'&&val.length>(p.maxLength||20000))error(`too_long_${key}`);
  if(typeof val==='number'&&(!Number.isFinite(val)||(p.minimum!==undefined&&val<p.minimum)||(p.maximum!==undefined&&val>p.maximum)))error(`invalid_${key}`);
  if(Array.isArray(val)&&(val.length>(p.maxItems||100)||val.length<(p.minItems||0)||val.some(v=>p.items?.type==='string'&&typeof v!=='string')))error(`invalid_${key}`);
 }
 if(!grant.person_ids.includes(args.person_id))error('person_not_authorized',403);
 if(name==='update_search_preferences')normalizeSearchPreferences(args);
 if(name==='update_hard_filters')normalizeHardFilters(args);
 if(name==='update_listing_prefilter')normalizeListingPrefilter(args);
 if(name==='update_screening_rules')normalizeScreeningUpdate(args);
 if(name==='update_application_answers')normalizeApplicationAnswers(args);
 if(name==='update_auto_apply')normalizeAutoApply(args);
 if(name==='record_application_questions')normalizeHarvest(args);
 if(name==='save_career_evidence')normalizeEvidenceRequest(args);
 if(name==='register_base_resume')normalizeBaseResume(args);
 if(name==='save_resume_base')normalizeSaveResumeBase(args);
 if(name==='save_resume_tailoring')normalizeSaveTailoring(args);
 if(name==='get_resume_bases')normalizeResumeBasesRead(args);
 if(name==='update_person_profile')normalizeProfileUpdate(args);
 if(name==='save_onboarding_checkpoint')normalizeCheckpoint(args);
 if(name==='update_networking_settings')normalizeNetworkingSettingsUpdate(args);
 if(name==='save_drive_folders')normalizeDriveFolders(args);
 if(name==='get_setup_progress')normalizeProgressRead(args);
 if(name==='record_setup_step')normalizeSetupStep(args);
 if(name==='record_install_error')normalizeInstallError(args);
 if(name==='resolve_install_error')normalizeResolveError(args);
 if(name==='update_installation_settings')normalizeInstallationSettings(args,grant);
 if(name==='update_recommendation_policy')normalizeRecommendationPolicy(args);
 if(name==='get_application_question_bank')normalizeQuestionBankRead(args);
 if(name==='upsert_candidate_decision')normalizeResumeRouting(args.selection_dimensions);
 if(name==='upsert_job_posting'&&args.description_snapshot)normalizeResumeRouting({recommended_resume:args.description_snapshot._recommended_resume,resume_reason:args.description_snapshot._resume_reason});
 if(name==='ingest_lead_email')planLeadEmail(args);
 if(name==='resolve_company_ats')normalizeResolveInput(args);
 if(name==='promote_known_ats_boards')normalizePromoteInput(args);
 if(name==='set_manual_submit')normalizeManualSubmit(args);
 if(name==='update_job_tags')normalizeJobTagDefinitions(args.job_tags);
 if(name==='set_application_artifacts')normalizeApplicationArtifacts(args);
 if(name==='record_outreach_draft')normalizeOutreachRequest(args);
 if(name==='record_outreach_sent')normalizeOutreachSentRequest(args);
 if(name==='get_network_contacts')normalizeNetworkContactsRead(args);
 if(name==='add_network_contact')normalizeNetworkContact(args);
 if(name==='add_email_contact')normalizeEmailContact(args);
 if(name==='record_email_sent'){normalizeContactId(args.contact_id);normalizeEmailMessage(args);}
 if(name==='record_email_reply')normalizeEmailReply(args);
 if(name==='get_email_contacts')normalizeNetworkContactsRead(args);
 if(name==='check_email_message'&&args.contact_id!=null)normalizeContactId(args.contact_id);
 if(name==='check_outreach_message'&&args.contact_id!=null)normalizeContactId(args.contact_id);
 if(APPLICATION_TASK_TOOLS.includes(name))normalizeApplicationTask(name,args);
 if(writeNames.has(name)&&grant.role!=='owner')error('owner_access_required',403);
 return writeNames.has(name);
}
// Optional resume routing on a review: which of the person's résumé bases to tailor from, plus a short why.
// The key's shape is checked here; inside the write it must also be one of the person's active résumé bases
// (resume-bases.mjs assertResumeKey; without stored bases, a key their ranking_policy.resume_routing names).
export function normalizeResumeRouting(d:any) {
 const out:any={};
 if(d?.recommended_resume!=null) {
  const v=d.recommended_resume;
  if(typeof v!=='string'||!RESUME_BASE_KEY_RE.test(v))throw Object.assign(new Error('invalid_recommended_resume'),{status:400,details:{received:typeof v==='string'?v.slice(0,40):typeof v,action:'Set selection_dimensions.recommended_resume to one of the person\'s résumé base keys (get_resume_bases), or omit it.'}});
  out.recommended_resume=v;
 }
 if(d?.resume_reason!=null) {
  const r=d.resume_reason;
  if(typeof r!=='string'||!r.trim()||r.length>200)throw Object.assign(new Error('invalid_resume_reason'),{status:400,details:{max_length:200,action:'Give a short non-empty resume_reason (at most 200 characters), or omit it.'}});
  out.resume_reason=r;
 }
 return out;
}
// The dashboard "Needs your submit" flag (#1330, #1337) lives in job_posting.description_snapshot.
// Each label sorts into its own pipeline-metrics bucket on its own; _manual_submit_code keeps the exact
// reason so free-text detail cannot move a job into another bucket.
export const MANUAL_SUBMIT_REASONS:Record<string,string>={
 captcha:'CAPTCHA at submit',
 human_verification:'Human verification required',
 login_required:'Login required',
 account_required:'Account required',
 unanswerable_question:'Unanswerable application question',
 other:'Manual submit needed'
};
export const MANUAL_SUBMIT_KEYS=['_manual_submit_reason','_manual_submit_at','_manual_submit_code'];
export function normalizeManualSubmit(a:any) {
 const fail=(message:string,details:any)=>{throw Object.assign(new Error(message),{status:400,details});};
 if(a.clear!=null&&typeof a.clear!=='boolean')fail('invalid_clear',{action:'Pass clear=true to clear the flag, or omit it to set one.'});
 if(a.clear===true){
  if(a.reason!=null||a.detail!=null)fail('manual_submit_clear_takes_no_reason',{action:'Send clear=true alone to clear the flag, or omit clear to set a reason.'});
  return {clear:true};
 }
 if(!Object.hasOwn(MANUAL_SUBMIT_REASONS,a.reason))fail('invalid_manual_submit_reason',{allowed:Object.keys(MANUAL_SUBMIT_REASONS),received:typeof a.reason==='string'?a.reason.slice(0,40):typeof a.reason,action:'Set reason to one of the allowed values, or pass clear=true.'});
 let detail:string|null=null;
 if(a.detail!=null){
  detail=typeof a.detail==='string'?a.detail.replace(/\s+/g,' ').trim():'';
  if(!detail||detail.length>160)fail('invalid_manual_submit_detail',{max_length:160,action:'Give short non-empty detail (at most 160 characters), or omit it.'});
 }
 const label=MANUAL_SUBMIT_REASONS[a.reason];
 return {clear:false,code:a.reason,detail,reason:(detail?`${label}: ${detail}`:label).slice(0,200)};
}
// Application artifacts (#1370): Drive references per application, stored in career.application.artifacts.
export const APPLICATION_ARTIFACT_FIELDS=['drive_folder_id','resume_doc_id','answers_doc_id','notes_doc_id'];
const DRIVE_ID_RE=/^[A-Za-z0-9_-]{10,200}$/;
// A bare Drive ID, or the ID from a docs.google.com / drive.google.com URL (/d/<id>, /folders/<id>, ?id=<id>).
export function driveId(value:any):string|null {
 if(typeof value!=='string')return null;
 const v=value.trim();if(DRIVE_ID_RE.test(v))return v;
 let u:URL;try{u=new URL(v)}catch{return null}
 if(u.protocol!=='https:'||!['docs.google.com','drive.google.com'].includes(u.hostname))return null;
 const m=u.pathname.match(/\/(?:d|folders)\/([A-Za-z0-9_-]+)/),id=m?.[1]||u.searchParams.get('id')||'';
 return DRIVE_ID_RE.test(id)?id:null;
}
export function normalizeApplicationArtifacts(a:any) {
 const fail=(message:string,details:any={})=>{throw Object.assign(new Error(message),{status:400,details});};
 const byApp=a.application_id!=null,byJob=a.job_id!=null;
 if(byApp===byJob)fail('application_or_job_required',{action:'Pass exactly one of application_id or job_id.'});
 const target=byApp?a.application_id:a.job_id;
 if(typeof target!=='string'||!UUID_RE.test(target))fail(byApp?'invalid_application_id':'invalid_job_id');
 const set:any={},remove:string[]=[];
 for(const k of APPLICATION_ARTIFACT_FIELDS){
  if(!(k in a))continue;
  if(a[k]===null){remove.push(k);continue}
  const id=driveId(a[k]);if(!id)fail(`invalid_${k}`,{action:'Pass a Google Drive ID or a docs.google.com / drive.google.com link to it, or null to remove it.'});
  set[k]=id;
 }
 if('resume_file_type' in a){
  if(a.resume_file_type===null)remove.push('resume_file_type');
  else if(['doc','pdf'].includes(a.resume_file_type))set.resume_file_type=a.resume_file_type;
  else fail('invalid_resume_file_type',{allowed:['doc','pdf']});
 }
 if(!Object.keys(set).length&&!remove.length)fail('application_artifacts_required',{action:'Pass at least one of drive_folder_id, resume_doc_id, resume_file_type, answers_doc_id or notes_doc_id.'});
 return {application_id:byApp?target:null,job_id:byJob?target:null,set,remove};
}
// First-contact outreach drafts (playbooks/outreach/network-outreach.md): the request shape around the pure validator in outreach.mjs.
export const OUTREACH_CLOSED_STATUSES=['ignored','withdrawn','skipped'];
export function normalizeOutreachRequest(a:any,options?:any) {
 const fail=(message:string,details:any={})=>{throw Object.assign(new Error(message),{status:400,details});};
 if(typeof a.contact_id!=='string'||!UUID_RE.test(a.contact_id))fail('invalid_contact_id',{action:'Pass the network contact id (career.network_contact.id).'});
 let planned:string|null=null;
 if(a.planned_send_date!=null){
  const v=a.planned_send_date,t=typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)?Date.parse(v+'T00:00:00Z'):NaN;
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==v)fail('invalid_planned_send_date',{action:'Give planned_send_date as YYYY-MM-DD, or omit it.'});
  planned=v;
 }
 const r=normalizeOutreachDraft(a,options);
 return {contact_id:a.contact_id.toLowerCase(),planned_send_date:planned,draft:r.draft,warnings:r.warnings};
}
// Messages written at send time (playbooks/outreach/linkedin-outreach-agent.md): logged after LinkedIn sent them.
export const NETWORK_CONTACT_STATUSES=['queued','invited','accepted','messaged','met','ignored','withdrawn','skipped'];
export function normalizeContactId(v:any):string {
 if(typeof v!=='string'||!UUID_RE.test(v))throw Object.assign(new Error('invalid_contact_id'),{status:400,details:{action:'Pass the contact_id from get_network_contacts (career.network_contact.id).'}});
 return v.toLowerCase();
}
export function normalizeNetworkContactsRead(a:any) {
 if(a.status!=null&&!NETWORK_CONTACT_STATUSES.includes(a.status))throw Object.assign(new Error('invalid_network_contact_status'),{status:400,details:{allowed:NETWORK_CONTACT_STATUSES,action:'Omit status for the contacts to work now, or pass one of the allowed statuses.'}});
 return {status:a.status??null,contact_id:a.contact_id!=null?normalizeContactId(a.contact_id):null};
}
// A reply seen in the owner's Gmail (playbooks/outreach/email-outreach.md): a short neutral summary, never the body.
export function normalizeEmailReply(a:any,{now=Date.now()}:{now?:number}={}) {
 const fail=(message:string,details:any={})=>{throw Object.assign(new Error(message),{status:400,details});};
 const contact_id=normalizeContactId(a.contact_id);
 const gmail_message_id=typeof a.gmail_message_id==='string'?a.gmail_message_id.trim():'';
 if(!gmail_message_id||gmail_message_id.length>200)fail('invalid_gmail_message_id',{action:'Pass the Gmail message id of the reply.'});
 const summary=typeof a.summary==='string'?a.summary.replace(/\s+/g,' ').trim():'';
 if(!summary||summary.length>EMAIL_LIMITS.summary_max)fail('invalid_summary',{action:`A short neutral summary, 1-${EMAIL_LIMITS.summary_max} characters.`});
 let replied_at=new Date(now).toISOString();
 if(a.replied_at!=null){const t=typeof a.replied_at==='string'?Date.parse(a.replied_at):NaN;
  if(!Number.isFinite(t)||t>now+600000)fail('invalid_replied_at',{action:'An ISO 8601 time, or omit it for now.'});replied_at=new Date(t).toISOString();}
 return {contact_id,gmail_message_id,summary,replied_at};
}
export function normalizeOutreachSentRequest(a:any,options?:any) {
 const contact_id=normalizeContactId(a.contact_id);
 return {contact_id,...normalizeOutreachSent(a,options)};
}
// Whether a contact in `status` can take a message of `stage` now; null when it can. Mirrors the dashboard's
// Mark invited (queued -> invited) and heads-up (connected -> messaged) transitions.
export function outreachStageRefusal(status:string,stage:string):{code:string,status:number,action:string}|null {
 if(OUTREACH_CLOSED_STATUSES.includes(status))return {code:'outreach_contact_closed',status:409,action:'This contact was ignored, withdrawn or skipped; do not contact them.'};
 if(stage==='connection'){
  if(status==='queued')return null;
  return {code:'outreach_already_invited',status:409,action:'A connection request to this contact is already recorded; never send a second one.'};
 }
 if(status==='accepted'||status==='invited')return null;
 if(status==='queued')return {code:'outreach_not_connected',status:409,action:'Send the connection request first (stage connection); the first message waits until they accept.'};
 return {code:'outreach_already_messaged',status:409,action:'A first message to this contact is already recorded; do not send another from this workflow.'};
}
// A contact the person was already connected with when it was added (add_network_contact with connection_degree 1).
export function isExistingConnection(c:any):boolean {
 return c?.metadata?.already_connected===true||c?.connection_degree==='1st';
}
// Application task queue (#1336): the lease/renew/complete contract over career.application_task.
// Policy and retry limits live here; the migration's SQL functions are the skip-locked mechanism.
export const APPLICATION_TASK_CONTRACT='application_task_v1';
export const APPLICATION_TASK_TOOLS=['lease_application_task','renew_application_task','complete_application_task','get_application_tasks'];
export const APPLICATION_TASK_STATUSES=['queued','leased','submitted','captcha_blocked','needs_human','error'];
export const APPLICATION_TASK_OUTCOMES=['submitted','captcha_blocked','needs_human','error'];
export const APPLICATION_TASK_PROVIDERS=['greenhouse','workday','ashby','lever','gem','other'];
export const APPLICATION_TASK_LIMITS={max_attempts:3,default_ttl_seconds:900,captcha_retry_hours:24,error_backoff_minutes_per_attempt:60};
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function normalizeApplicationTask(name:string,a:any) {
 const fail=(message:string,details:any={})=>{throw Object.assign(new Error(message),{status:400,details});};
 const uuid=(key:string)=>{if(typeof a[key]!=='string'||!UUID_RE.test(a[key]))fail(`invalid_${key}`,{action:`Pass the ${key} returned by lease_application_task.`});return a[key].toLowerCase();};
 const ttl=a.ttl_seconds??APPLICATION_TASK_LIMITS.default_ttl_seconds;
 if(name==='get_application_tasks'){
  if(a.status!=null&&!APPLICATION_TASK_STATUSES.includes(a.status))fail('invalid_application_task_status',{allowed:APPLICATION_TASK_STATUSES});
  return {status:a.status??null,task_id:a.task_id!=null?uuid('task_id'):null};
 }
 if(name==='lease_application_task'){
  const owner=typeof a.lease_owner==='string'?a.lease_owner.replace(/\s+/g,' ').trim():'';
  if(!owner||owner.length>200)fail('invalid_lease_owner',{action:'Name this agent (for example its session id), at most 200 characters.'});
  if(a.provider!=null&&!APPLICATION_TASK_PROVIDERS.includes(a.provider))fail('invalid_application_task_provider',{allowed:APPLICATION_TASK_PROVIDERS});
  return {lease_owner:owner,ttl_seconds:ttl,provider:a.provider??null};
 }
 const task_id=uuid('task_id'),lease_token=uuid('lease_token');
 if(name==='renew_application_task')return {task_id,lease_token,ttl_seconds:ttl};
 const outcome=a.outcome;
 if(!APPLICATION_TASK_OUTCOMES.includes(outcome))fail('invalid_application_task_outcome',{allowed:APPLICATION_TASK_OUTCOMES});
 const blocked=outcome==='captcha_blocked'||outcome==='needs_human';
 if(a.reason!=null&&!blocked)fail('application_task_reason_only_for_blocked',{action:'reason applies to captcha_blocked and needs_human only.'});
 const submissionKeys=['summary','event_at','source_external_id'].filter(k=>a[k]!=null);
 if(submissionKeys.length&&outcome!=='submitted')fail('application_task_submission_fields_only_for_submitted',{fields:submissionKeys});
 if(a.event_at!=null&&(typeof a.event_at!=='string'||!Number.isFinite(Date.parse(a.event_at))))fail('invalid_event_at',{action:'Give event_at as an ISO 8601 time, or omit it for now.'});
 let detail:string|null=null;
 if(a.detail!=null){
  detail=typeof a.detail==='string'?a.detail.replace(/\s+/g,' ').trim():'';
  if(!detail||detail.length>160)fail('invalid_application_task_detail',{max_length:160});
 }
 // A blocked outcome becomes the dashboard manual-submit flag; validate it with that tool's rules up front.
 const reason=blocked?(a.reason??(outcome==='captcha_blocked'?'captcha':'other')):null;
 if(blocked)normalizeManualSubmit({reason,...(detail?{detail}:{})});
 const clean=(k:string)=>typeof a[k]==='string'&&a[k].trim()?a[k].trim():null;
 return {task_id,lease_token,outcome,reason,detail,summary:clean('summary'),event_at:a.event_at?new Date(a.event_at).toISOString():null,
  source_external_id:clean('source_external_id'),resume_ref:clean('resume_ref'),record_ref:clean('record_ref')};
}
const assertUuid=(v:any) => {if(typeof v!=='string'||!/^[0-9a-f-]{36}$/i.test(v))error('invalid_id');};
async function assertScope(tx:any,a:any) {
 if(a.run_id){assertUuid(a.run_id);const [r]=await tx`select person_id from career.search_run where id=${a.run_id}::uuid`;if(!r||r.person_id!==a.person_id)error('run_person_mismatch',403);}
 for(const key of ['job_id','job_posting_id'])if(a[key]){assertUuid(a[key]);const [r]=await tx`select person_id from career.job_posting where id=${a[key]}::uuid`;if(!r||r.person_id!==a.person_id)error('job_person_mismatch',403);}
 if(a.fingerprint){const [r]=await tx`select person_id from career.worker_issue where fingerprint=${a.fingerprint}`;if(r&&r.person_id&&r.person_id!==a.person_id)error('issue_person_mismatch',403);}
 if(a.company_id)assertUuid(a.company_id);
 if(a.job_source_id){assertUuid(a.job_source_id);const [r]=await tx`select company_id::text from career.company_job_source where id=${a.job_source_id}::uuid`;if(!r||(a.company_id&&r.company_id!==a.company_id))error('source_company_mismatch');}
}
async function read(name:string,a:any,g:any) {
 const p=a.person_id,l=a.limit||100,o=a.offset||0;
 if(name==='get_capabilities')return {service:'ApplyGo MCP',version:'1.1.0',backend:backend(),schema:'career',person_ids:g.person_ids,role:g.role,credential_expires_at:g.expires_at,raw_sql:false,transactional_idempotency:true,ats_ingestion_contract:'ats_ingest_v1',ats_receipt_contract:RECEIPT_CONTRACT,lead_intake_contract:LEAD_INTAKE_CONTRACT,ats_resolve_contract:ATS_RESOLVE_CONTRACT,application_task_contract:APPLICATION_TASK_CONTRACT,apply_gates_contract:APPLY_GATES_CONTRACT,outreach_contract:OUTREACH_CONTRACT,prefilter_gates:[PREFILTER_FRESHNESS_GATE],tools:tools.map(x=>x.name)};
 if(name==='get_run_ingestion'){
  assertUuid(a.run_id);
  if(!a.pending_only)return readIngestion(sql,a);
  // Same run membership review_candidates_batch accepts, so every row returned here is reviewable in this run.
  const summary=await readIngestion(sql,a,false),rl=a.limit||50;
  return {...summary,pending_only:true,rows:await sql`select j.* from career.job_posting j where j.person_id=${p} and j.description_snapshot->>'_ats_ingest_run_id'=${a.run_id} and j.description_snapshot->>'_ats_pending_review'='true' order by j.id limit ${rl} offset ${o}`,limit:rl,offset:o};
 }
 if(name==='get_state') {
  const [workspace,profile,strategy,clock,health]=await Promise.all([
   sql`select person_id,profile_slug,onboarding_status,active,config,gmail_account_hint from career.person_workspace where person_id=${p}`,
   sql`select * from career.job_search_profile where person_id=${p} and active order by version desc limit 1`,
   sql`select person_id,version,config,updated_at from career.search_strategy where person_id=${p} and active order by version desc limit 1`,
   sql`select now() as database_time`,
   sql`select (select count(*) from career.job_posting where person_id=${p}) as job_count,(select count(*) from career.application where person_id=${p}) as application_count,(select max(started_at) from career.search_run where person_id=${p}) as last_search,(select count(*) from career.worker_issue where status in ('open','blocked','in_progress') and (person_id=${p} or person_id is null)) as issue_count`
  ]);
  const recentRuns=await sql`select id,person_id,started_at,completed_at,status,summary from career.search_run where person_id=${p} order by started_at desc limit 5`;
  const playbooks=await sql`select key,purpose,version,content,updated_at from career.agent_playbook where active order by key`;
  return {person_id:p,workspace:workspace[0],profile:profile[0],strategy:strategy[0],recent_runs:recentRuns,playbooks,...clock[0],...health[0],pagination_required:true};
 }
 if(name==='get_search_preferences') {
  const [profile]=await sql`select person_id,version,role_families,ranking_policy->'role_exceptions' as role_exceptions,ranking_policy->'job_tags' as job_tags,jsonb_build_object('recommend_min_fit',ranking_policy->'recommend_min_fit','fresh_recommend_min_fit',ranking_policy->'fresh_recommend_min_fit','fresh_days',ranking_policy->'fresh_days') as ranking_policy,experience_filters,negative_filters,compensation,source_policy->'listing_prefilter' as listing_prefilter,updated_at from career.job_search_profile where person_id=${p} and active order by version desc limit 1`;
  if(profile){profile.job_tags=jobTagsFromPolicy({job_tags:profile.job_tags});profile.builtin_job_tags=BUILTIN_JOB_TAGS;profile.job_tags_recheck=await jobTagRecheck(sql,p,profile.job_tags);}
  // The recommendation thresholds and excluded employers (recommendation-policy.mjs), ready to apply.
  const {ranking_policy:_ranking,...rest}=profile||{};
  const view=profile?{...rest,recommendation_policy:recommendationPolicy(profile),employer_exclusions:employerExclusions(profile.negative_filters).map(x=>x.name)}:profile;
  // Application-answer audits stay out of this read: their values belong to the answer sheet only.
  const history=await sql`select id::text,change_category,target_key,before_value,after_value,rationale,confidence,created_at from career.strategy_change where person_id=${p} and change_category in ('owner_search_preference','owner_hard_filter','owner_listing_prefilter','owner_job_tags','owner_recommendation_policy') order by created_at desc limit 20`;
  return {person_id:p,profile:view,history};
 }
 if(name==='get_career_evidence') {
  const [experience,projects,education,publications,claims,skills,metrics]=await Promise.all([
   sql`select * from career.experience where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.project where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.education where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.publication where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.claim where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.skill where person_id=${p} order by id limit ${l} offset ${o}`,
   sql`select * from career.metric where person_id=${p} order by id limit ${l} offset ${o}`
  ]);return {experience,projects,education,publications,claims,skills,metrics,limit:l,offset:o};
 }
 if(name==='get_jobs'){
  // The tag re-check list (job-tags.mjs): open recommended jobs last checked before the newest tag change.
  if(a.tag_check_pending===true)return {...await jobsPendingTagCheck(sql,p,await jobTagDefinitions(sql,p),{limit:l,offset:o}),limit:l,offset:o};
  if(a.job_id)assertUuid(a.job_id);
  if(a.job_source_id)assertUuid(a.job_source_id);
  for(const k of ['company','url','external_job_id'])if(a[k]!=null&&!String(a[k]).trim())error(`invalid_${k}`);
  const company=a.company?.trim()||null,url=a.url?.trim()||null,ext=a.external_job_id?.trim()||null,source=a.job_source_id||null;
  // Each filter matches an index from neon/migrations: the URL expression is job_posting_person_norm_url_idx (the
  // ingestion matcher's normalization), (job_source_id,external_job_id) and company_id use their person-scoped indexes.
  // Connections run unprepared, so null filters fold away at plan time.
  return {rows:await sql`select j.*,a.id::text as application_id,a.status as application_status,a.applied_at from career.job_posting j left join career.application a on a.job_id=j.id and a.person_id=j.person_id where j.person_id=${p}
   and (${a.job_id||null}::uuid is null or j.id=${a.job_id||null}::uuid) and (${a.status||null}::text is null or j.status=${a.status||null})
   and (${company}::text is null or j.company_id=any(array(select c.id from career.company c where lower(c.canonical_name)=lower(${company}))) or (j.company_id is null and lower(j.company)=lower(${company})))
   and (${url}::text is null or lower(regexp_replace(split_part(trim(j.url),'#',1),'/+$',''))=lower(regexp_replace(split_part(trim(${url}::text),'#',1),'/+$','')))
   and (${ext}::text is null or j.external_job_id=${ext}) and (${source}::uuid is null or j.job_source_id=${source}::uuid)
   and (${a.pending_review??null}::boolean is null or coalesce(j.description_snapshot->>'_ats_pending_review'='true',false)=${a.pending_review??null}::boolean)
   order by j.discovered_at desc,j.id limit ${l} offset ${o}`,limit:l,offset:o};
 }
 if(name==='lookup_job_identities'){
  if(!Array.isArray(a.identities)||!a.identities.length)error('identities_required');
  const allowed=['job_identity_key','external_job_id','job_source_id','company_id','url'];
  const clean=a.identities.map((raw:any)=>{
   if(!raw||typeof raw!=='object'||Array.isArray(raw))error('invalid_identity');
   const x:any={};
   for(const k of allowed)if(raw[k]!=null){
    if(typeof raw[k]!=='string'||!raw[k].trim())error('invalid_identity');
    x[k]=raw[k].trim();
   }
   if(x.job_source_id)assertUuid(x.job_source_id);
   if(x.company_id)assertUuid(x.company_id);
   if(!x.job_identity_key&&!x.external_job_id&&!x.url)error('identity_key_required');
   if(x.external_job_id&&!x.job_source_id&&!x.company_id&&!x.url&&!x.job_identity_key)error('external_id_scope_required');
   return x;
  });
  const identityRows=clean.map((x,i)=>[i,JSON.stringify(x)]);
  return {rows:await sql`
   with input as (
    select q.input_index::int as input_index,q.raw_identity::jsonb as x
    from (values ${sql(identityRows)}) as q(input_index,raw_identity)
   )
   select i.input_index,i.x as identity,
    case
     when j.id is not null then 'canonical_job'
     when snap.id is not null then 'ats_snapshot'
     else 'not_found'
    end as match_state,
    case
     when j.id is not null then j.match_basis
     when snap.id is not null then snap.match_basis
     else null
    end as match_basis,
    case when j.id is null then null else jsonb_build_object(
      'id',j.id,'company_id',j.company_id,'job_source_id',j.job_source_id,'external_job_id',j.external_job_id,
      'job_identity_key',j.job_identity_key,'url',j.url,'title',j.title,'location',j.location,'status',j.status,
      'application_id',j.application_id,'application_status',j.application_status,'applied_at',j.applied_at,
      'source_posted_at',j.source_posted_at,'source_updated_at',j.source_updated_at,'first_seen_at',j.first_seen_at,
      'last_seen_at',j.last_seen_at,'freshness_status',j.freshness_status,'repost_suspected',j.repost_suspected,
      'description_snapshot',j.description_snapshot,'latest_observation',j.latest_observation
    ) end as canonical_job,
    case when snap.id is null then null else jsonb_build_object(
      'id',snap.id,'company_id',snap.company_id,'job_source_id',snap.job_source_id,'external_job_id',snap.external_job_id,
      'url',snap.url,'title',snap.title,'location',snap.location,'source_posted_at',snap.source_posted_at,
      'source_updated_at',snap.source_updated_at,'first_seen_at',snap.first_seen_at,'last_seen_at',snap.last_seen_at,
      'active',snap.active
    ) end as ats_snapshot
   from input i
   left join lateral (
    select j.id::text,j.company_id::text,j.job_source_id::text,j.external_job_id,j.job_identity_key,j.url,j.title,j.location,
      j.status,j.source_posted_at,j.source_updated_at,j.first_seen_at,j.last_seen_at,j.freshness_status,j.repost_suspected,
      j.description_snapshot,a.id::text as application_id,a.status as application_status,a.applied_at,
      case
       when i.x->>'job_source_id' is not null and i.x->>'external_job_id' is not null and j.job_source_id=(i.x->>'job_source_id')::uuid and j.external_job_id=i.x->>'external_job_id' then 'source_external_id'
       when i.x->>'company_id' is not null and i.x->>'external_job_id' is not null and j.company_id=(i.x->>'company_id')::uuid and j.external_job_id=i.x->>'external_job_id' then 'company_external_id'
       when i.x->>'job_identity_key' is not null and j.job_identity_key=i.x->>'job_identity_key' then 'job_identity_key'
       when i.x->>'url' is not null and j.url=i.x->>'url' then 'canonical_url'
      end as match_basis,
      (select to_jsonb(o) from (
        select observed_at,external_job_id,source_posted_at,source_updated_at,title,location,url,description_hash,compensation_hash
        from career.job_observation jo where jo.person_id=${p} and jo.job_id=j.id order by observed_at desc limit 1
      ) o) as latest_observation
    from career.job_posting j
    left join career.application a on a.job_id=j.id and a.person_id=j.person_id
    where j.person_id=${p} and (
      (i.x->>'job_source_id' is not null and i.x->>'external_job_id' is not null and j.job_source_id=(i.x->>'job_source_id')::uuid and j.external_job_id=i.x->>'external_job_id') or
      (i.x->>'company_id' is not null and i.x->>'external_job_id' is not null and j.company_id=(i.x->>'company_id')::uuid and j.external_job_id=i.x->>'external_job_id') or
      (i.x->>'job_identity_key' is not null and j.job_identity_key=i.x->>'job_identity_key') or
      (i.x->>'url' is not null and j.url=i.x->>'url')
    )
    order by case
      when i.x->>'job_source_id' is not null and i.x->>'external_job_id' is not null and j.job_source_id=(i.x->>'job_source_id')::uuid and j.external_job_id=i.x->>'external_job_id' then 1
      when i.x->>'company_id' is not null and i.x->>'external_job_id' is not null and j.company_id=(i.x->>'company_id')::uuid and j.external_job_id=i.x->>'external_job_id' then 2
      when i.x->>'job_identity_key' is not null and j.job_identity_key=i.x->>'job_identity_key' then 3 else 4 end
    limit 1
   ) j on true
   left join lateral (
    select s.id::text,s.company_id::text,s.job_source_id::text,s.external_job_id,s.url,s.title,s.location,s.source_posted_at,
      s.source_updated_at,s.first_seen_at,s.last_seen_at,s.active,
      case
       when i.x->>'job_source_id' is not null and i.x->>'external_job_id' is not null and s.job_source_id=(i.x->>'job_source_id')::uuid and s.external_job_id=i.x->>'external_job_id' then 'source_external_id'
       when i.x->>'company_id' is not null and i.x->>'external_job_id' is not null and s.company_id=(i.x->>'company_id')::uuid and s.external_job_id=i.x->>'external_job_id' then 'company_external_id'
       when i.x->>'url' is not null and s.url=i.x->>'url' then 'canonical_url'
      end as match_basis
    from career.ats_job_snapshot s
    where exists(select 1 from career.person_company_watch w where w.person_id=${p} and w.company_id=s.company_id and w.active)
      and (
       (i.x->>'job_source_id' is not null and i.x->>'external_job_id' is not null and s.job_source_id=(i.x->>'job_source_id')::uuid and s.external_job_id=i.x->>'external_job_id') or
       (i.x->>'company_id' is not null and i.x->>'external_job_id' is not null and s.company_id=(i.x->>'company_id')::uuid and s.external_job_id=i.x->>'external_job_id') or
       (i.x->>'url' is not null and s.url=i.x->>'url')
      )
    order by s.active desc,s.last_seen_at desc limit 1
   ) snap on j.id is null
   order by i.input_index
  `,count:clean.length};
 }
 if(name==='get_applications')return {rows:await sql`select a.*,j.company,j.title,j.url,coalesce((select jsonb_agg(to_jsonb(e) order by e.event_at) from career.application_event e where e.application_id=a.id),'[]'::jsonb) as events from career.application a left join career.job_posting j on j.id=a.job_id where a.person_id=${p} and (${a.company||null}::text is null or lower(j.company)=lower(${a.company||null})) order by a.created_at desc,a.id limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_base_resumes')return readBaseResumes(sql,a);
 if(name==='get_resume_bases')return readResumeBases(sql,a);
 if(name==='get_resume_tailoring')return readResumeTailoring(sql,a);
 if(name==='get_onboarding_progress')return readOnboardingProgress(sql,a);
 if(name==='get_networking_settings')return readNetworkingSettings(sql,a);
 if(name==='get_drive_folders')return readDriveFolders(sql,a);
 if(name==='get_setup_progress')return readSetupProgress(sql,a);
 if(name==='get_installation_settings')return readInstallationSettings(sql,a,g);
 if(name==='get_screening_rules')return readScreeningRules(sql,a);
 if(name==='get_application_question_bank'){
  const f=normalizeQuestionBankRead(a);
  const [w]=await sql`select config->'application_question_bank' as bank,config->'application_answers' as answers from career.person_workspace where person_id=${p} and active`;
  return {person_id:p,...questionBankView(w?.bank,w?.answers,{...f,limit:a.limit||100,offset:o})};
 }
 if(name==='get_application_tasks'){
  const f=normalizeApplicationTask(name,a);
  const [[w],counts,[pending],rows]=await Promise.all([
   sql`select config->'auto_apply' as policy from career.person_workspace where person_id=${p} and active`,
   sql`select status,count(*)::int as n,count(*) filter (where status='leased' and lease_expires_at<=now())::int as expired from career.application_task where person_id=${p} group by status`,
   sql`select count(*)::int as n from career.job_posting j where j.person_id=${p} and j.status='recommended' and not exists(select 1 from career.application_task t where t.person_id=j.person_id and t.job_id=j.id) and career.application_task_job_eligible(j.id)`,
   sql`select t.*,coalesce(t.lease_expires_at<=now(),false) as lease_expired,career.application_task_job_eligible(t.job_id) as job_eligible,j.company,j.title,j.url,j.fit_score
    from career.application_task t join career.job_posting j on j.id=t.job_id
    where t.person_id=${p} and (${f.status}::text is null or t.status=${f.status}) and (${f.task_id}::uuid is null or t.id=${f.task_id}::uuid)
    order by t.updated_at desc,t.id limit ${l} offset ${o}`
  ]);
  const by=Object.fromEntries(APPLICATION_TASK_STATUSES.map(s=>[s,0]));for(const c of counts)by[c.status]=c.n;
  // The careful-apply gates as the next lease would apply them (queued, retry-ready and not-yet-queued jobs).
  const evaluation=evaluateApplyGates({policy:w?.policy,...await loadApplyGateFacts(sql,p,w?.policy,{includeUnqueued:true})});
  const gateOf=new Map(evaluation.decisions.filter((d:any)=>d.task_id).map((d:any)=>[d.task_id,{eligible:d.eligible,reasons:d.reasons}]));
  return {contract:APPLICATION_TASK_CONTRACT,auto_apply_enabled:w?.policy?.enabled===true,limits:APPLICATION_TASK_LIMITS,counts:by,
   expired_leases:counts.reduce((s:number,c:any)=>s+c.expired,0),eligible_not_queued:pending.n,apply_gates:gateSummary(evaluation),
   rows:rows.map((t:any)=>({...taskView(t),lease_expired:t.lease_expired,job_eligible:t.job_eligible,company:t.company,title:t.title,url:t.url,fit_score:t.fit_score,apply_gate:gateOf.get(t.id)??null})),limit:l,offset:o};
 }
 if(name==='get_sources')return {rows:await sql`select s.*,c.canonical_name,w.priority as watch_priority from career.person_company_watch w join career.company c on c.id=w.company_id left join career.company_job_source s on s.company_id=c.id and s.active where w.person_id=${p} and w.active and c.active order by c.id,s.id limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_candidates'){if(a.company_id)assertUuid(a.company_id);return {rows:await sql`select s.*,c.canonical_name from career.ats_job_snapshot s join career.company c on c.id=s.company_id where s.active and exists(select 1 from career.person_company_watch w where w.person_id=${p} and w.company_id=s.company_id and w.active) and (${a.company_id||null}::uuid is null or s.company_id=${a.company_id||null}::uuid) order by s.id limit ${l} offset ${o}`,limit:l,offset:o};}
 if(name==='get_issues')return {rows:await sql`select i.*,coalesce((select jsonb_agg(to_jsonb(t) order by t.started_at desc) from (select * from career.worker_issue_attempt where issue_id=i.id order by started_at desc limit 5)t),'[]'::jsonb) as attempts from career.worker_issue i where (i.person_id=${p} or i.person_id is null) and i.status in ('open','in_progress','blocked') and not i.requires_user_input and (i.next_attempt_at is null or i.next_attempt_at<=now()) order by i.priority desc,i.first_seen_at,i.id limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_run'){await assertScope(sql,a);if(!a.run_id){const [cur]=await sql`select id::text as id from career.search_run where person_id=${a.person_id} order by (status='running') desc, started_at desc limit 1`;if(!cur)error('run_not_found',404);a.run_id=cur.id;}const [r]=await sql`select r.*,career.search_run_official_source_coverage(r.id,80) as source_coverage,career.search_run_telemetry_ready(r.id) as telemetry_ready,coalesce((select jsonb_agg(to_jsonb(f)) from career.search_funnel_metric f where f.run_id=r.id),'[]'::jsonb) as funnel,coalesce((select jsonb_agg(to_jsonb(m)) from career.search_run_method m where m.run_id=r.id),'[]'::jsonb) as methods,(select count(*) from career.search_candidate_decision d where d.run_id=r.id) as candidate_decision_count from career.search_run r where r.id=${a.run_id}::uuid`;return r?.summary?.ingestion_contract==='ats_ingest_v1'?{...r,api_ingestion:await readIngestion(sql,a)}:r;}
 if(name==='get_candidate_decisions'){await assertScope(sql,a);if(!a.run_id)error('run_id_required');return {rows:await sql`select d.* from career.search_candidate_decision d join career.search_run r on r.id=d.run_id where r.person_id=${p} and d.run_id=${a.run_id}::uuid order by d.id limit ${l} offset ${o}`,limit:l,offset:o};}
 if(name==='get_search_methods')return {rows:await sql`select * from career.search_method order by method_key limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_email_checkpoints')return {rows:await sql`select * from career.mcp_email_checkpoint where person_id=${p} and (cardinality(${a.message_ids||[]}::text[])=0 or message_id=any(${a.message_ids||[]}::text[])) order by updated_at desc,message_id limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_ats_context')return {providers:await sql`select * from career.ats_provider order by provider_key`,knowledge:await sql`select * from career.ats_resolution_knowledge where active order by updated_at desc limit ${l} offset ${o}`};
 if(name==='get_company_context')return {rows:await sql`select c.*,coalesce((select jsonb_agg(to_jsonb(s)) from career.company_job_source s where s.company_id=c.id),'[]'::jsonb) as sources from career.company c where (${a.normalized_name||null}::text is null or c.normalized_name=${a.normalized_name||null}) order by c.id limit ${l} offset ${o}`,limit:l,offset:o};
 if(name==='get_network_contacts'){
  const f=normalizeNetworkContactsRead(a),nl=a.limit||20;
  // Default work set: accepted contacts (first message) before queued ones (connection request), by plan date.
  const rows=await sql`
   select nc.id::text as contact_id,nc.full_name,nc.headline,nc.company_name,nc.region,nc.linkedin_url,nc.segment,nc.source,nc.connection_degree,nc.status,
    case nc.status when 'queued' then 'connection' when 'accepted' then 'followup' else null end as stage,
    (nc.status='queued' and (nc.planned_send_date is null or nc.planned_send_date<=current_date)) as due,
    nc.planned_send_date::text as planned_send_date,nc.invited_at,nc.accepted_at,nc.last_touch_at,nc.next_action,nc.notes,nc.note_draft,nc.metadata->'outreach' as outreach,
    coalesce((select jsonb_agg(jsonb_build_object('touch_type',x.touch_type,'status',x.status,'channel',x.channel,'sent_at',x.sent_at,'body',x.body) order by x.created_at desc)
     from (select t.* from career.network_touch t where t.contact_id=nc.id and t.person_id=nc.person_id order by t.created_at desc limit 5) x),'[]'::jsonb) as touches,
    coalesce((select jsonb_agg(jsonb_build_object('job_id',j.id,'title',j.title,'fit_score',j.fit_score,'job_status',j.status,'application_status',j.application_status) order by j.fit_score desc nulls last)
     from (select jp.id,jp.title,jp.fit_score,jp.status,(select ap.status from career.application ap where ap.person_id=jp.person_id and ap.job_id=jp.id order by ap.created_at desc limit 1) as application_status
      from career.job_posting jp left join career.company c on c.id=jp.company_id
      where jp.person_id=nc.person_id and nc.company_key is not null and career.company_key(coalesce(c.canonical_name,jp.company))=nc.company_key
      order by jp.fit_score desc nulls last,jp.discovered_at desc limit 3) j),'[]'::jsonb) as relevant_jobs,
    count(*) over() as total_count
   from career.network_contact nc
   where nc.person_id=${p} and (${f.contact_id}::uuid is null or nc.id=${f.contact_id}::uuid)
    and coalesce(nc.metadata->>'channel','linkedin')<>'email'
    and (case when ${f.status}::text is null and ${f.contact_id}::uuid is null then nc.status in ('accepted','queued') when ${f.status}::text is null then true else nc.status=${f.status} end)
   order by case nc.status when 'accepted' then 0 when 'queued' then 1 else 2 end,nc.planned_send_date nulls last,nc.created_at,nc.id
   limit ${nl} offset ${o}`;
  const total=rows.length?Number(rows[0].total_count):0;
  // The daily pace limit in playbooks/outreach/linkedin-outreach-agent.md counts sends over the last 24 hours.
  const sent=await sql`select touch_type,count(*)::int as n from career.network_touch where person_id=${p} and status<>'drafted' and sent_at>now()-interval '24 hours' and touch_type in ('connect_note','first_message') and channel='linkedin' group by touch_type`;
  const sent_last_24h={connect_note:0,first_message:0} as Record<string,number>;for(const s of sent)sent_last_24h[s.touch_type]=s.n;
  // The person's own limit (networking settings), applied to connection requests and to first messages separately.
  const linkedin_daily_limit=(await loadNetworkingSettings(sql,p)).linkedin_daily_limit;
  const remaining_today={connect_note:Math.max(0,linkedin_daily_limit-sent_last_24h.connect_note),first_message:Math.max(0,linkedin_daily_limit-sent_last_24h.first_message)};
  return {status_filter:f.status??(f.contact_id?null:['accepted','queued']),total,limit:nl,offset:o,sent_last_24h,linkedin_daily_limit,remaining_today,
   rows:rows.map(({total_count:_t,...r}:any)=>r)};
 }
 if(name==='check_outreach_message'){
  const r=checkOutreachSent(a);
  let contact:any=null;
  if(a.contact_id!=null){
   const [c]=await sql`select id::text,status,full_name from career.network_contact where id=${normalizeContactId(a.contact_id)}::uuid and person_id=${p}`;
   const refusal=c&&r.stage?outreachStageRefusal(c.status,r.stage):null;
   contact=c?{contact_id:c.id,full_name:c.full_name,status:c.status,can_record:!refusal,...(refusal?{refusal:refusal.code,action:refusal.action}:{})}:{contact_id:a.contact_id,found:false,can_record:false,refusal:'outreach_contact_not_found'};
  }
  const max=r.stage==='followup'?OUTREACH_LIMITS.followup_dm_max:OUTREACH_LIMITS.connection_note_max;
  return {ok:r.ok,errors:r.errors,warnings:r.warnings,stage:r.stage,characters:(r.message||'').length,max_characters:max,contact,
   action:r.ok?(contact&&!contact.can_record?contact.action||'This contact cannot take this message.':'Passes the rules. Send it on LinkedIn exactly as checked, then record_outreach_sent.'):'Rewrite per playbooks/outreach/linkedin-outreach-agent.md and check again. Do not send this text.'};
 }
 if(name==='get_email_contacts'){
  const f=normalizeNetworkContactsRead(a),nl=a.limit||20;
  // Default work set: queued contacts (first email), then first emails at least followup_min_days old with no reply.
  const rows=await sql`
   select nc.id::text as contact_id,nc.full_name,nc.headline as title,nc.company_name,nc.region,nc.segment,nc.source,nc.status,
    nc.metadata->>'email' as email,nc.metadata->>'email_source_url' as email_source_url,nc.metadata->>'role_url' as role_url,nc.metadata->>'location' as location,
    nc.last_touch_at,nc.next_action,nc.notes,nc.metadata->'email_outreach' as email_outreach,
    coalesce((select jsonb_agg(jsonb_build_object('touch_type',x.touch_type,'status',x.status,'sent_at',x.sent_at,'replied_at',x.replied_at,'body',x.body) order by x.created_at desc)
     from (select t.* from career.network_touch t where t.contact_id=nc.id and t.person_id=nc.person_id and t.channel='email' order by t.created_at desc limit 3) x),'[]'::jsonb) as touches,
    case when nc.status='queued' then 'first'
     when nc.status='messaged' and nc.metadata->'email_outreach'->'reply' is null
      and (select count(*) from career.network_touch t where t.contact_id=nc.id and t.person_id=nc.person_id and t.channel='email' and t.status in ('sent','replied'))=1
      and (nc.metadata->'email_outreach'->>'first_sent_at')::timestamptz<=now()-make_interval(days=>${EMAIL_LIMITS.followup_min_days}::int) then 'followup' end as stage,
    count(*) over() as total_count
   from career.network_contact nc
   where nc.person_id=${p} and nc.metadata->>'channel'='email' and (${f.contact_id}::uuid is null or nc.id=${f.contact_id}::uuid)
    and (case when ${f.status}::text is not null then nc.status=${f.status} when ${f.contact_id}::uuid is not null then true
     else nc.status='queued' or (nc.status='messaged' and nc.metadata->'email_outreach'->'reply' is null and (nc.metadata->'email_outreach'->>'first_sent_at')::timestamptz<=now()-make_interval(days=>${EMAIL_LIMITS.followup_min_days}::int)) end)
   order by case nc.status when 'queued' then 0 else 1 end,nc.created_at,nc.id
   limit ${nl} offset ${o}`;
  const [{n:firstToday,networking}]=await sql`select count(*)::int as n,(select config->'networking' from career.person_workspace where person_id=${p}) as networking from career.network_touch where person_id=${p} and channel='email' and touch_type='first_message' and status<>'drafted' and sent_at>now()-interval '24 hours'`;
  return {contract:EMAIL_OUTREACH_CONTRACT,total:rows.length?Number(rows[0].total_count):0,limit:nl,offset:o,first_emails_last_24h:firstToday,first_email_limit:emailDailyLimit(networking),
   rows:rows.map(({total_count:_t,...r}:any)=>r)};
 }
 if(name==='check_email_message'){
  const r=checkEmailMessage(a);
  let contact:any=null;
  if(a.contact_id!=null){
   const [c]=await sql`select id::text,status,full_name,metadata from career.network_contact where id=${normalizeContactId(a.contact_id)}::uuid and person_id=${p}`;
   if(!c)contact={contact_id:a.contact_id,found:false,can_record:false,refusal:'email_contact_not_found'};
   else{
    const sent=await sql`select sent_at from career.network_touch where contact_id=${c.id}::uuid and person_id=${p} and channel='email' and status in ('sent','replied') order by sent_at desc`;
    const refusal=r.stage?emailStageRefusal(c,r.stage,sent,{replied:!!c.metadata?.email_outreach?.reply}):null;
    contact={contact_id:c.id,full_name:c.full_name,email:c.metadata?.email??null,status:c.status,can_record:!refusal,...(refusal?{refusal:refusal.code,action:refusal.action}:{})};
   }
  }
  const [{n:firstToday,networking}]=await sql`select count(*)::int as n,(select config->'networking' from career.person_workspace where person_id=${p}) as networking from career.network_touch where person_id=${p} and channel='email' and touch_type='first_message' and status<>'drafted' and sent_at>now()-interval '24 hours'`;
  return {ok:r.ok,errors:r.errors,warnings:r.warnings,stage:r.stage,subject:r.subject,characters:r.body.length,max_characters:EMAIL_LIMITS.body_max,contact,
   first_emails_remaining_today:Math.max(0,emailDailyLimit(networking)-firstToday),
   action:r.ok?(contact&&!contact.can_record?contact.action||'This contact cannot take this email.':'Passes the rules. Show it to the owner; send only the approved text, then record_email_sent.'):'Rewrite per playbooks/outreach/email-outreach.md and check again. Do not send this text.'};
 }
 if(name==='plan_identity_recovery'){assertUuid(a.job_source_id);const [r]=await sql`select career.plan_identity_recovery(${p},${a.job_source_id}::uuid) as plan`;return r.plan;}
 if(name==='get_dashboard_status') {
  const device=crypto.randomUUID(),h=await hash(device);
  // Exercise the exact deployed dashboard RPC inside a rolled-back transaction.
  let snapshot:any;
  try {await sql.begin(async tx=>{await tx`insert into career.dashboard_device(credential_hash,label,person_ids,role,metadata) values(${h},'MCP snapshot verification',${[p]},'viewer',${tx.json({temporary:true})})`;await tx`insert into career.dashboard_access(person_id,role,active,token_hash,token_label) values(${p},'viewer',true,${h},'MCP snapshot verification')`;const [r]=await tx`select public.applygo_dashboard_snapshot_for_device(${h},${p}) as data`;snapshot=r?.data;throw new Error('ROLLBACK_SNAPSHOT_PROBE');});}catch(e){if(!(e instanceof Error)||e.message!=='ROLLBACK_SNAPSHOT_PROBE')throw e;}
  if(!snapshot)error('dashboard_snapshot_unavailable',503);
  const requested=a.job_ids||[];const visible=new Set((snapshot.recent_jobs||[]).map((j:any)=>j.id));
  return {person_id:p,dashboard_contract_verified:true,jobs:requested.map((id:string)=>({id,visible_in_snapshot:visible.has(id)})),snapshot_keys:Object.keys(snapshot)};
 }
 error('unknown_read');
}
export function normalizeQuestionBankRead(a:any) {
 if(a.status!=null&&!QUESTION_BANK_STATUSES.includes(a.status))throw Object.assign(new Error('invalid_question_bank_status'),{status:400,details:{allowed:QUESTION_BANK_STATUSES}});
 return {status:a.status??'unanswered',include_demographic:a.include_demographic===true};
}
// Application question bank (docs/automation/auto-apply.md#application-question-bank): one jsonb object in
// person_workspace.config, merged under the writer lock, plus a harvest stamp on the job.
export async function recordApplicationQuestions(tx:any,a:any) {
 const h=normalizeHarvest(a);
 const [ws]=await tx`select config->'application_question_bank' as bank from career.person_workspace where person_id=${a.person_id} and active for update`;
 if(!ws)error('person_workspace_inactive',403);
 const now=new Date().toISOString();
 const m=mergeQuestionBank(ws.bank,h,now);
 await tx`update career.person_workspace set config=jsonb_set(coalesce(config,'{}'::jsonb),'{application_question_bank}',${tx.json(m.bank)}::jsonb,true),updated_at=now() where person_id=${a.person_id} and active`;
 const [job]=await tx`update career.job_posting set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||${tx.json({_questions_harvested_at:now,_questions_provider:h.provider,_questions_count:h.questions.length})} where id=${h.job_id}::uuid and person_id=${a.person_id} returning id::text`;
 if(!job)error('job_person_mismatch',403);
 return {person_id:a.person_id,job_id:h.job_id,provider:h.provider,recorded:h.questions.length,new_keys:m.added,updated_keys:m.updated,dropped_keys:m.dropped,bank_size:Object.keys(m.bank.questions).length,harvested_at:now};
}
const ranks:Record<string,number>={planned:0,materials_ready:0,applied:1,response:2,interview:3,offer:4,rejected:5,withdrawn:5};
export function advance(current:string,next:string){if(!(next in ranks))error('invalid_application_state');if((ranks[current]||0)>=5)return current;return (ranks[next]||0)>(ranks[current]||0)?next:current;}
// Database recovery guards become actionable, nonretryable tool errors.
export function mapRecoveryError(e:any):never {
 const message=String(e?.message||'');
 if(message.startsWith('identity_recovery_plan_changed'))error('identity_recovery_plan_changed',409);
 if(message.startsWith('identity_recovery_source_not_found'))error('identity_recovery_source_not_found',404);
 throw e;
}
const iso=(d:any)=>d==null?null:new Date(d).toISOString();
// Lease tokens are the capability to renew or complete; only the lease result carries one.
// last_result keeps each lease's token server-side for matching late or replayed completions; views drop it.
const publicResult=(r:any)=>{const {lease_token:_token,...rest}=r||{};return rest;};
function taskView(t:any,withToken=false){
 return {id:t.id,job_id:t.job_id,status:t.status,provider:t.provider,attempts:t.attempts,max_attempts:APPLICATION_TASK_LIMITS.max_attempts,
  lease_owner:t.lease_owner,...(withToken?{lease_token:t.lease_token}:{}),leased_at:iso(t.leased_at),lease_expires_at:iso(t.lease_expires_at),
  not_before:iso(t.not_before),last_result:publicResult(t.last_result),resume_ref:t.resume_ref,record_ref:t.record_ref,
  application_event_id:t.application_event_id,completed_at:iso(t.completed_at)};
}
const completionView=(t:any)=>({task_id:t.id,job_id:t.job_id,status:t.status,outcome:t.last_result?.outcome??null,attempts:t.attempts,
 max_attempts:APPLICATION_TASK_LIMITS.max_attempts,retry_at:iso(t.not_before),application_event_id:t.application_event_id});
async function lockTask(tx:any,person:string,id:string){
 const [t]=await tx`select t.*,coalesce(t.lease_expires_at<=now(),false) as lease_expired from career.application_task t where t.id=${id}::uuid for update`;
 if(!t||t.person_id!==person)error('application_task_person_mismatch',403);
 return t;
}
// Careful-apply gates (apply-gates.mjs): the facts every gate needs, read in the caller's transaction.
// Candidates are the person's leasable tasks (the same predicate as career.lease_application_task) and,
// for reads, eligible recommended jobs the next lease would queue. History is every submitted
// application (the set_manual_submit rule, so Gmail-recorded ones count) and every live lease. An
// application with no linked job still counts toward the caps; it cannot match a company or title.
// Each application carries its status and rejected_at (the latest rejection event, else updated_at for a
// rejected status, the rule public.applygo_dashboard_pipeline_stats uses), and an older application stays
// in the history while its rejection is inside rejection_cooldown_days.
const PLANNING_STATUSES=['planned','materials_ready','draft','resume_ready','cover_letter_ready'];
// The person's own sent reply on an employer thread (Gmail lifecycle intake reads Sent mail). It never moves the
// application stage; Today treats an application whose latest event is this one as answered.
export const OWNER_REPLIED_EVENT='owner_replied';
export const REJECTION_EVENT_TYPES=['rejected','declined','not_selected','not_selected_by_employer'];
export async function loadApplyGateFacts(db:any,person:string,policy:any,{provider=null,includeUnqueued=false}:{provider?:string|null,includeUnqueued?:boolean}={}){
 const max=APPLICATION_TASK_LIMITS.max_attempts;
 const {gates}=resolveApplyGates(policy);
 const days=Math.max(gates.duplicate_window_days,90);
 const [[window],candidates,history]=await Promise.all([
  db`select now() as now,(date_trunc('day',now() at time zone ${gates.timezone}) at time zone ${gates.timezone}) as day_start,
   ((date_trunc('day',now() at time zone ${gates.timezone})-interval '6 days') at time zone ${gates.timezone}) as week_start`,
  db`select t.id::text as task_id,j.id::text as job_id,j.company,j.company_id::text as company_id,j.title,j.location,j.url,j.job_identity_key,j.fit_score,
    length(btrim(regexp_replace(regexp_replace(coalesce(j.description,''),'<[^>]*>',' ','g'),'[[:space:]]+',' ','g'))) as description_chars,
    j.source_posted_at,j.posted_at,j.first_seen_at,j.discovered_at,
    j.description_snapshot->>'_apply_approved_at' as apply_approved_at,j.description_snapshot->>'_apply_approved_by' as apply_approved_by,
    j.description_snapshot->>'_apply_rejected_at' as apply_rejected_at,
    case when jsonb_typeof(j.description_snapshot->'_apply_block_reason')='string' then j.description_snapshot->>'_apply_block_reason' end as apply_block_reason,
    coalesce(case when jsonb_typeof(j.description_snapshot->'_experience_years_required') in ('number','string') then j.description_snapshot->>'_experience_years_required' end,
     (select d.selection_dimensions->>'experience_years_required' from career.search_candidate_decision d
       where d.job_posting_id=j.id and jsonb_typeof(d.selection_dimensions->'experience_years_required')='number' order by d.created_at desc limit 1)) as experience_years_required
   from career.job_posting j
   left join career.application_task t on t.person_id=j.person_id and t.job_id=j.id
   where j.person_id=${person} and career.application_task_job_eligible(j.id)
     and ((t.id is not null and t.attempts<${max}
           and (t.status='queued' or (t.status in ('captcha_blocked','error') and t.not_before is not null and t.not_before<=now()))
           and (${provider}::text is null or t.provider=${provider}))
          or (t.id is null and ${includeUnqueued}::boolean and ${provider}::text is null))
   -- Owner-approved, not-rejected jobs first: the 200-row window must never hide an approved job
   -- behind higher-fit jobs that are still awaiting approval.
   order by (coalesce(j.description_snapshot->>'_apply_approved_at','')<>'' and coalesce(j.description_snapshot->>'_apply_rejected_at','')='') desc,
    j.fit_score desc nulls last,t.created_at nulls last,t.id,j.id
   limit 200`,
  db`select 'application' as kind,null::text as task_id,a.job_id::text as job_id,j.company,j.company_id::text as company_id,j.title,j.location,j.url,j.job_identity_key,coalesce(a.applied_at,a.created_at) as at,
    a.status,rj.rejected_at
   from career.application a left join career.job_posting j on j.id=a.job_id and j.person_id=a.person_id
   cross join lateral (select coalesce(
     (select max(e.event_at) from career.application_event e where e.application_id=a.id and e.person_id=a.person_id and lower(e.event_type)=any(${REJECTION_EVENT_TYPES}::text[])),
     case when lower(coalesce(a.status,''))='rejected' then a.updated_at end) as rejected_at) rj
   where a.person_id=${person} and (a.applied_at is not null or lower(coalesce(a.status,'')) <> all(${PLANNING_STATUSES}::text[]))
     and (coalesce(a.applied_at,a.created_at)>=now()-make_interval(days=>${days})
          or (${gates.rejection_cooldown_days}::int>0 and rj.rejected_at>=now()-make_interval(days=>${gates.rejection_cooldown_days}::int)))
   union all
   select 'lease',t.id::text,j.id::text,j.company,j.company_id::text,j.title,j.location,j.url,j.job_identity_key,t.leased_at,null::text,null::timestamptz
   from career.application_task t join career.job_posting j on j.id=t.job_id and j.person_id=t.person_id
   where t.person_id=${person} and t.status='leased' and t.lease_expires_at>now()`
 ]);
 return {candidates,history,window};
}
function leaseRefusal(message:string,t:any,action:string):never {
 throw Object.assign(new Error(message),{status:409,details:{task_id:t.id,status:t.status,action}});
}
// The person's job tag list (job-tags.mjs), read from the active search profile.
export async function jobTagDefinitions(db:any,person:string){
 const [p]=await db`select ranking_policy from career.job_search_profile where person_id=${person} and active order by version desc limit 1`;
 return jobTagsFromPolicy(p?.ranking_policy);
}
export async function specialWrite(tx:any,name:string,a:any){
 if(name==='update_job_tags') {
  normalizeJobTagDefinitions(a.job_tags);
  const requested_by=typeof a.requested_by==='string'?a.requested_by.trim():'',rationale=typeof a.rationale==='string'?a.rationale.trim():'';
  if(!requested_by||!rationale||requested_by.length>200||rationale.length>1000)error('owner_change_audit_required');
  // The shared write (job-tags.mjs) also serves the dashboard's Add, Edit and Remove tag.
  return saveJobTags(tx,a.person_id,a.job_tags,{requested_by,rationale,source:`update_job_tags ${a.request_id||''}`.trim()});
 }
 if(name==='set_job_tags') {
  assertUuid(a.job_id);
  const tags=normalizeJobTagAssignment(a.tags,await jobTagDefinitions(tx,a.person_id));
  if(tags==null)error('invalid_job_tags');
  // _tags_checked_at marks the job as checked against the current list (job_tags_recheck).
  const [row]=await tx`update career.job_posting set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||${tx.json({_tags:tags,_tags_checked_at:new Date().toISOString()})}
   where id=${a.job_id}::uuid and person_id=${a.person_id} returning id::text,description_snapshot->'_tags' as tags`;
  if(!row)error('job_person_mismatch',403);
  return {job_id:row.id,tags:row.tags};
 }
 if(name==='update_search_preferences')return updateSearchPreferences(tx,a);
 if(name==='update_hard_filters')return updateHardFilters(tx,a);
 if(name==='update_listing_prefilter')return updateListingPrefilter(tx,a);
 if(name==='update_screening_rules')return updateScreeningRules(tx,a);
 if(name==='update_application_answers')return updateApplicationAnswers(tx,a);
 if(name==='update_auto_apply')return updateAutoApply(tx,a);
 if(name==='record_application_questions')return recordApplicationQuestions(tx,a);
 if(name==='save_career_evidence')return saveCareerEvidence(tx,a);
 if(name==='register_base_resume')return registerBaseResume(tx,a);
 if(name==='save_resume_base')return saveResumeBase(tx,a);
 if(name==='save_resume_tailoring')return saveResumeTailoring(tx,a);
 if(name==='update_person_profile')return updatePersonProfile(tx,a);
 if(name==='save_onboarding_checkpoint')return saveOnboardingCheckpoint(tx,a);
 if(name==='update_networking_settings')return updateNetworkingSettings(tx,a);
 if(name==='save_drive_folders')return saveDriveFolders(tx,a);
 if(name==='record_setup_step')return recordSetupStep(tx,a);
 if(name==='record_install_error')return recordInstallError(tx,a);
 if(name==='resolve_install_error')return resolveInstallError(tx,a);
 if(name==='update_installation_settings')return updateInstallationSettings(tx,a);
 if(name==='update_recommendation_policy')return updateRecommendationPolicy(tx,a);
 if(name==='review_candidates_batch') {
  if(!Array.isArray(a.reviews)||!a.reviews.length||a.reviews.length>50)error('invalid_reviews');
  assertUuid(a.run_id);
  const allowedStages=new Set(['hard_filter','light_screen','deep_review','official_verify']);
  const allowedOutcomes=new Set(['rejected','deferred','recommended']);
  const seen=new Set<string>();
  // Tags are checked against the person's job_tags list before any write (job-tags.mjs).
  const tagDefs=a.reviews.some((r:any)=>r?.selection_dimensions?.tags!=null)?await jobTagDefinitions(tx,a.person_id):[];
  const normalized=a.reviews.map((raw:any)=>{
   if(!raw||typeof raw!=='object'||Array.isArray(raw))error('invalid_review');
   const jobId=raw.job_id;assertUuid(jobId);
   if(seen.has(jobId))error('duplicate_review_job');seen.add(jobId);
   const stage=String(raw.stage||'');if(!allowedStages.has(stage))error('invalid_review_stage');
   const outcome=String(raw.outcome||'');if(!allowedOutcomes.has(outcome))error('invalid_review_outcome');
   const reason=String(raw.reason||'').trim();if(!reason||reason.length>3000)error('invalid_review_reason');
   const given=raw.selection_dimensions&&typeof raw.selection_dimensions==='object'&&!Array.isArray(raw.selection_dimensions)?raw.selection_dimensions:{};
   // fit_score is the contract; selection_dimensions.fit is the shape the decision row stores and
   // reviewers copy back, so it is accepted when fit_score is absent instead of being overwritten with null.
   const rawFit=raw.fit_score??given.fit;
   const fit=rawFit==null?null:Number(rawFit);
   if(fit!=null&&(typeof rawFit==='boolean'||rawFit===''||!Number.isFinite(fit)||fit<0||fit>100))error('invalid_fit_score');
   const resume=normalizeResumeRouting(given);
   const tags=normalizeJobTagAssignment(given.tags,tagDefs);
   const dimensions={...given,...resume,...(tags?{tags}:{})};
   return {jobId,stage,outcome,reason,fit,dimensions,resume,tags};
  });
  for(const key of new Set(normalized.map((r:any)=>r.resume.recommended_resume).filter(Boolean)))await assertResumeKey(tx,a.person_id,key);
  // Missing or unverifiable pay is never a hold (compensation-hold.mjs). Refuse such a review by name, before
  // any write, so the reviewer re-decides those jobs on the remaining gates and resends the batch.
  const payHolds=compensationHolds(normalized);
  if(payHolds.length)throw Object.assign(new Error('compensation_hold_not_allowed'),{status:400,details:{
   job_ids:payHolds.map(x=>x.r.jobId),review_indexes:payHolds.map(x=>x.i),
   action:'A posting with no stated or no verifiable pay passes the compensation gate; only a stated range whose maximum is below the floor fails it. Re-decide these jobs on the other gates (recommend them if nothing else holds them back) and resend the batch with a new request_id; nothing in this batch was written.'}});
  const ids=normalized.map((r:any)=>r.jobId);
  const jobs=await tx`
   select j.id::text,j.job_identity_key,j.status,j.fit_score,
          a.status as application_status
   from career.job_posting j
   left join career.application a on a.person_id=j.person_id and a.job_id=j.id
   where j.person_id=${a.person_id}
     and j.id=any(${ids}::uuid[])
     and j.description_snapshot->>'_ats_ingest_run_id'=${a.run_id}
   for update of j
  `;
  if(jobs.length!==ids.length)error('review_job_not_in_run',409);
  const byId=new Map(jobs.map((j:any)=>[j.id,j]));
  const targets=normalized.map((r:any)=>{
   const job:any=byId.get(r.jobId);
   const applicationProtected=job.application_status && (ranks[job.application_status]||0)>0;
   return applicationProtected?job.status:(r.outcome==='recommended'?'recommended':'shadow_candidate');
  });
  // #1335: job_posting_dashboard_states_require_fit (23514) rejects a recommended row without a
  // fit score. One such review used to abort the whole batch with an anonymous
  // database_validation_failed; refuse it by name, before any write, so the rest can be resent intact.
  const unscored=normalized.map((r:any,i:number)=>({r,i})).filter(({r,i})=>targets[i]==='recommended'&&r.fit==null&&byId.get(r.jobId).fit_score==null);
  if(unscored.length)throw Object.assign(new Error('recommended_review_requires_fit_score'),{status:400,details:{
   job_ids:unscored.map(x=>x.r.jobId),review_indexes:unscored.map(x=>x.i),
   action:'Every recommended review needs fit_score (0-100) unless the job already has one. Add it and resend the same batch with a new request_id; nothing in this batch was written.'}});
  const reviewed:any[]=[];
  for(const [i,r] of normalized.entries()){
   const targetStatus=targets[i];
   const [updated]=await tx`
    update career.job_posting
    set status=${targetStatus},
        fit_score=coalesce(${r.fit},fit_score),
        notes=${r.reason},
        -- A rejected row keeps no copy of the provider payload (the ATS snapshot keeps the original).
        description_snapshot=(case when ${r.outcome==='rejected'} then description_snapshot-'raw_payload' else description_snapshot end)-'_ats_query_context'||${tx.json({
          _ats_pending_review:false,
          _ats_review_run_id:a.run_id,
          _ats_review_stage:r.stage,
          _ats_review_outcome:r.outcome,
          _ats_review_reason:r.reason,
          _ats_reviewed_at:new Date().toISOString(),
          ...(r.resume.recommended_resume?{_recommended_resume:r.resume.recommended_resume}:{}),
          ...(r.resume.resume_reason?{_resume_reason:r.resume.resume_reason}:{}),
          ...(r.tags?{_tags:r.tags,_tags_checked_at:new Date().toISOString()}:{})
        })}
    where id=${r.jobId}::uuid and person_id=${a.person_id}
    returning id::text,status,fit_score,job_identity_key
   `;
   const decision=r.outcome==='recommended'?'selected':'deferred';
   const dimensions={...r.dimensions,outcome:r.outcome,stage:r.stage,fit:r.fit};
   const [d]=await tx`
    insert into career.search_candidate_decision(
      run_id,job_posting_id,candidate_key,decision,selection_rank,
      selection_dimensions,decision_reason,metadata
    ) values (
      ${a.run_id}::uuid,${r.jobId}::uuid,${updated.job_identity_key||r.jobId},${decision},null,
      ${tx.json(dimensions)},${r.reason},
      ${tx.json({stage:r.stage,pending_review:false,review_source:'applygo_review_candidates_batch'})}
    )
    on conflict(run_id,candidate_key) do update set
      job_posting_id=excluded.job_posting_id,
      decision=excluded.decision,
      selection_dimensions=excluded.selection_dimensions,
      decision_reason=excluded.decision_reason,
      metadata=career.search_candidate_decision.metadata||excluded.metadata
    returning id::text,decision
   `;
   reviewed.push({job_id:r.jobId,status:updated.status,fit_score:updated.fit_score,decision:d.decision,outcome:r.outcome,...r.resume,...(r.tags?{tags:r.tags}:{})});
  }
  return {run_id:a.run_id,reviewed_count:reviewed.length,reviewed};
 }
 if(name==='apply_identity_recovery'||name==='rollback_identity_recovery') {
  try {
   if(name==='apply_identity_recovery'){const [r]=await tx`select career.apply_identity_recovery(${a.person_id},${a.job_source_id}::uuid,${a.expected_plan_hash}) as result`;return r.result;}
   assertUuid(a.batch_id);const [r]=await tx`select career.rollback_identity_recovery(${a.person_id},${a.batch_id}::uuid) as result`;return r.result;
  } catch(e:any) {mapRecoveryError(e);}
 }
 if(name==='record_email_checkpoint') {
  if(!a.message_id||!['pending','partial','processed','ignored'].includes(a.status))error('invalid_checkpoint');
  const [row]=await tx`insert into career.mcp_email_checkpoint(person_id,message_id,thread_id,classification,status,evidence) values(${a.person_id},${a.message_id},${a.thread_id||null},${a.classification},${a.status},${tx.json(a.evidence||{})}) on conflict(person_id,message_id) do update set thread_id=coalesce(excluded.thread_id,career.mcp_email_checkpoint.thread_id),classification=excluded.classification,status=case when career.mcp_email_checkpoint.status='processed' then 'processed' else excluded.status end,evidence=career.mcp_email_checkpoint.evidence||excluded.evidence,updated_at=now() returning *`;return {checkpoint:row};
 }
 if(name==='record_lead'){return runControl(tx,{...a,action:'enqueue_worker_issue',fingerprint:`mcp-lead:${a.person_id}:${a.lead_key}`.slice(0,240),issue_type:'inbound_lead',source_worker:'gmail_lifecycle',priority:70,evidence:{...a.evidence,message_id:a.message_id,thread_id:a.thread_id}});}
 if(name==='record_application_event') {
  const next=a.event_type;if(!['applied','response','interview','offer','rejected','withdrawn','assessment_requested','assessment_completed',OWNER_REPLIED_EVENT].includes(next))error('invalid_event_type');
  if(!a.summary||!a.source_external_id||!a.source_type)error('application_evidence_required');
  const [existingEvent]=await tx`select id,job_id::text from career.application_event where person_id=${a.person_id} and source_type=${a.source_type} and source_external_id=${a.source_external_id}`;
  if(existingEvent){if(existingEvent.job_id!==a.job_id)error('event_identity_conflict',409);return {event:existingEvent,deduplicated:true};}
  let [app]=await tx`select * from career.application where person_id=${a.person_id} and job_id=${a.job_id}::uuid order by created_at limit 1 for update`;
  // The person's own reply is not employer evidence: it cannot establish an application.
  if(!app&&next===OWNER_REPLIED_EVENT)error('application_not_found',404);
  if(!app){
   // Reliable later-stage evidence proves an application existed, but does not
   // fabricate the missing submission time. The observed event remains the
   // sole immutable event for this message, so the existing three-part event
   // dedupe key keeps exact retries idempotent without a schema rewrite.
   const appliedAt=next==='applied'?(a.event_at||new Date().toISOString()):null;
   [app]=await tx`insert into career.application(person_id,job_id,status,applied_at,source_channel,notes) values(${a.person_id},${a.job_id}::uuid,'applied',${appliedAt}::timestamptz,${a.source_type},${a.summary}) returning *`;
  }
  const target=next.startsWith('assessment_')||next===OWNER_REPLIED_EVENT?app.status:advance(app.status,next);
  const [updated]=await tx`update career.application set status=${target},applied_at=case when ${next}='applied' then coalesce(applied_at,${a.event_at||new Date().toISOString()}::timestamptz) else applied_at end,updated_at=now() where id=${app.id} returning *`;
  const [event]=await tx`insert into career.application_event(person_id,application_id,job_id,event_type,event_at,source_type,source_external_id,subject,summary,raw_metadata) values(${a.person_id},${app.id},${a.job_id}::uuid,${next},${a.event_at||new Date().toISOString()}::timestamptz,${a.source_type},${a.source_external_id},${a.subject||null},${a.summary},${tx.json(a.raw_metadata||{})}) returning *`;
  // A recorded application means nobody still needs to submit it: drop the manual-submit flag (#1337).
  await tx`update career.job_posting set status=${updated.status},description_snapshot=description_snapshot-${MANUAL_SUBMIT_KEYS}::text[] where id=${a.job_id}::uuid and person_id=${a.person_id}`;
  return {application:updated,event};
 }
 if(name==='set_application_artifacts') {
  const n=normalizeApplicationArtifacts(a);
  // Person-scoped: the application must belong to this person and be confirmed (the dashboard's submitted rule).
  const [app]=await tx`
   select id::text,job_id::text,artifacts from career.application
   where person_id=${a.person_id} and (applied_at is not null or lower(coalesce(status,'')) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))
    and (${n.application_id}::uuid is null or id=${n.application_id}::uuid) and (${n.job_id}::uuid is null or job_id=${n.job_id}::uuid)
   order by coalesce(applied_at,updated_at) desc,id limit 1
   for update
  `;
  if(!app)throw Object.assign(new Error('application_not_found'),{status:404,details:{action:'No confirmed application of this person matches. Record the application first (record_application_event), then retry. Nothing was written.'}});
  const [row]=await tx`
   update career.application
   set artifacts=(coalesce(artifacts,'{}'::jsonb)-${n.remove}::text[])||${tx.json({...n.set,recorded_at:new Date().toISOString()})},updated_at=updated_at
   where id=${app.id}::uuid and person_id=${a.person_id}
   returning id::text,job_id::text,artifacts
  `;
  return {application_id:row.id,job_id:row.job_id,artifacts:row.artifacts,previous_artifacts:app.artifacts||{}};
 }
 if(name==='record_outreach_draft') {
  const r=normalizeOutreachRequest(a);
  const refuse=(message:string,status:number,details:any)=>{throw Object.assign(new Error(message),{status,details:{...details,action:details.action+' Nothing was written.'}});};
  const [c]=await tx`select id::text,status,note_draft,planned_send_date::text as planned_send_date,metadata from career.network_contact where id=${r.contact_id}::uuid and person_id=${a.person_id} for update`;
  if(!c)refuse('outreach_contact_not_found',404,{action:'No network contact of this person has that id.'});
  if(OUTREACH_CLOSED_STATUSES.includes(c.status))refuse('outreach_contact_closed',409,{contact_status:c.status,action:'This contact was ignored, withdrawn or skipped; do not draft outreach for them.'});
  // The connection note is what the person sends with the invite; once invited it is history (network_touch).
  const queued=c.status==='queued';
  if(!queued&&r.draft.connection_note)refuse('outreach_connection_note_already_sent',409,{contact_status:c.status,action:'The connection request was already sent. Pass followup_dm only.'});
  if(queued&&!r.draft.connection_note)refuse('outreach_connection_note_required',400,{action:'A queued contact needs connection_note (at most 300 characters).'});
  if(!queued&&r.planned_send_date)refuse('outreach_planned_send_date_queued_only',409,{contact_status:c.status,action:'planned_send_date applies to queued contacts only.'});
  const prior=c.metadata?.outreach??null,now=new Date().toISOString();
  const outreach={...r.draft,stage:queued?'connection':'followup',warnings:r.warnings.map((w:any)=>w.code),recorded_at:now};
  const replaced=!!(c.note_draft||prior)&&(queued?c.note_draft!==r.draft.connection_note||!!prior:!!prior);
  const patch:any={outreach,...(replaced?{outreach_previous:{note_draft:c.note_draft,outreach:prior,replaced_at:now}}:{})};
  const [row]=await tx`
   update career.network_contact
   set note_draft=case when ${queued}::boolean then ${r.draft.connection_note}::text else note_draft end,
       planned_send_date=coalesce(${r.planned_send_date}::date,planned_send_date),
       metadata=coalesce(metadata,'{}'::jsonb)||${tx.json(patch)},updated_at=now()
   where id=${c.id}::uuid and person_id=${a.person_id}
   returning id::text,status,note_draft,planned_send_date::text as planned_send_date,metadata->'outreach' as outreach
  `;
  return {contact_id:row.id,contact_status:row.status,stage:outreach.stage,note_draft:row.note_draft,planned_send_date:row.planned_send_date,outreach:row.outreach,
   warnings:r.warnings,replaced_previous_draft:replaced,sent:false};
 }
 if(name==='add_network_contact') {
  // Region and segment are checked again against the person's own lists (validate() had no database).
  const n=normalizeNetworkContact(a,{settings:await loadNetworkingSettings(tx,a.person_id)});
  const view=(r:any,existing:boolean)=>({contact_id:r.id,existing,full_name:r.full_name,linkedin_url:r.linkedin_url,headline:r.headline,company_name:r.company_name,
   region:r.region,segment:r.segment,source:r.source,connection_degree:r.connection_degree,contact_status:r.status,
   stage:r.linkedin_url==null?'find_profile':r.status==='queued'?'connection':r.status==='accepted'?'followup':null,planned_send_date:r.planned_send_date,note_draft:r.note_draft});
  // A pending event organizer (added from the organizer page) is deduplicated on name, then filled in with
  // contact_id once the browser agent has found and checked their LinkedIn profile.
  if(!n.linkedin_url){
   const [dup]=await tx`select id::text,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date::text as planned_send_date,note_draft from career.network_contact where person_id=${a.person_id} and source='event_organizer' and linkedin_url is null and lower(full_name)=lower(${n.full_name}) order by created_at limit 1`;
   if(dup)return view(dup,true);
  }
  if(a.contact_id){
   if(!n.linkedin_url||!n.connection_degree)throw Object.assign(new Error('network_contact_rejected'),{status:400,details:{errors:[{code:'profile_required',detail:'filling in a pending contact needs linkedin_url and connection_degree as LinkedIn shows them'}],action:'Nothing was written.'}});
   const [p]=await tx`select id::text,metadata from career.network_contact where id=${a.contact_id}::uuid and person_id=${a.person_id} for update`;
   if(!p||p.metadata?.profile_pending!==true)throw Object.assign(new Error('network_contact_not_pending'),{status:409,details:{action:'Only a pending event organizer (added without a LinkedIn profile) can be filled in. Nothing was written.'}});
  }
  const slug=n.linkedin_url?n.linkedin_url.slice('https://www.linkedin.com/in/'.length,-1).toLowerCase():null;
  // Deduplicate on the profile slug, whatever form an older row's URL was stored in (with or without the trailing slash).
  const [old]=slug?await tx`
   select id::text,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date::text as planned_send_date,note_draft
   from career.network_contact
   where person_id=${a.person_id} and linkedin_url is not null
    and substring(lower(linkedin_url) from 'linkedin[.]com/in/([^/?#]+)')=${slug}
   order by created_at limit 1`:[];
  if(old)return view(old,true);
  if(a.contact_id){
   const [row]=await tx`
    update career.network_contact set linkedin_url=${n.linkedin_url},connection_degree=${n.connection_degree},status=${n.status},
     headline=coalesce(${n.headline},headline),company_name=coalesce(${n.company_name},company_name),updated_at=now(),
     metadata=(metadata-'profile_pending')||${tx.json({profile_found:{at:new Date().toISOString(),request_id:a.request_id,relationship_evidence:n.metadata.contact_add.relationship_evidence}})}
    where id=${a.contact_id}::uuid and person_id=${a.person_id}
    returning id::text,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date::text as planned_send_date,note_draft`;
   return view(row,false);
  }
  const [{n:recent}]=await tx`select count(*)::int as n from career.network_contact where person_id=${a.person_id} and created_at>now()-interval '24 hours' and metadata ? 'contact_add'`;
  if(recent>=NETWORK_CONTACT_LIMITS.adds_per_24h)throw Object.assign(new Error('network_contact_add_limit'),{status:429,details:{added_last_24h:recent,limit:NETWORK_CONTACT_LIMITS.adds_per_24h,
   action:'Enough people were added in the last 24 hours. Stop finding people for now and report the rest to the owner. Nothing was written.'}});
  const [row]=await tx`
   insert into career.network_contact(person_id,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date,notes,metadata)
   values(${a.person_id},${n.full_name},${n.linkedin_url},${n.headline},${n.company_name},${n.region},${n.segment},${n.source},${n.connection_degree},${n.status},${n.planned_send_date}::date,${n.notes},${tx.json({...n.metadata,contact_add:{...n.metadata.contact_add,request_id:a.request_id}})})
   returning id::text,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,planned_send_date::text as planned_send_date,note_draft`;
  return {...view(row,false),added_last_24h:recent+1};
 }
 if(name==='add_email_contact') {
  const n:any=normalizeEmailContact(a,{settings:await loadNetworkingSettings(tx,a.person_id)});
  const view=(r:any,existing:boolean)=>({contact_id:r.id,existing,full_name:r.full_name,email:r.email,email_source_url:r.email_source_url,title:r.headline,company_name:r.company_name,
   region:r.region,segment:r.segment,source:r.source,contact_status:r.status,stage:r.status==='queued'?'first':null});
  const [old]=await tx`select id::text,full_name,headline,company_name,region,segment,source,status,metadata->>'email' as email,metadata->>'email_source_url' as email_source_url from career.network_contact where person_id=${a.person_id} and lower(metadata->>'email')=${n.email} order by created_at limit 1`;
  if(old)return view(old,true);
  const [{n:recent}]=await tx`select count(*)::int as n from career.network_contact where person_id=${a.person_id} and created_at>now()-interval '24 hours' and metadata->>'channel'='email'`;
  if(recent>=EMAIL_LIMITS.adds_per_24h)throw Object.assign(new Error('email_contact_add_limit'),{status:429,details:{added_last_24h:recent,limit:EMAIL_LIMITS.adds_per_24h,
   action:'Enough email contacts were added in the last 24 hours. Stop for now. Nothing was written.'}});
  const [row]=await tx`
   insert into career.network_contact(person_id,full_name,linkedin_url,headline,company_name,region,segment,source,connection_degree,status,notes,metadata)
   values(${a.person_id},${n.full_name},null,${n.title},${n.company_name},${n.region},${n.segment},${'email_'+n.source},null,'queued',${n.notes},${tx.json({...n.metadata,contact_add:{...n.metadata.contact_add,request_id:a.request_id}})})
   returning id::text,full_name,headline,company_name,region,segment,source,status,metadata->>'email' as email,metadata->>'email_source_url' as email_source_url`;
  return {...view(row,false),added_last_24h:recent+1};
 }
 if(name==='record_email_sent') {
  const contact_id=normalizeContactId(a.contact_id);
  const r=normalizeEmailMessage(a);
  const refuse=(message:string,status:number,details:any)=>{throw Object.assign(new Error(message),{status,details:{...details,action:details.action+' Nothing was written.'}});};
  const gmail_message_id=String(a.gmail_message_id).trim(),approved_by=String(a.approved_by).trim().slice(0,120);
  const [c]=await tx`select id::text,status,metadata from career.network_contact where id=${contact_id}::uuid and person_id=${a.person_id} for update`;
  if(!c)refuse('email_contact_not_found',404,{action:'No network contact of this person has that id.'});
  if(c.metadata?.email_outreach?.sent?.some((x:any)=>x.gmail_message_id===gmail_message_id))refuse('email_already_recorded',409,{action:'This Gmail message is already recorded for the contact.'});
  const sent=await tx`select sent_at from career.network_touch where contact_id=${c.id}::uuid and person_id=${a.person_id} and channel='email' and status in ('sent','replied') order by sent_at desc`;
  const refusal=emailStageRefusal(c,r.stage as string,sent,{replied:!!c.metadata?.email_outreach?.reply});
  if(refusal)refuse(refusal.code,refusal.status,{contact_status:c.status,stage:r.stage,action:refusal.action});
  if(r.stage==='first'){
   // The owner's pace: at most email_daily_limit (networking settings, else the default) first emails, whichever contacts they went to.
   const [{n:today,networking}]=await tx`select count(*)::int as n,(select config->'networking' from career.person_workspace where person_id=${a.person_id}) as networking from career.network_touch where person_id=${a.person_id} and channel='email' and touch_type='first_message' and status<>'drafted' and sent_at>now()-interval '24 hours'`;
   const limit=emailDailyLimit(networking);
   if(today>=limit)refuse('email_daily_limit',429,{first_emails_last_24h:today,limit,action:`At most ${limit} first emails per 24 hours (email_daily_limit in the owner's networking settings).`});
  }
  const touchType=r.stage==='first'?'first_message':'check_in',body=`Subject: ${r.subject}\n\n${r.body}`;
  const notes=typeof a.notes==='string'&&a.notes.trim()?a.notes.trim().slice(0,1000):null;
  const [touch]=await tx`
   insert into career.network_touch(person_id,contact_id,touch_type,channel,body,status,sent_at,notes)
   values(${a.person_id},${c.id}::uuid,${touchType},'email',${body},'sent',${r.sent_at}::timestamptz,${notes})
   returning id::text`;
  const prior=c.metadata?.email_outreach||{};
  const entry={stage:r.stage,touch_id:touch.id,sent_at:r.sent_at,gmail_message_id,gmail_thread_id:typeof a.gmail_thread_id==='string'?a.gmail_thread_id.slice(0,200):null,approved_by,subject:r.subject,hook_type:r.record.hook_type,hook_evidence:r.record.hook_evidence,warnings:r.record.warnings};
  const email_outreach={contract:EMAIL_OUTREACH_CONTRACT,...prior,first_sent_at:prior.first_sent_at||r.sent_at,last_sent_at:r.sent_at,gmail_thread_id:prior.gmail_thread_id||entry.gmail_thread_id,sent:[...(prior.sent||[]),entry]};
  const [row]=await tx`
   update career.network_contact
   set status='messaged',last_touch_at=greatest(coalesce(last_touch_at,${r.sent_at}::timestamptz),${r.sent_at}::timestamptz),
       next_action=${r.stage==='first'?'Wait for a reply; one follow-up after 7 days if none':'Wait for a reply; no more workflow emails'},
       metadata=coalesce(metadata,'{}'::jsonb)||${tx.json({email_outreach})},updated_at=now()
   where id=${c.id}::uuid and person_id=${a.person_id}
   returning id::text,status,last_touch_at,metadata->'email_outreach' as email_outreach`;
  return {contact_id:row.id,previous_status:c.status,contact_status:row.status,stage:r.stage,touch_id:touch.id,touch_type:touchType,sent_at:r.sent_at,
   subject:r.subject,warnings:r.warnings,email_outreach:row.email_outreach,recorded:true};
 }
 if(name==='record_email_reply') {
  const r=normalizeEmailReply(a);
  const [c]=await tx`select id::text,status,metadata from career.network_contact where id=${r.contact_id}::uuid and person_id=${a.person_id} for update`;
  if(!c||c.metadata?.channel!=='email')throw Object.assign(new Error('email_contact_not_found'),{status:404,details:{action:'No email contact of this person has that id. Nothing was written.'}});
  if(c.metadata?.email_outreach?.reply?.gmail_message_id===r.gmail_message_id)return {contact_id:c.id,reply:c.metadata.email_outreach.reply,existing:true};
  const [touch]=await tx`select id::text from career.network_touch where contact_id=${c.id}::uuid and person_id=${a.person_id} and channel='email' and status in ('sent','replied') order by sent_at desc limit 1`;
  if(!touch)throw Object.assign(new Error('email_not_started'),{status:409,details:{action:'No sent email is recorded for this contact. Nothing was written.'}});
  await tx`update career.network_touch set status='replied',replied_at=${r.replied_at}::timestamptz,updated_at=now() where id=${touch.id}::uuid and person_id=${a.person_id}`;
  const reply={replied_at:r.replied_at,gmail_message_id:r.gmail_message_id,summary:r.summary,touch_id:touch.id};
  const [row]=await tx`
   update career.network_contact
   set next_action='Reply received: owner answers',last_touch_at=greatest(coalesce(last_touch_at,${r.replied_at}::timestamptz),${r.replied_at}::timestamptz),
       metadata=jsonb_set(coalesce(metadata,'{}'::jsonb),'{email_outreach}',coalesce(metadata->'email_outreach','{}'::jsonb)||${tx.json({reply})}),updated_at=now()
   where id=${c.id}::uuid and person_id=${a.person_id}
   returning id::text,status,next_action`;
  return {contact_id:row.id,contact_status:row.status,next_action:row.next_action,reply,recorded:true};
 }
 if(name==='record_outreach_sent') {
  const r=normalizeOutreachSentRequest(a);
  const refuse=(message:string,status:number,details:any)=>{throw Object.assign(new Error(message),{status,details:{...details,action:details.action+' Nothing was written.'}});};
  const [c]=await tx`select id::text,status,note_draft,connection_degree,metadata from career.network_contact where id=${r.contact_id}::uuid and person_id=${a.person_id} for update`;
  if(!c)refuse('outreach_contact_not_found',404,{action:'No network contact of this person has that id.'});
  if(c.metadata?.profile_pending===true)refuse('outreach_profile_pending',409,{action:'Find and check their LinkedIn profile first, then fill it in with add_network_contact (contact_id, linkedin_url, connection_degree).'});
  const refusal=outreachStageRefusal(c.status,r.stage as string);
  if(refusal)refuse(refusal.code,refusal.status,{contact_status:c.status,stage:r.stage,action:refusal.action});
  const connection=r.stage==='connection',touchType=connection?'connect_note':'first_message';
  // Same touch the dashboard's Mark invited writes (channel defaults to linkedin), with the text actually sent.
  const [touch]=await tx`
   insert into career.network_touch(person_id,contact_id,touch_type,channel,body,status,sent_at,notes)
   values(${a.person_id},${c.id}::uuid,${touchType},'linkedin',${r.message},'sent',${r.sent_at}::timestamptz,${r.notes})
   returning id::text`;
  const prior=c.metadata?.outreach??null;
  // A first message to someone the person was already connected with before ApplyGo (added as 1st-degree) is a reconnect.
  const reconnect=!connection&&isExistingConnection(c);
  const outreach={...r.record,touch_id:touch.id,recorded_at:new Date().toISOString(),...(reconnect?{reconnect:true}:{}),...(r.notes?{notes:r.notes}:{})};
  const patch:any={outreach,...(prior?{outreach_replaced:prior}:{})};
  // connection: queued -> invited like Mark invited; followup: -> messaged like a heads-up. note_draft is the sent note.
  const [row]=await tx`
   update career.network_contact
   set status=case when ${connection}::boolean then 'invited' else 'messaged' end,
       invited_at=case when ${connection}::boolean then ${r.sent_at}::timestamptz else invited_at end,
       note_draft=case when ${connection}::boolean then ${r.message}::text else note_draft end,
       last_touch_at=greatest(coalesce(last_touch_at,${r.sent_at}::timestamptz),${r.sent_at}::timestamptz),
       metadata=coalesce(metadata,'{}'::jsonb)||${tx.json(patch)},updated_at=now()
   where id=${c.id}::uuid and person_id=${a.person_id}
   returning id::text,status,note_draft,invited_at,last_touch_at,metadata->'outreach' as outreach`;
  return {contact_id:row.id,previous_status:c.status,contact_status:row.status,stage:r.stage,touch_id:touch.id,touch_type:touchType,reconnect,
   sent_at:r.sent_at,message:r.message,note_draft:row.note_draft,outreach:row.outreach,warnings:r.warnings,recorded:true};
 }
 if(name==='set_manual_submit') {
  const m:any=normalizeManualSubmit(a);
  assertUuid(a.job_id);
  const [job]=await tx`
   select j.id::text,j.description_snapshot->>'_manual_submit_reason' as previous_reason,
    exists(select 1 from career.application ap where ap.person_id=j.person_id and ap.job_id=j.id
     and (ap.applied_at is not null or lower(coalesce(ap.status,'')) not in ('planned','materials_ready','draft','resume_ready','cover_letter_ready'))) as submitted
   from career.job_posting j where j.id=${a.job_id}::uuid and j.person_id=${a.person_id}
   for update of j
  `;
  if(!job)error('job_person_mismatch',403);
  const previous=job.previous_reason??null;
  if(m.clear){
   await tx`update career.job_posting set description_snapshot=description_snapshot-${MANUAL_SUBMIT_KEYS}::text[] where id=${a.job_id}::uuid and person_id=${a.person_id}`;
   return {job_id:job.id,cleared:true,was_flagged:previous!=null,previous_reason:previous,manual_submit_reason:null,manual_submit_at:null};
  }
  // Same submitted-application rule the dashboard Pipeline panel uses; planning-only rows do not count.
  if(job.submitted)throw Object.assign(new Error('manual_submit_job_already_applied'),{status:409,details:{job_id:job.id,action:'This job already has a submitted application, so nobody needs to submit it. Nothing was written.'}});
  const at=new Date().toISOString();
  const [row]=await tx`
   update career.job_posting
   set description_snapshot=coalesce(description_snapshot,'{}'::jsonb)||${tx.json({_manual_submit_reason:m.reason,_manual_submit_at:at,_manual_submit_code:m.code})}
   where id=${a.job_id}::uuid and person_id=${a.person_id}
   returning id::text,description_snapshot->>'_manual_submit_reason' as manual_submit_reason,description_snapshot->>'_manual_submit_at' as manual_submit_at,description_snapshot->>'_manual_submit_code' as manual_submit_code
  `;
  return {job_id:row.id,cleared:false,manual_submit_reason:row.manual_submit_reason,manual_submit_at:row.manual_submit_at,manual_submit_code:row.manual_submit_code,previous_reason:previous};
 }
 if(name==='lease_application_task') {
  const l=normalizeApplicationTask(name,a);
  const max=APPLICATION_TASK_LIMITS.max_attempts;
  const [w]=await tx`select config->'auto_apply' as policy from career.person_workspace where person_id=${a.person_id} and active`;
  if(w?.policy?.enabled!==true)throw Object.assign(new Error('auto_apply_policy_inactive'),{status:409,details:{action:'The owner has not turned auto-apply on for this person (person_workspace.config.auto_apply.enabled; the owner changes it with update_auto_apply). Nothing was queued or leased.'}});
  const [{recovered}]=await tx`select career.recover_application_task_leases(${a.person_id},${max}) as recovered`;
  const [{enqueued}]=await tx`select career.enqueue_application_tasks(${a.person_id}) as enqueued`;
  // Careful-apply gates: only a task whose job passes every gate is leased; the rest are reported.
  // Serialize this person's leases so concurrent agents cannot both pass a cap or company limit.
  await tx`select pg_advisory_xact_lock(hashtext(${'applygo_apply_lease:'+a.person_id}))`;
  const facts=await loadApplyGateFacts(tx,a.person_id,w.policy,{provider:l.provider});
  const evaluation=evaluateApplyGates({policy:w.policy,...facts});
  const ids=evaluation.decisions.filter((d:any)=>d.eligible&&d.task_id).map((d:any)=>d.task_id);
  let t:any=null;
  if(ids.length){
   // The gated form of career.lease_application_task: the best eligible task, skipping rows another session holds.
   [t]=await tx`
    update career.application_task u
    set status='leased',lease_owner=${l.lease_owner},lease_token=gen_random_uuid(),leased_at=now(),
        lease_expires_at=now()+make_interval(secs=>${l.ttl_seconds}),attempts=u.attempts+1,not_before=null,updated_at=now()
    where u.id=(
     select x.id from career.application_task x
     where x.person_id=${a.person_id} and x.id=any(${ids}::uuid[]) and x.attempts<${max}
       and (x.status='queued' or (x.status in ('captcha_blocked','error') and x.not_before is not null and x.not_before<=now()))
       and career.application_task_job_eligible(x.job_id)
     order by array_position(${ids}::uuid[],x.id) limit 1
     for update skip locked)
    returning u.*
   `;
  }
  if(!t){
   const [next]=await tx`select min(not_before) as at from career.application_task where person_id=${a.person_id} and status in ('captcha_blocked','error') and attempts<${max} and not_before>now()`;
   return {task:null,job:null,recovered,enqueued,next_retry_at:iso(next?.at),blocked_summary:gateSummary(evaluation)};
  }
  const [job]=await tx`
   select id::text,company,title,url,fit_score,description_snapshot->>'_recommended_resume' as recommended_resume,
    description_snapshot->>'_manual_submit_reason' as manual_submit_reason,
    description_snapshot->>'_apply_approved_at' as apply_approved_at,description_snapshot->>'_apply_approved_by' as apply_approved_by
   from career.job_posting where id=${t.job_id} and person_id=${a.person_id}
  `;
  const {daily,weekly}=evaluation.caps;
  return {task:taskView(t,true),job,recovered,enqueued,
   apply_gates:{contract:evaluation.contract,timezone:evaluation.caps.timezone,daily:{...daily,used:daily.used+1,remaining:Math.max(0,daily.remaining-1)},weekly:{...weekly,used:weekly.used+1,remaining:Math.max(0,weekly.remaining-1)}}};
 }
 if(name==='renew_application_task') {
  const r=normalizeApplicationTask(name,a);
  const t=await lockTask(tx,a.person_id,r.task_id);
  if(t.lease_token!==r.lease_token)leaseRefusal('application_task_lease_lost',t,'Another agent holds this task now. Stop working on it; do not submit.');
  if(t.status!=='leased')leaseRefusal('application_task_not_leased',t,'This lease has ended. Stop working on it; do not submit.');
  if(t.lease_expired)leaseRefusal('application_task_lease_expired',t,'The lease expired before this heartbeat. Stop working on it; do not submit.');
  const [row]=await tx`update career.application_task set lease_expires_at=now()+make_interval(secs=>${r.ttl_seconds}),updated_at=now() where id=${t.id} returning *`;
  return {task_id:row.id,status:row.status,attempts:row.attempts,lease_expires_at:iso(row.lease_expires_at)};
 }
 if(name==='complete_application_task') {
  const c=normalizeApplicationTask(name,a);
  const t=await lockTask(tx,a.person_id,c.task_id);
  const sameLease=t.lease_token===c.lease_token;
  const last=t.last_result||{};
  // Replayed completion of this lease under a new request_id: report it, write nothing.
  if(last.event==='completed'&&last.lease_token===c.lease_token){
   if(last.outcome!==c.outcome)throw Object.assign(new Error('application_task_already_completed'),{status:409,details:{task_id:t.id,outcome:last.outcome,action:'This lease was already completed with another outcome. Nothing was written.'}});
   return {...completionView(t),already_completed:true};
  }
  if(t.status==='submitted'){
   if(c.outcome!=='submitted')throw Object.assign(new Error('application_task_already_submitted'),{status:409,details:{task_id:t.id,action:'Another lease already submitted this application. Nothing was written.'}});
   return {...completionView(t),already_completed:true,lease_lost:!sameLease};
  }
  // A real submission is evidence and is never dropped; any other outcome needs the current lease.
  if(!sameLease&&c.outcome!=='submitted')leaseRefusal('application_task_lease_lost',t,'Another agent holds this task now. Nothing was written.');
  const max=APPLICATION_TASK_LIMITS.max_attempts;
  const late=sameLease&&(t.status!=='leased'||t.lease_expired);
  const result:any={event:'completed',outcome:c.outcome,lease_token:c.lease_token,lease_owner:sameLease?t.lease_owner:null,attempt:t.attempts,
   completed_at:new Date().toISOString(),...(c.reason?{reason:c.reason}:{}),...(c.detail?{detail:c.detail}:{}),...(late?{late:true}:{}),...(!sameLease?{lease_lost:true}:{})};
  let extra:any={},eventId:string|null=null,retrySeconds:number|null=null;
  if(c.outcome==='submitted'){
   const recorded:any=await specialWrite(tx,'record_application_event',{person_id:a.person_id,job_id:t.job_id,event_type:'applied',
    event_at:c.event_at||result.completed_at,source_type:'apply_engine',source_external_id:c.source_external_id||`application_task:${t.id}`,
    summary:c.summary||`Submitted by an apply agent through the application task queue (${t.provider}).`,
    raw_metadata:{application_task_id:t.id,provider:t.provider,attempt:t.attempts,lease_owner:result.lease_owner,resume_ref:c.resume_ref,record_ref:c.record_ref}});
   eventId=String(recorded.event.id);
   extra={application:{application_id:recorded.application?.id??null,event_id:eventId,status:recorded.application?.status??null,deduplicated:recorded.deduplicated===true}};
  } else if(c.outcome==='captcha_blocked'||c.outcome==='needs_human'){
   let flag:any;
   try {flag=await specialWrite(tx,'set_manual_submit',{person_id:a.person_id,job_id:t.job_id,reason:c.reason,...(c.detail?{detail:c.detail}:{})});}
   // set_manual_submit refuses before any write, so the transaction is intact; a job applied meanwhile needs no flag.
   catch(e:any){if(e?.message!=='manual_submit_job_already_applied')throw e;flag={skipped:'job_already_applied'};}
   extra={manual_submit:flag};
   if(c.outcome==='captcha_blocked')retrySeconds=APPLICATION_TASK_LIMITS.captcha_retry_hours*3600;
  } else {
   retrySeconds=APPLICATION_TASK_LIMITS.error_backoff_minutes_per_attempt*60*Math.max(1,t.attempts);
  }
  const retryable=retrySeconds!=null&&t.attempts<max;
  const [row]=await tx`
   update career.application_task
   set status=${c.outcome},lease_expires_at=null,
       not_before=case when ${retrySeconds}::int is null then null else now()+make_interval(secs=>${retrySeconds}::int) end,
       last_result=${tx.json(result)},application_event_id=coalesce(${eventId}::uuid,application_event_id),
       resume_ref=coalesce(${c.resume_ref},resume_ref),record_ref=coalesce(${c.record_ref},record_ref),
       completed_at=now(),updated_at=now()
   where id=${t.id} returning *
  `;
  return {...completionView(row),...extra,retryable,exhausted:retrySeconds!=null&&!retryable,...(late?{late_completion:true}:{}),...(!sameLease?{lease_lost:true}:{})};
 }
 error('unknown_write');
}
export async function callTool(name:string,a:any,g:any) {
 // Compatibility for already-connected clients whose tool schemas are cached.
 // The explicit flag invokes the same named operation; it is not a SQL tunnel.
 if(name==='record_search_method' && a?.details?.operation==='ingest_ats_sources') {
  validate(name,a,g);
  if(a.method_key!=='direct_ats_watchlist')error('invalid_ingestion_method');
  // Scope is never inferred: the caller names the exact assigned source IDs.
  if(!Array.isArray(a.details.source_ids)||!a.details.source_ids.length)error('explicit_source_ids_required');
  return callTool('ingest_ats_sources',{person_id:a.person_id,run_id:a.run_id,request_id:a.request_id,source_ids:a.details.source_ids},g);
 }
 // A lead email's receipt key is its Gmail message ID unless the caller names one.
 if(name==='ingest_lead_email'&&a&&typeof a==='object'&&!a.request_id&&typeof a.message_id==='string'&&a.message_id.trim())a={...a,request_id:leadRequestId(a.message_id)};
 const isWrite=validate(name,a,g);
 if(['start_search_run','complete_search_run'].includes(name) && a.summary && typeof a.summary==='object' && 'source_assignment' in a.summary)error('source_assignment_is_server_owned');
 if(['start_search_run','complete_search_run'].includes(name) && a.summary && typeof a.summary==='object' && 'prefilter_policy' in a.summary)error('prefilter_policy_is_server_owned');
 const [person]=await sql`select person_id from career.person_workspace where person_id=${a.person_id} and active`;
 if(!person)error('person_workspace_inactive',403);
 if(!isWrite)return read(name,a,g);
 const inputHash=await hash(canonical(a));
 let fetched:any[]=[];
 if(name==='ingest_ats_sources') {
  const [old]=await sql`select input_hash,result from career.mcp_operation where person_id=${a.person_id} and tool=${name} and request_id=${a.request_id}`;
  if(old){if(old.input_hash!==inputHash)error('request_id_reused_with_different_input',409);return {result:old.result,replayed:true};}
  fetched=await prepareIngestion(sql,a);
 }
 // ATS board resolution: network verification runs before the writer lock. A dry run returns
 // here having only read, so it records no receipt and changes nothing.
 let resolution:any=null;
 if(ATS_RESOLVE_TOOLS.includes(name)) {
  const dry=name==='resolve_company_ats'?a.dry_run===true:a.dry_run!==false;
  if(!dry){
   const [old]=await sql`select input_hash,result from career.mcp_operation where person_id=${a.person_id} and tool=${name} and request_id=${a.request_id}`;
   if(old){if(old.input_hash!==inputHash)error('request_id_reused_with_different_input',409);return {result:old.result,replayed:true};}
  }
  resolution=name==='resolve_company_ats'?await prepareResolveCompany(sql,a):await preparePromoteKnown(sql,a);
  if(dry)return {result:name==='resolve_company_ats'?resolution.preview:promoteDryRun(resolution),replayed:false};
 }
 const done=await sql.begin(async tx=>{
  // Serialize writers across people too: shared companies and repair issues have shared identities.
  // Bound the wait first: a writer that cannot get the lock in 15s fails retryably (55P03) instead of
  // queueing past the function's own time limit while callers retry and add more waiters.
  await tx`set local lock_timeout='15s'`;
  await tx`set local statement_timeout='20s'`;
  await tx`select pg_advisory_xact_lock(hashtextextended('applygo-mcp-writes',0))`;
  const [old]=await tx`select input_hash,result from career.mcp_operation where person_id=${a.person_id} and tool=${name} and request_id=${a.request_id}`;
  if(old){if(old.input_hash!==inputHash)error('request_id_reused_with_different_input',409);return {result:old.result,replayed:true};}
  await assertScope(tx,a);
  if(name==='complete_search_run')a=await prepareCompletion(tx,a);
  if(name==='record_email_checkpoint' && a.status==='processed') {
   const ids=a.evidence?.operation_request_ids;
   if(!Array.isArray(ids)||!ids.length||ids.some((id:any)=>typeof id!=='string'))error('verified_operations_required_for_processed_checkpoint');
   const [{count}]=await tx`select count(distinct request_id)::int as count from career.mcp_operation where person_id=${a.person_id} and request_id=any(${ids}::text[])`;
   if(count!==new Set(ids).size)error('checkpoint_operations_not_committed');
  }
  let leadLink:any=null;
  if(name==='upsert_candidate_decision')await assertResumeKey(tx,a.person_id,a.selection_dimensions?.recommended_resume??null);
  if(name==='upsert_job_posting')await assertResumeKey(tx,a.person_id,a.description_snapshot?._recommended_resume??null);
  if(name==='upsert_job_posting') {
   // Tags given on an upsert follow the same list check as set_job_tags (job-tags.mjs).
   if(a.description_snapshot&&typeof a.description_snapshot==='object'&&Object.hasOwn(a.description_snapshot,'_tags'))
    a={...a,description_snapshot:{...a.description_snapshot,_tags:normalizeJobTagAssignment(a.description_snapshot._tags,await jobTagDefinitions(tx,a.person_id))??[],_tags_checked_at:new Date().toISOString()}};
   const [application]=await tx`select a.status from career.application a join career.job_posting j on j.id=a.job_id where j.person_id=${a.person_id} and ((${a.job_identity_key||null}::text is not null and j.job_identity_key=${a.job_identity_key||null}) or j.url=${a.url||null}) order by a.created_at desc limit 1`;
   if(application && (ranks[application.status]||0)>0 && (a.status||'discovered')!==application.status)error('already_applied_job_cannot_be_downgraded');
   const [prior]=await tx`select id::text,status,source_posted_at,posted_at,url,source,discovered_via,company_id::text,job_source_id::text,external_job_id from career.job_posting where person_id=${a.person_id} and ((${a.job_identity_key||null}::text is not null and job_identity_key=${a.job_identity_key||null}) or url=${a.url||null}) limit 1`;
   if(prior && ['rejected','withdrawn','invalid','duplicate','expired'].includes(prior.status) && a.status!==prior.status)error('excluded_job_cannot_reenter_hopper');
   if(prior?.source_posted_at)a={...a,source_posted_at:new Date(prior.source_posted_at).toISOString()};
   if(prior?.posted_at)a={...a,posted_at:new Date(prior.posted_at).toISOString()};
   // #1367: a manual/Gmail lead whose URL names one supported-ATS requisition is tied to that
   // board's canonical source, so the sweep can confirm it and the dashboard gate can pass.
   const link:any=await planLeadLink(tx,a.person_id,{id:prior?.id||null,url:a.url||prior?.url||null,source:a.source||prior?.source,discovered_via:a.discovered_via||prior?.discovered_via,
    company_id:a.company_id||prior?.company_id||null,job_source_id:a.job_source_id||prior?.job_source_id||null,external_job_id:a.external_job_id||prior?.external_job_id||null});
   if(link.status==='link')a={...a,job_source_id:link.job_source_id,external_job_id:link.external_job_id,company_id:a.company_id||link.company_id,
    description_snapshot:{...(a.description_snapshot||{}),_lead_link:{contract:LEAD_LINK_CONTRACT,provider:link.provider,tenant:link.tenant,method:'upsert_job_posting'}}};
   if(!['not_manual_lead','already_linked'].includes(link.status))leadLink={status:link.status==='link'?'linked':link.status,provider:link.provider||null,tenant:link.tenant||null,external_job_id:link.external_job_id||null,job_source_id:link.job_source_id||null,...(link.duplicate_job_id?{duplicate_job_id:link.duplicate_job_id}:{})};
  }
  const resolveDeps={runControl,requestId:a.request_id};
  let result=name==='resolve_company_ats'?(await persistResolution(tx,a.person_id,resolution.evaluation,resolveDeps)).result:name==='promote_known_ats_boards'?await persistPromoteKnown(tx,a.person_id,resolution,resolveDeps):name==='ingest_ats_sources'?await persistIngestion(tx,a,fetched):name==='ingest_lead_email'?await ingestLeadEmail(tx,a,g,canonical):name==='link_lead_jobs'?await linkLeadJobs(tx,a):controls.some(c=>c.name===name)?await runControl(tx,{...a,action:name}):await specialWrite(tx,name,a);
  if(leadLink)result={...result,lead_link:leadLink};
  // Freeze the run's source scope atomically with run creation.
  if(name==='start_search_run' && a.summary?.ingestion_contract==='ats_ingest_v1')result={...result,...await assignRunSources(tx,result.search_run.id)};
  // Freeze the prefilter policy with a new run only; a resumed sweep keeps its own.
  if(name==='start_search_run' && a.summary?.ingestion_contract==='ats_ingest_v1' && !result.resumed)result={...result,prefilter_policy:await freezePrefilterPolicy(tx,result.search_run.id,a.person_id)};
  await tx`insert into career.mcp_operation(person_id,tool,request_id,input_hash,grant_id,result) values(${a.person_id},${name},${a.request_id},${inputHash},${g.id},${tx.json(result)})`;
  return {result,replayed:false};
 });
 // A résumé upload link is signed after commit, so a replay gets a fresh one and the receipt never stores it.
 if(name==='register_base_resume')return {...done,result:await attachUploadLink(done.result,(k:string)=>(globalThis as any).Deno?.env.get(k))};
 return done;
}
