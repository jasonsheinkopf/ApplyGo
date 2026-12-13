---
id: applygo.evidence-capture
version: 1
requires: [applygo.shared]
---

# Capture durable career evidence

This playbook says how to save a career fact so it can be trusted later: with its source, its uncertainty and any correction. Every assistant follows it during onboarding and whenever a new fact comes up in conversation afterwards.

When conversation reveals a durable career fact, project, accomplishment, skill usage, business outcome, publication, external validation, or correction, persist it for the active `{person_id}` rather than relying on chat memory.

## Procedure

1. Identify the entity: education, experience, project, publication, claim, metric, skill, pattern, interview story, or unresolved fact issue.
2. Search for an existing matching record before inserting.
3. Record the narrowest truthful claim. Attach it to the correct experience/project/education/publication when possible.
4. Link evidence-backed skills through `claim_skill`; do not treat a keyword mention alone as proof of skill.
5. Quantitative outcomes go in `metric` with numeric/text value, unit, timeframe, interpretation, and confidence.
6. Preserve provenance through source notes/records and capture the context that established the fact.
7. If new information corrects an older claim, preserve the correction trail in `change_log`/fact issue state instead of silently erasing history.
8. Distinguish completed results from planned/current work.
9. Re-read the affected records and verify identity/person scope before reporting success.

## Confidence and résumé safety

Do not turn inferred or uncertain information into a verified claim. Only claims that are sufficiently supported and truthful should be marked résumé-safe. If a missing metric could materially improve evidence quality, ask one targeted question when the conversation permits; do not pressure the user to manufacture a number.

