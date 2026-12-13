# `api/`: the dashboard's server endpoint

This folder holds one tiny program that runs on Vercel, next to your private dashboard, and passes the dashboard's requests on safely.

It is a **serverless function**: a small piece of code that Vercel starts only when a request arrives, with no server for you to manage. Vercel serves every file in `api/` at the matching web address, so `api/dashboard.mjs` answers `/api/dashboard` on your dashboard's own site.

## When it's used

- **`/api/dashboard`**: every time the dashboard loads data or you press a button on it (for example Applied, Pass or Approve to apply). The browser talks only to its own site; this function relays the request to the ApplyGo backend.
- It is deployed automatically with the dashboard whenever Vercel deploys the repository.

```mermaid
flowchart LR
  B["Your browser"] -->|"/api/dashboard + login token"| D["api/dashboard.mjs on Vercel"]
  D -->|"same request, forwarded"| N["dashboardapi function on Neon"]
  N --> DB[("Your database")]
```

## What's inside

| File | What it does |
| --- | --- |
| `dashboard.mjs` | Relays a dashboard request to the configured backend, the `dashboardapi` function next to your Neon database. It forwards only the request's query string and its `Authorization` header (the browser's device login token, created when you paired the browser), never cookies or other headers. |
| `_tests/` | The tests for `dashboard.mjs`. Vercel turns every file in `api/` into a public function except paths that start with `_`, so the tests live in a folder named `_tests`. |

Safety limits in `dashboard.mjs`:

- Only `GET` and `POST`; a `POST` must be JSON and at most 64 KB.
- The backend address comes from the Vercel environment variable `APPLYGO_DASHBOARD_API_URL` and must be an `https://` Neon Functions address. Without a valid one, every request gets `503 dashboard_backend_not_configured`.
- It gives the backend 20 seconds, refuses redirects, and passes back only a JSON reply of at most 2 MB.
- Every reply carries "do not cache" headers, so browsers and proxies keep no copy of your data.

The function holds no database password or other secret. Your device token is checked by the backend, not here.

## How to run / test it

It is covered by `npm run check` (run from the repository root). To run only its tests:

```sh
node --test api/_tests/dashboard-proxy.test.mjs
```

The tests use made-up addresses and a fake backend; they never contact a real service.

## Related

- [Deploy and authorize the dashboard](../docs/getting-started/vercel-dashboard.md): the Vercel settings, including `APPLYGO_DASHBOARD_API_URL`
- [Access and security](../docs/architecture/access-and-security.md): pairing, device tokens and who can read what
- [Architecture overview](../docs/architecture/overview.md): where Vercel and the Neon functions fit
- [`web/`](../web/README.md): the dashboard page that calls this endpoint
