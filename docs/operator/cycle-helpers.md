# Operator cycle helpers

Question answered: **Which commands does a review cycle run, in what order, and how are the manual pages, the close and the résumé upload done?**

A review cycle is one pass over a search run: decide the saved candidates, account for the pages no API can read, close the run and attach résumés to recommended jobs. Every command for it is in this repository, and none stores a token in the repository or prints one.

**Who needs this page.** An operator (a person or an agent with a shell) running the daily cycle, usually as the shell form of the Job Search Funnel routine. Read [fresh operator session](fresh-session.md) first; it explains the session and the private files. A connector-only assistant does the same work through ApplyGo tools and does not use these scripts.

A session needs two things: the ApplyGo connection and the Neon connector for storage. The person's screening rules and résumé bases come from their database through the ApplyGo connection, and, for a person who uses Drive (`get_drive_folders`), the Google Drive connector reads a base's master Doc when it changed.

## 1. Session setup

```sh
export APPLYGO_OPERATOR_DIR="$(mktemp -d)/applygo-operator"
node scripts/operator/connect.mjs mint --persons <id,id>     # then run the printed SQL with the Neon connector
node scripts/operator/connect.mjs connect                    # within 5 minutes; then run the deactivation SQL
node scripts/operator/mcp.mjs call get_capabilities '{"person_id":"<id>"}'
```

The MCP client refreshes and rotates tokens itself under a file lock, so there is no token step to repeat.

`decide` reads the person's screening rules with `get_screening_rules`, so each person uses their own. To try a changed pack before saving it, pass it as a local file with `--policy <file>`; save it with `update_screening_rules`.

## 2. Review a run's pending candidates

```sh
node scripts/operator/review-queue.mjs pull --person <id> --run <run_id>
node scripts/operator/review-queue.mjs decide --person <id>
node scripts/operator/keep-recommended.mjs --person <id> --queue "$APPLYGO_OPERATOR_DIR/queue.json" --overrides "$APPLYGO_OPERATOR_DIR/overrides.json"
# read each UNDECIDED job, write decisions into overrides.json, re-run decide until nothing is UNDECIDED
node scripts/operator/review-queue.mjs commit --person <id> --run <run_id>
```

| Step | What happens |
| --- | --- |
| `pull` | Pages the run's pending candidates into `queue.json`. |
| `decide` | Applies `overrides.json`, then the person's screening rules. Writes `decisions.json` and prints one `UNDECIDED` line per job the rules send to a reviewer. With no rules stored it prints `NO_SCREENING_RULES` and every job is `UNDECIDED`. Writes nothing to ApplyGo. |
| `keep-recommended.mjs` | Lists queue rows whose official URL is already a recommended job and adds a "keep recommended" override for each, with the existing fit and notes. Without it, a commit could demote a job that an earlier round recommended. |
| `commit` | Sends the decisions through `review_candidates_batch`, 50 per call, with idempotent request IDs. |

Decisions in `overrides.json` are keyed by the job's ID or its 8-character prefix:

- `"LS:<reason>"` rejects at the light screen; `"HF:<reason>"` rejects at the hard filter.
- `{"stage":"deep_review","outcome":"recommended","fit":<0-100>,"reason":"..."}` recommends. A recommendation is only ever an explicit override, never a screening-rule decision.

Name the deciding gate in every reason ("Requires 6+ years", "Outside the location rule"). The dashboard's Near Misses tab labels held-back jobs from that text.

## 3. Manual official pages and closing the run

When every source has been attempted and every candidate has a decision, one batch remains: the manual official pages. These are company career pages that no API adapter can read, so someone has to open them.

```sh
node scripts/operator/manual-pages.mjs pending --person <id> --run <run_id>      # source IDs still to record
# read each page; write pages.json: [{"source_id":"...","company":"...","candidates_seen":N,"new_jobs":N,"note":"..."}]
# a page you did not read gets "skip_reason" instead (checked_within_24h, bot_protection, renders_client_side, ...)
node scripts/operator/manual-pages.mjs record --person <id> --run <run_id> --pages pages.json
node scripts/operator/run-metrics.mjs --person <id> --run <run_id> --manual-sources <N> --close
```

`run-metrics.mjs` is a dry run without `--record` or `--close`. With `--close` it closes the run as completed only when every guard holds: all assigned sources attempted, nothing in progress, no pending reviews, and a row count equal to the server's candidate count.

Rules that keep the record honest:

- `checked_within_24h` is only for a page whose last **attempted** read is under 24 hours old, not for a page that was itself skipped.
- Never get around bot protection (Cloudflare and similar challenges). Record the page as skipped with the reason.
- Record a job you find on a manual page with `upsert_job_posting` (status and fit in the call). Do not also pass `--manual-recommended` to `run-metrics.mjs` for it, or it is counted twice.
- Clear `overrides.json` after closing. It belongs to one run.

## 4. Résumé upload for a recommended job

The résumé builder writes a PDF locally ([résumé tailoring](../automation/resume-tailoring.md)). The PDF is stored in the Neon object store, reached through the Neon connector, so that no storage key lives in the session.

1. **Build and check.** Save the job's tailoring with `save_resume_tailoring`, run `node apply/resume/cli.mjs build --person <person_id> --job <job_id> --out <dir> --name "<Full Name>"`, then `node apply/resume/cli.mjs qa --pdf <dir>/<file>.pdf`. Look at a rendered page before you store it. Keep the build's `source.base_version`.
2. **Get two links.** Ask the Neon connector for a presigned **upload** URL for `<person_id>/<job_id>/Resume.pdf` in the résumé bucket (content type `application/pdf`, short expiry) and a presigned **download** URL (up to 7 days).
3. **Upload and verify.** `curl -X PUT -H 'Content-Type: application/pdf' --data-binary @<file>.pdf '<upload-url>'`. Then download with the second URL and compare `sha256sum` with the local file.
4. **Record it.** Call `save_resume_tailoring` with the `job_id`, `base_key` and `pdf: {key, sha256, base_version}`. It records the base version and master Doc revision the PDF used and sets the job's `description_snapshot` keys `_resume_pdf_bucket`, `_resume_pdf_key`, `_resume_pdf_sha256`, `_resume_pdf_built_at`, `_resume_base_key`, `_resume_base_version` and `_resume_version_id`. A refusal with `resume_base_changed` means the base was re-synced after the build: rebuild and upload again.

The dashboard signs a link for the stored key on demand. The download URL from step 2 is only for the check in step 3.

## 5. End of session

Run `node scripts/operator/connect.mjs revoke`, then delete `$APPLYGO_OPERATOR_DIR`.

Keep a short run log (what was reviewed, recommended, skipped and why) where the routine says. If it names people, employers or applications, it never goes in the repository.

## Tests

`node --test scripts/operator/cycle-helpers.test.mjs` covers the overlap merge and the manual-page record arguments.
