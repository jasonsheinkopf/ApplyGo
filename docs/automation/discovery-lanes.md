# Discovery and processing lanes

Question answered: **How do I run extra recurring agents that widen the search without duplicating each other or the three core missions?**

A **lane** is an optional scheduled agent task with one narrow job: its own instructions (its contract), its own work queue and its own output. Because no two lanes read the same queue or write the same kind of row, several can run every hour without colliding. This page applies only to an installation that runs scheduled agents; a search works without any lane.

The three core missions in [scheduled missions](scheduled-tasks.md) stay unchanged: Job Search Funnel, Gmail Lifecycle + Leads, and Funnel Repair + ATS Health. Lanes run beside them. The missions' watchdog inspects only the three core tasks, and a lane never creates, pauses or edits a scheduled task.

## Lanes

There are four slots. Three work on the job search through the ApplyGo MCP tools. The fourth improves the repository.

| Suggested minute | Lane | Contract | Reads work from | Writes |
| --- | --- | --- | --- | --- |
| :00 | Discovery: Company Discovery on even UTC hours, Role and Remote Lead Discovery on odd UTC hours | [lane-company-discovery.md](../../playbooks/discovery/lane-company-discovery.md), [lane-role-discovery.md](../../playbooks/discovery/lane-role-discovery.md) | A sector × source-type rotation (even hours); a role-family rotation (odd hours) | New company watches; verified public job-board sources; verified job leads through manual-lead intake; `ats_resolution` worker issues for the rest |
| :10 | ATS Resolution | [lane-ats-resolution.md](../../playbooks/discovery/lane-ats-resolution.md) | `get_issues` rows with `issue_type='ats_resolution'`, then watched companies in `get_sources` with no active `public_api` source | `public_api` sources verified by `resolve_company_ats` (a server-side API check plus Parallel Search), attempts and resolutions, reusable ATS knowledge |
| :20 | Job Processing and QA | [lane-job-processing.md](../../playbooks/search/lane-job-processing.md) | The running sweep's pending candidates (`get_run_ingestion` with `pending_only`), then visible recommended jobs | Candidate reviews; closure or correction of stale or out-of-policy recommendations |
| :30 | Repository Presentation and Docs | [lane-repo-presentation.md](../../playbooks/maintenance/lane-repo-presentation.md) | A focus rotation computed from the UTC clock: front door, intake showcase, how the engine works, accuracy audit, public-readiness audit, new-user walkthrough | One small draft pull request (or one `lane:docs` issue) per run; never runtime data |

An ATS (applicant tracking system) is the hiring software behind an employer's job board. A **source** is one such board that ApplyGo reads through its public API.

**Priority when time is short:** ATS Resolution first, because a connected board is searched on every later sweep; then Discovery; then Job Processing and QA. The repository lane is independent of runtime work.

**The minutes are suggestions.** If an installation's Job Search Funnel also runs at :20, move a lane to :40. Some platforms refuse two scheduled tasks with identical prompts; each lane prompt names a different contract, so they differ.

### Engineering-company-first variant

For a person whose stored strategy targets engineering domains (for example automotive, industrial automation, aerospace, medical devices, engineering software or manufacturing AI), the even-hour Company Discovery run may use [lane-engineering-company-discovery.md](../../playbooks/discovery/lane-engineering-company-discovery.md) instead of the sector rotation.

It finds established engineering employers first, in the person's preferred region order, and narrows large Workday boards with `query_defaults.applied_facets` (`scripts/operator/workday-facets.mjs`). It shares the Discovery slot, so it adds no scheduled task.

## Rules every lane follows

