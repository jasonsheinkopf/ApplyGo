# Setup playbooks

These playbooks get an installation working and a person ready to search. Your assistant runs them in conversation with you; none of them runs on a schedule. `bootstrap.md` runs once per installation. The others run once per person and again whenever something changes.

The usual order is bootstrap, profile onboarding (with evidence capture throughout), search preferences, then dashboard access. The setup checklist and the onboarding steps in [`AGENTS.md`](../../AGENTS.md#setup-checklist-about-50-minutes) track where you are. Back to the [playbook index](../README.md).

| File | When it is used |
| --- | --- |
| [bootstrap.md](bootstrap.md) | Once per installation, when the person says "set me up": the setup checklist, which assistant they use, and every verification step. |
| [profile-onboarding.md](profile-onboarding.md) | After setup, for each person: Google Drive (recommended) and its folders, résumés, the interview, and the career profile. Also every return visit to onboarding. |
| [evidence-capture.md](evidence-capture.md) | Whenever a career fact comes up, during onboarding or later: how to save it with provenance and corrections. |
| [search-preferences.md](search-preferences.md) | During onboarding (requirements and job types), and whenever the person changes pay, location, seniority or role families. |
| [dashboard-access.md](dashboard-access.md) | When the person pairs a browser with the dashboard or revokes a device. |

Two rules run through all five. Facts about a person go into their own database, never into the repository. A step counts as done only after the assistant has read the result back from the real system.
