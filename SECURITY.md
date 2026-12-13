# Security policy

This page says how to report a security problem and what is in scope. How ApplyGo
protects data (who can reach it, with which credential) is described in
[access and security](docs/architecture/access-and-security.md).

## Report a vulnerability privately

Please report security problems **privately**, never in a public issue,
discussion or pull request.

1. Open this repository's **Security** tab.
2. Choose **Report a vulnerability**. This opens a private security advisory
   that only you and the maintainers can read.
3. Describe the problem, the affected files or endpoints, how to reproduce it
   and what an attacker could do with it.

If the **Report a vulnerability** button is missing, open a public issue that
says only "please enable private vulnerability reporting" (no details), and a
maintainer will turn it on.

The maintainers aim to acknowledge a report within a few days, agree a fix and
a disclosure date with you, and credit you in the advisory unless you prefer
otherwise. Fixes ship as a normal release; each person then updates their fork
(see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Never post secrets or personal data

ApplyGo installations hold job-search data about real people. When you report
anything, in private or in public:

- do not paste API keys, tokens, database URLs, OAuth client secrets, pairing
  codes, device tokens or cookies; rotate any you exposed by accident;
- do not paste personal data from any installation (names, email addresses,
  resumes, applications, target companies, person IDs); replace it with
  example values such as `alex`, `alex@example.com` and `<your-project-ref>`;
- redact screenshots and Actions logs before attaching them. Actions logs and
  artifacts on a public fork are public.

## In scope

- **MCP server authentication**: the OAuth flow, client registration and token
  handling of `applygo-mcp`, and the agent pairing flow.
- **Dashboard API**: device authorization, the dashboard proxy, the
  device-authorized database functions, and anything that lets one person read
  or change another person's data.
- **The GitHub relay** (`applygo-github-relay`): GitHub OIDC token checks
  (repository, workflow, event and audience claims) and the operations it
  forwards.
- **Secrets handling**: where keys and tokens are stored, how they reach the
  functions and the dashboard, and anything that prints or commits them
  (including Actions logs and artifacts).
- **Database access control**: grants, row ownership checks and migrations
  that could weaken them.
- **The apply engine and credential vault** under `apply/`.
- **Workflows in `.github/workflows/`** that could run untrusted code with
  secrets or write access.

## Out of scope

- Problems in a person's own deployment that come from their own settings
  (for example a leaked key they committed to their fork). Tell that person
  privately; the maintainers will help you reach them if needed.
- Vulnerabilities in third-party services (GitHub, Neon, Vercel, job boards).
  Report those to the vendor.
- Denial of service by volume, and findings that need a compromised device or
  account.

## Supported versions

Only the latest release on the default branch of the upstream repository gets
security fixes. Keep your fork in sync to receive them.
