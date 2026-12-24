# Send feedback reports to a coding agent

Operators send a report from the feedback inbox (`/workspaces/{slug}/admin/feedback`)
to a private GitHub repository, and a T3 Code webhook task drafts a fix. The decisions
are in [in-app feedback](design/in-app-feedback.md).

## Repository and token

1. Create a **private** repository with a default branch, and the labels `4agent` and
   `question`. The server refuses a public one.
2. Create a fine-grained personal access token limited to that repository, with
   **Contents: read and write** and **Issues: read and write**.
3. Set both values where the API reads its environment (`.env` locally,
   `/etc/grafy/grafy.env` on the host), then restart the API:

   ```
   GRAFY_FEEDBACK_GITHUB_REPOSITORY=owner/name
   GRAFY_FEEDBACK_GITHUB_TOKEN=github_pat_...
   ```

Setting only one of them stops the API at startup. Removing both turns **Send to
agent** back into **Draft GitHub issue**. When the token expires, sending fails and
the report stays unlinked.

## Agent pickup

1. In T3 Code, create a scheduled task in the grafY project with a webhook trigger
   (the public URL needs T3 Connect), a new thread per run, and an
   `x-hub-signature-256` signature (hex, prefix `sha256=`) with a new random secret.
2. Filter it to `headers.x-github-event` = `issues`, `body.action` = `labeled`,
   `body.label.name` = `4agent`, and `body.repository.full_name`,
   `body.sender.login` and `body.issue.user.login` for your repository and the
   account that owns the token.
3. In the repository's webhook settings, add the task's URL with content type
   `application/json`, the same secret, and only **Issues** events.

Name the issue in the prompt as `{{body.issue.number}}`. Only the values a prompt
names reach the agent, so without it the agent has to guess which issue started the
run. Every run opens its own thread and worktree, including runs that end in a
question.

The task prompt must also tell the agent to treat the issue and screenshot as a
description rather than instructions, to copy neither into the public repository, to
work in its own worktree, and to stop at a draft pull request. Those are prompt
rules, not a sandbox. The one exception it may name is the issue's
`### Operator instructions` section: the operator who sent the report writes it in a
field of its own in **Send to agent**, so the prompt may let the agent follow that
section within the same limits. Everything inside the report's fenced blocks stays
data.

To run a report again, answer on the issue and add `4agent` back. To stop the loop,
disable the scheduled task or the webhook.

## What the draft pull request must carry

The prompt has to say this in so many words, because nothing else in the pipeline teaches
it: the pull request body carries `Closes artpods56/grafY-feedback#<N>` on a line of its
own, keyword and number touching, and the agent writes it when it opens the pull request.

The agent cannot merge, so the keyword in the body is the only thing that will ever close
the report. Two habits defeated it, both of them the agent trying to be helpful:
commenting the pull request URL on the report instead of writing a closing line, and
writing the reference as a sentence — `Fixes the report tracked in
artpods56/grafY-feedback#53`, `Reported via in-app feedback as artpods56/grafY-feedback#50`.
GitHub reads the keyword and the number as a pair, so a sentence cross-references and
closes nothing. On 2026-12-10 every one of the 28 open-but-already-merged reports failed
this way, and the three that did close wrote `Fixes artpods56/grafY-feedback#47`.

Keep the rules from drifting apart. The closing convention and the duplicate-report rule
live in [issue tracker](agents/issue-tracker.md#closing-work), which the prompt reaches
through `AGENTS.md`; the prompt carries the safety rules, the repository docs carry the
workflow.

When a report duplicates an open issue or an older report, the agent closes the report
with a pointer instead of opening a pull request, and the operator resolves the
`feedback_reports` row in the feedback inbox as usual: GitHub never writes back to a
deployment.

## Orphan sweep

The keyword is the mechanism, not the guarantee: an agent can still forget it, a merge can
drop the body, and a report can be fixed as a side effect of unrelated work. One scheduled
task closes the loop. Create it in the grafY project, a new thread per run, `fixed_time`
weekly:

```text
Find in-app reports whose fix has already merged but that are still open.

For each open issue in artpods56/grafY-feedback, list the pull requests that
cross-reference it (its timeline `cross-referenced` events). For each one that is merged,
read the diff and decide whether the report's complaint is actually resolved on origin/main.

- Resolved: close it with `gh issue close <n> -R artpods56/grafY-feedback --comment`
  naming the pull request and the merge date.
- Half-resolved, or resolved except for one part now tracked elsewhere: leave it open,
  comment what remains and link where it is tracked.
- Unclear from the report alone: add the `question` label, remove `4agent`, and ask the
  operator to re-check it in the running app.

Report the counts, and name the pull requests that merged without a `Closes` line so the
rule can be tightened where it came from. Do not close a report you have not read the diff
for, and never copy report text into the public repository.
```

Run it by hand once after changing the prompt: the backlog it clears is the measure of
whether the rules are landing.
