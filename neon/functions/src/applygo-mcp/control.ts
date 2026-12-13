// ApplyGo named controls adapted from applygo-agent-control. No request authentication here.
// The MCP dispatcher authorizes and executes these inside one idempotent transaction.
const text = (value: unknown, max = 2000) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}

const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []

const number = (value: unknown, fallback: number | null, min: number, max: number) => {
  if (value == null || value === '') return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
}

const integer = (value: unknown, fallback: number, min: number, max: number) =>
  Math.round(number(value, fallback, min, max) ?? fallback)

const bool = (value: unknown, fallback = false) =>
  typeof value === 'boolean' ? value : fallback

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const uuid = (value: unknown) => {
  const parsed = text(value, 64)
  return uuidPattern.test(parsed) ? parsed : ''
}

const timestamp = (value: unknown) => {
  const parsed = text(value, 80)
  return parsed && Number.isFinite(Date.parse(parsed)) ? parsed : ''
}

const normalizeCompany = (value: unknown) =>
  text(value, 300).toLowerCase().replace(/\s+/g, ' ').trim()

const workerSet = new Set(['optimizer', 'company_discovery', 'job_search', 'ats_investigation', 'operator'])
const runStatusSet = new Set(['completed', 'partial', 'blocked', 'failed'])
const issueStatusSet = new Set(['open', 'in_progress', 'blocked', 'resolved', 'wont_fix'])
const attemptOutcomeSet = new Set(['started', 'progress', 'blocked', 'resolved', 'failed', 'deferred'])
const confidenceSet = new Set(['hypothesis', 'supported', 'verified'])
const decisionSet = new Set(['selected', 'deferred'])
const funnelStageSet = new Set(['retrieved', 'hard_filter', 'light_screen', 'deep_review', 'official_verify', 'recommended','persisted'])
const investigationStatusSet = new Set(['queued', 'investigating', 'promoted', 'rejected', 'deferred'])
const bulkStatusSet = new Set(['queued', 'processing', 'completed', 'blocked'])