1. **Read the contract every run.** Read `AGENTS.md`, [playbooks/shared.md](../../playbooks/shared.md) and the lane contract from the default branch at the start of each run. The contract is the instruction set; the scheduled prompt only points at it.
2. **Use only the ApplyGo MCP tools for runtime data.** The person's database is the source of truth, and a lane reaches it only through the connector. The scheduled prompt never names the server: the connector's settings hold its URL, so moving the server means reconnecting the connector, not editing the prompt ([deploy the functions](../development/deploy-functions.md)). Never use raw SQL from a lane.
3. **Load policy fresh.** Read hard policy from the database every run (`get_state`, `get_search_preferences`). Never take a person's policy from this repository, an old chat or another person's profile.
4. **Work in a fixed budget.** Do about 10 minutes of useful work, then stop cleanly. Leftover work stays in the lane's queue for the next run.
5. **Make every write repeatable.** Use a stable `request_id`, for example `lane:<lane-key>:<YYYYMMDDHH>:<entity-key>`, so that a retried or overlapping run replays instead of duplicating.
6. **Dedupe before adding.** Check `get_company_context` (normalized name), `get_sources` and `get_jobs` (company, URL, external job ID) first.
7. **Stay in your lane.** Never submit applications, send outreach, start or complete search runs, change schedules or edit task prompts.
8. **Report defects; do not fix them from a lane.** For a code or contract defect, open one GitHub issue as described in [parallel agent work](../development/agent-issues.md) (label `agent:ready` plus the right `lane:` label) and continue with other work. Data work never needs a pull request.
9. **Queue follow-up work.** Unresolved work goes into the worker issue queue with a stable fingerprint (`enqueue_worker_issue`), never into chat-only notes.
10. **End with a short report:** what was added or resolved (with counts), what was queued, and any blocker.

The Repository Presentation and Docs lane is the exception to rules 2, 3, 5, 6 and 9. It never touches runtime data and works only through GitHub pull requests or issues, as its contract says.

## Scheduling a lane

Two lanes already have a ready-made routine (a saved prompt file your assistant runs on a schedule) in [`playbooks/routines/`](../../playbooks/routines/README.md). Prefer those:

| Lane | Routine |
| --- | --- |
| ATS Resolution | [Source Resolution](../../playbooks/routines/source-resolution.md) |
| Role and Remote Lead Discovery, and the engineering-company-first variant | [Discovery](../../playbooks/routines/discovery.md) |

For a lane without a routine, save this prompt in your assistant. Replace `{repository}` with your fork, `{person_id}` with the person (or "each active search-enabled person") and `{contract}` with the lane's contract path:

```text
Use the ApplyGo MCP tools for {person_id}. From the GitHub repository {repository}, read AGENTS.md,
playbooks/shared.md and {contract}, then do one run of that lane exactly as written, for about
10 minutes. Runtime state is the ApplyGo database through the MCP tools only. Report counts at the end.
```

Lane-specific additions:

| Lane | `{contract}` | Add to the prompt |
| --- | --- | --- |
| Company Discovery (even UTC hours) | `playbooks/discovery/lane-company-discovery.md` | "If the current UTC hour is odd, read playbooks/search/manual-lead-intake.md and playbooks/discovery/lane-role-discovery.md and run Role and Remote Lead Discovery instead. Report which lane ran." |
| Job Processing and QA | `playbooks/search/lane-job-processing.md` | "Do not ingest sources or start or complete runs." |
| Repository Presentation and Docs | `playbooks/maintenance/lane-repo-presentation.md` | Drop the first sentence and the runtime sentence. Add: "Deliver one small, verified improvement as a draft pull request, or one lane:docs issue if you cannot push. Do not touch runtime data or repository settings, and never merge." |

## Lead email format

A research task that runs outside ApplyGo (for example an assistant task with no ApplyGo connector) hands companies over by emailing them to the person's Gmail with the subject "These jobs are for ApplyGo". The Gmail mission applies each message with `ingest_lead_email` ([ApplyGo MCP](applygo-mcp.md#lead-email-intake)). That tool adds watches, connects supported boards, queues ATS resolution for the rest and checkpoints the message. Only judgment calls, such as unverified job URLs, go to a reviewer.

