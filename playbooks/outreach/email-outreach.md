---
id: applygo.email-outreach
version: 2
updated: 2026-12-13
requires: [applygo.shared, applygo.network-outreach]
parameter: person_id
---

# Email outreach

Email is a second networking channel next to LinkedIn for `{person_id}`. It is small and personal on purpose. A burst of cold email hurts the owner's Gmail reputation, which can send their replies to recruiters to spam. The rules shared with LinkedIn (honest, specific, no flattery, verified hooks) are in [network-outreach.md](network-outreach.md). This page covers what is different for email.

## Who gets an email

Only people who published their own address so others would write to them:

| `source` | Where the address is published |
| --- | --- |
| `hn_whos_hiring` | A Hacker News "Who is hiring" comment that says to email the poster |
| `job_post` | A job post that says to apply by email (a shared `jobs@` or `hiring@` inbox is fine here) |
| `company_site` | The company's own team, careers or contact page naming the person |
| `personal_site`, `github`, `paper_or_talk` | The person's own site, GitHub profile, paper or talk slides |
| `owner_supplied` | An address the owner gives directly |

- **Never guess** an address from a name pattern, and never probe a mail server to test one. No scraped lists, no paid list exports.
- **Skip** staffing agencies, agency recruiters, mass recruiter lists, generic `info@`/`hello@`/`sales@` inboxes (unless a job or hiring post says to apply there) and large companies with no published hiring contact.
- **Priority:** founders, CTOs and hiring engineers at small companies whose open role fits the person, then hiring posts. The person's search preferences (role families, geography, preferred domains) decide fit.

Add each person with `add_email_contact`, citing `email_source_url`, the page that shows the address, and `role_url` for the fitting role. Email contacts are stored as `career.network_contact` rows with `metadata.channel` `email`. They never enter the LinkedIn work list, the LinkedIn daily pace or the dashboard's invite queue.

## What a first email is

Short (four to six sentences, at most 1,500 characters), from the person, to one named person:

1. **Why them:** the specific post, role or piece of their work, cited as the hook.
2. **One honest line about the person's work** that makes the fit obvious, from verified career evidence.
3. **One easy next step:** a question they can answer in a line, or an offer to send more.
4. **A signature** with at most three links to the person's own work (GitHub, LinkedIn, a project).

Unlike a LinkedIn first touch, an email may name the role, say the person is interested in it, and state a relocation fact a hiring contact needs. The subject is plain and specific (5–90 characters); when a post asks for a subject format, use it.

`check_email_message` and `record_email_sent` refuse:

| Code | Refused |
| --- | --- |
| `mass_template` | "Dear Hiring Manager", "To whom it may concern", "I hope this email finds you well", "I am writing to apply" |
| `calendar_link` | Calendly and similar booking links |
| `attachment` | Attachments, except when a job or hiring post asks for a resume (`published_invite` hook) |
| `pressure` | "Urgent", "ASAP", repeated bumps |
| `referral_ask` | Referral requests |
| `flattery`, `too_personal`, `unfilled_placeholder` | As on LinkedIn |
| `unverified_post_reference`, `unverified_alumni_claim`, `unverified_mutual_claim` | Claims without matching evidence |
| `too_many_links`, `body_too_long`, `body_too_short`, `invalid_subject` | Shape limits |

Hooks: `published_invite` (cite the hiring post as an `invite` item), `open_role` (`role` item), `post` and `company_news` (URL and date, at most 180 days old), `event`, `shared_background`, `alumni`.

## Owner approval and sending

1. The operator finds people, adds them, writes the emails and checks each with `check_email_message`.
2. The owner sees the batch (recipient, address source, subject, body) and approves it, edits it, or drops entries. Nothing is sent before that approval.
3. The operator sends exactly the approved text from the owner's Gmail and logs each with `record_email_sent`: the Gmail message id and `approved_by`. An email that was not approved is never sent.

Without the operator, the owner sends from Gmail and logs the email the same way.

## Pace and follow-up

- **At most `email_daily_limit` first emails per 24 hours**: the owner's networking settings (`get_networking_settings`), 5 unless the owner set another number. `get_email_contacts` returns it as `first_email_limit`, and `record_email_sent` refuses one more with `email_daily_limit`. The owner raises it (`update_networking_settings`) only after two weeks of good replies and no bounces.
- **One follow-up**, at least 7 days (about five business days) after the first email, only if there is no reply: two or three sentences in the same thread.
- **At most 2 emails per person**, then stop. Never email anyone who asked not to be contacted.
- Send at the recipient's morning (Gmail scheduled send).

## Replies and records

The scheduled Gmail intake reads replies to these threads and logs them with `record_email_reply` (a short neutral summary, never the email body). A reply stops the workflow for that person; the owner answers. Bounces and "please don't email me" replies close the contact (`skipped`). The owner hears about every reply.

Do not write email outreach with raw SQL. Use `add_email_contact`, `record_email_sent` and `record_email_reply`; `get_email_contacts` is the work list.
