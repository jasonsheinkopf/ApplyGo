# `examples/`: made-up sample data

This folder holds fictional sample data, so anyone can see and test the dashboard without a real person's job search.

## When it's used

- **When you build the demo** (`npm run build:demo`): the sample data is loaded into a copy of the real dashboard that has every network call, login and button write switched off. Use it to look around, or to take screenshots for docs and presentations.
- **In tests and CI**: several dashboard tests, and the real-browser dashboard test, read it as their input.
- It is never deployed. Your live dashboard always shows your own data from your own database.

## What's inside

| File | What it is |
| --- | --- |
| `dashboard-demo.json` | One complete dashboard snapshot: sample jobs with fit scores and tags, applications, pipeline numbers, sourcing stats, search status, networking contacts and the Today view. Every company, person and job in it is invented. |

Rules for this file:

- It must say `"demo": true` at the top. The demo build refuses any file without it.
- Its numbers must add up (for example, the rated jobs must equal recommended + passed + invalid + applied); the demo build stops if they don't.
- Never put real names, emails, employers or links in it. `npm run check` runs the personal-data guard over every tracked file, this one included.

## How to run / test it

From the repository root:

```sh
npm run build:demo                                   # builds the demo into .demo/ (Git ignores it)
python -m http.server 8765 --directory .demo         # then open http://localhost:8765
npm run check                                        # includes the dashboard tests that read this file
```

## Related

- [Build, verify, and reproduce the demo](../docs/development/verification.md): local checks and taking safe screenshots
- [`web/`](../web/README.md): the dashboard the demo is built from
- [`scripts/`](../scripts/README.md): `build-demo.mjs`, which builds the demo
