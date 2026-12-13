# Access and security

Question answered: **Who and what can reach ApplyGo data, how does each caller prove who it is, and which secret reaches which service?**

Four kinds of caller reach the data: your assistant, your browser, the scheduled sweep and the job-cache refresher. Each proves itself with its own short-lived or revocable credential, and the database stores only hashes of those credentials. No caller is handed a database password, and each secret lives in the one service that uses it.

Back to the [architecture overview](overview.md). Details: [connect your assistant](../getting-started/connect-assistant.md), [dashboard access](../../playbooks/setup/dashboard-access.md), [ApplyGo MCP tools](../automation/applygo-mcp.md). Reporting a security problem: [`SECURITY.md`](../../SECURITY.md).

Terms used on this page:

| Term | Meaning |
| --- | --- |
| Pairing code | A random code, valid for five minutes, that grants a named set of people and a role to whoever redeems it. |
| Grant | The stored result of redeeming a pairing code: which people a connection or device may reach, and as owner or viewer. |
| OIDC token | A short-lived identity token GitHub mints for one workflow run. |
| PKCE | An OAuth safeguard: the client proves at the token step that it is the one that started the sign-in. |
| RLS | Row-level security, a PostgreSQL feature that hides a table's rows from roles without a matching policy. |

## 6. Access and security

### Trust model

ApplyGo is one person's (or one household's) trusted installation with a private dashboard. It is not a public service shared by strangers. Whoever runs the installation, and any tool they connect with owner rights, can read the career data. Separate `person_id` values keep people from being mixed up by accident; they do not hide one person's data from the installation's administrator ([several people](multi-person.md)).

### Four ways in

```mermaid
flowchart LR
  AI["Assistant"] -->|"OAuth token"| MCP["MCP server (applygomcp)"]
  BR["Browser"] -->|"device token"| PX["Vercel /api/dashboard"]
  PX --> DAPI["Dashboard API (dashboardapi)"]
  GA["Sweep workflow"] -->|"GitHub OIDC token"| RELAY["GitHub relay (githubrelay)"]
  RELAY -->|"internal token"| MCP
  TRIG["Neon schedule trigger"] -->|"trigger header"| HYD["Job-cache refresher (atshydrator)"]
  MCP --> DB[("Database")]
  DAPI --> DB
  HYD --> DB
```

| Caller | Proves itself with | Checked by | Can do |
| --- | --- | --- | --- |
| Assistant (Claude, ChatGPT, a scripted session) | OAuth 2.1 access token (1 hour, refreshable), granted with a pairing code | `applygomcp` against `mcp_grant` (hash) | The people and role the pairing code named |
| Browser | Device credential in `localStorage`, from a pairing link | `dashboardapi` against `dashboard_device` and `dashboard_access` (hashes) | Read the named people's dashboard and resume links; with an owner grant also approve to apply, job feedback, Move to Jobs and the networking marks |
| Sweep workflow | A GitHub OIDC token minted for that run, audience `applygo-ats-sweep` | `githubrelay`: signature, the one trusted repository and owner (names and numeric IDs), workflow file `applygo-ats-sweep.yml` on `main`, `schedule` or `workflow_dispatch` event | Only the sweep tools (start or continue the sweep, ingest, hard-filter rejections, record issues) |
| Relay → MCP | Internal token in both functions' environment | `applygomcp` internal route | Forward one allowlisted tool call for one person |
| Hydrator schedule | Neon's trigger header (clients cannot set it) or the optional hydrator token | `atshydrator` | Refresh the shared ATS cache |

### Connecting an assistant: OAuth with a pairing code

```mermaid
sequenceDiagram
  participant Y as You
  participant A as Assistant
  participant M as applygomcp
  participant D as Database

  Note over Y,D: Agent makes a pairing code and stores only its hash (5 min)
  A->>M: Discover OAuth, register client
  A->>M: Authorize (PKCE S256)
  M-->>Y: Consent page asks for the code
  Y->>M: Enter pairing code
  M->>D: Match hash, copy people and role
  M-->>A: Authorization code
  A->>M: Exchange code and verifier
  M->>D: Save token hashes in mcp_grant
  M-->>A: Access and refresh token
  A->>M: Tool calls with the token
```

