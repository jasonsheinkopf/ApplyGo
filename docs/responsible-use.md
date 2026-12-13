# Responsible use

Question answered: **What does ApplyGo do on other people's sites, where does it stop, and what am I responsible for when I run it?**

ApplyGo reads public job postings, prepares applications, and submits one only under the apply policy you set, which by default requires your approval for each job. It stops and hands the work to you whenever a site asks for a human. You run it in your own accounts, so you are responsible for how you use it.

## What ApplyGo does on other sites

| Activity | What it does | Where it stops |
| --- | --- | --- |
| **Reading jobs** | The scheduled sweep and the hydrator (the function that keeps a shared cache of postings fresh) read each employer's own job board through the board's public endpoint or public careers page, with plain code and no login. A recommended job always links to the employer's own posting. | A board that fails or answers incompletely is recorded as failed; its jobs are never guessed. |
| **Finding leads** | Your assistant may search the web for companies and postings. A lead counts only after the employer's official posting confirms it. | A search page or an aggregator page is never saved as a job's link. |
| **Applying** | The apply engine fills an employer's application form from your answer sheet and uploads the résumé built for that job. Where an employer's site requires an applicant account, it creates or signs in to your own account there, with the password kept in an encrypted file on your machine. | It submits nothing until you turn auto-apply on. By default it then submits only jobs you approved one by one on the dashboard; that per-job approval is a setting only you can change. It never solves or works around a CAPTCHA or an "are you human" question; the job moves to **Needs your submit** on the dashboard. |
| **Email (optional)** | Your assistant reads your job-search mail through its own Gmail connector to track confirmations and replies. Outreach emails go only to addresses that people published for that purpose or that you supply. | You approve each batch of outreach email before any is sent. |
| **LinkedIn (optional)** | A browser agent you start, in your own signed-in browser, with you at the computer, can find people you have a real tie to and send short connection notes. The ApplyGo functions and scheduled tasks never sign in to LinkedIn or send anything there. | At most 15 connection requests and 15 first messages in 24 hours, at a human pace, with no exports or paid tools. Any warning, CAPTCHA or limit notice ends the session. |

No scheduled task signs in to a job site to read postings. Scheduled work reads public job boards and your own database.

The rules for each activity are in the page that runs it: [job boards](ats/hydration.md), [auto-apply](automation/auto-apply.md), the [browser apply playbook](../playbooks/applications/chrome-apply-agent.md), and the [outreach playbooks](../playbooks/outreach/README.md).

## What ApplyGo never does

- Solve, skip or work around a CAPTCHA, a bot check or a sign-in wall.
- Submit an application while auto-apply is off, or outside the apply policy you set.
- Invent an answer to an application question. A question your answer sheet does not cover goes to you.
- Send a message without you: outreach email needs your approval for each batch, and LinkedIn outreach runs only in a session you start.
- Write your personal data, or anyone else's, into the repository.

## What you are responsible for

- **The sites' terms.** Job boards, application sites, LinkedIn, Gmail and your AI assistant each have terms of use, and some restrict automation. Read the terms of the ones you use ApplyGo with, and turn off any part of ApplyGo that a site does not allow. Auto-apply stays off until you turn it on, and the outreach playbooks run only when you start them.
- **The truth of what is submitted.** Every application goes out in your name. Each résumé is tailored from your own career record, and the answer sheet holds your own statements about work authorization and similar questions. Check them before you approve a job.
- **Other people's data.** The outreach playbooks store each contact's name, public profile link or published email address, and the reason for writing, in your database. Keep that list small and relevant, and remove anyone who asks.
- **Your accounts and costs.** The database, the functions and the dashboard run in your own accounts under your own keys. [What it costs](getting-started/costs.md) explains the bill and the limits to set.

## No warranty

ApplyGo is provided under the [MIT License](../LICENSE), as is, with no warranty. The maintainers do not run your installation and cannot see your data.
