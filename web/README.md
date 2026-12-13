# `web/`: the dashboard's web pages

This folder holds the source of your private ApplyGo dashboard: the web page you open in a browser to see recommended jobs, near misses, applications and how the search is doing.

The page itself holds no data and no secret. After you pair a browser (open a short-lived pairing link your AI assistant gives you), the browser keeps its own device token and uses it to fetch your data through [`/api/dashboard`](../api/README.md).

## When it's used

- **On every deploy.** Vercel (the web host) runs `npm run build` whenever `main` changes. The build in [`scripts/build/`](../scripts/README.md) copies this folder into `dist/` (without this README and `tests/`), and Vercel serves `dist/`.
- **Whenever you open the dashboard**: your browser loads the built page and calls `/api/dashboard` for data.
- **In tests and CI**: the dashboard tests in `npm run check` build and inspect it, and the demo build reuses it with sample data.

`web/index.html` is the whole dashboard: every view (Today, Jobs, Near Misses, Applications, Networking, Pipeline, Timeline, Companies, Sourcing, Sources, Gaps, Improvements, System) and panel is in this one file, so edit it directly. The build changes only three things: it inlines `search-status.js` where the page says `/*@applygo:search-status*/`, puts the logo into the page and adds the Content-Security-Policy. The page keeps all its code in one inline `<script>`, because the policy allows exactly that one script by its hash.

## What's inside

| File | What it is |
| --- | --- |
| `index.html` | The main dashboard page: layout, styles and the script that pairs the browser, loads each view and sends your button presses (Applied, Pass, Invalid). |
| `search-status.js` | The logic behind the search-status panel ("Running", "Completed", ...). It is inlined into the page at build time and unit-tested on its own. |
| `applygo-logo.png` | The logo in the page header (built into the page so it never shows as a broken image). |
| `applygo-mark.png` | The small icon shown in the browser tab. |
| `tests/` | The dashboard tests, run by `npm run check`: each one renders a view of the built page (`dist/index.html`) with sample data, and many also test the matching part of the `dashboardapi` function in [`neon/functions/src/applygo-dashboard-api/`](../neon/README.md). Not copied to the site. |

The built site also has `full.html`, a copy of the dashboard at a fixed address, and [`vercel.json`](../vercel.json) redirects the old phone page address `/mobile.html` to `/`. Security headers for every page (no caching, no framing, no search-engine indexing) are set in [`vercel.json`](../vercel.json), and the build adds a Content-Security-Policy (a browser rule that only lets the page's own code run).

## How to run / test it

From the repository root (Node.js 22.13 or newer; CI uses 24):

```sh
npm run build        # builds the dashboard into dist/
npm run build:demo   # builds a sample-data copy into .demo/ (see examples/)
npm run check        # includes the dashboard tests in web/tests/ (build first: they read dist/)
```

The real-browser test (`node scripts/verify/verify-dashboard-browser.mjs`, in WebKit and Chromium) runs in CI through [`ci-browser.yml`](../.github/workflows/ci-browser.yml); it needs Playwright installed.

## Related

- [Deploy and authorize the dashboard](../docs/getting-started/vercel-dashboard.md): Vercel settings and pairing a browser
- [Private dashboard](../docs/observability/dashboard.md): what each view shows and which actions it offers
- [Build, verify, and reproduce the demo](../docs/development/verification.md)
- [`api/`](../api/README.md): the endpoint the page calls
- [`examples/`](../examples/README.md): the sample data for the demo