The browser follows the same idea: a five-minute pairing link is exchanged once per device for its own device credential, and each device can be revoked on its own.

The database stores only SHA-256 hashes of pairing codes, device credentials and tokens, so a copy of the database does not let anyone sign in. Revoking a grant (`revoked_at` on `mcp_grant`) or a device (`active = false`) cuts it off on the server.

### Owner and viewer

A pairing code names a set of person IDs and a role. An owner can read and write; a viewer can only read. Use a viewer grant for someone who should see a search without being able to change it.

| | Owner | Viewer |
| --- | --- | --- |
| ApplyGo tools: reads | Yes | Yes |
| ApplyGo tools: writes | Yes | Refused (`owner_access_required`) |
| Dashboard: read every view, resume links | Yes | Yes |
| Dashboard: every button that writes (Approve to apply, Not now, Applied, Pass, Invalid, Move to Jobs, Dismiss, the networking marks) | Yes | Refused (HTTP 403 `owner_required`); the page shows the same lists without the buttons |

The dashboard checks the role of the device's grant for that person (`dashboard_access.role`), so one device can be an owner for one person and a viewer for another.

Four database functions make the dashboard's writes:

| Function | Buttons | Owner check added in |
| --- | --- | --- |
| `applygo_dashboard_apply_approval_for_device` | Approve to apply, Not now | migration 029 |
| `applygo_dashboard_job_feedback_for_device` (also called by the reason-code wrapper) | Applied, Pass, Invalid, Dismiss | migration 030 |
| `applygo_dashboard_promote_job_for_device` | Move to Jobs | migration 030 |
| `applygo_dashboard_network_action_for_device` | Mark invited, accepted, heads-up sent | migration 030 |

Each one answers in three ways:

- no active device listing the person, or no active grant for the person on that device: no result, and the API answers 401 `device_not_authorized`;
- an active grant that is not `owner`: `owner_required`, nothing is written, and the API answers 403;
- an active `owner` grant: the function's own rules (for approvals: at most 5 a day, only open recommended jobs).

Feedback needs an owner grant because it changes the person's data: Pass, Invalid and Dismiss take a job off the list, and Applied records an application.

The check lives in the database function, and the API adds none of its own. On a database where migrations 029 and 030 are not applied, any active grant can write, so apply them. Each profile in a dashboard response carries the device's `role` for that person, and the page hides every write button when it is `viewer`.

A pairing code inserted without a role makes `viewer` devices (the column default). Pair the person's own devices with role `owner` ([dashboard access](../../playbooks/setup/dashboard-access.md)).

### Which secret reaches which service

```mermaid
flowchart LR
  KEY["NEON_API_KEY (GitHub)"] -->|"deploy writes"| ENV["Function environment: database URL, internal token"]
  OPT["Optional keys (GitHub)"] -->|"deploy writes"| ENV
  ENV --> DB[("Database")]
  OIDC["OIDC token (per run)"] --> RELAY["GitHub relay (githubrelay)"]
  ADDR["API address (Vercel)"] --> PX["/api/dashboard"]
  DEV["Device token (browser)"] --> PX
  PX --> DAPI["Dashboard API (dashboardapi)"]
  OAUTH["OAuth token (assistant)"] --> MCP["MCP server (applygomcp)"]
```

- `NEON_API_KEY` never leaves GitHub Actions and the Neon API. The deploy uses it to fetch the `applygo_runtime` connection string and to derive the internal token, then writes both into the functions' encrypted environment.
- The database URL is only in the Neon function environment. The functions refuse any host that is not `*.neon.tech` or any database other than `applygo_production`, and answer 503 before a query.
- Vercel holds only the `dashboardapi` address. Its proxy forwards only to a Neon Functions host and never sees a database credential.
- The assistant holds only its own OAuth tokens. No database password is ever given to an assistant for normal use.
- Storage keys are injected by Neon into the function; resume files are reached through 15-minute signed links for keys under the person's own prefix.

