---
id: applygo.schema-evolution
version: 1
requires: [applygo.shared]
---

# Controlled schema evolution

This playbook governs changes to the database schema. A developer's assistant follows it whenever a change needs new or altered tables, columns, functions or policies.

ApplyGo may evolve as agents discover new evidence types, ATS metadata, telemetry, relationships, or optimization state. Evolution must remain auditable and reproducible.

## Required workflow

1. Inspect the live schema in the canonical runtime database (Neon `applygo_production`; pass `database_name=applygo_production` to Neon tools), current migrations, functions, views, indexes, RLS, and dependent code before proposing a change.
2. State the concrete problem/evidence that requires schema change and whether the need is global or person-specific.
3. Prefer backward-compatible additions over renames/drops/type narrowing. Reuse existing generalized structures when they model the need cleanly.
4. Implement DDL through a versioned migration; never leave important production DDL as an interactive-only change.
5. Keep migrations free of hard-coded generated IDs and person-specific data unless the migration is explicitly a one-time production data migration and documented as such.
6. Preserve RLS/privilege boundaries and harden SECURITY DEFINER `search_path` values.
7. Update affected runtime code, validation checks, schema documentation, and agent instructions in the same logical change.
8. Test on a safe environment when change risk warrants it; for low-risk idempotent changes, at minimum inspect SQL and verify post-change state.
9. Run the canonical database's security/performance checks after relevant DDL (Supabase advisors cover only Supabase-hosted databases).
10. Record the reason/provenance in commit/migration history and verify the deployed schema before declaring completion.

## Approval boundary

Destructive changes, data-loss risk, weakening RLS/privileges, major identity-model changes, secret/auth changes, or irreversible migrations require explicit user approval before production execution.

