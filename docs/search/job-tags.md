# Job tags

Question answered: **How do I label jobs by kind, so that I can look at one kind at a time?**

Job tags are short labels on jobs, such as *Remote*, *Agentic*, *Physical AI* or *Teaching*. The dashboard shows them on each job card and lets you filter by them.

The tags work as checkboxes. Check one or more, and the list shows the jobs that carry every checked tag. Use them to focus on one kind of job, for example "the teaching jobs that came in this week", or to combine a job type with a work arrangement, for example *Teaching* and *Remote*.

There are two kinds:

- **Remote**, built in for everyone. Nobody has to set it up.
- **Your own tags**, up to 8, that you choose. They belong to you: the list is stored in your own database, per person, so two people on the same installation keep separate lists.

## Remote, built in

Every installation has a Remote filter. It comes from the job's own data, not from a list:

- Each job board adapter marks a remote posting in its location, as "Remote" or "Austin, TX (Remote)", from the board's own remote flag. A job whose location says Remote is a Remote job. "Not remote" and "non-remote" do not count.
- When a posting's text offers fully remote work but the board lists a city, the reviewing agent can mark it Remote too. Hybrid jobs are not Remote.

You cannot add, rename or remove Remote, and it does not count toward your 8 tags. If your own list already had a tag named Remote, it is merged into the built-in one, and jobs that carried it keep it.

## Adding a tag in the dashboard

On **Today**, **Jobs** or **Near Misses**, click **+ Add tag** at the end of the tag row. In the dialog:

1. Type a short name (at most 24 characters), for example *Teaching*.
2. Describe in one line what earns the tag, for example "Jobs where teaching or training others is a core part of the role". The agent decides from this line, so make it concrete (at most 300 characters).
3. Click **Add tag**.

A message confirms the save. Your agent tags new and recommended jobs with it on its next review, so the filter fills in after its next scheduled run.

The same dialog lists your tags. **Edit** changes a tag's name or description; the tag keeps its key, so tagged jobs keep it. **Remove** asks you to confirm inside the dialog, then takes the tag off the filter and the job cards. At 8 tags the dialog says so; remove one to add another.

Only a device paired as the owner sees **+ Add tag**. The dashboard API checks the same thing ([job tag actions](../observability/dashboard.md#job-tag-actions)).

## Setting tags through your agent

You can also ask your agent, in your own words:

> Set my job tags to: Agentic (builds or deploys AI agents), Physical AI (AI that works with vehicles, devices, robots or other engineered systems) and Teaching (teaching, training, enablement or developer education is a core part of the job).

The agent calls the MCP tool `update_job_tags` with the complete list. Each tag has:

| Field | What it is |
| --- | --- |
| `label` | What the dashboard shows. At most 24 characters. |
| `description` | What makes a job get this tag. The reviewing agent decides from it, so make it concrete. At most 300 characters. |
| `key` | Optional. A stable slug stored on jobs, made from the label when you leave it out ("Physical AI" becomes `physical-ai`). Keep the same key when you rename a tag, and its jobs keep the tag. |

Sending an empty list turns your own tags off; Remote stays. Only the owner can change the list. Each change, from the dashboard or the agent, raises the profile version and is recorded in `career.strategy_change` with the list before and after, and in `career.change_log`. `get_search_preferences` returns your list as `profile.job_tags` and Remote as `profile.builtin_job_tags`.

## How jobs get tagged

During review, the agent reads your list and adds `selection_dimensions.tags` to every recommendation and near miss: each tag whose description fits the job, judged from the posting. A job can have several tags or none.

`review_candidates_batch` refuses a tag that is not in your list or built in (`invalid_job_tags`), so a model cannot invent a tag. It stores the accepted ones on the job, in `description_snapshot._tags`, and records when the job's tags were checked.

When you add a tag, or change what earns one, the jobs already recommended were never judged against it. The server notes when each tag changed, and `get_search_preferences` reports how many open recommended jobs were checked before that (`profile.job_tags_recheck`). On its next cycle the agent re-checks those jobs first, with `get_jobs` (`tag_check_pending`) and `set_job_tags`, then goes on tagging new jobs as usual. Jobs still waiting for review get the tag in their own review. The reviewer's rules are in [production-search.md](../../playbooks/search/production-search.md#re-checking-jobs-after-a-tag-changes).

The agent can also tag a job outside a review with `set_job_tags`, for example to correct one.

## Filtering on the dashboard

On **Today**, **Jobs** and **Near Misses**, the dashboard shows a row of tag buttons above the list: **All**, **Remote**, each of your tags, and **+ Add tag**.

- Click a tag to check it. The list then shows only the jobs with every checked tag.
- Click a checked tag again to uncheck it, or click **All** to clear the filter.
- Clicking a tag on a job card checks or unchecks that tag as well.
- The choice is remembered in that browser and carries across the three views.

On Today, the filter narrows the job lists (awaiting approval, approved, needs your submit). Replies, networking and search status always stay complete.

If you remove a tag, it disappears from the dashboard and its filter at once. Jobs keep the old key in their stored data, so adding the tag back with the same name brings their tags back.
