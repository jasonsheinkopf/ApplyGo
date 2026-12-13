# Prompt versioning with Langfuse

Question answered: **How can I see every prompt my installation runs on, what changed between versions, and which version is current?**

This is optional. `scripts/prompts/langfuse-sync.mjs` copies each prompt into [Langfuse Prompt Management](https://langfuse.com/docs/prompt-management/overview) as a named entry with numbered versions, and labels the newest version `production`. Git stays the source of truth for the prompts in this repository. Langfuse adds one place to browse and compare every prompt, including private ones that never go into Git.

Nothing in ApplyGo reads a prompt back from Langfuse. Agents read playbooks from the repository and private files from the operator directory (the private folder that operator scripts use; see [fresh operator session](../operator/fresh-session.md)). Skip this page unless you want that history.

## What is versioned

| Langfuse name | Source | What it is |
| --- | --- | --- |
| `applygo/agents/<file>` | `playbooks/<group>/<file>.md` and `playbooks/shared.md` | Playbooks: the instructions for search, intake, outreach, résumé and repair work. |
| `applygo/routines/<file>` | `playbooks/routines/<file>.md` | Routine templates (the scheduled prompts). |
| `applygo/screening/title-triage` | Private operator directory | A small-model prompt that drops postings not worth a full read, if the installation uses one. |
| `applygo/scheduled/<task>` | A saved copy of the task's prompt | The stored prompt of each recurring task. |

Only the first two rows are fixed by the script. Screening rules and discovery filters are not synced: they live in the person's database, where every change bumps the search profile's version and keeps the previous value (`get_screening_rules`, `update_screening_rules`). The names of private prompts come from your manifest; the ones above are a suggested scheme.

Five routines sync under a different name than their file, because the script keeps the names it used before those files moved into `playbooks/routines/`. This keeps each prompt's history in one entry:

| File in `playbooks/routines/` | Langfuse name |
| --- | --- |
| `preamble-shell.md` | `applygo/routines/common` |
| `source-resolution.md` | `applygo/agents/chatgpt/source-resolution` |
| `discovery.md` | `applygo/agents/chatgpt/discovery` |
| `recommendation-qa.md` | `applygo/agents/chatgpt/recommendation-qa` |
| `morning-shortlist.md` | `applygo/agents/chatgpt/morning-shortlist` |

README files are indexes and are not synced.

## What each version records

Every version carries its origin in `config`:

| Field | Meaning |
| --- | --- |
| `source_key` | Where the text came from: a Git commit and path, a key you supply in the manifest, or a hash of the content. |
| `source_time` | When that text was written or captured. |
| `sha256` | A hash of the text. |

The commit message says the same in words, in the form `git <short sha> (<date>): <commit subject>`.

Langfuse's own "created" time is the time of the sync, not the time the prompt was written. For the original date, read `config.source_time` or the commit message.

## How versions are built

- **Repository prompts:** one version per Git commit that changed the file, oldest first. The script follows a file back through renames (`git log --follow`), so versions from before a move keep their original source keys.
- **Private prompts:** one version per manifest entry. Without a `source_key`, a version is keyed by its content hash, so the sync adds a version only when the file changed. Several edits between two syncs appear as one version.
- **Duplicates:** two consecutive identical texts are stored once.

## Syncing

```sh
# Repository prompts (playbooks/): print the plan, then write
node scripts/prompts/langfuse-sync.mjs
node scripts/prompts/langfuse-sync.mjs --apply

# Private prompts, from a manifest kept in the operator directory (never in Git)
node scripts/prompts/langfuse-sync.mjs --manifest "$APPLYGO_OPERATOR_DIR/langfuse-private.json" --apply
```

The script reads `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` from the environment. It never prints them or any prompt text. `--only <prefix>` limits a run to names that start with the prefix.

Running it again is safe: it adds only versions that Langfuse does not have, and the newest version of each prompt gets the `production` label.

A manifest lists one entry per private file:

```json
[{"name": "applygo/scheduled/<task>", "versions": [{"file": "/path/to/operator-dir/<task>-prompt.md"}]}]
```

Each version may also carry `source_key`, `source_time` and `note`. To version a scheduled-task prompt, save its text to a file in the operator directory after you change the task, and list that file.

## When to sync

- After you merge a change to `playbooks/`.
- After you change a private prompt or a scheduled-task prompt.

## What this could enable

These are not built:

- A worker could fetch the `production` version by name instead of reading a local copy, so that a prompt change rolls out, and rolls back, by moving a label.
- A Langfuse trace could link each screening decision to the prompt version that made it. Prompt changes would then be measurable: keep rate, false-keep rate and near-miss counts per version.

## Tests

`node --test scripts/prompts/langfuse-sync.test.mjs` covers naming, version planning, re-run safety, content keys and the production label. It runs as part of `npm run check`.
