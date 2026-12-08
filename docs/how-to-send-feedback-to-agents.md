# Send feedback reports to a coding agent

Operators send a report from `/admin/feedback` to a private GitHub repository, and a
T3 Code webhook task drafts a fix. The decisions are in
[in-app feedback](design/in-app-feedback.md).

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
