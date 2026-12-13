# Which assistant: what works where

Question answered: **I use one AI assistant. What can it do for ApplyGo, and what changes with the one I have?**

One assistant is enough: Claude (Claude Code, or the Claude app), ChatGPT, Gemini or Codex. Everything goes through the ApplyGo connector ([connect your assistant](connect-assistant.md)). The one real difference is whether the assistant also has a **shell** with your fork checked out. A shell assistant can run the repository's scripts, so it can deploy, build résumés and apply; a connector-only assistant does everything else.

| Assistant | Kind | Connect | Scheduled work |
|---|---|---|---|
| **Claude Code** (cloud or local) | shell | Your fork, the ApplyGo connector, the Neon connector for your project. Recommended: Google Drive. Optional: Gmail. | Cloud scheduled tasks, or cron |
| **Codex** | shell | Your fork, the ApplyGo connector. | Codex app automations, or cron |
| **Claude app** (chat) | connector-only | The ApplyGo connector. Optional: Gmail. | Scheduled tasks in chat |
| **ChatGPT** | connector-only | The ApplyGo connector. Optional: Gmail. | Tasks |
| **Gemini** | connector-only | The ApplyGo connector, where your plan allows custom connectors. Optional: Gmail. | Scheduled actions |

With any assistant, a Google Drive connector is strongly recommended but not required: your résumés become Google Docs you can edit yourself, and each application gets one folder you and the assistant share. Without it everything works from your database ([Drive layout](replication-guide.md#drive-layout)).

## Your scheduled work lives in `playbooks/routines/`

Everything about scheduling is in one folder, [`playbooks/routines/`](../../playbooks/routines/README.md). Read only your assistant's row there:

- [How to schedule a routine](../../playbooks/routines/README.md#how-to-schedule-a-routine): where each assistant keeps scheduled tasks, its limits, and the exact saved prompt.
- [Two kinds of routine](../../playbooks/routines/README.md#two-kinds-of-routine): what a shell assistant does that a connector-only one cannot (applying, the fast review loop, the cost check), and the fallback for each.
- The routine files themselves, one per scheduled task: the three missions ([Job Search Funnel](../../playbooks/routines/job-search-funnel.md), [Gmail Lifecycle + Leads](../../playbooks/routines/gmail-lifecycle-leads.md), [Funnel Repair + ATS Health](../../playbooks/routines/funnel-repair.md)) and the optional ones listed in its [cadence table](../../playbooks/routines/README.md#cadence).
- Each routine starts with a preamble for your kind of assistant: [shell](../../playbooks/routines/preamble-shell.md) or [connector-only](../../playbooks/routines/preamble-connector.md).

Setup, the onboarding interview, day-to-day questions and every routine work connector-only. Where a setup step needs a command (deploying the functions, building the database), the playbook tells you exactly what to click instead ([install](install.md)).

## If you have two

Use one for scheduled work, so there is a single set of routines and one set of tasks checking that the others are still scheduled. A common split is a shell assistant for the routines and résumés, and a chat assistant (voice works well) for the long onboarding interview. Never paste one installation's IDs into another's prompts.

Onboarding asks which assistant you use and records it in your database (the setup checklist's `connector` step), so later sessions show you only that assistant's steps.