The parser reads these prose shapes:

- a bold, numbered or bare company-name line followed by `Careers:`, `ATS:`, `Location:`, `Roles:` and `Pay:` bullets;
- numbered one-line entries;
- `Company:` blocks separated by `---`;
- a digest of direct job URLs with `Posted:` and `Salary:` lines.

Prose drifts, so a sender should also add one machine-readable block. When the block is present and valid, it wins over the prose:

````text
```applygo-leads
{
  "schema": "applygo_leads_v1",
  "companies": [
    {
      "name": "Example Co",
      "careers_url": "https://example.test/careers",
      "board_url": "https://jobs.ashbyhq.com/exampleco",
      "ats": "ashby",
      "location": "San Francisco, CA; hybrid",
      "roles": ["Developer Relations Engineer"],
      "pay": "unverified",
      "notes": "why it fits",
      "jobs": [{"url": "https://jobs.ashbyhq.com/exampleco/<posting-uuid>", "title": "Developer Advocate", "posted": "2026-10-12", "salary": "$150k-$180k"}]
    }
  ]
}
```
````

Field rules:

- `name` is required. Every other field is optional. `job_urls` (an array of strings) is accepted in place of `jobs`.
- `board_url` is the public board root or any job URL on it. It is the only way to name a tenant (the employer's account on the ATS). `ats` is a claim for the resolver, never a tenant: `"ats": "ashby"` with no `board_url` queues ATS resolution.
- Use only facts read from the employer's own pages. Leave out a field when you would have to guess.
- An invalid block (bad JSON or a wrong `schema`) is ignored with a warning, and the prose is parsed instead.
- Name custom forms and other providers in `ats` with a `careers_url`; they go to the ATS Resolution lane.

The parser does not require the block. Whether a sender's prompt emits it is the owner's decision.

### Board URLs the parser recognizes

A `board_url` in one of these forms creates a source directly:

| Provider | URL form |
| --- | --- |
| Greenhouse | `boards.greenhouse.io/<tenant>` or `job-boards.greenhouse.io/<tenant>` |
| Ashby | `jobs.ashbyhq.com/<tenant>` |
| Lever | `jobs.lever.co/<tenant>` |
| Gem | `jobs.gem.com/<tenant>` |
| SmartRecruiters | `jobs.smartrecruiters.com/<tenant>` |
| Workday | `<tenant>.wdN.myworkdayjobs.com/<site>` |
| Dover | `app.dover.com/<Slug>/careers/<uuid>`. A Dover `/apply/` job link alone names no board. |
| Rippling | `ats.rippling.com/<slug>/jobs` |
| Pinpoint | `<tenant>.pinpointhq.com` |
| Manatal | `www.careers-page.com/<slug>` |
| ADP | MyJobs boards `myjobs.adp.com/<domain>/cx`; Workforce Now pages `workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=<guid>` |
| UKG Pro | `/<alias>/JobBoard/<board id>` on `recruiting.ultipro.com`, `recruiting2.ultipro.com` or `<name>.rec.pro.ukg.net` |
| iCIMS | `<portal>.icims.com` (any portal page). A `searchPositionType` in the URL names one company of a shared portal. |
| Dayforce | `jobs.dayforcehcm.com/<locale>/<namespace>/<site>`, for example with the locale `en-US`. Both the namespace and the site code are required. |
| Workable | `apply.workable.com/<slug>/` |
| Jobvite | `jobs.jobvite.com/<slug>` |
| Paylocity | `recruiting.paylocity.com/Recruiting/Jobs/All/<guid>`. A `/Jobs/Details/<id>` job link alone names no board. |
| Paycom | `www.paycomonline.net/v4/ats/web.php/portal/<client key>/career-page`, or `/v4/ats/web.php/jobs?clientkey=<key>` |
| BambooHR | `<sub>.bamboohr.com/careers` |
| JazzHR | `<sub>.applytojob.com/apply` |
| Paycor | `recruitingbypaycor.com/career/CareerHome.action?clientId=<id>` |

A board on the employer's own website is accepted as `board_url` but goes to the ATS Resolution lane first. Any host can serve such a page, so the lane saves it only after `resolve_company_ats` ties the host to the employer:

| Kind | URL form |
| --- | --- |
| WordPress job endpoint | `https://<host>/wp-json/wp/v2/<type>` or `https://<host>/feed/?post_type=<type>` |
| Jibe career site | `https://<host>/api/jobs` |
| SuccessFactors job link | `https://<host>/job/<slug>/<id>-<locale>/` |

## Startup leads from Hacker News and portfolio boards

`scripts/operator/startup-leads.mjs` turns public startup hiring lists into leads. It reads the person's discovery filters from their database with `get_screening_rules`: regular-expression lists `text_any`, `location_any`, `exclude_any` and `exclude_company_any`, plus `getro_networks` and `getro_queries`. They are saved with `update_screening_rules` and never go into Git. `--filters <file>` uses a local file instead. With no filters stored, the script stops and asks for them ([fresh operator session](../operator/fresh-session.md#screening-rules-and-discovery-filters)).

| Command | What it does |
| --- | --- |
| `hn --person <id>` | Reads the monthly "Ask HN: Who is hiring?" thread through the official HN API (`hn.algolia.com/api/v1`), keeps the posts that match the filters, and writes one lead per company with the job board it links. Writes nothing to ApplyGo. |
| `getro --person <id>` | Searches venture-portfolio job boards hosted on Getro (the filters' `getro_networks`, each a fund board's network ID, with each `getro_queries` term) and writes one lead per portfolio company with the board its matching job links to. Writes nothing to ApplyGo. |
| `add --person <id>` | Watches each lead that sits on a supported board and resolves it with `resolve_company_ats`, without a web search. |
| `add --person <id> --search` | Also watches leads that link only their own website and resolves each with one web search. An unresolved one stays an ATS-resolution item. |

`add` never reactivates a company: one that is already actively watched keeps its watch, and one in the catalog without an active watch (for example an owner exclusion) is left alone.

The script does not read job sites whose terms forbid automated collection (Y Combinator's Work at a Startup, Wellfound, Welcome to the Jungle). The person uses those directly.

## Open jobs dataset (ats-scrapers)

The [ats-scrapers](https://github.com/kalil0321/ats-scrapers) project publishes a free daily snapshot of live jobs collected from ATS boards: one Parquet file per provider plus a company directory. [The open jobs dataset](../ats/open-jobs-dataset.md) explains what it is, its licence (code MIT, data CC0) and exactly what ApplyGo reads. It is optional.

ApplyGo uses it in two ways, both through `scripts/operator/startup-leads.mjs`:

- **`jobhive --person <id>`** reads only the needed columns of the provider files ApplyGo can sweep (Greenhouse, Ashby, Lever, Workday, SmartRecruiters, Rippling, Gem, Pinpoint) over HTTP range requests. It applies the person's filters to each job and writes one lead per board that has a matching job and is not yet a source, most matching jobs first. `exclude_company_any` in the filters drops staffing agencies and job aggregators that post on their own boards. `add --person <id> --limit <n>` then watches and resolves the leads as for Hacker News leads.
- **`directory --person <id>`** takes the watched companies that have no `public_api` source, looks each name up in the company directory, and passes the matching board URLs to `resolve_company_ats` as `candidate_urls`, without a web search. The server's identity check decides, so a name match alone never saves a board.

The dataset is a discovery input, never evidence. `resolve_company_ats` verifies every board live and ties it to the employer before it becomes a source, and every job still comes from ApplyGo' own sweep of that board.

The Parquet reader is installed on demand: `npm install --no-save --no-package-lock hyparquet@1.31.2` (Node 22.15 or newer, for zstd).
