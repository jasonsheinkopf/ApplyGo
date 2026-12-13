# `apply/`: fills in job applications and builds résumés

This folder holds the code that fills in an employer's online application form for you, and the code that builds the one-page résumé PDF sent with it.

It works with the forms of five **ATS**s (applicant tracking systems: the hiring software behind an employer's job board and application form): Greenhouse, Lever, Ashby, Workday and Gem. Nothing in it knows a real person; every answer comes from your own answer sheet, stored in your database.

## When it's used

- **Only for jobs you approved, and only while auto-apply is on.** The Job Search Funnel routine reaches its apply stage when your `auto_apply.enabled` setting is `true`. It then takes only jobs the database hands out as approved by you and passing the apply gates ([routine](../playbooks/routines/job-search-funnel.md), [apply gates](../docs/automation/auto-apply.md#apply-gates)).
- It runs where your AI assistant has a command line, Node.js and a browser (for example a Claude Code session). It does not run in the dashboard, in GitHub Actions or in a chat-only assistant.
- **The résumé builder** (`resume/`) also runs when you move a near miss to Jobs on the dashboard: the routine builds a tailored résumé for it. Building a résumé is never approval to apply.
- **In CI**, the tests run against local practice pages that imitate the forms, with made-up data. CI never opens a real employer site.

## How one application goes

```mermaid
flowchart LR
  A["Answer sheet + job details"] --> R{"Résumé check passes?"}
  R -->|"no, on submit"| H1["needs_human: resume_qa_failed"]
  R -->|yes| F["Form filler opens the form"]
  F --> P["Site adapter fills it: Greenhouse, Lever, Ashby, Workday or Gem"]
  P --> V{"CAPTCHA or other human check?"}
  V -->|yes| H2["captcha_blocked or needs_human"]
  V -->|no| S{"Submit asked for?"}
  S -->|no| D["dry_run_complete: filled, screenshot, not sent"]
  S -->|yes| C{"Confirmation page seen?"}
  C -->|yes| OK["submitted"]
  C -->|no| U["needs_human: unconfirmed_submission"]
```

It **never solves or works around a CAPTCHA** (a "prove you are human" test) and never answers "are you human" questions; it stops and reports instead. A required field it cannot answer stops the run as `needs_human: missing_required`. Only `submitted` counts as applied.

## What's inside

| Path | What it is |
| --- | --- |
| `index.mjs` | The engine: `runApplication()` runs the steps above and always returns one result with a status. |
| `cli.mjs` | Command-line entry: `node apply/cli.mjs --spec job.json --answers answers.json [--submit]`. Without `--submit` it is a dry run. |
| `vault-cli.mjs` | Maintenance for the account vault: list stored sites, or move old plain-text accounts into the vault. It never prints a password or email. |
| `lib/answers.mjs` | Checks the answer sheet and picks the answer for each question. |
| `lib/fill.mjs`, `lib/discovery.mjs` | Find the fields on a form and fill them. |
| `lib/safety.mjs` | Hides secrets in logs, spots trap fields, and recognizes CAPTCHAs and human checks. |
| `lib/verification.mjs`, `lib/hooks.mjs` | Match an emailed security code or link to the right application; define how codes and stored accounts are handed in. |
| `lib/vault.mjs` | Encrypted local store for the site accounts some ATSs (such as Workday) require. The key comes from the environment variable `APPLYGO_APPLY_VAULT_KEY` or the computer's keyring, never from the repository. |
| `providers/` | One adapter per ATS (`greenhouse`, `lever`, `ashby`, `workday`, `gem`) that knows that site's form quirks. |
| `resume/` | The résumé builder: turns your résumé base (read from your database; synced from its master Google Doc when you use Drive) and a per-job tailoring entry into a one-page PDF in one fixed template, fact-checks new wording against your profile, and runs the QA gate the engine checks before any submit. |
| `test/` | Tests, plus `fixtures/`: local practice pages that imitate each site's form, a made-up answer sheet and made-up résumé data. |

Runs write screenshots and private files to `.applygo-apply/`, which Git ignores.

## How to run / test it

From the repository root:

```sh
npm run check                 # includes the apply tests that need no browser
node --test apply/test/engine.test.mjs apply/test/verification.test.mjs apply/test/vault.test.mjs apply/test/resume.test.mjs

npm install --no-save playwright   # Playwright drives a real browser
npm run test:apply-browser         # fills the practice forms and builds test résumés in a real browser
```

The browser tests run in CI through [`ci-browser.yml`](../.github/workflows/ci-browser.yml), which also installs Chromium and the résumé font.

## Related

- [Application runners (auto-apply)](../docs/automation/auto-apply.md): options, answer sheet format, credential store, apply gates
- [Résumé tailoring](../docs/automation/resume-tailoring.md): the template, the one-page fit and the QA gate
- [Job Search Funnel routine](../playbooks/routines/job-search-funnel.md): where the apply stage runs
- [The daily loop](../docs/architecture/daily-loop.md): how approval and applying fit into a normal day
