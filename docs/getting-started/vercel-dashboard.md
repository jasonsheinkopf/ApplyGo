# Deploy and authorize the ApplyGo dashboard

> **Neon installations (recommended):** the dashboard API is the `dashboardapi` Neon Function. Set `APPLYGO_DASHBOARD_API_URL` to its URL (see `.env.example` and the install guide, section 4). Sections below that name Supabase describe the older path.

Question answered: **How do I put the private dashboard on Vercel, and how does a browser get access to it without a login page?**

Vercel hosts a static page and one small proxy function; your data stays in Neon and reaches the page through the `dashboardapi` function. A browser gets access by opening a pairing link that lasts five minutes, which it trades for its own revocable credential. There is no password and no Google sign-in.

## How the pieces fit

```mermaid
flowchart LR
  G["GitHub main"] --> CI["ApplyGo CI"]
  CI --> V["Vercel production deployment"]
  AI["Your assistant"] --> P["Pairing code (hash stored in the database)"]
  P --> V
  V --> PX["Same-origin proxy /api/dashboard"]
  PX --> A["Neon function dashboardapi"]
  A --> D[("Database: applygo_production, schema career")]
  A --> X["Revocable device credential"]
  X --> V
```

| Piece | Role |
| --- | --- |
| GitHub `main` | The only source of the dashboard code. Never hand-edit the deployed files on Vercel. |
| Vercel | Builds and serves the page and the proxy `/api/dashboard`. It holds no data and no database credential. |
| `dashboardapi` (Neon function) | Checks the device credential and returns only the people that device may see. |
| Database | Holds the career data and the hashes of pairing codes and device credentials. |
| Your assistant | Creates pairing codes when you ask. |

## Deploy it

1. **Create the Vercel project** from your fork, with the repository root as the project root. `vercel.json` sets the build:

   ```text
   build command: npm run build
   output directory: dist
   ```

   Do not override these in the project settings. If you created an [installation manifest](installation-manifest.md), use its project name.
2. **Set one environment variable**, for Production and Preview:

   ```text
   APPLYGO_DASHBOARD_API_URL=https://<your-dashboardapi-function-host>
   ```

   It is the `dashboardapi` function URL from the deploy run's summary. It is an address, not a secret.
