---
id: applygo.dashboard-access
version: 3
parameter: installation
---

# Dashboard device access

Question answered: **How should ApplyGo authorize, inspect, and revoke dashboard devices without OAuth?**

The person's assistant follows this playbook when the person asks to pair a browser with their private dashboard, to list paired devices or to revoke one.

ApplyGo dashboard authentication uses **five-minute device pairing links only**. Google/OAuth is not a dashboard authentication mechanism. Gmail integrations are unrelated and unaffected.

## Authorize a device

When the user asks to authorize a device:

1. Resolve the correct ApplyGo installation (its canonical runtime database and its dashboard URL) and the explicit `person_id` set this device should be allowed to view. Write the pairing row to the canonical runtime database (Neon `applygo_production`), never to a Supabase rollback snapshot: `applygo-dashboard-api` never sees a row written there and the exchange fails with `invalid_or_expired_pairing_link` (401).
2. Generate at least 32 cryptographically random bytes and encode them URL-safely.
3. SHA-256 hash the plaintext code locally.
4. Read database time and insert one `career.dashboard_pairing_code` row with the hash, authorized person set, `role`, `active=true`, and `expires_at = now() + interval '5 minutes'`. Use `role='owner'` for the person's own devices: only an owner device may use the dashboard buttons (Approve to apply and Not now, Applied, Pass, Invalid, Move to Jobs, Dismiss and the networking marks). A `viewer` device (the column default) can read every view and open resume links; the page shows it no buttons, and the API answers `owner_required` (HTTP 403) if it tries a write.
5. Return the private pairing link and exact expiry through the supported secure authorization flow. The link is `https://<dashboard host>/?pair=<plaintext-code>` (`docs/getting-started/vercel-dashboard.md`).
6. Never persist the plaintext code.
7. Before handing over the link, re-read the inserted row by `code_hash` in the runtime database to confirm it is active and unexpired there. If the user reports the link failed, check `use_count` on that row: `0` together with a 401 means the row is in the wrong database or expired.

A pairing code is **not consumed on first use**. It remains valid until its five-minute deadline and may authorize multiple devices during that window. Each successful exchange creates a distinct `career.dashboard_device` credential, so devices can later be revoked independently.

## Browser behavior

The Vercel frontend removes the pairing code from the visible URL, POSTs it to `applygo-dashboard-api`, receives one new device credential, and stores that credential in browser localStorage. Future visits to the plain production URL use that device credential automatically.

No login screen, Google account, email address, or deployment-specific permanent token is required.

## List devices

Read `career.dashboard_device`, normally active rows first. Report useful non-secret fields such as:

- device id;
- label;
- authorized person set;
- role (`owner` or `viewer`; the grant's role in `career.dashboard_access` decides who may use the dashboard buttons);
- paired time;
- last seen time (reliable after a successful authenticated dashboard view; updates are throttled to at most once per five minutes);
- active state.

Never reveal `credential_hash`. Treat it as sensitive credential material: it is used by internal hash-accepting RPCs.

## Revoke a device

Use `career.revoke_dashboard_device(device_id)`. Re-read the device and associated access state before reporting success.

Revoking one device must not revoke sibling devices created from the same pairing link.

## Security contract

- Pairing code entropy: at least 32 random bytes.
- Pairing TTL: five minutes unless the user explicitly requests a different short-lived window.
- Pairing codes are reusable only during their validity window.
- The canonical runtime database (Neon `applygo_production`) stores only pairing-code hashes and device-credential hashes.
- Vercel holds only the dashboard API URL (`APPLYGO_DASHBOARD_API_URL`), and the only secret the browser keeps is its device credential; neither receives a database URL or a database credential.
- `applygo-dashboard-api` is the only exchange/read boundary and uses custom high-entropy authentication.
- Only a successful authorized GET may update that active device's `last_seen_at`; invalid or revoked credentials return before the write, and the credential hash never leaves the database boundary.
- RLS stays enabled; browser roles do not get direct table access.
- A frontend redeploy must not invalidate paired devices.

## Reproducibility

GitHub is the version-controlled source for the pairing schema, API behavior, frontend behavior, and this agent contract. Installation-specific pairing codes and devices live only in canonical runtime state.

