-- Compiled person-agnostic playbooks for the runtime database.
-- GitHub `playbooks/` files are the version-controlled source; these rows let
-- scheduled workflows load critical rules without depending on GitHub at runtime.
-- neon/migrations/032 brings rows seeded by earlier versions of this file to these values.

insert into career.agent_playbook(key,purpose,version,active,content)
values
(
  'career_system_manifest',
  'Single runtime entry point for ApplyGo identity, canonical state, worker issue queue, ATS resolution knowledge, and workflow handoffs.',
  15,true,
  jsonb_build_object(
    'product','ApplyGo',
    'canonical_store','Neon database applygo_production, schema career',
    'source_repository','GitHub playbooks/ and migrations are the version-controlled source; career.agent_playbook is the runtime mirror',
    'identity_rule','Every person-scoped workflow operates on one explicit person_id.',
    'workspace_store','career.person_workspace',
    'company_watch_store','career.person_company_watch',
    'worker_issue_queue','career.worker_issue',
    'worker_issue_attempts','career.worker_issue_attempt',
    'issue_enqueue_function','career.enqueue_worker_issue',
    'ats_resolution_knowledge','career.ats_resolution_knowledge',
    'queue_rule','All durable search/discovery/optimizer blockers are enqueued with stable fingerprints; optimizer consumes the queue.',
    'ats_learning_rule','Read ATS resolution knowledge before source investigation; company-specific facts belong in company_job_source while reusable techniques belong in ats_resolution_knowledge.',
    'connector_recovery_protocol','Use the ApplyGo connector (MCP tools) first. For one logical transient connector/safety/transport failure, retry progressively narrower/simpler equivalents up to five total attempts; stop immediately on deterministic SQL/schema/constraint errors. If the connector stays unavailable, stop the dependent work and report CONTROL_PATH_BLOCKED with what was tried; there is no second control path. Never guess required canonical state.',
    'instruction_source','playbooks/shared.md'
  )
),
(
  'evidence_capture',
  'Turn conversation discoveries into durable evidence with provenance and uncertainty.',
  3,true,
  jsonb_build_object(
    'workflow',jsonb_build_array(
      'Search for an existing matching record before inserting.',
      'Attach claims to the correct experience/project/education/publication.',
      'Link skills to actual claims/evidence rather than keyword mentions.',
      'Store quantitative outcomes with value, unit, timeframe, interpretation, confidence, and provenance.',
      'Preserve correction history and distinguish completed from planned work.',
      'Re-read affected records before reporting success.'
    ),
    'resume_safety','Only sufficiently supported truthful claims are automatically eligible for resume use.',
    'instruction_source','playbooks/setup/evidence-capture.md'
  )
),
(
  'job_search',
  'Production job discovery and telemetry. Durable blockers are queued for optimizer rather than being lost in prose.',
  24,true,
  jsonb_build_object(
    'workflow',jsonb_build_array('RETRIEVE','HARD_FILTER','LIGHT_SCREEN','DEEP_REVIEW','OFFICIAL_VERIFY','RECOMMEND'),
    'profile_source','career.job_search_profile where person_id={person_id} and active=true',
    'strategy_source','career.search_strategy where person_id={person_id} and active=true',
    'ats_rule','Production ATS scope is a resumable full watched API sweep (frozen_run_assignment_v1, api_scope=full_watchlist). start_search_run resumes the existing active sweep; read get_run for the exact returned ID and use source_coverage.unaccounted_source_ids. Pass explicit assigned IDs, at most eight per call. Evaluate saved pending candidates before fetching more. At execution-budget exhaustion keep the same sweep running for continuation. Never expand the run from get_sources, the global public_api inventory, api_ingestion.source_count, historical candidates, or snapshots. ATS snapshots are observation memory only.',
    'ats_scope',jsonb_build_object(
      'contract','frozen_run_assignment_v1',
      'assignment_source','search_run.summary.source_assignment (server-owned, immutable)',
      'work_set','get_run.source_coverage.unaccounted_source_ids',
      'api_batch_size',0,
      'api_scope','full_watchlist',
      'ingest_call_max_sources',8,
      'completion_universe','assigned sources only; API sources added after start belong to the next sweep',
      'instruction_source','playbooks/search/source-coverage.md'
    ),
    'failure_rule','ATS errors are retrieval telemetry, never proof of zero jobs.',
    'queue_rule','When an unresolved source, hydration, funnel, telemetry, freshness, or connector defect is actionable, enqueue/update career.worker_issue with a stable fingerprint and enough evidence for optimizer.',
    'known_issue_rule','Read relevant open worker issues so source failure is treated as a retrieval condition, never zero jobs.',
    'application_reconciliation',jsonb_build_object(
      'required_each_daily_search',true,
      'source','connected Gmail for the explicit person_id',
      'canonical_contract','playbooks/applications/application-state.md',
      'submission_evidence_rule','Reliable Gmail application/ATS confirmation is sufficient to create or update career.application status=applied and applied_at from the evidence timestamp unless a later lifecycle state already exists.',
      'event_store','career.application_event with source_type=gmail and Gmail message/thread external ID when available',
      'false_positive_rule','Do not treat job alerts, saved-job mail, newsletters, or cold recruiter outreach as submitted applications.',
      'recommendation_rule','Jobs reconciled as already applied are excluded from unapplied recommendations.'
    ),
    'manual_official_source_rotation',jsonb_build_object(
      'coverage_function','career.search_run_official_source_coverage(run_id,80)',
      'batch_size',12,
      'mode','bounded_stalest_first',
      'rule','Each production run must attempt or explicitly defer every source in its frozen manual batch (source_coverage.manual_unaccounted_source_ids). High-priority manual sources outside the batch rotate into later runs and do not make the current run partial.',
      'api_sources','Supported public_api sources are covered only through the run''s frozen ATS assignment via ingest_ats_sources; background hydration does not satisfy it.',
      'defer_rule','A deferred/skipped source must have a persisted reason in search_run_method details.',
      'prohibited','Do not require every high-priority manual source in the entire watch universe to be attempted in one production run.'
    ),
    'fit_score_scale','0-100',
    'fit_score_rule','All candidate fit scores, persisted job_posting.fit_score values, candidate telemetry fit dimensions, rankings, and user-facing scores use one normalized 0-100 scale for every person. Never emit a 0-10 profile-specific scale.',
    'completion_guard','career.search_run_telemetry_ready',
    'connector_recovery_protocol','Use the ApplyGo connector (MCP tools) first. For one logical transient connector/safety/transport failure, retry progressively narrower/simpler equivalents up to five total attempts; stop immediately on deterministic SQL/schema/constraint errors. If the connector stays unavailable, stop the dependent work and report CONTROL_PATH_BLOCKED with what was tried; there is no second control path. Never guess required canonical state.',
    'instruction_source','playbooks/search/production-search.md'
  )
),
(
  'company_discovery',
  'Time-budgeted company-universe expansion: generate a bounded batch, validate it, then spend remaining time resolving official careers/ATS sources and recording reusable techniques.',
  4,true,
  jsonb_build_object(
    'target_work_minutes',10,
    'candidate_batch_target',30,
    'stop_generation_at',30,
    'workflow',jsonb_build_array('GENERATE','REALITY_CHECK','ROLE_EVIDENCE','CLASSIFY_A_B_C','SOURCE_RESOLUTION','QUEUE_UNRESOLVED','LEARN_ATS_TECHNIQUES','GRAPH_EXPAND'),
    'time_rule','Do not stop after finishing one batch or one issue while meaningful work remains and the target work budget has not elapsed; check database clock periodically.',
    'queue_rule','Unresolved source/company blockers go to career.worker_issue with stable fingerprint; material attempts go to worker_issue_attempt.',
    'ats_rule','Read active career.ats_resolution_knowledge + ats_provider + prior issue attempts before investigating. Update knowledge only for reusable techniques.',
    'no_dedicated_ats_resolution',jsonb_build_object(
      'rule','After bounded targeted investigation, verified absence of a dedicated public careers/ATS board is a valid resolved source state, not an eternal ATS blocker.',
      'persistence','Persist career.company_job_source with provider_key=official_site, an employer-controlled URL, retrieval_mode=web_discovery, and metadata documenting dedicated_careers_source_found=false plus evidence/verified_at.',
      'queue_transition','Resolve the ATS/source-resolution issue. If employer relevance still needs work, narrow it to company_qualification instead of repeating ATS discovery.',
      'guard','Never invent a provider or tenant solely to make a source look deterministic.'
    ),
    'freshness_boundary','Historical jobs from any year may teach company/title/source patterns but never become current recommendations unless they independently pass production freshness and hard policy.',
    'connector_recovery_protocol','Use the ApplyGo connector (MCP tools) first. For one logical transient connector/safety/transport failure, retry progressively narrower/simpler equivalents up to five total attempts; stop immediately on deterministic SQL/schema/constraint errors. If the connector stays unavailable, stop the dependent work and report CONTROL_PATH_BLOCKED with what was tried; there is no second control path. Never guess required canonical state.',
    'instruction_source','playbooks/discovery/company-discovery.md'
  )
),
(
  'resume_generation',
  'Evidence-grounded target-specific resume and cover-letter generation with artifact QA.',
  9,true,
  jsonb_build_object(
    'source_of_truth','Live official target job plus canonical person-scoped Career Intelligence evidence. Existing resumes are not factual authority.',
    'preflight',jsonb_build_array('Resolve person workspace.','Re-fetch official posting.','Map Critical/Differentiator/Gap requirements to evidence.','Build exact-vocabulary coverage from supported evidence.'),
    'content_rules',jsonb_build_array('Use one coherent hiring story.','Prefer atomic scan-first bullets.','Use reverse chronology unless clearly labeled grouping improves comprehension.','Never fabricate evidence or disguise a real gap.'),
    'artifact_gate','Editable artifact and delivered PDF must contain the same approved content and pass visual QA.',
    'application_semantics','When invoked by apply, create materials_ready state with applied_at NULL; do not submit or claim submission.',
    'instruction_source','playbooks/applications/resume-generation.md'
  )
),
(
  'search_optimizer',
  'Queue-driven stateful optimizer for search quality, source coverage, and reproducibility; resolves as many eligible issues as useful within a target work budget.',
  14,true,
  jsonb_build_object(
    'target_work_minutes',10,
    'queue_source','career.worker_issue',
    'attempt_source','career.worker_issue_attempt',
    'queue_order','person/shared eligible issues by priority desc then unresolved age; skip requires_user_input unless preparing a question',
    'loop',jsonb_build_array('LOAD_QUEUE','TAKE_HIGHEST_VALUE','ATTEMPT','PERSIST_ATTEMPT','RESOLVE_OR_ADVANCE','CHECK_TIME','CONTINUE'),
    'do_not_stop_rule','Resolving one issue is not completion if time remains and another useful issue is eligible.',
    'new_issue_rule','Any newly discovered durable blocker gets enqueued with stable fingerprint.',
    'ats_knowledge','Read/write career.ats_resolution_knowledge for reusable source-resolution techniques.',
    'hard_policy_boundary',jsonb_build_array('compensation','geography/work eligibility','work-mode rules','freshness policy','explicit seniority','explicit negatives'),
    'connector_recovery_protocol','Use the ApplyGo connector (MCP tools) first. For one logical transient connector/safety/transport failure, retry progressively narrower/simpler equivalents up to five total attempts; stop immediately on deterministic SQL/schema/constraint errors. If the connector stays unavailable, stop the dependent work and report CONTROL_PATH_BLOCKED with what was tried; there is no second control path. Never guess required canonical state.',
    'instruction_source','playbooks/maintenance/optimizer.md'
  )
)
on conflict (key) do update set
  purpose=excluded.purpose,
  version=excluded.version,
  active=excluded.active,
  content=excluded.content,
  updated_at=now();

