# Build, verify, and reproduce the demo

Question answered: **Which checks do I run before I open a pull request, and what does CI run?**

Run `npm run build:demo && npm run check` for any change, and add the SQL, diagram and documentation-site checks when you touch those areas. All of these checks run locally with no credentials. They prove the source. The health and behaviour of a deployed installation need a real target; see [health checks](../troubleshooting/health-checks.md).

## Local checks

Use Node.js 22.13 or newer and Python 3.12 or newer. CI uses Node.js 24. The dashboard build has no npm dependencies.

| Check | Command | When to run it |
|---|---|---|
| Dashboard and demo build | `npm run build:demo` | Always, and before `npm run check`: some tests read the built files. |
| Documentation links, the private-data guard and the unit tests | `npm run check` | Always. |
| SQL syntax and source rules | `python -m pip install pglast==7.21`, then `python scripts/checks/validate_sql.py` | After a change under `neon/`. |
| Diagram fences | `python scripts/checks/test_extract_mermaid.py`, then `python scripts/checks/extract_mermaid.py` | After a change to a Mermaid diagram. |
| Migrations, SQL regressions and a full service sweep on a disposable local PostgreSQL | `npm run verify:pipeline` | After a change to the database, the functions or the sweep. See [whole-pipeline verification](../troubleshooting/pipeline-verification.md). |
| Documentation site | See [The documentation site](#the-documentation-site). | After a change to a page, a link or the navigation. |

The diagram extraction rejects an escaped or unclosed Mermaid fence instead of skipping it, so write literal ` ```mermaid ` fences. A full local extraction scans all repository Markdown except Git and dependency directories.

## What CI runs

| Workflow | Runs on | What it checks |
|---|---|---|
| `ci.yml` (job `validate`) | Every pull request | The SQL check, the diagram checks, both builds, the private-data guard, `npm run check`, the function tests and bundles, and a render of the Mermaid diagrams in changed Markdown. |
| `ci-pipeline.yml` (job `pipeline`) | Pull requests that touch `neon/`, `scripts/sweep/` or the pipeline harness | `npm run verify:pipeline`. |
| `ci-browser.yml` (job `browser`) | Pull requests that touch `web/`, `apply/`, `examples/`, `scripts/build/`, `package.json` or `vercel.json` | The dashboard in a real browser and the apply engine's browser tests. |
| `migrations.yml` | Pull requests and pushes to `main` that touch `neon/` | A fresh install of every migration on an empty PostgreSQL 16 database. |
| `docs.yml` | Pull requests and pushes to `main` that touch Markdown, `docs/`, `playbooks/`, the MCP server or the site configuration | The documentation site build and the MCP tool table. |

CI keeps its running time down in three ways. `ci.yml` does not run again on `main`, because a merge is the commit its pull request already tested. A newer push to a pull request cancels the older run. `scripts/ci/ci-changes.sh` limits Mermaid rendering to changed Markdown, and renders everything when CI tooling changes or the diff is unclear. You can start any of these workflows by hand with `workflow_dispatch`, except `migrations.yml`.

## Safe screenshot fixture

```sh
npm run build:demo
node scripts/docs/screenshots.mjs
```

`npm run build:demo` writes `.demo/index.html`. It is the production page with `examples/dashboard-demo.json` as its data: fictional people and jobs, a visible **Sample data** label, and writes and network access turned off. `.demo` is separate from the production `dist` output and ignored by Git.

[`scripts/docs/screenshots.mjs`](../../scripts/docs/screenshots.mjs) then does the following:

1. Serves that one page on a local port.
2. Opens it in Playwright Chromium at device scale factor 2.
3. Saves the Jobs view as `docs/assets/job-matches.jpg` and the Pipeline funnel as `docs/assets/application-pipeline.jpg`.
4. Fails if the page asks for any other host.

The script needs the `playwright` package and its Chromium (`npx playwright install chromium`), as the browser tests do. To look around by hand instead, run `python -m http.server 8765 --directory .demo` and open `http://localhost:8765`.

Rules for screenshots:

- Keep them under `docs/assets/`.
- Never take a documentation screenshot from a paired personal dashboard, because it shows real applications.
- Refresh them when the interface they show changes. Open the exported images and check that only the fictional sample data shows.
- Commit the fixture and the screenshots together.
- Demo results are illustrative. Do not present them as measured production performance.

## The documentation site

The site is built with [MkDocs](https://www.mkdocs.org/) and the Material theme from [`mkdocs.yml`](../../mkdocs.yml). Its pages are the repository's own Markdown files, published at their repository paths, so nothing is copied:

- the top-level `README.md` is the home page;
- `docs/`, `playbooks/` and a few folder READMEs are the other pages.

MkDocs can read only one folder, so [`docs/mkdocs-hooks.py`](../mkdocs-hooks.py) supplies that file list. It also turns links to files that are not published (code, SQL, workflows) into links to the file on GitHub. Mermaid fences render as diagrams. [`docs/README.md`](../README.md) is the same map in plain Markdown and should follow the `nav:` in `mkdocs.yml`.

Build the site in a virtual environment outside the repository:

```sh
python3 -m venv /tmp/applygo-docs-venv
/tmp/applygo-docs-venv/bin/pip install -r requirements-docs.txt
NO_MKDOCS_2_WARNING=1 /tmp/applygo-docs-venv/bin/mkdocs build --strict --site-dir /tmp/applygo-site
node scripts/docs/mcp-tools.mjs --check
```

`--strict` fails on a broken link or anchor, and on a page that is in neither `nav:` nor `not_in_nav:`. Add a new page to both the nav and `docs/README.md`. To preview the site, run `mkdocs serve` from the same virtual environment.

The tool table in [`../automation/applygo-mcp.md`](../automation/applygo-mcp.md) is generated from the `tools` list in `neon/functions/src/applygo-mcp/service.ts`. After you change a tool, run `node scripts/docs/mcp-tools.mjs` to rewrite the table. `--check` fails when the table is stale, and `npm run check` runs the same test.

`.github/workflows/docs.yml` runs both checks. On `main` it also publishes the site to GitHub Pages, but only when Pages is enabled with **GitHub Actions** as its source (Settings, Pages). Until then the workflow skips the deploy job.

## Privacy review

Before you share the repository or a build, check each of these:

- **Tracked files:** no credentials, pairing links, personal exports or values that only one installation has. `npm run check` runs `scripts/checks/check-private-data.mjs` for the patterns it knows.
- **Static assets:** build them and inspect the output.
- **Database:** query the target database for row-level security, direct browser grants, publicly executable `SECURITY DEFINER` functions and per-person authorization. [`neon/validation/health.sql`](../../neon/validation/health.sql) reports the first two.
- **Site and API:** check what the site shows before pairing, and what the API answers with no token and with an invalid token. Responses that carry private data must be sent with no-cache headers.

Before you change the repository's visibility, inspect the complete Git history and everything else GitHub keeps: issues, pull requests, comments and Actions artifacts. A scan of the current files cannot certify the repository for public sharing. Record the audit date, the evidence, the fixes and the areas you could not verify.
