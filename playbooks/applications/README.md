# Application playbooks

These playbooks cover applying to jobs and keeping application state true. ApplyGo records an application as submitted only on evidence: the person says so, or a confirmation arrives in their mail. It applies only to jobs the person approved, and only when they turned auto-apply on. Back to the [playbook index](../README.md).

| File | When it is used |
| --- | --- |
| [gmail-lifecycle-intake.md](gmail-lifecycle-intake.md) | Every Gmail Lifecycle + Leads run: confirmations, replies, interviews, rejections and emailed leads. |
| [application-state.md](application-state.md) | Whenever an application changes state: what counts as evidence that it was submitted, how each event is recorded, the application folder, and interview prep. |
| [resume-generation.md](resume-generation.md) | When a tailored résumé is built: in the Job Search Funnel's apply stage (shell only), or when the person asks for one. |
| [chrome-apply-agent.md](chrome-apply-agent.md) | When the person finishes "Needs your submit" applications with a browser agent in their own browser. Self-contained. |

The first two run on a schedule through the Gmail routine. Résumé generation needs a shell, because the builder is a script in this repository. The browser-agent page is written to be read alone: its bootstrap prompt points an agent at that one file.
