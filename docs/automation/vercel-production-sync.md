# Dashboard deploys from GitHub

Question answered: **How does a dashboard change get from GitHub to the live Vercel site, and how do I confirm it arrived?**

GitHub `main` is the only source for the dashboard. Vercel's Git integration builds production from every commit on `main` and builds a preview for every pull request. The repository ships no deploy workflow and needs no Vercel credential in GitHub secrets.

For first-time setup of the Vercel project, see [Vercel dashboard](../getting-started/vercel-dashboard.md). This page covers releases after that.

## Release a dashboard change

1. Read the current files from GitHub `main` before you edit them.
2. Open a pull request. CI must pass; it runs `npm run build`, `npm run build:demo` and `npm run check`.
3. Merge to `main`. Vercel builds production from that commit.
4. Verify production as described under [Production verification](#production-verification) before you report the change as live.

If an installation has not connected its Vercel project to the repository, it may deploy the exact `main` commit with an authenticated Vercel connector instead. That is the installation's choice. The verification is the same.

Do not edit the deployed files in Vercel separately from GitHub, because the next build from `main` overwrites them. If an emergency patch is ever made directly, commit the same change to GitHub before you treat it as complete.

## Files required for the dashboard build

`npm run build` runs three scripts in order, so deploy the whole repository at the commit and never a hand-picked subset.

| File | Role in the build |
|---|---|
| `package.json` | Defines `npm run build`. |
| `vercel.json` | Build command (`npm run build`), output directory (`dist`), response headers and the `/mobile.html` redirect. It also turns off Vercel's comments on pull requests (`github.silent`). |
| `scripts/build/build-dashboard.mjs` | Copies `web/` to `dist/` and inlines `web/search-status.js` into the page. |
| `scripts/build/cache-bust-dashboard-assets.mjs` | Inlines the logo and stamps the favicon. |
| `scripts/build/add-csp.mjs` | Adds the Content-Security-Policy with the hash of the inline script. It must run last. |
| `web/` | The page (`index.html`), `search-status.js`, and the logo and mark images. |
| `api/dashboard.mjs` | The same-origin proxy that Vercel deploys as a function. The page sends every data request to it. |

## Vercel project settings

These settings live in the Vercel project, not in Git. Someone with access to that project sets them.

| Setting | Value |
|---|---|
| Git connection | This repository, with production branch `main`. |
| Build settings | Taken from `vercel.json`. The project must not override them with a different build command or output directory. |
| `APPLYGO_DASHBOARD_API_URL` (Production and Preview) | The installation's `dashboardapi` Neon Function URL. It is not a secret. |

The proxy (`api/dashboard.mjs`) reads `APPLYGO_DASHBOARD_API_URL` at run time. Without it every dashboard request answers 503 `dashboard_backend_not_configured`. When the variable is present at build time, the build fails if the value is not a Neon Functions HTTPS URL.

## Production verification

Check all five before you say that production follows a commit:

1. Vercel lists a production deployment in state `READY` whose Git metadata names this repository, branch `main` and the merged commit SHA.
2. The stable production URL, not only the deployment-specific hostname, is aliased to that deployment.
3. A fetch of the stable URL returns `Cache-Control: no-store, max-age=0`.
4. The served HTML contains the expected change. For example, the search status panel is present when the HTML contains `function applygoSearchStatusView`.
5. If the change reads new database fields, the migration is applied. A current frontend that reads an older snapshot function falls back to the previous view.

A preview deployment for a pull request proves that the integration builds branches. It does not prove that the production alias moved.

## Failure classification

Name the failure before you fix it, because each one has a different owner and a different fix:

| Failure | What you see |
|---|---|
| GitHub source failure | The change was not committed, or CI failed. |
| Vercel build failure | A deployment exists but did not reach `READY`. |
| Production alias failure | The deployment is `READY` but the stable domain still points to another deployment. |
| Stale cache failure | The stable domain serves old content after a new production deployment. |
| Unconfigured backend URL | The deployment has no `APPLYGO_DASHBOARD_API_URL`, so `/api/dashboard` answers 503 `dashboard_backend_not_configured`. |
| Schema lag | The frontend is current but the snapshot migration it reads is not applied. |
| Source divergence | The live Vercel content differs from the committed GitHub source. |

Never fix one of these by weakening dashboard authorization, function security or database policy. Frontend deployment and dashboard authorization are separate concerns.
