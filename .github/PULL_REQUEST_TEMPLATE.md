## Summary

<!-- What changed and why, in a few sentences. Link the issue: "Fixes #123" or "Part of #123". -->

## How I verified it

<!-- The commands you ran and their results, e.g. `npm run build:demo && npm run check` (all pass).
     For UI changes, describe what you checked or attach a screenshot with example data only. -->

## Checklist

- [ ] **No personal data** in any file, test, fixture, commit message or this description (example people `alex` / `blair`, `example.com`, `<your-project-ref>`, `UTC`).
- [ ] `npm run build:demo && npm run check` passes, plus the `.github/workflows/ci.yml` commands that cover what I changed.
- [ ] Database changes are **new** numbered migrations in `neon/migrations/`; no released migration was edited.
- [ ] Backward compatible: existing installations keep working, and any new setting has a safe default.
- [ ] Docs, playbooks (`playbooks/`) and diagrams are updated, or no update is needed.
- [ ] No secrets, tokens or database URLs added; scripts and workflows print counts and opaque IDs only.