export async function runControl(sql: any, body: Record<string, any>) {
const ok = (body: any, _status = 200) => body;
const fail = (message: string, status = 400) => { throw Object.assign(new Error(message), {status}); };
const requirePerson = async (value: unknown) => { const id = text(value,80); const rows=await sql`select id from career.person where id = ${id} limit 1`; return rows.length ? id : ''; };
const action = body.action;
    if (action === 'start_optimizer_run') {
      const personId = await requirePerson(body.person_id)
      const sourceSearchRunId = uuid(body.source_search_run_id)
      if (!personId) return fail('invalid_person')
      const rows = await sql`
        insert into career.optimizer_run (person_id, source_search_run_id, summary)
        values (${personId}, ${sourceSearchRunId || null}::uuid, ${sql.json(object(body.summary))})
        returning id::text, person_id, source_search_run_id::text, started_at, status, summary
      `
      return ok({ optimizer_run: rows[0] }, 201)
    }

    if (action === 'complete_optimizer_run') {
      const runId = uuid(body.run_id)
      const status = text(body.status, 20)
      if (!runId || !runStatusSet.has(status)) return fail('invalid_optimizer_completion')
      const healthScore = number(body.health_score, null, 0, 100)
      const rows = await sql`
        update career.optimizer_run
        set completed_at = now(), status = ${status}, health_score = ${healthScore},
            summary = summary || ${sql.json(object(body.summary))}
        where id = ${runId}::uuid
        returning id::text, person_id, completed_at, status, health_score, summary
      `
      return rows.length ? ok({ optimizer_run: rows[0] }) : fail('optimizer_run_not_found', 404)
    }

    if (action === 'start_search_run') {
      const personId = await requirePerson(body.person_id)
      if (!personId) return fail('invalid_person')
      // A scheduled invocation is a slice of a durable full-watchlist sweep.
      // The MCP writer lock serializes this check with run creation, so two
      // invocations cannot start duplicate production sweeps for one person.
      if (object(body.summary).ingestion_contract === 'ats_ingest_v1') {
        const existing = await sql`
          select id::text, person_id, profile_version, started_at, status, summary
          from career.search_run
          where person_id = ${personId} and status = 'running'
            and summary->>'ingestion_contract' = 'ats_ingest_v1'
            and summary->'source_assignment'->>'api_scope' = 'full_watchlist'
          order by started_at limit 2 for update
        `
        if (existing.length > 1) return fail('multiple_active_ats_sweeps', 409)
        if (existing.length) return ok({ search_run: existing[0], resumed: true })
      }
      const profileVersion = body.profile_version == null ? null : integer(body.profile_version, 1, 1, 100000)
      const rows = await sql`
        insert into career.search_run (person_id, profile_version, summary)
        values (${personId}, ${profileVersion}, ${sql.json(object(body.summary))})
        returning id::text, person_id, profile_version, started_at, status, summary
      `
      return ok({ search_run: rows[0] }, 201)
    }

    if (action === 'complete_search_run') {
      const runId = uuid(body.run_id)
      const status = text(body.status, 20)
      if (!runId || !runStatusSet.has(status)) return fail('invalid_search_completion')
      const rows = await sql`
        update career.search_run
        set completed_at = now(), status = ${status}, summary = summary || ${sql.json(object(body.summary))}
        where id = ${runId}::uuid
        returning id::text, person_id, completed_at, status, summary
      `
      return rows.length ? ok({ search_run: rows[0] }) : fail('search_run_not_found', 404)
    }

    if (action === 'enqueue_worker_issue') {
      const fingerprint = text(body.fingerprint, 240)
      const personRaw = text(body.person_id, 80)
      const personId = personRaw ? await requirePerson(personRaw) : ''
      const issueType = text(body.issue_type, 100)
      const subject = text(body.subject, 300)
      const description = text(body.description, 6000)
      if (!fingerprint || !issueType || !subject || !description) return fail('missing_issue_fields')
      if (personRaw && !personId) return fail('invalid_person')
      const rows = await sql`
        select career.enqueue_worker_issue(
          ${fingerprint}, ${personId || null}, ${issueType}, ${subject}, ${description},
          ${integer(body.priority, 50, 0, 100)}, ${text(body.source_worker, 100) || null},
          ${text(body.entity_type, 100) || null}, ${text(body.entity_key, 300) || null},
          ${sql.json(object(body.evidence))}, ${bool(body.requires_user_input, false)},
          ${text(body.source_run_kind, 100) || null}, ${text(body.source_run_id, 200) || null}
        )::text as id
      `
      const issue = await sql`
        select id::text, fingerprint, person_id, issue_type, subject, description, priority,
               status, requires_user_input, evidence, occurrence_count, attempt_count, last_seen_at
        from career.worker_issue where id = ${rows[0].id}::uuid
      `
      return ok({ issue: issue[0] })
    }

    if (action === 'claim_worker_issue') {
      const fingerprint = text(body.fingerprint, 240)
      const workerKey = text(body.worker_key, 100)
      if (!fingerprint || !workerKey) return fail('missing_claim_fields')
      const rows = await sql`
        update career.worker_issue
        set claimed_by = ${workerKey}, claimed_at = now(), status = 'in_progress', updated_at = now()
        where fingerprint = ${fingerprint}
          and status in ('open','in_progress','blocked')
          and (claimed_at is null or claimed_at < now() - interval '30 minutes' or claimed_by = ${workerKey})
        returning id::text, fingerprint, person_id, priority, status, claimed_by, claimed_at
      `
      return rows.length ? ok({ issue: rows[0] }) : fail('issue_not_claimable', 409)
    }

    if (action === 'record_worker_issue_attempt') {
      const fingerprint = text(body.fingerprint, 240)
      const workerKey = text(body.worker_key, 100)
      const outcome = text(body.outcome, 20) || 'started'
      if (!fingerprint || !workerKey || !attemptOutcomeSet.has(outcome)) return fail('invalid_issue_attempt')
      const rows = await sql`
        insert into career.worker_issue_attempt (issue_id, worker_key, completed_at, outcome, notes, evidence)
        select id, ${workerKey}, case when ${outcome} = 'started' then null else now() end,
               ${outcome}, ${text(body.notes, 5000) || null}, ${sql.json(object(body.evidence))}
        from career.worker_issue where fingerprint = ${fingerprint}
        returning id::text, issue_id::text, worker_key, started_at, completed_at, outcome, notes, evidence
      `
      if (!rows.length) return fail('issue_not_found', 404)
      const nextAttempt = timestamp(body.next_attempt_at)
      await sql`
        update career.worker_issue
        set attempt_count = attempt_count + 1,
            status = case
              when ${outcome} in ('started','progress') then 'in_progress'
              when ${outcome} = 'blocked' then 'blocked'
              when ${outcome} in ('failed','deferred') then 'open'
              when ${outcome} = 'resolved' then 'resolved'
              else status end,
            next_attempt_at = ${nextAttempt || null}::timestamptz,
            resolution = case when ${outcome} = 'resolved' then ${sql.json(object(body.resolution))} else resolution end,
            resolved_at = case when ${outcome} = 'resolved' then now() else resolved_at end,
            claimed_by = case when ${outcome} in ('resolved','failed','deferred','blocked') then null else claimed_by end,
            claimed_at = case when ${outcome} in ('resolved','failed','deferred','blocked') then null else claimed_at end,
            last_seen_at = now(), updated_at = now()
        where fingerprint = ${fingerprint}
      `
      return ok({ attempt: rows[0] }, 201)
    }

    if (action === 'resolve_worker_issue') {
      const fingerprint = text(body.fingerprint, 240)
      if (!fingerprint) return fail('missing_fingerprint')
      const rows = await sql`
        update career.worker_issue
        set status = 'resolved', resolution = ${sql.json(object(body.resolution))},
            evidence = evidence || ${sql.json(object(body.evidence))}, resolved_at = now(),
            last_seen_at = now(), claimed_by = null, claimed_at = null, updated_at = now()
        where fingerprint = ${fingerprint}
        returning id::text, fingerprint, person_id, status, resolution, resolved_at, evidence
      `
      return rows.length ? ok({ issue: rows[0] }) : fail('issue_not_found', 404)
    }

    if (action === 'upsert_ats_knowledge') {
      const key = text(body.knowledge_key, 240)
      const techniqueType = text(body.technique_type, 100)
      const title = text(body.title, 300)
      const guidance = text(body.guidance, 7000)
      const confidence = text(body.confidence, 20) || 'supported'
      if (!key || !techniqueType || !title || !guidance || !confidenceSet.has(confidence)) return fail('invalid_ats_knowledge')
      const rows = await sql`
        insert into career.ats_resolution_knowledge (
          knowledge_key, provider_key, technique_type, title, guidance, applicability,
          examples, evidence, confidence, success_count, failure_count, last_verified_at,
          created_by_worker, active
        ) values (
          ${key}, ${text(body.provider_key, 100) || null}, ${techniqueType}, ${title}, ${guidance},
          ${sql.json(object(body.applicability))}, ${sql.json(array(body.examples))}, ${sql.json(object(body.evidence))},
          ${confidence}, ${integer(body.success_count, 0, 0, 100000)}, ${integer(body.failure_count, 0, 0, 100000)},
          ${timestamp(body.last_verified_at) || null}::timestamptz, ${text(body.created_by_worker, 100) || null}, true
        )
        on conflict (knowledge_key) do update set
          provider_key = coalesce(excluded.provider_key, career.ats_resolution_knowledge.provider_key),
          technique_type = excluded.technique_type, title = excluded.title, guidance = excluded.guidance,
          applicability = career.ats_resolution_knowledge.applicability || excluded.applicability,
          examples = excluded.examples, evidence = career.ats_resolution_knowledge.evidence || excluded.evidence,
          confidence = excluded.confidence,
          success_count = greatest(career.ats_resolution_knowledge.success_count, excluded.success_count),
          failure_count = greatest(career.ats_resolution_knowledge.failure_count, excluded.failure_count),
          last_verified_at = coalesce(excluded.last_verified_at, career.ats_resolution_knowledge.last_verified_at),
          created_by_worker = coalesce(excluded.created_by_worker, career.ats_resolution_knowledge.created_by_worker),
          active = true, updated_at = now()
        returning id::text, knowledge_key, provider_key, technique_type, title, confidence,
                  success_count, failure_count, last_verified_at, updated_at
      `
      return ok({ knowledge: rows[0] })
    }

    if (action === 'upsert_company_watch') {
      const personId = await requirePerson(body.person_id)
      const canonicalName = text(body.canonical_name, 300)
      const normalizedName = normalizeCompany(body.normalized_name || canonicalName)
      if (!personId || !canonicalName || !normalizedName) return fail('invalid_company_watch')
      const companies = await sql`
        insert into career.company (canonical_name, normalized_name, website, active)
        values (${canonicalName}, ${normalizedName}, ${text(body.website, 700) || null}, true)
        on conflict (normalized_name) do update set
          canonical_name = excluded.canonical_name,
          website = coalesce(excluded.website, career.company.website),
          active = true, updated_at = now()
        returning id::text, canonical_name, normalized_name, website
      `
      const companyId = companies[0].id
      const watches = await sql`
        insert into career.person_company_watch (person_id, company_id, priority, reason, active, discovered_via, metadata)
        values (${personId}, ${companyId}::uuid, ${integer(body.priority, 50, 0, 100)},
                ${text(body.reason, 3000) || null}, true, ${text(body.discovered_via, 100) || null},
                ${sql.json(object(body.metadata))})
        on conflict (person_id, company_id) do update set
          priority = greatest(career.person_company_watch.priority, excluded.priority),
          reason = coalesce(excluded.reason, career.person_company_watch.reason), active = true,
          discovered_via = coalesce(excluded.discovered_via, career.person_company_watch.discovered_via),
          metadata = career.person_company_watch.metadata || excluded.metadata, updated_at = now()
        returning person_id, company_id::text, priority, reason, active, discovered_via, metadata
      `
      return ok({ company: companies[0], watch: watches[0] })
    }

    if (action === 'upsert_company_job_source') {
      let companyId = uuid(body.company_id)
      if (!companyId) {
        const normalized = normalizeCompany(body.normalized_name || body.canonical_name)
        if (normalized) {
          const companies = await sql`select id::text from career.company where normalized_name = ${normalized} limit 1`
          companyId = companies[0]?.id || ''
        }
      }
      const providerKey = text(body.provider_key, 100)
      const tenantKey = text(body.tenant_key, 500)
      if (!companyId || !providerKey || !tenantKey) return fail('invalid_company_job_source')
      const rows = await sql`
        insert into career.company_job_source (
          company_id, provider_key, tenant_key, public_jobs_url, api_endpoint_override,
          discovery_method, active, priority, last_verified_at, last_success_at, last_error,
          metadata, retrieval_mode, query_defaults
        ) values (
          ${companyId}::uuid, ${providerKey}, ${tenantKey}, ${text(body.public_jobs_url, 1000) || null},
          ${text(body.api_endpoint_override, 1000) || null}, ${text(body.discovery_method, 120) || null},
          ${body.active === false ? false : true}, ${integer(body.priority, 50, 0, 100)},
          ${timestamp(body.last_verified_at) || null}::timestamptz, ${timestamp(body.last_success_at) || null}::timestamptz,
          ${text(body.last_error, 3000) || null}, ${sql.json(object(body.metadata))},
          ${text(body.retrieval_mode, 80) || 'official_page'}, ${sql.json(object(body.query_defaults))}
        )
        on conflict (company_id, provider_key, tenant_key) do update set
          public_jobs_url = coalesce(excluded.public_jobs_url, career.company_job_source.public_jobs_url),
          api_endpoint_override = coalesce(excluded.api_endpoint_override, career.company_job_source.api_endpoint_override),
          discovery_method = coalesce(excluded.discovery_method, career.company_job_source.discovery_method),
          active = excluded.active, priority = greatest(career.company_job_source.priority, excluded.priority),
          last_verified_at = coalesce(excluded.last_verified_at, career.company_job_source.last_verified_at),
          last_success_at = coalesce(excluded.last_success_at, career.company_job_source.last_success_at),
          last_error = excluded.last_error,
          metadata = career.company_job_source.metadata || excluded.metadata,
          retrieval_mode = excluded.retrieval_mode,
          query_defaults = career.company_job_source.query_defaults || excluded.query_defaults,
          updated_at = now()
        returning id::text, company_id::text, provider_key, tenant_key, public_jobs_url,
                  retrieval_mode, active, priority, last_verified_at, last_success_at, last_error, metadata
      `
      return ok({ source: rows[0] })
    }

    if (action === 'enqueue_company_investigation_batch') {
      const entries = array(body.entries).slice(0, 100)
      if (!entries.length) return fail('missing_entries')
      let inserted = 0
      let valid = 0
      for (const raw of entries) {
        const entry = object(raw)
        const canonicalName = text(entry.canonical_name, 300)
        const normalizedName = normalizeCompany(entry.normalized_name || canonicalName)
        const sourceKind = text(entry.source_kind, 120)
        if (!canonicalName || !normalizedName || !sourceKind) continue
        valid++
        const sourceYear = entry.source_year == null ? null : integer(entry.source_year, 0, 0, 3000)
        const rows = await sql`
          insert into career.company_investigation_queue (
            canonical_name, normalized_name, source_kind, source_name, source_url, source_year,
            source_metadata, status, priority, notes
          ) values (
            ${canonicalName}, ${normalizedName}, ${sourceKind}, ${text(entry.source_name, 500) || null},
            ${text(entry.source_url, 1200) || null}, ${sourceYear}, ${sql.json(object(entry.source_metadata))},
            'queued', ${integer(entry.priority, 50, 0, 100)}, ${text(entry.notes, 3000) || null}
          )
          on conflict do nothing
          returning id::text
        `
        inserted += rows.length
      }
      return ok({ received: entries.length, valid, inserted }, 201)
    }

    if (action === 'update_bulk_source_progress') {
      const sourceId = uuid(body.source_id)
      const status = text(body.status, 20)
      if (!sourceId || (status && !bulkStatusSet.has(status))) return fail('invalid_bulk_source_update')
      const nextPage = body.next_page == null ? null : integer(body.next_page, 1, 1, 1000000)
      const discoveredDelta = integer(body.discovered_company_delta, 0, 0, 1000000)
      const queuedDelta = integer(body.queued_company_delta, 0, 0, 1000000)
      const rows = await sql`
        update career.company_bulk_source
        set status = case when ${status} = '' then status else ${status} end,
            next_page = coalesce(${nextPage}, next_page),
            discovered_company_count = discovered_company_count + ${discoveredDelta},
            queued_company_count = queued_company_count + ${queuedDelta},
            metadata = metadata || ${sql.json(object(body.metadata))},
            updated_at = now()
        where id = ${sourceId}::uuid
        returning id::text, source_name, source_kind, status, total_pages, next_page, pages_per_run,
                  discovered_company_count, queued_company_count, metadata, updated_at
      `
      return rows.length ? ok({ bulk_source: rows[0] }) : fail('bulk_source_not_found', 404)
    }

    if (action === 'transition_company_investigation') {
      const queueId = uuid(body.queue_id)
      const status = text(body.status, 20)
      if (!queueId || !investigationStatusSet.has(status)) return fail('invalid_investigation_transition')
      const score = number(body.relevance_score, null, 0, 100)
      const companyId = uuid(body.company_id)
      const promotedJobSourceId = uuid(body.promoted_job_source_id)
      const relevanceReason = text(body.relevance_reason, 5000)
      const note = text(body.notes, 5000)
      const rows = await sql`
        update career.company_investigation_queue
        set status = ${status},
            relevance_score = coalesce(${score}, relevance_score),
            relevance_reason = coalesce(${relevanceReason || null}, relevance_reason),
            investigated_at = case when ${status} = 'queued' then investigated_at else now() end,
            company_id = coalesce(${companyId || null}::uuid, company_id),
            promoted_job_source_id = coalesce(${promotedJobSourceId || null}::uuid, promoted_job_source_id),
            source_metadata = source_metadata || ${sql.json(object(body.metadata))},
            notes = case
              when ${note} = '' then notes
              when notes is null or notes = '' then ${note}
              else notes || E'\n' || ${note}
            end,
            updated_at = now()
        where id = ${queueId}::uuid
        returning id::text, canonical_name, normalized_name, status, priority, relevance_score,
                  relevance_reason, investigated_at, company_id::text, promoted_job_source_id::text,
                  notes, updated_at
      `
      return rows.length ? ok({ investigation: rows[0] }) : fail('investigation_not_found', 404)
    }

    if (action === 'upsert_job_posting') {
      const personId = await requirePerson(body.person_id)
      const company = text(body.company, 300)
      const title = text(body.title, 500)
      const urlValue = text(body.url, 1200)
      const identityKey = text(body.job_identity_key, 500)
      if (!personId || !company || !title || (!urlValue && !identityKey)) return fail('invalid_job_posting')
      const fitScore = number(body.fit_score, null, 0, 100)
      const companyId = uuid(body.company_id)
      const sourceId = uuid(body.job_source_id)
      const values = {
        location: text(body.location, 500) || null,
        source: text(body.source, 200) || null,
        postedAt: timestamp(body.posted_at) || null,
        salaryMin: number(body.salary_min, null, 0, 10000000),
        salaryMax: number(body.salary_max, null, 0, 10000000),
        salaryCurrency: text(body.salary_currency, 12) || 'USD',
        description: text(body.description, 30000) || null,
        status: text(body.status, 40) || 'discovered',
        notes: text(body.notes, 5000) || null,
        externalJobId: text(body.external_job_id, 500) || null,
        discoveredVia: text(body.discovered_via, 100) || null,
        firstSeen: timestamp(body.first_seen_at) || null,
        lastSeen: timestamp(body.last_seen_at) || null,
        sourcePosted: timestamp(body.source_posted_at) || null,
        sourceUpdated: timestamp(body.source_updated_at) || null,
        freshnessStatus: text(body.freshness_status, 40) || 'unknown',
        freshnessConfidence: number(body.freshness_confidence, null, 0, 1),
        repost: bool(body.repost_suspected, false),
        freshnessNotes: text(body.freshness_notes, 5000) || null,
      }
      let rows
      if (identityKey) {
        rows = await sql`
          insert into career.job_posting (
            person_id, company, title, location, url, source, posted_at, salary_min, salary_max,
            salary_currency, description, description_snapshot, status, fit_score, notes, company_id,
            job_source_id, external_job_id, discovered_via, job_identity_key, first_seen_at, last_seen_at,
            source_posted_at, source_updated_at, freshness_status, freshness_confidence,
            repost_suspected, freshness_notes
          ) values (
            ${personId}, ${company}, ${title}, ${values.location}, ${urlValue || null}, ${values.source},
            ${values.postedAt}::timestamptz, ${values.salaryMin}, ${values.salaryMax}, ${values.salaryCurrency},
            ${values.description}, ${sql.json(object(body.description_snapshot))}, ${values.status}, ${fitScore}, ${values.notes},
            ${companyId || null}::uuid, ${sourceId || null}::uuid, ${values.externalJobId}, ${values.discoveredVia}, ${identityKey},
            coalesce(${values.firstSeen}::timestamptz, now()), coalesce(${values.lastSeen}::timestamptz, now()),
            ${values.sourcePosted}::timestamptz, ${values.sourceUpdated}::timestamptz, ${values.freshnessStatus},
            ${values.freshnessConfidence}, ${values.repost}, ${values.freshnessNotes}
          )
          on conflict (person_id, job_identity_key) where job_identity_key is not null do update set
            company = excluded.company, title = excluded.title, location = coalesce(excluded.location, career.job_posting.location),
            url = coalesce(excluded.url, career.job_posting.url), source = coalesce(excluded.source, career.job_posting.source),
            posted_at = coalesce(excluded.posted_at, career.job_posting.posted_at), salary_min = coalesce(excluded.salary_min, career.job_posting.salary_min),
            salary_max = coalesce(excluded.salary_max, career.job_posting.salary_max), description = coalesce(excluded.description, career.job_posting.description),
            description_snapshot = career.job_posting.description_snapshot || excluded.description_snapshot,
            status = excluded.status, fit_score = coalesce(excluded.fit_score, career.job_posting.fit_score),
            notes = coalesce(excluded.notes, career.job_posting.notes), company_id = coalesce(excluded.company_id, career.job_posting.company_id),
            job_source_id = coalesce(excluded.job_source_id, career.job_posting.job_source_id), external_job_id = coalesce(excluded.external_job_id, career.job_posting.external_job_id),
            discovered_via = coalesce(excluded.discovered_via, career.job_posting.discovered_via), last_seen_at = now(),
            source_posted_at = coalesce(excluded.source_posted_at, career.job_posting.source_posted_at),
            source_updated_at = coalesce(excluded.source_updated_at, career.job_posting.source_updated_at),
            freshness_status = excluded.freshness_status, freshness_confidence = coalesce(excluded.freshness_confidence, career.job_posting.freshness_confidence),
            repost_suspected = excluded.repost_suspected, freshness_notes = coalesce(excluded.freshness_notes, career.job_posting.freshness_notes)
          returning id::text, person_id, company, title, url, status, fit_score, job_identity_key, last_seen_at
        `
      } else {
        rows = await sql`
          insert into career.job_posting (
            person_id, company, title, location, url, source, posted_at, salary_min, salary_max,
            salary_currency, description, description_snapshot, status, fit_score, notes, company_id,
            job_source_id, external_job_id, discovered_via, first_seen_at, last_seen_at,
            source_posted_at, source_updated_at, freshness_status, freshness_confidence,
            repost_suspected, freshness_notes
          ) values (
            ${personId}, ${company}, ${title}, ${values.location}, ${urlValue}, ${values.source},
            ${values.postedAt}::timestamptz, ${values.salaryMin}, ${values.salaryMax}, ${values.salaryCurrency},
            ${values.description}, ${sql.json(object(body.description_snapshot))}, ${values.status}, ${fitScore}, ${values.notes},
            ${companyId || null}::uuid, ${sourceId || null}::uuid, ${values.externalJobId}, ${values.discoveredVia},
            coalesce(${values.firstSeen}::timestamptz, now()), coalesce(${values.lastSeen}::timestamptz, now()),
            ${values.sourcePosted}::timestamptz, ${values.sourceUpdated}::timestamptz, ${values.freshnessStatus},
            ${values.freshnessConfidence}, ${values.repost}, ${values.freshnessNotes}
          )
          on conflict (person_id, url) do update set
            company = excluded.company, title = excluded.title, location = coalesce(excluded.location, career.job_posting.location),
            source = coalesce(excluded.source, career.job_posting.source), posted_at = coalesce(excluded.posted_at, career.job_posting.posted_at),
            salary_min = coalesce(excluded.salary_min, career.job_posting.salary_min), salary_max = coalesce(excluded.salary_max, career.job_posting.salary_max),
            description = coalesce(excluded.description, career.job_posting.description),
            description_snapshot = career.job_posting.description_snapshot || excluded.description_snapshot,
            status = excluded.status, fit_score = coalesce(excluded.fit_score, career.job_posting.fit_score),
            notes = coalesce(excluded.notes, career.job_posting.notes), company_id = coalesce(excluded.company_id, career.job_posting.company_id),
            job_source_id = coalesce(excluded.job_source_id, career.job_posting.job_source_id), external_job_id = coalesce(excluded.external_job_id, career.job_posting.external_job_id),
            discovered_via = coalesce(excluded.discovered_via, career.job_posting.discovered_via), last_seen_at = now(),
            source_posted_at = coalesce(excluded.source_posted_at, career.job_posting.source_posted_at),
            source_updated_at = coalesce(excluded.source_updated_at, career.job_posting.source_updated_at),
            freshness_status = excluded.freshness_status, freshness_confidence = coalesce(excluded.freshness_confidence, career.job_posting.freshness_confidence),
            repost_suspected = excluded.repost_suspected, freshness_notes = coalesce(excluded.freshness_notes, career.job_posting.freshness_notes)
          returning id::text, person_id, company, title, url, status, fit_score, job_identity_key, last_seen_at
        `
      }
      return ok({ job: rows[0] })
    }

    if (action === 'upsert_funnel_metric') {
      const runId = uuid(body.run_id)
      const stage = text(body.stage, 40)
      if (!runId || !funnelStageSet.has(stage)) return fail('invalid_funnel_metric')
      const rows = await sql`
        insert into career.search_funnel_metric (run_id, stage, candidate_count, reason_breakdown, sample_metadata)
        values (${runId}::uuid, ${stage}, ${integer(body.candidate_count, 0, 0, 1000000)},
                ${sql.json(object(body.reason_breakdown))}, ${sql.json(array(body.sample_metadata))})
        on conflict (run_id, stage) do update set
          candidate_count = excluded.candidate_count,
          reason_breakdown = excluded.reason_breakdown,
          sample_metadata = excluded.sample_metadata
        returning id::text, run_id::text, stage, candidate_count, reason_breakdown, sample_metadata
      `
      return ok({ funnel_metric: rows[0] })
    }

    if (action === 'upsert_candidate_decision') {
      const runId = uuid(body.run_id)
      const jobPostingId = uuid(body.job_posting_id)
      const candidateKey = text(body.candidate_key, 600)
      const decision = text(body.decision, 20)
      const selectionRank = body.selection_rank == null ? null : integer(body.selection_rank, 1, 1, 1000000)
      const dimensions = object(body.selection_dimensions)
      if (!runId || !candidateKey || !decisionSet.has(decision) || !Object.keys(dimensions).length) return fail('invalid_candidate_decision')
      const rows = await sql`
        insert into career.search_candidate_decision (
          run_id, job_posting_id, candidate_key, decision, selection_rank,
          selection_dimensions, decision_reason, metadata
        ) values (
          ${runId}::uuid, ${jobPostingId || null}::uuid, ${candidateKey}, ${decision}, ${selectionRank},
          ${sql.json(dimensions)}, ${text(body.decision_reason, 3000) || null}, ${sql.json(object(body.metadata))}
        )
        on conflict (run_id, candidate_key) do update set
          job_posting_id = coalesce(excluded.job_posting_id, career.search_candidate_decision.job_posting_id),
          decision = excluded.decision, selection_rank = excluded.selection_rank,
          selection_dimensions = excluded.selection_dimensions, decision_reason = excluded.decision_reason,
          metadata = career.search_candidate_decision.metadata || excluded.metadata
        returning id::text, run_id::text, job_posting_id::text, candidate_key, decision,
                  selection_rank, selection_dimensions, decision_reason, metadata
      `
      return ok({ candidate_decision: rows[0] })
    }

    if (action === 'record_search_method') {
      const runId = uuid(body.run_id)
      const methodKey = text(body.method_key, 120)
      const sourceId = uuid(body.company_job_source_id)
      if (!runId || !methodKey) return fail('invalid_search_method')
      const existing = await sql`
        select id::text from career.search_run_method
        where run_id = ${runId}::uuid and method_key = ${methodKey}
          and company_job_source_id is not distinct from ${sourceId || null}::uuid
        order by created_at desc limit 1
      `
      let rows
      if (existing.length) {
        rows = await sql`
          update career.search_run_method set
            candidates_seen = ${integer(body.candidates_seen, 0, 0, 1000000)},
            new_jobs = ${integer(body.new_jobs, 0, 0, 1000000)},
            strong_matches = ${integer(body.strong_matches, 0, 0, 1000000)},
            error_count = ${integer(body.error_count, 0, 0, 1000000)},
            details = ${sql.json(object(body.details))}
          where id = ${existing[0].id}::uuid
          returning id::text, run_id::text, method_key, company_job_source_id::text,
                    candidates_seen, new_jobs, strong_matches, error_count, details
        `
      } else {
        rows = await sql`
          insert into career.search_run_method (
            run_id, method_key, company_job_source_id, candidates_seen, new_jobs,
            strong_matches, error_count, details
          )
          select ${runId}::uuid, ${methodKey}, ${sourceId || null}::uuid,
                 ${integer(body.candidates_seen, 0, 0, 1000000)}, ${integer(body.new_jobs, 0, 0, 1000000)},
                 ${integer(body.strong_matches, 0, 0, 1000000)}, ${integer(body.error_count, 0, 0, 1000000)},
                 ${sql.json(object(body.details))}
          where exists (select 1 from career.search_method where method_key = ${methodKey})
          returning id::text, run_id::text, method_key, company_job_source_id::text,
                    candidates_seen, new_jobs, strong_matches, error_count, details
        `
        if (!rows.length) return fail('search_method_not_found', 404)
      }
      return ok({ search_method: rows[0] })
    }


throw new Error('unknown_control');
}
