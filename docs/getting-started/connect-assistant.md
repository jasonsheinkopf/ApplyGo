# Connect your assistant to ApplyGo

Question answered: **How does my assistant get access to my ApplyGo data, and how do I take that access away?**

You create a pairing code that lasts five minutes, the assistant trades it for its own access through OAuth, and you can revoke that access at any time. No database password and no long-lived token is copied anywhere. Do this once, after [install step 3](install.md#3-deploy-the-functions) has deployed `applygomcp`.

The person the connection is for must already have a person record in the database ([install step 2](install.md#2-create-and-verify-the-database)). Without one, every tool call, including `get_capabilities`, is refused with `person_workspace_inactive`.

## What the connector is

The **ApplyGo connector** is how your assistant works with your ApplyGo data. It is a remote MCP server (MCP, the Model Context Protocol, is a standard way for an assistant to use outside tools) that runs as the `applygomcp` function in your Neon project:

```text
Your assistant or scheduled task -> ApplyGo connector (applygomcp, Neon Functions) -> your database (applygo_production)
```

It offers named tools such as `get_state`, `start_search_run` or `record_application_event`, never raw SQL. Each tool reads or writes one person's data, checks that the connection may see that person, and makes every write safe to retry. The full list, and how each tool behaves: [ApplyGo MCP tools](../automation/applygo-mcp.md).

Setup, onboarding, scheduled routines and day-to-day questions all go through it, so connecting it is step 7 of the [setup checklist](../../AGENTS.md#setup-checklist-about-50-minutes). A database connector (Neon's own) is still useful for setup and diagnosis, but normal work never needs one.

## How access works

`applygomcp` is a standard remote MCP server with its own OAuth 2.1 server:

- Discovery at `<applygomcp URL>/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`.
- Dynamic client registration (`/oauth/register`) for public clients, any `https` return address.
- Authorization code with PKCE `S256` only.
- The consent page asks for a **pairing code**. The code decides which people the connection may see and whether it is an `owner` (reads and routine writes) or `viewer` (reads only) connection.

Pairing codes are the same short-lived codes the dashboard uses ([dashboard access](../../playbooks/setup/dashboard-access.md)). The database stores only the code's SHA-256 hash, and a code expires after five minutes.

## 1. Create a pairing code

From your ApplyGo checkout:

```sh
export APPLYGO_OPERATOR_DIR="$(mktemp -d)/applygo-operator"
node scripts/operator/connect.mjs mint --persons <your-person-id>
```

It writes the plaintext code only to `$APPLYGO_OPERATOR_DIR/pairing.json` (mode `0600`) and prints one `insert into career.dashboard_pairing_code ...` statement holding the hash, the person IDs, the role and a five-minute expiry.

- Add more person IDs, comma-separated, if the connection should see more than one person.
- Add `--role viewer` for a connection that may only read. The default is `owner`.

Run that statement against **`applygo_production`**, in the Neon console's SQL editor or through your assistant's Neon connector (always naming the database; the project's default database is a different one). Read the row back and check `active` is true and `expires_at` is in the future.

## 2a. Connect a chat assistant

In your assistant's connector settings, add a custom MCP connector:

- **URL:** the `applygomcp` URL from the deploy run's summary.
- **Authentication:** OAuth. The assistant discovers and registers itself; you do not enter a client ID.

The assistant opens the ApplyGo consent page. Check that the return address shown is your assistant's, paste the pairing code from `pairing.json`, and choose **Allow access**. Then ask the assistant to call `get_capabilities`: it should report `backend: "neon"`.

Claude, ChatGPT and Gemini can each add a remote MCP connector with OAuth on some plans; Codex and Claude Code add MCP servers in their own settings. Connector menus differ by plan and change often. If your plan cannot add a custom connector, use 2b from a shell session (Claude Code or Codex) instead. Which assistant can run which routines: [which assistant](which-assistant.md).

## 2b. Connect a scripted or shell session (Claude Code, Codex)

Within the same five minutes:

```sh
node scripts/operator/connect.mjs connect --mcp-url <applygomcp URL>
node scripts/operator/mcp.mjs call get_capabilities '{"person_id":"<your-person-id>"}'
```

`connect` registers a client, completes the consent with the pairing code and PKCE, writes `config.json` (mode `0600`) for the operator scripts, and erases the plaintext code. The operator scripts and the sweep runner all read that one file. At the end of the session run `node scripts/operator/connect.mjs revoke` and delete the operator directory. [fresh-session.md](../operator/fresh-session.md) has the details.

## 3. Deactivate the code

The code stays valid until it expires, five minutes after you created it, and it can be used more than once in that time. Deactivate it as soon as the connection works:

```sh
node scripts/operator/connect.mjs deactivate-sql
```

Run the printed `update ... set active = false` statement the same way as the insert, and read back `active = false`.

## Check the connection before relying on it

A deployed function is not yet a working connection. After connecting, have the assistant call `get_capabilities` (it reports `backend: "neon"`, its tools and the people it may see) and `get_state` for each person the connection should see. Only then point scheduled routines at the connector ([routines](../../playbooks/routines/README.md)).

## Revoking access later

- A chat connector: remove it in the assistant's settings. Its refresh token stops working when the grant is revoked; to cut it off server-side, set `revoked_at` on its row in `career.mcp_grant` (or ask your agent to).
- A scripted session: `node scripts/operator/connect.mjs revoke`.

Never paste a pairing code, token or code hash into a chat, an issue or a commit.
