# Issue tracker: GitHub

Work items live as GitHub issues on `artpods56/grafY`; in-app reports arrive on
`artpods56/grafY-feedback`. Use the `gh` CLI for all operations on both.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --comments`, filtering comments by `jq` and also fetching labels.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: `gh issue close <number> --comment "..."`. Prefer closing through the pull
  request (`Closes` in its body, below) so the close happens with the merge that shipped
  it; close by hand only for duplicates and rejections.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.
For the feedback tracker, every command needs `-R artpods56/grafY-feedback`.

## The two trackers

| Tracker | Holds | Who files it |
| ------- | ----- | ------------ |
| `artpods56/grafY` (public) | features, defects, specs, epics | devs and agents |
| `artpods56/grafY-feedback` (private) | in-app `FeedbackReport`s, each with a committed screenshot | the API, on an operator's **Send to agent** |

A report is a *description of a problem*, not a work item with an agreed fix. Its fix
lands as a pull request on the **public** repository, because that is the only place the
code lives. Both repositories belong to `artpods56`, which is what makes one pull
request close an issue in the other.

## Closing work

GitHub closes an issue from a pull request only when the PR **body** carries a closing
keyword *touching* the reference. Naming the issue is not enough, and neither is meaning
it: on 2026-12-10, 28 open reports each had a merged pull request whose body named the
report, and not one of them closed, because every one of them wrote it as a sentence.

| written in the PR body | closes? |
| -------------------- | ------- |
| `Closes #431` | yes, on merge |
| `Closes artpods56/grafY-feedback#52` | yes, on merge, across the two trackers |
| `Fixes the report tracked in artpods56/grafY-feedback#53` | **no** — words between keyword and reference |
| `Reported via in-app feedback as artpods56/grafY-feedback#50` | **no** — no keyword |
| the closing line wrapped in backticks, or anywhere inside a code span | **no** — GitHub does not read references in code |
| `Fixes #431` alone on a line | yes — `Fixes` and `Resolves` count too |
| `Part of #400`, `Refs #431`, `Related to #431` | no, on purpose |
| a PR **comment**, a commit message, a branch named `feedback/52` | no, ever |

- Put each closing line **on its own line**: keyword first, reference second, nothing
  between them. Prose about the issue belongs under `## Problem`.
- **The other repository** needs the full `owner/repo` form:
  `Closes artpods56/grafY-feedback#52`. A bare `#52` names a *grafY* issue and the report
  stays open forever.
- Write the lines **when you open the pull request**. Agents are not allowed to merge, and
  whoever merges will not rewrite the body: a closing line added later is a closing line
  that never fires.
- `Closes` claims the issue's stated outcome is met and verified. When the change only
  advances, prepares, or partially covers an issue, write `Refs #431` and leave it open.
  A PR that closed a half-done issue costs more than a stale open one.
- One pull request closes what it actually finished. List several only for one change
  that genuinely resolved several reports.
- A parent closes when its **last** open child closes, and GitHub does not propagate it.
  PRs #407–#410 each closed their own sub-issue with `Closes #401` and kept the epic
  alive with `Part of #400`; #400 still waits for #405. When you close the last child,
  close the parent in the same pass, with a comment naming the children.

The report's text, title, and screenshot never go into the public repository. The bare
number is safe to write there, and it is all the closing line needs.

### When a report is not a new defect

Before fixing a report, search for the defect. If an open grafY issue or an older report
already covers it, do not open a second pull request:

```bash
gh issue close 52 -R artpods56/grafY-feedback \
  --comment "Same defect as artpods56/grafY#266, which is open and tracked there."
```

Closing a report is not dismissal — it moves the evidence onto the issue that will be
fixed, and the operator still sees the report resolved. Keep the **older or better
specified** item open; a duplicate adds no information beyond "this also hurts".

If the report describes something that is already implemented, link to the code in the
comment and close it the same way.

### What closing the issue does *not* do

The `feedback_reports` row in a deployment is not synced with GitHub in either direction
([in-app feedback](../design/in-app-feedback.md)). Closing the issue does not resolve the
report in the feedback inbox (`/workspaces/{slug}/admin/feedback`), and resolving the
report does not close the issue. After a batch of report closures, tell the operator which reports are now fixed so they can
resolve the rows; there is no automatic way out yet.

### Backstop

Closing on merge is the mechanism, not the guarantee. When picking up work, re-check the
last few resolved-looking items:

```bash
gh api repos/artpods56/grafY-feedback/issues/<n>/timeline --paginate \
  --jq '[.[] | select(.event=="cross-referenced") | .source.issue | select(.pull_request != null) | "\(.number) \(.pull_request.merged_at // "open")"]'
```

An open report whose only pull request has merged is a bug in someone's workflow: verify
the fix holds on `main`, then close it with a comment naming the merge, or leave a
comment saying why it is still open. Run this over the whole open set on a schedule rather
than trusting memory; see [the orphan sweep](../how-to-send-feedback-to-agents.md#orphan-sweep).

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number> --comments` and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh pr list --state open --json number,title,body,labels,author,authorAssociation,comments` then keep only `authorAssociation` of `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR`, or `NONE` (drop `OWNER`/`MEMBER`/`COLLABORATOR`).
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number> --comments`.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (`gh api` on the sub-issues endpoint). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: list the map's open children (`gh issue list --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (`issue_dependencies_summary.blocked_by > 0`, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
