# Resumable installation manifest

Question answered: **How does a half-finished setup know which Neon and Vercel resources are already mine, so a retry does not create duplicates?**

The manifest is a small private file that records which provider resources belong to your installation and which provisioning steps were verified. Create it before you create anything at a provider, and reuse it on every retry. It complements the setup checklist in your database ([`AGENTS.md`](../../AGENTS.md#start-or-resume)): the checklist tracks progress through setup, and the manifest holds the resource references.

## What it holds

The file lives outside tracked source, at `.applygo-installation/manifest.json` (already in `.gitignore`). The helper module is [`scripts/installation-manifest.mjs`](../../scripts/installation-manifest.mjs); it makes no provider calls of its own.

| It holds | It must never hold |
| --- | --- |
| A random six-character hexadecimal installation ID | Credentials or secret values |
| The desired Vercel project name (`applygo-<id>`) | Personal data or résumé content |
| Opaque resource references (project, branch and database names) | Mailbox data |
| Secret *reference names*, such as `env:DIRECT_URL` | |
| The state of each step: `pending`, `succeeded` or `failed`, with an attempt count | |

## Create it (once)

A new manifest needs a real answer from Vercel that the project name is free; the module rejects a guessed or local-only check. Run this from your ApplyGo checkout with a Vercel token in your shell as `VERCEL_TOKEN` (and `VERCEL_TEAM_ID` only if the project will live in a team):

```sh
node --input-type=module -e '
import { loadOrCreateManifest } from "./scripts/installation-manifest.mjs";
const team = process.env.VERCEL_TEAM_ID ? `?teamId=${process.env.VERCEL_TEAM_ID}` : "";
const checkVercelProjectName = async (name) => {
  const r = await fetch(`https://api.vercel.com/v9/projects/${name}${team}`, {
    headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}` },
  });
  if (r.status === 404) return { available: true, provider_checked: true };
  if (r.ok) return { available: false, provider_checked: true };
  throw new Error(`Vercel check failed: HTTP ${r.status}`);
};
const { manifest, reused } = await loadOrCreateManifest({
  path: ".applygo-installation/manifest.json",
  checkVercelProjectName,
});
console.log(reused ? "reused" : "created", manifest.desired.vercel_project_name);
'
```

If the name is taken, the module draws a new ID and asks again, up to eight times. If the file already exists, the module validates and reuses it and does not ask Vercel again. Use the printed name when you create the Vercel project in [install step 4](install.md#4-deploy-the-private-dashboard).

## Record each step

Mark a step `succeeded` only after you have read back the provider state that the table below names; a request that was accepted is not enough, and the module refuses a success without `verified: true`. Record failures too: the attempt count goes up and the step can be retried.

```sh
node --input-type=module -e '
import { loadManifest, recordStepResult, saveManifest } from "./scripts/installation-manifest.mjs";
const path = ".applygo-installation/manifest.json";
const next = recordStepResult(await loadManifest(path), "neon_database", {
  status: "succeeded",
  verified: true,
  resourceRefs: { neon: { project_ref: "<neon-project-id>", branch_ref: "<branch-id>", database_name: "applygo_production" } },
  secretRefs: { neon_database_url: "env:DIRECT_URL" },
});
await saveManifest(path, next);
'
```

For a failure, pass `{ status: "failed", errorCode: "<short_code>" }` instead. Secret references are names such as `env:DIRECT_URL` or `provider-secret:neon/applygo_runtime`, never values.

## The four steps

| Step key | When to record it | Verification required |
| --- | --- | --- |
| `neon_database` | After [install step 2](install.md#2-create-and-verify-the-database) | Migrations applied to `applygo_production` (not the default `neondb`) and an authorized read and write there |
| `supabase_functions_vault` (a legacy key name; it means **the Neon functions deploy**) | After [install step 3](install.md#3-deploy-the-functions) | The deploy run's smoke checks pass for all four functions and `get_capabilities` reports `backend: "neon"` |
| `vercel_dashboard` | After [install step 4](install.md#4-deploy-the-private-dashboard) | A READY production deployment, the authorization shell at the URL Vercel returned, and 401 without a device credential. Record that URL as `resourceRefs.vercel.confirmed_url` only after reading it back |
| `client_connections` | After [first connection](connect-assistant.md) and [install step 7](install.md#7-test-once-then-schedule) | An authenticated read and an authorized write from each assistant you use |

The second step's key, `supabase_functions_vault`, is a legacy name from the retired backend. The module still requires that exact key. Leave `resources.supabase.project_ref` empty.

The module records state. It does not create anything at Neon or Vercel, and a manifest with every step `succeeded` is not by itself proof of a working installation. [Completion means evidence](install.md#completion-means-evidence) lists the end-to-end checks.

## The manifest is not the operator's `installation.json`

The operator scripts and shell routines read a second private file, `installation.json` in the operator directory. It holds only the bootstrap values a session needs to reach the database: `repository`, `mcp_url`, `neon_project_id` and `database_name`. Everything else about the installation (its people, the owner, the sweep's run cap, cost alerts, the scheduled tasks the watchdog checks) is a database setting, read with `get_installation_settings` ([fresh operator session](../operator/fresh-session.md#installationjson-bootstrap-only)). Each person's résumé bases are in the database too (`get_resume_bases`). An older file's `private_drive_folder_id` is ignored.
