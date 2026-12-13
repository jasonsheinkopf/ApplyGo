# Build your career profile

Question answered: **How does ApplyGo turn a résumé and a conversation into the profile that every search, résumé and application draws on?**

A résumé is the starting index, not the profile. Your assistant reads it, then interviews you about what you did and what you want, and saves the result as structured evidence in your database. The interview can stop and resume at any point, and nothing is searched or scheduled until you have confirmed your rules.

```mermaid
flowchart LR
  R["Résumé or existing profile"] --> P["Read the facts it states"]
  P --> I["Guided conversation: evidence and goals"]
  I --> E[("Evidence, with where each fact came from")]
  E --> H["Role directions, and your reactions"]
  H --> G["Resolve gaps and conflicts"]
  G --> S["Search rules"]
  S --> A["Ready for the first search"]
```

The instructions your assistant follows are in [`playbooks/setup/profile-onboarding.md`](../../playbooks/setup/profile-onboarding.md) and [`playbooks/setup/search-preferences.md`](../../playbooks/setup/search-preferences.md). This page explains the stages to you.

## The four stages

| Stage | What happens | Result |
| --- | --- | --- |
| A. Identity and workspace | The assistant finds or creates your person record and workspace. | One `career.person` row and one `career.person_workspace` row |
| B. Résumé import | It reads your résumés and records what they state. | Facts, each marked with its source and any uncertainty |
| C. Guided conversation | It asks about your work and your goals, a few questions at a time. | Evidence-backed claims, numbers and skills; role directions you have reacted to |
| D. Search rules | It confirms your hard rules and your preferences with you. | A search policy the filters can apply safely |

### Stage A: identity and workspace

The assistant finds or creates one `career.person` row and one `career.person_workspace` row, with a stable `person_id` and a unique `profile_slug`. It recommends Google Drive once and, if you want it, creates your folders (`Intake résumés`, `Résumé templates`, `Applications` under `ApplyGo/<your name>/`) and records them in your workspace (`save_drive_folders`); without Drive everything stays in your database ([Drive layout](../getting-started/replication-guide.md#drive-layout)). It never copies another person's career evidence into a new profile.

On every return visit it reads the saved state before it asks anything. The checkpoint says what is complete, what is still open and what to do next.

### Stage B: résumé import

From each résumé the assistant records:

- education;
- employers, titles and dates;
- projects and publications;
- skills and tools;
- accomplishments and numbers;
- evidence of leadership, customer-facing work or teaching;
- anything uncertain or ambiguous.

It stores where each fact came from and marks uncertainty. It does not assume the résumé's wording is complete, current or the best way to describe the work.

### Stage C: guided conversation about evidence and goals

The conversation should feel like career guidance, not form filling. The assistant:

- starts from what it already knows instead of starting over;
- uses the language you prefer;
- asks one question, or one small group of questions, at a time;
- sums up progress now and then, and gives something useful back;
- records a preference whenever you state one;
- asks in detail about recent and important work first;
- does not make you name job titles you may not know;
- proposes role families (groups of similar jobs), explains why they fit, and checks them against concrete examples and your reactions;
- keeps hard exclusions apart from dislikes, preferences and nice-to-haves;
- saves partial progress, so you can leave and come back.

Questions it may ask about a piece of work:

- What were you actually responsible for?
- What was difficult or unclear?
- What did you personally own or decide?
- Who used or depended on the work?
- Which teams, customers, suppliers, experts or leaders did you work with?
- Which tools and systems did you use directly?
- How was quality judged?
- What changed because of the work?
- Is there a number you can defend: scale, time, adoption, cost, revenue, accuracy, volume, customers or people affected?
- What important work never made it onto the résumé?
- What went wrong or changed direction, and what did you learn?

It then covers, where they apply: projects, research and publications; leadership and mentoring; talks and writing; awards and certifications; domain expertise; and stories that would be useful in an interview.

### Stage D: search rules

The assistant sets your hard rules separately from the search strategy, which adapts over time, and reads the rules back to you before anything is automated. It keeps four levels apart:

- exclude entirely;
- eligible, but lower priority;
- prefer;
- nice to have.

## How the evidence is stored

Each claim links to the experience, project, education entry or publication that supports it. A number is a separate fact with its unit, time frame and confidence. A skill is linked to the claims that show it, so no skill is an unsupported keyword. A correction keeps the earlier value in the change history.

```mermaid
flowchart LR
  X["Experience, project, education or publication"] --> C["Claim"]
  C --> M["Metric"]
  C --> CS["Claim-to-skill link"]
  CS --> S["Skill"]
  SRC["Source: résumé or conversation"] --> C
```

The reason for this shape: later work (tailored résumés, application answers, interview preparation) may use only claims that have evidence behind them, so each claim must point at its evidence.

## Stopping and resuming

Your workspace keeps enough state to answer:

- Which résumés and other sources have been imported?
- Which major roles have credible evidence?
- What direction do you want next?
- Which role families are confirmed, and which are still proposals?
- What are the pay, location, work-mode and seniority rules?
- Which items are hard exclusions, and which only affect ranking?
- Which conflicting facts or work-authorization questions are still open?
- What should happen next when you return?

A return visit starts with a short recap of that state, not with the opening questions again.

Before a session ends, the assistant tells you:

1. what ApplyGo knows now;
2. which role directions it thinks fit;
3. what it will prioritize, rank lower and exclude;
4. what is still open;
5. exactly what happens next.

If you stop early, it saves a checkpoint so the next visit continues from there.

## When the profile is ready for a first search

A profile can start searching when all of these hold:

- your major recent roles are recorded with credible scope and evidence;
- your key education is known;
- your most valuable capabilities are backed by evidence;
- the work-authorization facts that matter are known;
- the search rules are complete enough to filter safely;
- at least one role family is confirmed as useful;
- no open contradiction would change which jobs to target.

Onboarding does not end there. [`playbooks/setup/evidence-capture.md`](../../playbooks/setup/evidence-capture.md) keeps adding evidence from later chats, applications, projects and career changes.
