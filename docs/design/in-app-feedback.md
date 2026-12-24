# In-app feedback

People report a problem or an idea from inside the app. They click the persistent
**Send feedback** action in the Workspace rail (or press `Alt+Shift+F`), pick the
element the report is about (or the whole page), and write a message. Operators triage
the reports at `/workspaces/{slug}/admin/feedback`, which the rail opens directly. The
vocabulary entry is `FeedbackReport` in
`CONTEXT.md`. This note records the decisions the code does not make obvious.

## Reports leave the deployment only when an operator sends them

A report is a row in `feedback_reports`, and its screenshot is an object at
`feedback/{report_id}.png|jpg` in the deployment bucket. A report can hold research
data, names and screenshots of a Workspace, so nothing leaves the deployment until an
operator decides it should. The feedback dialog tells the reporter that a report may
be shared with GitHub and an AI coding assistant.

With a feedback repository configured, **Send to agent** shows the title and text that
will be filed, which the operator can edit, and the screenshot, which they can leave
out. The server then commits the screenshot to that repository, files an issue
labelled `4agent`, and stores its link on the report. A coding agent picks the issue
up ([how to set that up](../how-to-send-feedback-to-agents.md)).

- The repository must be private, and the server checks this before writing anything.
  The grafY repository is public, and the screenshot is usually the part of a report
  an agent cannot do without. A separate private repository also limits the server's
  token to a place that holds no code.
- The screenshot is a committed file, because GitHub has no documented API for issue
  attachments. A file in a private repository displays in the issue for people with
  access and downloads through the git blob API at any size.
- The reader of the issue is an agent, and the writer is any signed-in person. The
  draft puts everything the reporter controls in fenced `text` blocks and says it is a
  description, not an instruction. Fencing stops mentions and remote images; it does
  not stop prompt injection, so the operator's preview and the agent's own limits are
  the safeguards.
- **Send to agent** also carries an optional **Operator instructions** field. The
  operator's instructions travel beside the issue text, not inside it: the server
  appends them below the fenced report blocks as an `### Operator instructions`
  section, and only the operator send route accepts the field, so nothing a person
  writes in the app can place text in that section. The agent's task prompt may let
  it follow that section; the fenced blocks stay descriptions. The reporter's
  submission route has no such field, and a heading typed inside a fence renders as
  plain text, not as the section.
- The draft leaves out the reporter, the Workspace, and the slug and ids in the page
  path.
- One report is filed once: a linked report cannot be sent again until it is unlinked.
  If GitHub does not confirm, the report stays unlinked and the issue may still exist,
  so check the repository before sending again.

Without a configured repository, **Draft GitHub issue** opens a prefilled new-issue
form for the public repository in the operator's browser instead. That form cannot
carry a file, so they attach the screenshot by hand if it is safe to share, then
paste the issue link back onto the report.

Reports are deployment-level, like `Operator`. The Workspace the page was in is
context for triage, and is accepted only when the reporter is an active member.
It grants nothing: operators carry no Workspace access, so the screenshot is often
the only view of the problem they get.

Every route takes a browser session only. MCP is a PAT-only adapter, and a PAT
never carries operator authority, so feedback has no MCP tools.

## Every way in has a way out

- Resolve and reopen. Reopening clears `resolved_at` and `resolved_by_user_id`.
- Link an issue and unlink it. `github_issue_url: null` clears the link, and an
  absent field leaves it alone.
- Delete commits the row removal before deleting the screenshot. A rollback
  leaves the screenshot available. If cleanup fails, the log records the report
  ID and object path so an operator can remove the orphan. Submission uploads
  outside the database transaction and rechecks membership and the hourly limit
  under the reporter lock. A lost commit acknowledgement triggers a fresh read
  before cleanup to protect screenshots referenced by committed reports.
  Deleting or unlinking a report leaves its GitHub issue and screenshot in place.
  Remove those by hand. Git history retains the file until it is rewritten.
- A deleted User or Workspace sets the reference to NULL and keeps the report.

## The picker and the screenshot

The picker is a transparent layer over the whole app, so the page underneath never
sees the pointer. `elementsFromPoint` looks through it to find the element, and
`meaningfulTarget` climbs from what was hit to what the person meant: a button
rather than its icon, or a canvas card (`data-card-id`) rather than a text run.
The picked ID persists in `feedback_reports.element.canvas_item_id`. Migration
`0014_presentation_cards` updates these references alongside the Project documents
so a report still identifies the same card.

Send feedback lives in Help (the Workspace rail and the Project's activity bar),
in the project sheet on a phone, and in the header of a full-screen sheet such as
Settings on a phone. Those are ordinary controls: they stay painted while the
picker is open and appear in screenshots, so a report can be about the feedback
action itself. While a kit dialog's backdrop is open the frame's Help sits under
it and is inert, so `FeedbackControl` draws a 36px round "Send feedback" button,
fixed at the bottom-left above the backdrop (unless the dialog carries its own
header button). It takes no focus order, and goes away again once the picker is
up. The shortcut is not printed in a menu row's label: the row's hint carries
`Alt+Shift+F` (`Option+Shift+F` on macOS), and `aria-keyshortcuts` announces it.

The shortcut holds pointer-driven gestures and pauses running page animations
while the user picks a target. Releasing the original drag does not drop the
item. The next click selects the target, and leaving the picker cancels the
held gesture and resumes animations. The picker takes focus and keeps Tab in its
toolbar. Escape cancels the picker or closes the report without dismissing the
dialog underneath. A surface the picker's focus grab would otherwise change
checks `isFeedbackFrozen` and stands still instead: an open options dropdown
keeps its state rather than dismissing, and an inline editor's blur leaves its
draft uncommitted, so the thing a report is about stays on the page to be
marked. Base UI menus, popovers, and dialogs already tolerate the grab.

The screenshot is taken before the dialog opens, and the picker bar, the report
dialog, and the sent notice carry `data-feedback-ui` — unreadable as a target and
erased from the image. The rail action must not carry it, or the one control that
files reports could never be the subject of one. `modern-screenshot`
redraws the DOM rather than reading pixels from the screen. As a result, WebGL
canvases (MapLibre maps, some scan viewers) come out blank, and the dialog warns
when a canvas overlaps the crop. The browser's screen-capture API would capture
exact pixels, but it asks for permission every time. The crop is the element plus
48px around it, with the element outlined in the image. It is sent only when the
person leaves **Include screenshot** ticked.

Only the region around the pick is redrawn. Firefox took a minute to draw a whole
workbench page of about 10k elements, and the picker gave up, so the redraw starts
at the nearest clipping ancestor that contains the crop on all four edges (the
canvas, for anything on it). A scrolled dialog body can be large enough and still
leave the top of the crop in the header, and the redraw then starts at the page.
Out-of-flow elements that do not reach the crop, such as far-away cards,
are left out, which cannot move anything else. If the redraw still fails, one retry
leaves images, canvases and frames out. Large crops are drawn smaller and stepped
down to JPEG to stay under the upload limit.

The server accepts PNG or JPEG up to 2 MiB, checked by magic bytes, and at most 20
reports per person per hour. The count and the insert run under a lock on the
reporter's row (the database write lock on SQLite), because requests sent in
parallel would otherwise all pass the count before any of them lands.
