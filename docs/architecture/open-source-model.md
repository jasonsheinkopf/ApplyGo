# Open-source model

Question answered: **How do the public upstream repository, each person's fork and their own services fit together, and how do updates and improvements move between them?**

ApplyGo is published as one public **upstream** repository. Each person **forks** it and runs their own copy from the fork, with their own Neon project, Vercel project and assistant. Updates come in by syncing the fork, and improvements go back as pull requests. No installation depends on another, and the upstream maintainer takes no part in anyone's installation.

Back to the [architecture overview](overview.md). The steps for contributors: [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## 8. Open-source model

```mermaid
flowchart TB
  UP["Upstream repo, public"]
  F1["Your fork"]
  F2["Someone else's fork"]
  UP -->|"fork, then Sync fork"| F1
  UP -->|"fork, then Sync fork"| F2
  F1 -->|"pull request"| UP
  F2 -->|"pull request"| UP
  F1 --> S1[("Your Neon and Vercel")]
  F2 --> S2[("Their Neon and Vercel")]
```

## Updating a fork

A fork does not update itself. Your agent reads what changed upstream, explains it, and then brings the code, the database and the functions up to date in that order, because new function code can depend on a new migration.

```mermaid
sequenceDiagram
  participant U as Upstream
  participant F as Your fork
  participant A as Your agent
  participant N as Your Neon

  A->>U: Read what changed since your version
  A->>A: Explain the changes to you
  A->>F: Sync fork
  A->>N: Apply new migrations with upgrade (dry run first)
  A->>F: Run "Deploy Neon functions"
  F->>N: Deploy, smoke checks
  A->>A: Run the tests and the setup test
```

The database step is `node neon/migrate.mjs upgrade`: a dry run that lists the files your database has not recorded, a check of each against the database, then `--apply` ([schema evolution](../development/schema-evolution.md#apply-it-to-an-installation)).

Vercel redeploys the dashboard on its own when the fork's `main` changes.

## Sending an improvement back

1. Make a branch in your fork and change code, docs or playbooks. Keep personal data out: it belongs in your database.
2. Run the checks (`npm run build:demo && npm run check`, plus the tests for what you touched).
3. Open a pull request from your fork to upstream. Pull request checks from forks run without secrets.

## Why a fork, and what that means

| GitHub fact | What ApplyGo does about it |
| --- | --- |
| A fork stays linked to upstream | **Sync fork** brings updates in; pull requests send improvements back. A plain clone has nowhere to push and drifts. |
| A fork of a public repository is public | Nothing personal is ever in the repository ([where data lives](where-data-lives.md)). A check in CI and in `npm run check` fails when a tracked file gains personal data (`scripts/checks/check-private-data.mjs`). |
| Actions logs on a public fork are public | The sweep and scripts print counts and opaque IDs only. |
| Workflows start disabled on a fork | You enable Actions once on the fork's Actions tab during setup. |
| Secrets are not copied to forks | Each person sets their own during [setup](setup-and-onboarding.md#3-setup-sequence). |
| Scheduled workflows on a public repository pause after 60 days without repository activity | ApplyGo does not detect this yet. If the sweep stops, re-enable the workflow on the fork's Actions tab. |

The cost of this model is that every person operates their own services. There is no hosted ApplyGo to sign up for, and each update is a step the person (or their agent) has to take.
