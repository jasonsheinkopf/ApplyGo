# Résumé tailoring

Question answered: **How does ApplyGo build a one-page résumé for one job, and how does it check the file before an application is submitted?**

A tailoring step writes structured content: the words and their priorities. Code in `apply/resume/` does the rest. It applies one fixed template, fits the content to one page by dropping the lowest-priority items, exports a PDF, and runs a QA gate. The apply engine runs the same gate before every submit and refuses a résumé that fails.

Terms used on this page:

- **Résumé base**: one version of the person's résumé (for example one per career direction) in structured form (headline, `skills_first`, sections and a headline rule), stored in the person's database (`career.resume_base`). Every fact on a tailored résumé comes from a base.
- **Master Doc** (with Google Drive): a Google Doc in the person's `Résumé templates` folder, one per base. The person and the agent both edit it; it is the source of truth for the wording, and the base records its id and the Drive revision it was read from. Without Drive there is no master Doc: the stored base is the only copy.
- **Tailoring entry**: a small per-job addition (a headline and one lead highlight), or a whole content document, stored for the job (`career.resume_version.tailoring`).
- **Content document**: the validated JSON the builder renders, schema `applygo.resume.content/v1`.
- **Manifest**: the `<name>.resume.json` file the builder writes beside the PDF. The QA gate compares the PDF against it.

`apply/resume/` is reusable code and holds no real person's data. Master Docs, when the person uses Drive, live in their Drive; bases and tailoring entries in their database; built PDFs in their Neon storage. Content documents and local build output stay in the operator directory. None of it goes in Git.

## Where each piece lives

```mermaid
flowchart LR
  doc["Master Google Doc<br/>(person's Drive, optional)"] -->|agent reads, save_resume_base| base["Résumé base<br/>career.resume_base"]
  chat["Wording the person approves<br/>(without Drive)"] -->|save_resume_base| base
  base --> build["Builder<br/>apply/resume/cli.mjs"]
  tail["Tailoring entry<br/>save_resume_tailoring"] --> build
  person["Name, email, phone, links, location<br/>career.person"] --> build
  build --> pdf["PDF in Neon storage"]
  pdf -->|save_resume_tailoring pdf| rec["resume_version row<br/>base version + Doc revision"]
```

| Piece | Where | Tools |
|---|---|---|
| Master wording | With Drive, a Google Doc per base in `Résumé templates`; without Drive, the stored base itself | The Google Docs or Drive connector; `get_drive_folders` says which applies |
| Résumé base | `career.resume_base`: `base_key`, `label`, `master_doc_id`, `master_doc_revision`, `content`, `headline_rule`, `version`, `active` | `get_resume_bases`, `save_resume_base` |
| Name and contact line | `career.person`: `full_name`, `email`, `phone`, `links`, `location` | `update_person_profile` |
| Per-job tailoring and the built PDF | `career.resume_version`: `base_key`, `base_version`, `master_doc_revision`, `tailoring`, `pdf_bucket`, `pdf_key`, `pdf_sha256`, `built_at` | `get_resume_tailoring`, `save_resume_tailoring` |

A base's `version` grows whenever its content, headline rule, Doc id or Doc revision changes. A PDF is recorded with the base version and Doc revision it was built from, and `save_resume_tailoring` refuses a PDF built from an older version (`resume_base_changed`). With Drive, the agent compares the Doc's current revision with `master_doc_revision` before each build and re-syncs the base when they differ ([résumé generation](../../playbooks/applications/resume-generation.md)).

### With Google Drive or without

