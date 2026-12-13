# What ApplyGo costs to run

Question answered: **What will I pay each month, and which settings keep it low?**

For one person searching full time, expect about **$10–20 a month**, almost all of it the Neon database. GitHub Actions and the Vercel dashboard fit in free tiers, and your assistant runs on the subscription you already pay for.

Prices change. The measurements on this page come from one installation that searched for two people in December 2026. Check each provider's current pricing page before you sign up.

## The short answer

| Piece | What it does | Measured (two people, December 2026) | Estimate for one person |
|---|---|---|---|
| Neon Postgres and Neon Functions (Launch plan) | The database (jobs, decisions, runs, applications) and the ApplyGo functions next to it | About $9–10 a month: 7.5–12 GB of transfer a day (500 GB a month is included), 60–70 compute hours a month, about $3 of storage | **About $10–20 a month** |
| GitHub Actions | The scheduled job-board sweep | About 1,750 minutes in 30 days, at two runs a day for each person | **$0 on a public fork**, where standard runner minutes are free. A private repository gets 2,000 free minutes a month on GitHub Free |
| Vercel (Hobby) | Hosts the private dashboard | Dashboard only | **$0** |
| Your AI assistant | Setup, the onboarding interview, scheduled tasks, résumés | Your existing subscription | No API key needed |

You do not need an OpenAI or Anthropic API key. [Which assistant does what](which-assistant.md).

## Where the database money goes

Neon bills three things:

```text
monthly cost ≈ max(0, transfer_GB − 500) × $0.10   (network transfer above the included 500 GB)
             + compute_CU_hours × $0.106            (time the database is awake, times its size)
             + ~$3                                  (storage)
```

- **Network transfer** is the data the database sends back to the ApplyGo functions. It is the one to watch: a sweep makes hundreds of calls, so a query that returns more rows than it needs is multiplied. The measured installation moved 7.5–12 GB a day, well inside the included 500 GB a month.
- **Compute** is the time the database is awake. It sleeps when nothing calls it, so the number of sweeps a day sets most of this cost.
- **Storage** is small: job postings and decisions are text.

## Settings that keep it cheap

1. **Cap full search runs at two a day for each person.** A new run starts only if fewer than two started today for that person and the newest one started at least 10 hours ago. Continuing an open run is always allowed. The sweep workflow enforces this from the installation's `sweep_policy` in the database (`max_runs_per_day`, default `2`, and `min_run_gap_hours`, default `10`; change them with `update_installation_settings`). The trade-off: a new posting can take up to about 12 hours to show up. On the measured installation the cap roughly halved database compute.
2. **Close finished runs.** An open run blocks the next scheduled run from starting. The Job Search Funnel routine closes a run once every source has an outcome.
3. **Let the database sleep.** Keep scale-to-zero on. Do not run monitors that poll the database every minute.
4. **Optional: cap autoscaling at 2 CU.** This bounds the worst case if a runaway job keeps the database busy. Searches get slightly slower during big sweeps.
5. **Watch the counters.** Turn on the [automatic price alerts](#automatic-price-alerts) below. A shell assistant with the Neon connector also logs the counters on every Job Search Funnel run and projects the month.
6. **Keep CI evidence briefly.** The CI workflows keep their test evidence (browser screenshots, pipeline reports, rendered diagrams) for 3 days. GitHub otherwise keeps artifacts for 90 days, and a private repository pays for the stored gigabytes even when every minute is free.

## If you search for two people

Each extra person adds their own runs. A search limited to a small set of companies costs little; a broad second search roughly doubles database compute.

On GitHub Actions, two people at two runs a day used about 1,750 minutes in 30 days. That is free on a public fork and close to the 2,000 free minutes of a private repository on GitHub Free. Give a search-only person a smaller company list, or run their searches less often.

## Hard caps (set during setup)

- **GitHub:** keep the Actions spending limit at $0, so the sweep pauses instead of billing if a private repository runs out of free minutes.
- **Vercel Hobby:** free, with hard limits; nothing to set.
- **Neon:** set its spending or usage limits if your plan offers them, and keep scale-to-zero on.

## Automatic price alerts

The **ApplyGo Cost Check** workflow ([`.github/workflows/applygo-cost-check.yml`](../../.github/workflows/applygo-cost-check.yml), script [`scripts/cost/neon-cost-check.mjs`](../../scripts/cost/neon-cost-check.mjs)) watches your own Neon bill once a day:

- **What it reads.** Neon's usage counters for the current billing period (`data_transfer_bytes`, `compute_time_seconds`), through the Neon API. It projects the month with the formula above, from the change since the previous day's check (or the average so far, on the first run).
- **When it alerts.** The first time each month the projection crosses a threshold (default $20, $30 and $40), the run fails with a `ApplyGo cost alert` error. It also fails when transfer jumps more than 15 GB in 24 hours.
- **How the alert reaches you.** A failed run is the alert: GitHub emails the person who last changed the workflow's schedule (normally you, the owner of the fork) when a scheduled run fails. Each run's summary shows the amounts. If the check cannot read Neon (for example a revoked API key), the run fails too, with `Cost check failed`.
- **What it prints.** Only dollars, GB and CU-hours, never the project ID or personal data, because a public fork's Actions logs are public. It never runs on pull requests.
- **What it uses.** About one Actions minute a day: free on a public fork, and about 30 of a private repository's 2,000 free minutes a month.

### Turn it on

In your repository, open **Settings → Secrets and variables → Actions** and set:

1. Secret `NEON_API_KEY`: the Neon API key. The deploy workflow uses the same secret.
2. Secret or variable `NEON_PROJECT_ID`: your Neon project. If neither is set, the check reads the only project the key can see.
3. Variable `APPLYGO_COST_CHECK_ENABLED` = `true`.

On a fork, also enable workflows once on the **Actions** tab.

The thresholds live in the database as the installation's `cost_alerts` (`thresholds_usd`, default `[20, 30, 40]`, and `spike_gb`, default `15`). Agents read them with `get_installation_settings` and change them with `update_installation_settings`. The workflow cannot reach the database, so it reads the optional variables `APPLYGO_COST_THRESHOLDS` (for example `15,25,35`) and `APPLYGO_COST_SPIKE_GB` instead and uses the same defaults when they are unset. When you change `cost_alerts`, set the two variables to the same values.

Without `APPLYGO_COST_CHECK_ENABLED` the job is skipped. With it but without `NEON_API_KEY`, the run ends successfully with a "not set up" notice.

### What the check does not cover

It watches Neon only. It does not count GitHub Actions minutes, and it does not warn you when GitHub pauses scheduled workflows, which it does in a public repository after 60 days without activity. Check the **Actions** tab now and then.
