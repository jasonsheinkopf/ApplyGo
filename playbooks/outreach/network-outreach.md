---
id: applygo.network-outreach
version: 4
requires: [applygo.shared, applygo.evidence-capture]
parameter: person_id
---

# First-contact networking outreach

This contract governs every LinkedIn message for `{person_id}`: the connection note sent with an invite, the first message (follow-up DM) after the contact accepts, and the reconnect message to someone who was already a connection. ApplyGo itself never sends a LinkedIn message or invite. Email is a separate, owner-approved channel with its own rules: [email-outreach.md](email-outreach.md).

## Write at send time; no pre-drafting

Messages are not pre-written. The person's browser agent (in the person's own signed-in browser, for example Claude in Chrome) opens the contact's profile and recent activity, writes the message at that moment, sends it on LinkedIn, and logs it. Its complete instructions are [linkedin-outreach-agent.md](linkedin-outreach-agent.md); this page holds the rules both share.

- Check a message before sending with `check_outreach_message`, and log it after sending with `record_outreach_sent` ([applygo-mcp.md](../../docs/automation/applygo-mcp.md#outreach-written-at-send-time)). Both validate with the same code as drafts (`neon/functions/src/applygo-mcp/outreach.mjs`). `get_network_contacts` is the work list.
- Without the ApplyGo connector, the dashboard's **Mark invited** records the invite (status, time and a sent touch) but not the text.
- Queued contacts normally have no `note_draft`; the dashboard shows **Write at send time**. Once a connection request is logged, `note_draft` holds the note that was actually sent.
- Scheduled workers and other agents do not write outreach drafts. `record_outreach_draft` remains available for an owner who explicitly asks for a draft to review; it is optional and never part of the send flow.

Do not write `career.network_contact.note_draft`, `status` or `metadata.outreach`, or `career.network_touch`, with raw SQL. Add new contacts with `add_network_contact`, not raw SQL.

## Who is on the list

Contacts reach `career.network_contact` in these ways. `source` says how; `region` and `segment` sort them.

| Source | How the contact was found | Starts as |
| --- | --- | --- |
| `linkedin_alumni_search` | The browser agent's school-alumni search for any school on the person's profile; an `education` evidence item showing the shared school is required | `queued` (2nd/3rd degree) |
| `linkedin_people_search` | People search in the person's target space, added only with a profile tie (school, employer, earlier career) | `queued` |
| `linkedin_connections` | The person's own 1st-degree connections who now work in tech | `accepted` (reconnect) |
| `linkedin_profile` | A profile the person pointed the agent to | by degree |
| `event_organizer` | Someone who runs a community, meetup or event the person plans to attend, added from that organizer or event page (an `event` evidence item with its URL). `linkedin_url` and `connection_degree` stay empty until the browser agent finds and checks the profile and fills them in with `add_network_contact` and `contact_id` | `queued` (profile pending) |
| any other value | Rows written before `add_network_contact` existed: imported lists or rows added by hand. They keep their source as written; nothing new is added this way | varies |

- **Regions and segments** come from the person's networking settings, which `get_networking_settings` reads and the owner changes with `update_networking_settings` (both in `person_workspace.config.networking`). When the person has set a list, `add_network_contact` and `add_email_contact` accept only its values. ApplyGo's own segments (`existing_connection` for a 1st-degree contact, `email_outreach`, `event_organizer`) are always accepted. Without a list, a region is a short place name (at most 80 characters) and a segment is any lowercase snake_case slug. A region names where the contact lives and a segment names a group (a field such as `robotics`, or a relationship such as `<school>_alumni`). The specific school or employer always goes in `relationship_evidence` too.
- **Daily limits** are in the same settings: `linkedin_daily_limit` (connection requests, and separately first messages, in any 24 hours; default 15) and `email_daily_limit` (first emails in 24 hours; default 5). `get_network_contacts` and `get_email_contacts` return the person's limit with the count already used. The owner may lower them at any time and raises them only after the current pace has gone well; ApplyGo never raises them by itself.
- **Evidence:** every added contact keeps `metadata.contact_add.relationship_evidence`, the tie as read on their profile. Mutual connections are kept as LinkedIn's count only ("3 mutual connections"), never names.
- **Finding people** is the browser agent's job, at a human pace and at most 25 adds per session ([linkedin-outreach-agent.md](linkedin-outreach-agent.md#finding-people)). It only looks at search results and profiles.

## What a first contact is

A light, genuine first touch. It gives the contact one real reason this person is reaching out and, at most, one easy question. It asks for nothing.

1. **Anchor on one verified hook.** Pick the single strongest real connection:
   - `alumni`: the same school or program, read from the contact's profile education.
   - `shared_background`: a shared employer, industry, or earlier career (for example, both taught before moving into engineering).
   - `same_field`: the same kind of work, read from their headline or current role.
   - `post`: something specific from one of their own recent posts (last ~90 days), with why it relates to the person's work.
   - `company_news`: a specific, public, recent announcement from their team or company.
   - `event`: only for an `event_organizer` contact: the community or event they run, cited by its organizer or event page.
2. **Sound like it came across the feed.** "Your post on X came across my feed" is fine. Never "I looked through your posts", never personal detail (family, home, travel, life events), never a list of their achievements.
3. **Say one honest thing about the person.** One short clause from verified career evidence that explains the relevance ("I build evaluation tooling for robotics teams"). No résumé recital.
4. **Optionally ask one easy question** the contact can answer in a line: how they like the team, what the work on X is like day to day, whether an approach from their post stuck.
5. **Keep it short.** Connection note at most 300 characters (LinkedIn's limit). The optional follow-up DM, sent only after they accept, is at most 600 characters and still asks for nothing larger than a question.

## Never

The validator refuses these (`outreach_draft_rejected` for a draft, `outreach_message_rejected` for a sent log, an error list from `check_outreach_message`; every reason listed):

| Code | Refused |
| --- | --- |
| `travel_or_location` | Travel, visit and relocation lines: "I'll be in `<city>` in May", "coming to `<region>`", "visiting", "in town", "relocating to `<city>`", "moving back to `<region>`". Allowed only in a message with an `event` hook to an `event_organizer` contact: telling an organizer the person plans to be in the area for their community is the point of that message. |
| `meeting_ask` | Coffee, lunch, calls, Zoom, "15 minutes", "meet up", "catch up", "pick your brain", calendar links. |
| `referral_ask`, `job_ask` | Referrals, "pass along my resume", "put in a word", "are you hiring", "consider me". A referral conversation, if it ever happens, comes much later and is the person's call. |
| `link_or_attachment` | URLs, attachments, "my resume/portfolio". |
| `flattery` | "Huge fan", "impressive background", "truly inspiring", "I admire", "hope this finds you well". |
| `too_personal` | "I went through all your posts", family, home, vacation, wedding. |
| `unfilled_placeholder` | `[Name]`, `{{topic}}`, TODO. |
| `unverified_hook` | A hook whose evidence is missing (see below). |
| `unverified_post_reference`, `unverified_alumni_claim`, `unverified_mutual_claim` | Text that mentions their post, a shared school or mutual connections without matching evidence. |
| `connection_note_too_long`, `followup_dm_too_long` | Over 300 or 600 characters. |

Generic praise ("X's work is impressive", "high on my list") and stacked exclamation marks are returned as warnings. Rewrite them unless there is a reason to keep them.

## Evidence

Every message (sent or drafted) cites `hook_evidence`: 1–5 items of `{kind, snippet, url?, observed_at?}`.

- `kind` is `education`, `experience`, `profile`, `post`, `company_news`, `mutual_connection` or `event`. The hook type needs a matching kind: `alumni` → `education`; `shared_background` → `education`, `experience` or `profile`; `same_field` → `profile` or `experience`; `post` → `post`; `company_news` → `company_news`; `event` → `event` (with the organizer or event page URL).
- `snippet` (at most 240 characters) is the verified fact or a short quote reference, written as it appears on the profile or post. It is a pointer for the person to check, not a transcript.
- A `post` or `company_news` item needs the exact `https` URL and `observed_at` (the post or article date). Older than 180 days is refused; older than 90 days is a warning.
- Facts about the person come from their records in the database: the profile (`get_onboarding_progress` → `profile`: name and links) and canonical career evidence (`get_career_evidence`: roles, employers, schools, degrees, years, projects). The person's own LinkedIn profile is only a cross-check. A fact that is on LinkedIn but not in the records is not used; report it so the owner can confirm it and save it with `save_career_evidence`. A browser agent without the ApplyGo connector has no records to read, so it uses only what is on the person's own LinkedIn profile. Facts about the contact come only from their profile or posts as read in this session. Never invent a post, a mutual connection, a shared employer, or a detail of either person's history. When unsure, leave it out.

## Post check

Recent posts usually make the best hook. A message written at send time is written right after reading the contact's recent activity (last ~90 days), so `record_outreach_sent` stores it with the post check done (`posts_checked_at` = the send time). If that activity offers nothing usable, a connection-based hook (`alumni`, `shared_background` or `same_field`) is fine; if nothing is genuine at all, send nothing.

For an optional draft (`record_outreach_draft`): without a cited post or `posts_checked_at` it is stored with `needs_post_check=true`, and the dashboard shows **Needs post check**. Never write a post-based line from memory, a search snippet or a guess.

## Stages

Sent messages (`record_outreach_sent`):

- **Connection request** (stage `connection`): the contact must be `queued`. It becomes `invited` (`invited_at` = send time), the sent note becomes `note_draft`, and one sent `connect_note` touch holds the text, as the dashboard's **Mark invited** does. A second request is refused (`outreach_already_invited`).
- **First message** (stage `followup`): the contact must be `accepted`, or `invited` when LinkedIn shows them as a 1st-degree connection. It becomes `messaged`, with one sent `first_message` touch.
- **Reconnect** (stage `followup` to a contact added as a 1st-degree connection, so already `accepted`): logged like a first message, plus `metadata.outreach.reconnect: true`. It opens with the shared past instead of "Thanks for connecting"; hooks are usually `shared_background`, `same_field` or `post`. Every rule above still applies (no meeting or "catch up" asks). A second first message is refused (`outreach_already_messaged`); a queued contact is refused (`outreach_not_connected`).
- **Ignored, withdrawn or skipped contact:** refused (`outreach_contact_closed`).

Optional drafts (`record_outreach_draft`):

- **Queued contact:** `connection_note` is required and becomes `note_draft`; `followup_dm` is optional. `planned_send_date` may be set.
- **Invited, connected or messaged contact:** the connection note was already sent and is history (`career.network_touch`). Pass `followup_dm` only.
- **Ignored, withdrawn or skipped contact:** no drafts.

Replacing a draft keeps the previous one in `metadata.outreach_previous`. A sent log keeps the record it replaced in `metadata.outreach_replaced`. A note with no `metadata.outreach` record predates this contract; the dashboard shows it as **Old draft · rewrite before sending** without a copy button. Rewrite those at send time.

## Applied heads-up

The `applied_heads_up` touch after an application (dashboard **Mark heads-up sent**) goes only to a contact who already accepted. It may say the person applied for a named role and why it fits, in a sentence or two. It follows every rule above except that it may name the application, and it still never asks for a referral, a call or a meeting.
