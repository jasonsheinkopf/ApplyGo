# The open jobs dataset (third-party, optional)

Question answered: **Which outside job dataset can ApplyGo read, under what terms, and what does it take from it?**

## What it is

[ats-scrapers](https://github.com/kalil0321/ats-scrapers) is an open-source project by Stapply that collects live job postings from public applicant-tracking-system boards (Greenhouse, Ashby, Lever, Workday and others) and publishes them as a free daily snapshot: one Parquet file per provider, plus a company directory (`companies.csv`) that maps companies to their board URLs. ApplyGo does not run or maintain it.

## License and terms

- The project's code is under the [MIT License](https://github.com/kalil0321/ats-scrapers/blob/main/LICENSE).
- The free daily snapshot is dedicated to the public domain under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/); attribution is appreciated, not required. CC0 covers Stapply's rights in the dataset; the job postings themselves are written by the employers that published them ([the project's license section](https://github.com/kalil0321/ats-scrapers#license)).
- Stapply's paid Jobs API has its own [terms](https://www.stapply.ai/terms). ApplyGo does not use it.
- The Parquet reader ApplyGo uses, [hyparquet](https://github.com/hyparam/hyparquet), is MIT-licensed and installed only on demand.

## It is optional

Nothing in setup, the scheduled missions or the routines reads the dataset. ApplyGo reads it only when an operator runs one of two commands of [`scripts/operator/startup-leads.mjs`](../../scripts/operator/startup-leads.mjs) from a shell, to find employers worth watching ([how to run them](../automation/discovery-lanes.md)). An installation that never runs them never contacts the dataset.

## What ApplyGo reads from it

Only public files, by plain HTTPS `GET` (range requests for Parquet). No personal data, filter or person ID is sent; the person's filters are applied on the operator's machine.

| Command | Reads | Keeps |
| --- | --- | --- |
| `jobhive` | The snapshot's `manifest.json`, the company directory, and from the provider files ApplyGo can sweep (Greenhouse, Ashby, Lever, Workday, SmartRecruiters, Rippling, Gem, Pinpoint) only the columns `url`, `company`, `title`, `location`, `country_iso`, `is_remote` and `posted_at` | One lead per job board that has a job matching the person's private filters, written to the private operator directory |
| `directory` | The company directory | Candidate board URLs for watched companies that have no API source yet |

The dataset is a discovery input, never evidence. A board becomes a source only after `resolve_company_ats` has fetched it live and tied it to the employer, and every job ApplyGo shows still comes from its own sweep of that board.

## Where the files are

The script reads the dataset's canonical path, `https://storage.stapply.ai/jobs/v1/` (`manifest.json`, `companies.csv` and `<provider>/jobs.parquet`). The dataset's manifest lists the older `jobhive/v1` path as deprecated in favour of `jobs/v1`. The script falls back to `jobhive/v1` only when a file under `jobs/v1` answers with an HTTP error. It then prints a line saying so and reads every file of that run from the old path.