3. **Keep the Git connection on**, with `main` as the production branch. Vercel then builds production from every commit on `main`, and pull requests get preview deployments.
4. **Verify** as described under [Verify a deployment](#verify-a-deployment).

No database URL, service key, OAuth secret, device credential or private career data belongs in the Vercel project or in the frontend source.

### What the variable does

The page always calls its own same-origin proxy (`api/dashboard.mjs`, served at `/api/dashboard`). The proxy reads `APPLYGO_DASHBOARD_API_URL` at run time and forwards the request to that URL. Without the variable the proxy answers 503 `dashboard_backend_not_configured`. When the variable is present at build time, the build rejects a value that is not a Neon Functions HTTPS URL.

### How a change reaches production

A dashboard change goes through a pull request, CI (which runs `npm run build`) and a merge to `main`; Vercel then builds production from that commit. A commit is not live until you have verified the stable production URL. The full release rules: [dashboard deploys from GitHub](../automation/vercel-production-sync.md).

If you ever patch production by hand in an emergency, make the same change on `main` straight away.

## Authorize a browser

```text
You:        "Authorize this device for ApplyGo."
Assistant:  creates a random pairing link that lasts five minutes
You:        open the link on one or more devices within those five minutes
ApplyGo:    each browser exchanges the code for its own long-lived device credential
Later:      you open the plain dashboard URL, with no login step
```

A pairing link is `https://<YOUR_PRODUCTION_HOST>/?pair=<SHORT_LIVED_CODE>`. A QR code may show the same link. The steps your assistant follows: [`playbooks/setup/dashboard-access.md`](../../playbooks/setup/dashboard-access.md).

### The rules behind it

- `career.dashboard_pairing_code` stores only the SHA-256 hash of a pairing code, the people it authorizes and its expiry.
- A code expires five minutes after it is created. Until then it works on more than one device, so you can pair a phone and a laptop from one link.
- `career.dashboard_device` stores one hashed, long-lived credential for each paired browser. You can revoke each device on its own.
- `career.dashboard_access` limits which people a device may see, and whether it is an `owner` (may write) or a `viewer` (read only).
- The plain pairing code and the plain device credential are never written to GitHub or to any database.
- The browser keeps its credential in `localStorage`, so a redeploy of the dashboard does not sign you out.

Hash the exact code that the API receives. The page also accepts a pairing code with a project prefix; do not add or remove a prefix after hashing. Pairing codes, device credentials and their hashes must never enter Git.

### The API boundary

`dashboardapi` (source in `neon/functions/src/applygo-dashboard-api/`) does not sit behind a platform login. It checks its own high-entropy credentials:

- A pairing `POST` validates the pairing code and returns a new device credential once.
- A `GET` requires the device credential and returns only the people that device may see.
- A write `POST` (**Applied**, **Pass**, **Invalid**, approve to apply, moving a near miss to Jobs) changes one person's data and needs a device paired as `owner`. A device paired as `viewer` can only read; its writes get 403 `owner_required`. **Applied** records your own statement that you submitted the application ([application state](../../playbooks/applications/application-state.md)).

Gmail connectors, if you use them elsewhere in ApplyGo, are separate and play no part in dashboard access.

## Verify a deployment

After the first deploy and after every dashboard change:

1. Confirm the intended commit is on GitHub `main` and CI passed, including the dashboard build.
2. Wait until the Vercel production deployment is `READY`, and confirm its Git metadata names `main` and the merged commit.
3. Confirm the deployment's aliases include `<YOUR_PRODUCTION_HOST>`.
4. Fetch the stable URL, not only the deployment-specific hostname, and check that it returns the expected page.
5. Check that the response headers include `Cache-Control: no-store, max-age=0`.
6. Check that a request to `/api/dashboard` without a device credential gets 401.

Only then report the change as live. A preview deployment on a pull request shows that the Git connection builds branches; only the production deployment's metadata shows that production follows `main`.

## If the dashboard looks stale or broken

Check these in order, and stop at the first one that fails:

1. GitHub `main` contains the intended frontend source.
2. CI passes the dashboard build.
3. The Vercel production deployment is `READY`.
4. `<YOUR_PRODUCTION_HOST>` points at the intended deployment.
5. The stable URL's cache headers say `no-store`.
6. Only after the deployment is proven healthy, look at the `dashboardapi` function and the device credential.

Never weaken row-level security, expose a service credential or change database access rules to repair a deployment problem.

## What the dashboard shows

One page per view is described in [the dashboard](../observability/dashboard.md). Two details that matter when you check a new deployment:

**Fit scores** use one scale for every person: 0 to 100.

**The search status panel.** The System view's **Search** metric and **Latest search** card read `search_status` from the device snapshot (`career.applygo_dashboard_search_status`), computed for the selected person only. It uses the latest ingestion receipt for each assigned job-board source, the same basis as `get_run_ingestion`.

| Field | What it shows |
| --- | --- |
| **State** | `Running · resumable` (assigned sources remain or reviews are pending), `Running · all sources accounted` (retrieval and reviews are done), `Completed`, `Partial`, `Blocked`, `Failed` or `No run`. A running sweep is "In progress", not "Stale"; it is flagged idle after 6 hours without activity. |
| **ATS sources** | Attempted of assigned; succeeded with jobs; empty (checked, no postings); failed; remaining. A failed source has unknown coverage and is never counted as empty. Failed companies are listed. |
| **Official pages** | Sources that are checked by hand: assigned, unaccounted and deferred. |
| **Saved candidates / pending reviews** | With a **Backlog guard** line when more than 25 pending reviews block further ingestion. |
| **Persisted decisions** | Selected and deferred `search_candidate_decision` rows. Deferred rows include jobs waiting on an action, so this is not a count of completed deep reviews. |
| **Still open** | While a run is in progress, the work that keeps it open: ATS sources remaining, pending reviews, unaccounted official pages, official-page deferrals without a reason. |

The dashboard never says a run "can close" when all sources are accounted for, because completion also checks the funnel counts and the decision records. A run without a frozen source assignment says that coverage is not tracked instead of guessing.