### Other guards

- Dashboard responses are `no-store`; the page sets a strict Content Security Policy, denies framing and is `noindex` (`vercel.json`).
- OAuth client registration is limited to `https` return addresses and 100 registrations an hour; a consent attempt allows 5 wrong codes.
- The relay's sweep path can only record hard-filter rejections, never a recommendation, and can only start or continue the frozen sweep contract.
- The relay trusts exactly one repository: the one whose deploy workflow deployed it. The deploy copies that repository's name and numeric repository and owner IDs from the GitHub context into the relay's environment (`APPLYGO_GITHUB_*`), so a fork's relay trusts only that fork. With any of them missing, the relay refuses every call.

### Database privileges

- Every table in the `career` schema has row-level security turned on and no policies, so a role without `BYPASSRLS` sees no rows. Only the owner role and the functions' runtime role (`applygo_runtime`, `BYPASSRLS`, no superuser) read them. A database advisor's "RLS enabled, no policy" notice is therefore expected. Still check grants and views, not only RLS.
- Browsers never get a database role. The dashboard functions that take a device credential revoke `EXECUTE` from `PUBLIC`, grant it only to the roles that need it, use a fixed `search_path`, and check the device's person set before any person-specific read or write.
- `neon/validation/health.sql` lists tables with RLS off and the grants on the job-board service functions ([health checks](../troubleshooting/health-checks.md#2-database)).

### Browser pairing: what to know

- A pairing code is at least 32 random bytes, stored only as a hash, names an explicit person set and expires after five minutes. Each successful exchange makes a separate, revocable device credential. A pairing link can be used more than once until it expires, so keep it private for those five minutes.
- The page removes the pairing code from the visible address and keeps the device credential in `localStorage`. That is not an HttpOnly cookie: script injection or a hostile browser extension could read it, which is why the page has a strict Content Security Policy.
- A pairing link can still appear in browser history or request logs after the address is cleaned. Never put one in a screenshot, a README, analytics or an issue.
- Hashes of codes, devices and tokens are sensitive credential material even though they are not the secrets themselves. Do not publish them.
- Revoke a device with `career.revoke_dashboard_device` and read back that its device and access rows are inactive. **Forget this browser** on the page only clears that browser's storage.

### The hydrator

`atshydrator` refreshes the shared job-board cache. It accepts a run only with Neon's trigger header (clients cannot set it) or the optional hydrator token, and the boards it calls come from the database, never from the request. Even a run it accepts can only refresh public job-board data; it reads no private career data.

### Git, forks and making a repository public

Source code, migrations, generic playbooks and fictional fixtures belong in Git. Résumés, inbox evidence, career exports, pairing links, device hashes, job-search policy, task IDs and anything a function returned at run time do not ([where data lives](where-data-lives.md)). `npm run check` includes a personal-data scan of tracked files.

A private repository is not safe to make public just because its latest files are clean. Review the whole Git history, branches, issues and comments, pull requests, Actions logs and artifacts, releases and attachments first; cleaning the current files erases none of them. Record what you checked and what is still unverified.

### Sharing a demo

Use the demo build (`npm run build:demo`, fictional data from `examples/dashboard-demo.json`, writes and network calls turned off), never a paired production dashboard. Screenshots must show no browser address, account menu, message or real application history ([build and verify](../development/verification.md#safe-screenshot-fixture)).

### Checking it

Run the repository checks in [build and verify](../development/verification.md). On a live installation:

- query RLS and the table and function grants;
- check that a request with no credential, or a wrong one, gets 401;
- check that an unpaired browser sees only the pairing screen;
- check that each device and connection sees only its permitted people;
- re-read every permission change after you make it.

A review is evidence for the day it was made, not a guarantee that nothing can leak.
