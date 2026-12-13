# Outreach playbooks

These playbooks cover networking messages on LinkedIn and by email. ApplyGo never sends a message by itself. A browser agent sends LinkedIn messages from the person's own signed-in browser while they are at the computer, and the person approves every email before it goes out. Back to the [playbook index](../README.md).

| File | When it is used |
| --- | --- |
| [network-outreach.md](network-outreach.md) | Before any LinkedIn message: the rules for hooks, wording and pace. |
| [linkedin-outreach-agent.md](linkedin-outreach-agent.md) | When the person runs LinkedIn outreach with a browser agent in their own browser: finding people, writing at send time, logging. Self-contained. |
| [email-outreach.md](email-outreach.md) | When the person sends a small batch of personal emails, each approved before it goes out. |

None of these runs on a schedule; the scheduled Gmail routine only logs replies to outreach emails. The limits are deliberately low, because a burst of messages puts the person's own accounts at risk. They are per person, in the person's networking settings (`get_networking_settings`): by default 15 connection requests and 15 first messages in any 24 hours on LinkedIn, and 5 first emails in 24 hours. The same settings hold the regions and segments contacts are sorted by.
