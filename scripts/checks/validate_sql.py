#!/usr/bin/env python3
"""Validate ApplyGo SQL with PostgreSQL's grammar and baseline invariants."""
from __future__ import annotations

import pathlib
import re
import sys

from pglast import parser

ROOT = pathlib.Path(__file__).resolve().parents[2]
SQL_PATHS = [
    *sorted((ROOT / "neon" / "migrations").glob("*.sql")),
    ROOT / "neon" / "seeds" / "seed.sql",
    ROOT / "neon" / "seeds" / "seed_playbooks.sql",
    *sorted((ROOT / "neon" / "validation").glob("*.sql")),
]
# Every career table the migration chain creates; each must also enable row level security.
EXPECTED_TABLES = {
    "agent_playbook", "application", "application_event", "application_task", "ats_hydration_run",
    "ats_hydration_source_result", "ats_job_snapshot", "ats_provider", "ats_resolution_knowledge",
    "change_log", "claim", "claim_skill", "company", "company_bulk_source",
    "company_investigation_queue", "company_job_source", "computer_resume", "computer_run",
    "computer_worker", "cover_letter", "cover_letter_version", "dashboard_access",
    "dashboard_device", "dashboard_pairing_code", "education", "experience", "fact_issue",
    "identity_recovery_action", "install_error", "interview_story", "job_feedback", "job_keyword",
    "job_observation", "job_posting", "job_requirement", "job_requirement_skill",
    "job_search_profile", "keyword", "keyword_alias", "keyword_evidence", "mcp_authorization",
    "mcp_client", "mcp_code", "mcp_email_checkpoint", "mcp_grant", "mcp_operation", "mcp_setting",
    "meta", "metric", "network_company_search", "network_contact", "network_touch",
    "optimizer_run", "pattern", "person", "person_company_watch", "person_workspace",
    "profile_snapshot", "project", "publication", "requirement_claim", "resume_asset",
    "resume_base", "resume_claim_usage", "resume_keyword_observation", "resume_keyword_usage", "resume_reference",
    "resume_skill_usage", "resume_version", "search_candidate_decision", "search_funnel_metric",
    "search_gap", "search_method", "search_prefilter_decision", "search_run", "search_run_method",
    "search_strategy", "setup_step", "skill", "skill_alias", "source", "strategy_change",
    "worker_issue", "worker_issue_attempt",
}


def main() -> int:
    failed = False
    combined_migrations = "\n".join(p.read_text(encoding="utf-8") for p in SQL_PATHS if "migrations" in p.parts)

    for path in SQL_PATHS:
        if not path.exists():
            print(f"MISSING: {path.relative_to(ROOT)}", file=sys.stderr)
            failed = True
            continue
        try:
            parser.parse_sql(path.read_text(encoding="utf-8"))
            print(f"SQL OK: {path.relative_to(ROOT)}")
        except Exception as exc:
            print(f"SQL ERROR: {path.relative_to(ROOT)}: {exc}", file=sys.stderr)
            failed = True

    # The captured baseline writes CREATE TABLE career."name"; later migrations write
    # create table if not exists career.name. Both forms count.
    created = set(re.findall(r'create\s+table\s+(?:if\s+not\s+exists\s+)?career\."?([a-z_]+)"?', combined_migrations, re.I))
    rls = set(re.findall(r'alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?career\."?([a-z_]+)"?\s+enable\s+row\s+level\s+security', combined_migrations, re.I))

    missing = EXPECTED_TABLES - created
    extra = created - EXPECTED_TABLES
    missing_rls = EXPECTED_TABLES - rls
    if missing or extra or missing_rls:
        print(f"Baseline table mismatch: missing={sorted(missing)} extra={sorted(extra)} rls_missing={sorted(missing_rls)}", file=sys.stderr)
        failed = True
    else:
        print(f"Baseline OK: {len(created)} physical tables, all with RLS statements")

    # The health report must run on Neon (no pg_cron, no Supabase schemas) and expect exactly the
    # tables the migration chain creates.
    health = (ROOT / "neon" / "validation" / "health.sql").read_text(encoding="utf-8")
    health_sql = "\n".join(line.split("--", 1)[0] for line in health.splitlines())
    expected_block = re.search(r"with\s+expected\(name\)\s+as\s+\(values(.*?)\),\s*actual\s+as", health_sql, re.S | re.I)
    health_tables = set(re.findall(r"\('([a-z_]+)'\)", expected_block.group(1))) if expected_block else set()
    retired = re.findall(r"\b(cron|vault|net|supabase_functions)\.[a-z_]+", health_sql, re.I)
    if health_tables != EXPECTED_TABLES or retired:
        print(
            "health.sql mismatch: "
            f"missing={sorted(EXPECTED_TABLES - health_tables)} extra={sorted(health_tables - EXPECTED_TABLES)} "
            f"retired_backend_refs={sorted(set(retired))}",
            file=sys.stderr,
        )
        failed = True
    else:
        print(f"health.sql OK: expects the {len(health_tables)} migration tables, no retired-backend schemas")

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