Google Drive is strongly recommended, from experience, but not required. With it, each master résumé is a Google Doc (not DOCX, because the person and the agent both edit it): the person can open and change it by hand at any time, even after the agent updates it, and see what the agent changed. Each application also gets a folder with the PDF sent, the answers, research and an interview prep & notes doc ([Drive layout](../getting-started/replication-guide.md#drive-layout)). Any Google account works, including a new one made just for the job search.

Without Drive, the same pipeline runs from the database: the agent drafts each base from the person's registered résumés and evidence, saves it after the person approves it (`save_resume_base` with no Doc), and changes wording only when the person asks and approves the new text. Built PDFs stay in Neon storage and nothing is uploaded. The builder works the same either way: it reads only the stored base.

## Why one pipeline

Code controls the layout because a résumé formatted by hand, or by an agent editing a document, drifts: fonts and margins change between files, a second page appears, and the file on record stops matching the file the employer received. The pipeline prevents each of these:

- Content carries no formatting fields, so a tailoring step cannot change a font, a margin or a section heading.
- Every item has a priority, so the fit knows what to remove when the page is full.
- The QA gate checks the PDF bytes that will be uploaded, not a draft of them.
- The apply engine refuses to submit without a pass.

## Pipeline

| Step | Module | What it guarantees |
|---|---|---|
| Content | `content.mjs` | A validated `applygo.resume.content/v1` document: a header, sections from a fixed list, and items with `priority` and `required`. No formatting fields exist. |
| Sources | `database.mjs`, `masters.mjs`, `tailor.mjs`, `profile.mjs` | Content built from the person's résumé bases and the job's tailoring entry (read over the ApplyGo MCP tools), or from a profile and spec with the claim-level fact check (`factcheck.mjs`). |
| Headline | `headline.mjs` | When the base sets `headline_rule`, the line under the name is the person's real title plus a focus phrase. It is never the job's title. |
| Trace | `content.mjs` (`traceToSource`) | Content written by a tailoring step must be master text copied exactly, except the headline and at most two items marked `tailored`. |
| Template | `template.mjs` | Every font, size, color, margin and spacing value, and the section order, in one frozen `TEMPLATE`. |
| Fit | `fit.mjs` | Exactly one page, by dropping the lowest-priority content. The fit never shrinks type or margins. |
| Build | `build.mjs`, `cli.mjs` | `<name>.pdf`, `<name>.html` and the `<name>.resume.json` manifest (mode 0600). The build fails rather than return a résumé that would fail QA. |
| QA gate | `qa.mjs` | The checks listed under [QA gate](#qa-gate), on the PDF bytes and the manifest. |

## Content model

The schema is at the top of `apply/resume/content.mjs`. The sections are `summary`, `highlights`, `experience`, `skills`, `projects` and `education`. The template titles and orders them: Experience comes before Skills unless the content sets `skills_first`. An unknown section, field or formatting key is a validation error, so a tailoring step cannot invent a heading or a font.

```json
{
  "schema": "applygo.resume.content/v1",
  "header": {"name": "Avery Quill", "headline": "Forward Deployed Engineer", "contact": ["avery@example.test", "github.com/example"]},
  "sections": [
    {"id": "highlights", "items": [{"label": "In the field", "text": "…", "required": true, "tailored": true}, {"label": "Agents", "text": "…", "priority": 4}]},
    {"id": "experience", "items": [{"heading": "ML Engineer | Lumen Orchard Analytics", "dates": "Mar 2023 – Present", "bullets": [{"text": "…", "priority": 2}, {"text": "…", "priority": 7}]}]},
    {"id": "skills", "items": [{"label": "Languages", "text": "Python, TypeScript, SQL"}]},
    {"id": "projects", "items": [{"label": "Robot", "text": "…"}]},
    {"id": "education", "items": [{"text": "M.S., Computer Science | Example State University", "dates": "2022"}]}
  ]
}
```

How the fields steer the fit:

- `priority` runs from 1 (kept longest) to 9 (dropped first). The default is 5.
- Content with `required: true` is never dropped.
- Experience, skills and education stay whenever they are present. Summary, highlights and projects can be dropped whole, after their own lower-value items.
- When a base sets no priorities, the converter derives them from position: later bullets and older roles drop first. The tailoring entry's lead highlight is required.

### Headline rule

A base may set `headline_rule` so that the headline states the person's real title and never copies the job's title:

```json
{"headline_rule": {"title": "<real title>", "joiner": " · ", "focus": {
  "platform": "Data Platforms",
  "teaching": {"phrase": "& Technical Trainer", "match": ["teach", "train(ing|er)\\b", "developer relations"]},
  "default": "Analytics"}}}
```

The job families are the person's own: the keys of `focus`, tried in order. The tailoring entry's headline only selects the family. A family matches when one of its `match` patterns (case-insensitive regular expressions) appears in that headline; a family given as a plain phrase matches its own name (`platform` matches "Platform Engineer"). No match uses `default`. The builder then writes `<title><joiner><focus>`. A focus phrase that starts with `&` reads as `<title> & <focus>`. Without a rule, the builder uses the entry's headline unchanged. ApplyGo has no built-in families.

## Template

`TEMPLATE` in `apply/resume/template.mjs` holds the whole layout:

| Element | Value |
|---|---|
| Page | US Letter, margins 36pt top and bottom, 43pt left and right |
| Font | Calibri, or its metric-compatible twin Carlito; single spacing |
| Name | 18pt bold navy (`#1F3A5F`), centered |
| Headline and contact line | 11pt bold and 9pt, centered |
| Section headings | 10pt bold navy, upper case |
| Role lines | 10pt bold, with 9pt italic gray dates right-aligned at the text margin |
| Bullets | 9pt, with bold labels |

Change a value only in `TEMPLATE` and raise its `version`. The QA gate then rejects résumés built with the old values, so rebuild them.

The template font must be installed where the PDF is rendered (`fonts-crosextra-carlito` on Debian and Ubuntu). Without it Chromium substitutes another font, and the build fails on the QA font check instead of producing a résumé in the wrong type.

## One-page fit

The fit renders the HTML with headless Chromium and counts the PDF's pages with a pure-JavaScript page-tree reader (`countPdfPages`). While the PDF is longer than one page, it drops one unit and renders again. It chooses the unit in this order:

1. The unit with the highest priority number goes first.
2. At equal priority, a bullet or item goes before a whole role, and a role before a whole section.
3. At equal priority and size, the unit later on the page goes first.

A role keeps at least one bullet and a section keeps at least one item, unless the whole section is dropped. When nothing droppable is left and the PDF is still longer than a page, the build stops with `OnePageError`, which names what remains. Shorten the content or change its priorities. The result and the manifest list every dropped unit, so a reviewer can see what the fit removed.

### Filling a short page

When the content fits without dropping anything, the builder tries a larger type scale so the page does not look half empty. It tries 1.111 (a 10pt body) and then 1.056, and keeps the largest scale that still fits on one page with no overflow. Type sizes and vertical spacing grow together. The page size, margins, fonts and colors do not change. The manifest records the scale, and the QA gate accepts only these scales.

## QA gate

`qaResume({pdf, manifest})` and `qaResumeFile({path})` return `{ok, issues: [{check, detail}]}`. A résumé passes only when no check reports an issue:

| Check | Rule |
|---|---|
| `pdf_missing`, `not_a_pdf` | The file exists and is a PDF. |
| `page_count` | Exactly one page by the page tree, by the manifest, and by `pdfinfo` when it is installed. |
| `page_size` | US Letter. |
| `fonts` | Every embedded font is Calibri or Carlito. |
| `manifest_missing`, `manifest_schema` | The builder's manifest is beside the PDF and has the schema `applygo.resume.manifest/v1`. |
| `template_mismatch` | The manifest's template fingerprint (fonts, sizes, colors, margins, version, scale) equals the current `TEMPLATE` at an allowed scale. |
| `pdf_mismatch` | The PDF's SHA-256 equals the manifest's, so the file is exactly what the builder rendered. |
| `content_invalid`, `content_empty`, `empty_section` | The final content validates, has a name and text, and no section or role is empty. |
| `overflow` | Nothing overflowed the text column. |
| `margins` | With `pdftotext` installed, all text sits inside the template margins. |

Before a submit opens any page, the apply engine (`runApplication`) runs the gate on `spec.resume_path` and `spec.resume_manifest` (default `<name>.resume.json`). On a failure it stops with `needs_human:resume_qa_failed` and lists the failed checks in `resume_qa`; see [auto-apply.md](auto-apply.md). A dry run records the result without stopping.

## Run it

```sh
# From the person's bases and the job's stored tailoring entry (the path the apply routine uses)
node apply/resume/cli.mjs build --person <person_id> --job <job_id> --out .applygo-apply/resumes --name <key>
# From a content document a tailoring step wrote; --person makes every item trace to the bases
node apply/resume/cli.mjs content --person <person_id> --base <base_key> > content.json
node apply/resume/cli.mjs build --content content.json --person <person_id> --out .applygo-apply/resumes --name <key>
# From a profile and tailoring spec (fact-checked)
node apply/resume/cli.mjs build --profile profile.json --spec spec.json --out .applygo-apply/resumes --name <key>
# The gate the apply engine runs
node apply/resume/cli.mjs qa --pdf .applygo-apply/resumes/<key>.pdf
```

The CLI prints one JSON result (`status`, `file_type: "pdf"`, the file paths, `pages`, `renders`, `dropped`, `qa`, and `source` with the `base`, `base_version` and `master_doc_revision` it was built from). It exits 1 on any failure and prints the issues, and exits 2 on a usage error.

- `--person` reads the bases, the contact line and the tailoring entry over the ApplyGo MCP tools, with the operator session from `scripts/operator/connect.mjs` (`--config` names another session file).
- `--masters <file>` and `--tailor <file>` read the bases or the tailoring entries from local JSON files instead, in the shapes at the top of `apply/resume/masters.mjs`. Tests and one-off runs use them.

- Write output under `.applygo-apply/` (git-ignored) or the operator directory, which is outside the repository.
- A build needs Playwright (`npm install --no-save playwright`), as the apply engine does.
- `--html-only` renders the HTML without a browser for a quick look. It gives no page guarantee.

As a library: `buildResume({content, sources?, browser?})` resolves to `{html, pdf, manifest, qa, pages, dropped, attempts}`; `writeResumeFiles(result, {out, name})` writes the three files. `buildTailoredResume({profile, spec})` does the same for a profile and spec after the fact check.

## Recording the artifact

The built PDF is the résumé. After the build:

1. Store it in the person's Neon storage under `<person_id>/<job_id>/Resume.pdf` ([upload steps](../operator/cycle-helpers.md)).
2. Record it with `save_resume_tailoring` and `pdf: {key, sha256, base_version}` (`base_version` from the build's `source`). This records the base version and Doc revision the PDF used and sets the job's `_resume_pdf_*` keys, so the dashboard links the PDF from the job card.
3. Submit that PDF. Only when the person uses Drive (`get_drive_folders` reports `drive_connected: true`), upload the same bytes to the job's application folder as `<Person> - <Company> <Role> - Resume.pdf` and record its file ID with `set_application_artifacts` and `resume_file_type: "pdf"`. See [application artifacts](../../playbooks/applications/application-state.md#application-artifacts-the-application-folder). Without Drive the PDF in Neon storage is the only copy.

## Profile and spec

`profile.mjs` and `tailor.mjs` define a second input: a structured base profile and a per-job spec, with a claim-level fact check. `contentFromTailoredDoc` maps the tailored document onto the content model. Bullets that the lead highlight cites are required. Without `allow_drop: true` every bullet is required, so a profile résumé that overflows fails instead of losing content.

The fact check applies these rules:

| Text | Rule | Issue kind |
|---|---|---|
| Profile text (role lines, bullets, education, skills) | Must equal the profile entry it was copied from. | `altered_profile_text`, `untraceable` |
| `headline`, `lead_highlight.text` (new prose) | Every number must appear in the evidence the prose cites (plus each cited bullet's role line). | `unsupported_number` |
| | A known tool (`TOOL_LEXICON`) must appear somewhere in the profile. | `unsupported_tool` |
| | Every capitalized or symbol-bearing word must appear somewhere in the profile. | `unsupported_term` |
| Everything | No double hyphen, and none of the wording listed in `profile.corrections`. | `banned_pattern` |

## Historical: earlier résumé paths

Older versions built résumés in other ways. None of them remains:

- The DOCX builder `resumes/build_resume.py` and its `resumes/` folder were removed. A scheduled prompt that still names the script fails because the file is gone. Render the prompt again from the current templates with `scripts/operator/render-routine.mjs`.
- Copying a reference document and replacing its text by hand is no longer supported. `TEMPLATE` is the only layout the builder uses.
- The layout that shrank margins and type to fit was removed. The fit drops content instead.

## Tests

The tests use fictional fixtures only: `resume-masters.fixture.json` (bases in the `--masters` file shape), `resume-tailor.fixture.json`, `resume-profile.fixture.json`, `resume-spec.fixture.json` and the golden HTML `resume-golden.html`, all in `apply/test/fixtures/`. Regenerate the golden file only for an intended template change.

| Command | Test file | What it covers |
|---|---|---|
| `npm run check` | `apply/test/resume.test.mjs` | No browser. Content validation, the base converter, loading bases and tailoring from the database (fake MCP client), headline rules, the trace check, the fact check, the golden template HTML, the drop order, the one-page fit and page fill with a deterministic page estimator, the builder's manifest and refusals, each QA rejection, and CLI parsing. |
| `npm run check` | `apply/test/engine.test.mjs` | The engine refuses to submit with a missing or failing résumé. |
| `npm run test:apply-browser` | `apply/test/resume.browser.test.mjs` | Real Chromium and the template font. Short content renders to one page and passes QA; long content is trimmed to one page by dropping only low-priority bullets; the page count matches `pdfinfo`; required content that overflows fails; the gate rejects a two-page PDF and a fallback font. |

The CI browser job installs Playwright and `fonts-crosextra-carlito` before it runs the browser tests.
