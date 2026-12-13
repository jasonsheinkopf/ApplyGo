---
id: applygo.repost-detection
version: 2
requires: [applygo.shared]
parameter: person_id
---

# Cross-ID repost and locale-mirror detection

Search and review workers follow this playbook whenever a posting looks like one ApplyGo has already seen under another ATS ID, URL or location.

ApplyGo must distinguish a genuinely new opening from an employer/title opening republished under a different ATS ID, URL, or location mirror.

Three identities are intentionally separate:

- `career.compute_job_identity_key(...)` / `job_identity_key`: exact stable ATS-ID or URL identity for persistence and observation history.
- `career.compute_job_repost_fingerprint(company_id, company, title, location)` / `repost_fingerprint`: same employer + title + normalized location family across different IDs/URLs.
- `career.compute_job_locale_mirror_fingerprint(company_id, company, title)` / `locale_mirror_fingerprint`: same employer + title family independent of location, used to detect different-location mirrors.

When two rows for the same person have the same non-null `repost_fingerprint` but distinct `job_identity_key` values, set/retain `repost_suspected=true`.

When two rows for the same person have the same non-null `locale_mirror_fingerprint`, distinct `job_identity_key` values, and different normalized locations, set/retain `locale_mirror_suspected=true`.

Both are review flags, not automatic deduplication rules. Employers can legitimately have multiple requisitions with the same title, including in multiple locations.

Before treating either suspect as a newly fresh distinct opening, compare employer-controlled posting evidence, source date semantics, requisition/team details, location, and prior observation history. Preserve original source dates and explain the decision in freshness telemetry.

The database trigger `career.job_posting_set_repost_fingerprint` computes both family fingerprints for new/updated rows, so search workers must not invent incompatible fingerprint schemes.

This contract does not relax freshness policy or any other hard job-search policy.

