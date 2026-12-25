# Realtime Workbench collaboration

- **Status:** Accepted; implemented on the Project model
- **Date:** 2026-11-03
- **Audience:** Engineers changing the Workbench canvas, Project persistence, the room
  protocol, or Runs
- **Document type:** Technical design explanation
- **Related:** [ADR 0002 — server-authoritative collaboration](../adr/0002-server-authoritative-workbench-collaboration.md),
  [ADR 0003 — workspace scoping](../adr/0003-authenticate-users-and-scope-collaboration-to-workspaces.md),
  [ADR 0014 — command batches as validated steps](../adr/0014-apply-graph-command-batches-as-validated-steps.md),
  [ADR 0020 — Projects hold Graphs, results belong to nodes](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md),
  [authentication and workspace tenancy](authentication-and-workspace-tenancy.md),
  [`features/runs/README.md`](../../apps/api/src/grafy_api/features/runs/README.md),
  [product vocabulary](../../CONTEXT.md),
  [web conventions](../../apps/web/AGENTS.md)

## Superseded

[ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md) superseded
the design this document held before it, in which a room was held around one **Graph**,
carried one graph-level revision, and pointed clients at an event stream for the one
active **Execution**. Three moves, restated in the vocabulary of
[CONTEXT.md](../../CONTEXT.md):

1. **The room is held around a Project.** One room per Project, addressed by
   `(workspace_id, project_id)`, whose document holds all of the Project's Graphs.
   A Graph is a definition inside the Project, not a room of its own.
2. **Clients submit ordered command batches, addressed per Graph.** A batch is one unit
   of acceptance and advances the Project sequence exactly once; a command that acts
   inside a Graph is wrapped in `in_graph(graph_id, command)`, and the Project-level
   commands sit beside it rather than inside it.
3. **Results belong to node instances, not to an Execution.** The room publishes the
   list of active Runs and derived per-instance state; there is no "the active
   execution", no execution-scoped event stream, and no revision that a run owns.

What the old text still got right is rewritten in place below (transport discipline,
presence rules, backpressure, revocation, failure behavior, the single-owner
constraint). What is gone is listed under [Gone](#gone). How a Run is scheduled,
fingerprinted and stored is not repeated here —
[`features/runs/README.md`](../../apps/api/src/grafy_api/features/runs/README.md)
owns that.

## The shape of it

One Project, one room, one command sequence, many Runs.

1. A Project is the collaborative document. Its **head** is the durable state everyone
   edits. Its **checkpoints** are immutable snapshots used for history and restore.
   Both are owned by
   [`CollaborationService`](../../libs/core/src/grafy_core/application/collaboration/__init__.py),
   which is the only writer of a head.
2. Clients submit **semantic command batches** over a workspace-and-project-scoped
   WebSocket. A batch is accepted or rejected as a whole; the server validates, orders,
   and persists it as the next collaboration sequence in one transaction, and only then
   fans it out.
3. Cursor position, remote selection, editing activity and drag previews are **ephemeral
   presence**. They never create a checkpoint and are dropped before anything else when
   a session falls behind.
4. CellCanvas renders cards and pipes derived from the canonical document.
5. **Results belong to node instances.** Any number of Runs are active in a Project at
   once; the room announces `run.started`, `run.finished` and `instances.changed`, and
   REST stays the source of truth for what they mean.
6. **Edits never lock the document.** A computation stores its result under the
   fingerprint it started with; if the document moved on, the instance reads as stale.
7. Checkpoints are append-only. Restoring one is the way back from an accepted change,
   and a restore reopens the room on a fresh epoch rather than rewinding it.
8. The deployment assumes **one owning API process**. In-flight scheduling and presence
   live in that process; a second one is refused at startup rather than coordinated
   with.

## Vocabulary

[CONTEXT.md](../../CONTEXT.md) defines Project, Graph, Call node, Node instance,
Fingerprint, Result store, Instance state, Run and the room frames. This document uses
those words and adds:

- **Project room** — the transient, in-process set of sockets viewing one Project,
  keyed by `(workspace_id, project_id)`
  ([`realtime/hub.py`](../../apps/api/src/grafy_api/realtime/hub.py)). It publishes; it
  is never the source of truth.
- **Project head** — the latest durable draft: the whole Project document plus
  `room_epoch`, `collaboration_sequence`, `checkpoint_sequence` and
  `checkpoint_revision`
  ([`features/projects/contracts.py`](../../apps/api/src/grafy_api/features/projects/contracts.py)).
- **Project room session** — one live socket, with a server-assigned
  `project_room_session_id`. It is not an actor, an auth session, or an authorization
  boundary.
- **Batch** — the ordered list of Project commands in one submission, identified by one
  `command_id`.
- **Room epoch** — the uuid4 identity of one run of a Project's collaboration. A
  checkpoint restore mints a new one so every participant must rehydrate.

Actor, auth session, capability snapshot and presence keep the meanings the
[authentication and workspace design](authentication-and-workspace-tenancy.md) gives
them; ADR 0020 changed none of them.

## Identity: what a room is addressed to

The socket is
`/v1/workspaces/{workspace_id}/projects/{project_id}/room`
([`features/collaboration/router.py`](../../apps/api/src/grafy_api/features/collaboration/router.py),
built by
[`project-room-url.ts`](../../apps/web/src/features/workbench/collaboration/project-room-url.ts)).
There is no graph id in the address: a participant is in the Project's room, and names a
Graph in each command or presence frame that needs one.

**Admission is authorization, in this order.** `Origin` must equal the configured
public origin; then the handshake authorizes `join_project_room` and requires
`view_project` on the resolved Workspace; then the head is read. A Project of another
Workspace, or one with no head, is a `404` — the same answer as one that was never
opened — and a disabled user is a `401`
([`features/collaboration/router.py`](../../apps/api/src/grafy_api/features/collaboration/router.py)).
Capability names are the ones in
[`domain/identity.py:34`](../../libs/core/src/grafy_core/domain/identity.py):
`view_project`, `view_artifacts`, `view_runs`, `join_project_room`, `publish_presence`,
`create_project`, `edit_project`, `checkpoint_project`, `start_run`, `cancel_run`,
`manage_secrets`, `delete_project`, `manage_members`, `rename_workspace`.

**Commands carry a Graph id when they act inside one.** The command union is
[`domain/collaboration.py:306-366`](../../libs/core/src/grafy_core/domain/collaboration.py):

| Level            | Kinds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project          | `rename_project`, `add_graph`, `rename_graph`, `remove_graph`, `refresh_node`, `add_call_node`                                                                                                                                                                                                                                                                                                                                                                                       |
| Inside one Graph | `in_graph(graph_id, command)` wrapping `add_node`, `duplicate_node`, `remove_nodes`, `move_nodes`, `update_node_configuration`, `update_node_layout`, `set_node_input_plugs`, `update_node_configuration_and_input_plugs`, `set_node_artifact_type_binding`, `clear_node_artifact_type_binding`, `add_edge`, `update_edge`, `remove_edges`, `add_origin`, `update_origin`, `remove_origins`, `replace_document`, `replace_presentation`, `move_cards`, `move_annotations` |

`rename_graph` and `rename_project` are Project-level commands, not bodies of a Graph
document: a Graph's name is not inside its document, so a save that carries a new name
submits `[rename_graph, in_graph(replace_document)]` as one batch
([`Workbench.tsx:1346-1362`](../../apps/web/src/features/workbench/shell/Workbench.tsx)).
`rename_project` and `rename_graph` both carry the name they expect to replace, which is
where their conflict policy lives.

**Presence names the Graph it is about.** A participant frame carries
`graph_id: str | None` so a collaborator's cursor and selection are attributed to the
Graph they are looking at, while every participant of the Project shares one list
([`realtime/protocol.py:84-101`](../../apps/api/src/grafy_api/realtime/protocol.py)).

Moving a Project to Trash retains its head, epoch, sequence, command receipts
and checkpoints. The head lock serializes the move with edits. Ordinary head
reads and writes exclude trashed Projects. Restoring one makes the same head
available again, including any draft accepted before the move. Workspace
owners can use `GET /v1/workspaces/{workspace_id}/projects/trash` and
`POST /v1/workspaces/{workspace_id}/projects/{project_id}/restore` with
the same permission as DELETE. Archive and Trash are independent. Downgrading
past migration 0012 makes all trashed Projects visible again.

Moving a Project to Trash closes its room with `4010 / project_deleted`
([`features/projects/router.py`](../../apps/api/src/grafy_api/features/projects/router.py),
[`hub.py:34`](../../apps/api/src/grafy_api/realtime/hub.py)); a membership change or
revocation closes that user's rooms
([`features/workspaces/router.py`](../../apps/api/src/grafy_api/features/workspaces/router.py)).

## Sequence: two counters on one head

A head carries one monotonic **`collaboration_sequence`** and the **`checkpoint_sequence`
/ `checkpoint_revision`** pair marking the latest immutable snapshot
([`domain/collaboration.py:1178-1242`](../../libs/core/src/grafy_core/domain/collaboration.py)).
The head's own invariants are the contract: `checkpoint_sequence ≤
collaboration_sequence`, `checkpoint_revision ≥ 1`, and fully checkpointed means the two
sequences are equal. A new Project, a copy, and a restore all open at
`collaboration_sequence = 0` with the checkpoint pair already set
([`for_existing_project`, `domain/collaboration.py:1245`](../../libs/core/src/grafy_core/domain/collaboration.py)),
so a Project's head is born fully checkpointed at revision 1 and its first accepted batch
lands at sequence 1
([`stage_project`, `project_creation.py:43-86`](../../libs/core/src/grafy_core/application/project_creation.py)).

- **`collaboration_sequence`** advances exactly once per accepted batch. The new head
  and its receipt commit together before the batch is acknowledged.
- **`checkpoint_revision`** advances when an immutable `ProjectCheckpoint` is
  appended, including explicit checkpoint, automatic checkpoint and restore.

**What a caller asserts.** Everything that changes the document asserts the
`collaboration_sequence` it read plus the `room_epoch` it read — never a checkpoint
revision:

| Operation                                                                                  | Asserts                                                                                                 | On mismatch                                                                      | Ref                                                                                                                        |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Submit a batch                                                                             | `room_epoch`, `observed_sequence`                                                                       | head conflict, if the epoch differs or the head has already passed what you read | [`application/collaboration/commands.py`](../../libs/core/src/grafy_core/application/collaboration/commands.py)                      |
| Submit a batch containing `in_graph(replace_document)` or `in_graph(replace_presentation)` | the **exact** current sequence                                                                          | head conflict                                                                    | [`command_requires_exact_sequence`, `domain/collaboration.py:426`](../../libs/core/src/grafy_core/domain/collaboration.py) |
| Checkpoint                                                                                 | exact `collaboration_sequence` and epoch                                                                | head conflict; already-checkpointed heads replay their revision                  | [`application/collaboration/checkpoints.py`](../../libs/core/src/grafy_core/application/collaboration/checkpoints.py)                      |
| Set or clear a Workspace credential binding                                                          | exact `collaboration_sequence`                                                                          | `409` before secret storage is touched                                           | [`features/node_secrets/service.py`](../../apps/api/src/grafy_api/features/node_secrets/service.py)                                                  |
| Delete or copy a Project                                                                   | exact `collaboration_sequence` and epoch when supplied; without them, an uncheckpointed head is refused | head conflict / uncheckpointed                                                   | [`application/collaboration/rooms.py`](../../libs/core/src/grafy_core/application/collaboration/rooms.py)              |
| Start a Run                                                                                | nothing                                                                                                 | — a Run is planned against the live head document as it reads it                 | [`features/runs/service.py`](../../apps/api/src/grafy_api/features/runs/service.py)                                                      |

**Why the number the canvas holds is not automatically the right one.** A batch is
accepted against the _latest_ head, not against the sequence you stamped: ordinary
commands carry their own compare-and-set (`expected_name`, `expected_generation`,
plug membership), so a stale-but-lower `observed_sequence` rebases rather than fails.
That is exactly why a whole-document or whole-presentation replace, which carries no
prior value to compare, is refused unless it arrives at the exact sequence its author
read. Two consequences a writer must get right:

1. A caller editing outside the room must read `GET …/projects/{id}/head` first and
   stamp the submission with _that_ sequence, not with whatever the canvas last
   rendered.
2. A caller requesting an explicit checkpoint asserts the exact sequence and epoch it
   wants to snapshot. If a peer moves the head before the checkpoint takes its lock,
   the API returns 409. A repeated request against a fully checkpointed head returns
   its existing revision.

**Automatic checkpoints.** The owning API process tracks pending edits by Workspace
and Project after accepted WebSocket and REST batches. It resets a 30-second idle
timer on each batch and schedules an immediate snapshot at 50 uncheckpointed batches
or when the last room session leaves. Set
`graph_room_auto_checkpoint_idle_seconds` or `graph_room_auto_checkpoint_max_commands`
to zero to disable that trigger. Each Project gets one in-flight snapshot, with
another pass requested if a flush comes in while newer edits are pending. The service
locks the current head and appends a checkpoint only if it advanced. The audit
event uses the system actor. An explicit checkpoint clears covered pending work,
restore clears the prior epoch, and delete cancels the pending timer.

Failed automatic checkpoints retry after a delay while the API is running.
Shutdown flushes tracked heads within a bounded deadline and cancels remaining
attempts before database disposal. A delayed or failed checkpoint leaves the committed
head and command journal available.

High-frequency gestures do not touch either counter until the gesture commits: cursor
updates are presence, positions under a held pointer are drag previews, and pointer
release submits a batch with `move_nodes`, `move_cards` for artifact cards in
`presentation.cards`, or `move_annotations` as applicable. Configuration edits commit on blur or a bounded
debounce, not per keystroke. Compound gestures (a generic binding plus the edge that
needs it) are one batch.

## Transport: the Project room socket

**Ordering at join is deliberate.** The route registers the session with the hub, reads
the head, writes `room.ready` straight to the socket, and only then activates it
([`features/collaboration/router.py`](../../apps/api/src/grafy_api/features/collaboration/router.py)).
Between registration and activation the hub buffers the session's outbound queue, so a
batch committed while the head was being read arrives _after_ the head it moved past,
never instead of it.

**One writer after activation.** Every frame a session receives goes through one sender
task fed by one bounded queue of 64
([`realtime/sessions.py`](../../apps/api/src/grafy_api/realtime/sessions.py)). That is what keeps
fanout, private receipts and heartbeats in one FIFO, and what makes a slow consumer
bounded: a full queue closes the session with `4009 / slow_consumer` rather than
buffering. Presence frames are dropped at a queue depth of 48 before that point.
`room.ready` is the one frame written directly, before activation.

**The message set** is versioned by `protocol_version: 2`, and both sides validate
strictly — server models are `extra="forbid"`, and the TypeScript parser in
[`collaboration/protocol.ts`](../../apps/web/src/features/workbench/collaboration/protocol.ts) rejects a
flat head or a Graph document without its Graphs rather than papering over them.

| Direction       | Types                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| client → server | `project.command.submit`, `presence.update` — and nothing else ([`realtime/protocol.py:294-303`](../../apps/api/src/grafy_api/realtime/protocol.py))                                                                                                                                                                                                      |
| server → client | `room.ready`, `room.rehydrate`, `room.heartbeat`, `project.command.accepted`, `project.command.receipt`, `project.command.rejected`, `project.checkpointed`, `presence.join`, `presence.leave`, `presence.update`, `run.started`, `run.finished`, `instances.changed`, `node.progress`, `agent.turn.started`, `agent.event.appended`, `agent.delta`, `agent.turn.finished` |

`room.ready` carries workspace id, project id, room session id, actor presentation, the
capability snapshot with its authorization version, the complete head, the current
participants, `active_runs`, `instances`, optional `node_progress`, and a `registry_marker` the client parses but
does not yet act on. A message type the
client does not know is ignored. A wrong protocol version stops the session terminally
(`protocol_incompatible`) and the user must reload. Version 2 renamed
`presentation.viewers` to `presentation.cards` and `move_artifact_viewers` to
`move_cards`, so a tab still on version 1 shows that banner instead of failing on the
new head (ADR 0038). By contrast, a known type that fails to parse — a
flat head, a Graph document without its Graphs — is a retryable `protocol_error` that
reconnects and rehydrates.

**Heartbeats are server-driven.** A per-connection timer fires every
`realtime.graph_room_heartbeat_seconds` (default 15s) and, before it emits
`room.heartbeat`, re-authorizes membership: revocation closes with `4004 /
access_revoked`, a changed authorization version closes with `4003 / permissions_changed`
([`features/collaboration/presence.py`](../../apps/api/src/grafy_api/features/collaboration/presence.py)).
It is a timer rather than a receive timeout because the ASGI receive is an anyio
checkpoint, and a chatty client cannot starve the revalidation. This is also the safety
net for a lost post-commit invalidation, which is why permission changes are handled by
_closing_ a session rather than by pushing a new capability snapshot into it.

**Close codes** are shared between hub and client
([`hub.py:30-34`](../../apps/api/src/grafy_api/realtime/hub.py),
[`collaboration/protocol.ts:12-16`](../../apps/web/src/features/workbench/collaboration/protocol.ts)):
`4003` permissions changed, `4004` access revoked, `4008` protocol error, `4009` slow
consumer, `4010` project deleted.

**The client's states** are `idle`, `connecting`, `ready`, `reconnecting`,
`unsynchronized`, `stopped`
([`graph-room-session.ts`](../../apps/web/src/features/workbench/collaboration/graph-room-session.ts)).
A recovery reason (`connection_lost`, `permissions_changed`, `protocol_error`,
`slow_consumer`) keeps the session and retries; a terminal reason (`access_revoked`,
`project_deleted`, `protocol_incompatible`, `reconnect_exhausted`) stops it and drops
every queued batch. Backoff is `min(750 · 2ⁿ, 10 000)` ms for five attempts, after which
reconnection stops until the user asks for it.

**Reconnection** resubmits unacknowledged batches with their original command ids after
the fresh `room.ready` lands. There is no "resolve an unknown command" round trip any
more: resubmitting an already-committed batch is simply a retry, and the server replies
with the original receipt marked `idempotent_replay`
([`features/collaboration/commands.py`](../../apps/api/src/grafy_api/features/collaboration/commands.py)).

**Head replacement is monotone.** A snapshot from the same epoch can replace the
current head at an equal or newer collaboration sequence. A different epoch must
carry a newer checkpoint revision. Restore publishes the full new head as
`room.rehydrate`. Full snapshots recover gaps in the command stream.
[`graph-room-session.ts`](../../apps/web/src/features/workbench/collaboration/graph-room-session.ts)

An explicit or automatic checkpoint that appends a revision broadcasts
`project.checkpointed` on the reliable queue with `room_epoch`,
`checkpoint_sequence` and `checkpoint_revision`. The client applies metadata
for its current epoch, deferring a checkpoint ahead of its local sequence until
it receives the matching commands. The canvas document and selection stay in place.

## Commands and batches

**A batch is the unit of acceptance.** `commands` is non-empty on both sides;
`apply_project_commands` folds it over the document and names the index that broke
("rejected at index 3"), because the client resends from there. An accepted batch calls
`head.apply_accepted_batch`, which increments `collaboration_sequence` by one and leaves
the checkpoint pair alone ([`domain/collaboration.py:1015-1060,1208`](../../libs/core/src/grafy_core/domain/collaboration.py)).

**A command id is a promise.** The server stores a keyed HMAC over `(workspace, project,
actor, room_epoch, observed_sequence, commands in order)`; command order is part of the
signature, so the same commands in another order are a different batch
([`command_hmac_digest`, `domain/collaboration.py:390-424`](../../libs/core/src/grafy_core/domain/collaboration.py)).
The same id with the same signature replays the original receipt and moves nothing; the
same id with a different signature is `idempotency_mismatch`. The receipt is re-read
_under the head lock_ so two simultaneous submissions of one id cannot both insert a
receipt ([`application/collaboration/commands.py`](../../libs/core/src/grafy_core/application/collaboration/commands.py)).

**Receipt and broadcast are separate.** Peers get `project.command.accepted`; the
submitter additionally gets `project.command.receipt`. A replay of an already-committed
batch is answered with the private receipt alone and owes no fanout and no instance
republish, because it moved no document
([`features/collaboration/commands.py`](../../apps/api/src/grafy_api/features/collaboration/commands.py)).
They may arrive in either order, so the client correlates by command id and mutates the
confirmed document only from the ordered broadcast. An accepted frame whose sequence is
not `head + 1` in the same epoch pauses sending and asks the driver for a full head
snapshot ([`graph-room-session.ts:726-760`](../../apps/web/src/features/workbench/collaboration/graph-room-session.ts)).

**Conflict behavior belongs to each command**, not to a universal rule. Removing an
absent node is a no-op; a move is revalidated against the latest document; a rename or a
refresh carries the value it expects and conflicts without it; a call node is refused
when the Project has no such Graph; adding a Graph with an id the Project already has is
`duplicate_graph`
([`_apply_project_command`, `domain/collaboration.py:1055-1176`](../../libs/core/src/grafy_core/domain/collaboration.py)).
**Command application is a pure document fold.** Nothing in it consults the plugin
registry: a batch that names an operator this build does not register is accepted, is
fanned out, and stays accepted. That document fails later, at Run planning and at
instance derivation, with the stable codes `unknown_operator` and `invalid_document`
([`features/runs/router.py`](../../apps/api/src/grafy_api/features/runs/router.py)), and the room
that cannot derive its own instances says so by opening with an empty list
([`features/collaboration/router.py`](../../apps/api/src/grafy_api/features/collaboration/router.py)).
Connection-shaped validation therefore belongs to the client that draws the edge and to
the derivation that computes it, not to the command layer — which is also why a stored
unsupported node survives until its registration returns or a user removes it.

**The optimistic client keeps one batch in flight.** The outbox holds a FIFO with a cap
of 32 batches, stamps each frame from the confirmed head, pauses sending while a head
refresh is outstanding, and replaces a queued snapshot-style batch with a newer one of
the same kind rather than sending both
([`command-outbox.ts`](../../apps/web/src/features/workbench/collaboration/command-outbox.ts)).
Reaching the cap pauses durable authoring and shows a waiting state; offline editing
beyond it is not supported and the UI must not imply it is. A private field draft stays
browser-private: a remote accepted value never silently erases an active draft, and a
conflicted commit keeps the draft for an explicit retry.

## Runs and instances on the room

A Run is a demand for freshness, so the room carries **many** Runs and the state of the
instances they touch. The frames
([`realtime/protocol.py:155-232`](../../apps/api/src/grafy_api/realtime/protocol.py),
published by [`realtime/run_events.py`](../../apps/api/src/grafy_api/realtime/run_events.py)):

- `run.started` — one `ActiveRunSummary`: run id, root Graph, targets, who started it,
  start time, cancellable.
- `run.finished` — run id, terminal status (`succeeded`, `failed`, `cancelled`,
  `interrupted`), and a bounded error.
- `instances.changed` — `changed` instance states, `removed` instance keys, and the
  `head_sequence` they were derived against.

`room.ready` carries the same two collections as lists: `active_runs` (the Runs that
started before you joined, which you cannot see any other way) and `instances` for every
Graph of the head. If instance derivation fails — the document names an operator this
deployment does not register — the room opens with **no** instances rather than locking
a participant out of the only room that could repair the document
([`features/collaboration/router.py`](../../apps/api/src/grafy_api/features/collaboration/router.py)).

`room.ready` also carries `node_progress`, the `node.progress` frames for instances that are still `queued` or `running`. The API coalesces ordinary inner progress per computation (at most four frames a second, with the first frame immediate, one trailing timer, and a best-effort flush on completion or cancel-safe stop on abort) while keeping the mapped step's own aggregate counter (`unit: "items"`, empty `invocation_path`) independent. On the web client, `NodeProgressStore` ingests frames synchronously into bounded histories and notifies keyed `useSyncExternalStore` subscribers at most once per animation frame (with a 100 ms fallback timer for hidden tabs) without rebuilding the canvas scene. The hub keeps that replay list in memory only: 20 frames for one instance and 128 instances for one project, plus, in a slot of its own, the latest count a mapped step reports for itself (`unit: "items"` with an empty `invocation_path`), so a joiner still sees "57 / 200" after its items have filled the 20 frames with their own progress. It drops an instance when `instances.changed` removes it or moves it off those states, and a snapshot drops a frame whose fingerprint no longer matches. A server that omits the field is an empty list. Nothing is written to the database.

**Frames are events, not answers.** A delta says _read the results again_; REST is the
source of truth: `GET …/projects/{id}/runs`, `GET …/runs/{run_id}`, `POST …/runs`,
`POST …/runs/{run_id}/cancel`, `GET …/graphs/{graph_id}/instances`, and
`GET …/instance-result`
([`features/runs/router.py`](../../apps/api/src/grafy_api/features/runs/router.py)). The surface
turns each room push into exactly one read
([`useRunExecution.ts:352-364`](../../apps/web/src/features/workbench/execution/useRunExecution.ts)).
Because a listener cannot tell "the room pushed" from "the list looks the same as last
time", a revision counter travels beside each list: `runsRevision` bumps on
`room.ready`, `run.started` and `run.finished`, `instancesRevision` bumps on
`instances.changed`
([`useProjectRoomSession.ts:49-56,124-143`](../../apps/web/src/features/workbench/collaboration/useProjectRoomSession.ts)).
A push whose list happens to be identical still has to trigger a re-read, which is why
identity of the array is not stood in for the fact that the room spoke. Without a room,
the surface polls, and only while something could still move.

**There is no SSE endpoint.** This is a decision, not an oversight: the per-execution
event journal, its replay window, its heartbeat and its polling fallback all existed to
follow _one_ execution that a client had to discover first. With results owned by
instances, that stream would have to be one subscription per Run and would still not
tell you why a node you never ran is stale. What replaced it is the room's three Run and
instance frames plus re-reads of the Run and instance REST collections; instance state
is recomputed and diffed per Project after scheduler transitions and accepted batches,
serialized and coalesced so a slow subscriber cannot block a computation
([`features/runs/service.py`](../../apps/api/src/grafy_api/features/runs/service.py),
[`features/runs/_engine/state.py`](../../apps/api/src/grafy_api/features/runs/_engine/state.py)).
The only other streaming HTTP responses in the API are artifact bytes
([`features/artifacts/router.py`](../../apps/api/src/grafy_api/features/artifacts/router.py))
and the opt-in per-node live preview SSE stream
(`GET …/nodes/{node_id}/preview-stream`, backed by
[`realtime/preview_stream.py`](../../apps/api/src/grafy_api/realtime/preview_stream.py),
which samples at most four frames a second per computation, encodes base64 lazily on
read, and caps raw retained payload bytes per node and globally); nothing in the
collaboration path streams events over SSE.

**Instance identity.** A node instance is
`(project, graph, call path, node id[, map index])`
([`kernel/instances.py:13`](../../libs/core/src/grafy_core/kernel/instances.py)):
`call_path` lists the call-node ids entered to reach the Graph, outermost first, and is
empty for a Graph run directly; `map_index` is reserved for MAP items and stays `null`
until that decision is taken. Over the wire the client keys its instance map with
`instanceKeyText`, which joins `graph_id`, `call_path` joined by `/`, `node_id` and
`map_index` (empty when `null`) with U+0000
([`collaboration/protocol.ts:798`](../../apps/web/src/features/workbench/collaboration/protocol.ts)).
The composed text deliberately omits `project_id`, which every frame still carries: the
map belongs to one room for one Project, so the Project is already implied.

State is looked up **by instance and never by Run**. The canvas asks for the instance of
the node it is drawing — `(project, open graph, [], node id, null)` — and paints what
that instance's fingerprint holds
([`Workbench.tsx:1425-1441`](../../apps/web/src/features/workbench/shell/Workbench.tsx)).
A Run is a demand that has come and gone; several Runs may have touched one Graph, one
Run may span several Graphs through call nodes, and two calls of the same Graph with the
same inputs share one result. Reading state off a Run would resurrect the behaviour the
rework removed: a value that only the browser which ran something could see, and a
reload that forces a full re-run.

Editing while a Run is active changes nothing about locking: an accepted batch moves
fingerprints, the affected instances go stale in the next `instances.changed`, and a
computation that lands later still stores under the fingerprint it started with, so no
participant sees a wrong value as fresh. Cancelling a Run withdraws that Run's demand
and cancels a computation only when no other active Run needs it
([`features/runs/service.py`](../../apps/api/src/grafy_api/features/runs/service.py)).

## Agents on the room

A turn answers in the room so a second tab sees the answer arrive, and so a browser that
sent the request is not the only one holding the text. The frames
([`realtime/protocol.py`](../../apps/api/src/grafy_api/realtime/protocol.py), published
by [`realtime/agent_events.py`](../../apps/api/src/grafy_api/realtime/agent_events.py))
are scoped by the Project room. They identify the Graph, Agent, conversation
and turn, and carry the relevant receipt, event or text.

- `agent.turn.started` — the turn is running, who started it, and when.
- `agent.event.appended` — one stored event with its `sequence`: the
  question, the finished answer, the turn outcome.
- `agent.delta` — coalesced text with the `offset` it begins at in the stored message,
  so a reader can detect a gap and recover. Deltas do not declare completion.
- `agent.turn.finished` — the outcome and optional detail. Read stored events to recover missed messages.

**Authoritative frames queue, deltas drop.** The three factual frames travel the hub's
queued path, the same one a command receipt does: losing one would leave a participant
missing a message the room said happened. `agent.delta` goes through
`hub.publish_transient`, which uses the hub's drop-if-busy offer. The hub closes a
session whose queue fills ([`realtime/sender.py`](../../apps/api/src/grafy_api/realtime/sender.py)),
and a model streaming quickly can fill it, so queueing deltas would take every
participant off the Project each time someone sent an Agent a long question. A dropped
delta costs one reader one stutter: the stored message is on the conversation route and
the `agent.event.appended` that carries it replaces the streamed text.

**The order is the contract** ([`features/agents/publishing.py`](../../apps/api/src/grafy_api/features/agents/publishing.py)):
`turn.started`, then the question's `event.appended`, then deltas, then the answer's
`event.appended`, then any outcome event, then `turn.finished`. Telling a stored event
_after_ its flushed text is deliberate — a reader that saw the whole message and then a
partial would put a fragment back over an answer it already had. A delta longer than
`agent_delta_max_text_chars` is discarded rather than truncated: half a message spliced
to the next is worse than none, and the whole message follows as a stored event anyway.

**Telling is never part of the turn.** The receipt and events are committed before a frame
is built, and a publisher that raises loses its telling and a log line only
([`realtime/agent_events.py`](../../apps/api/src/grafy_api/realtime/agent_events.py)).
A participant that missed frames reads the conversation back
(`GET …/conversations/{id}/events`) and the active turn
(`GET …/conversations/{id}/active-turn`); `room.ready` does not carry conversations.

## Presence

Presence explains collaborators without becoming a second document.

- It is keyed by `project_room_session_id`, not actor id, so two tabs of one person are
  two independently expiring cursors; participant UI may group them and show a count.
- Publishing requires `publish_presence`, checked per update at handling time. A client
  that lacks it is dropped silently — presence is best-effort and never an error path
  ([`features/collaboration/presence.py`](../../apps/api/src/grafy_api/features/collaboration/presence.py)).
- A frame may carry: the Graph it is about, cursor position in graph coordinates,
  selected node and edge ids, an activity kind (`moving_nodes`, `editing_node`,
  `connecting`) with target ids, live node positions for a drag preview, and a
  session-local sequence. Server-assigned display name and colour come from the room, and
  id lists are de-duplicated and capped.
- A frame must never carry node configuration values, secret names paired with values,
  artifact payloads, progress text copied from computations, viewport or device data, or
  caller-provided HTML, CSS, image URLs or colours.
- Rates: about 20 updates/s server-side (`graph_room_presence_max_updates_per_second`),
  a 50 ms client floor, TTL 5s to clear cursor and activity fields and 2× TTL to drop the
  entry
  ([`grafy_shared/config/realtime.py:16-27`](../../libs/shared/src/grafy_shared/config/realtime.py)).
  An out-of-order or rate-violating update is dropped, not rejected. TTL clears presence,
  never room membership.
- Remote selection is an annotation: it never changes the local canvas selection or
  keyboard target. Editing activity is a soft claim, not a lock; the command's own
  conflict policy decides who wins. Dragging publishes transient positions and submits
  one durable batch on release. A rejected move leaves the confirmed document
  winner and the preview simply disappears.
- Only the local session's own cursor is suppressed; another tab of the same actor stays
  a distinct remote session.
- **Agents are presence without a socket.** A personal-access-token client (the MCP
  adapter, ADR 0023) appears as a participant with `source: "agent"` after an accepted
  canvas edit or when opening a View session. The commands route publishes edits after acceptance, so
  it needs no `publish_presence` scope (a token cannot hold one) and a refused batch or a
  read shows nobody. Browser sessions are never agents; the credential decides, not the
  client. The participant shows the owner's name and colour and its own opaque
  `project_room_session_id` (a hash of Project and token, stable across edits), so a UI
  must group by `source`, not by actor id. Its focus is the nodes the batch left standing
  in the last Graph it touched, bounded like any presence list. A timer, not a socket,
  ends it: focus clears after `graph_room_agent_focus_seconds` (10 s), the participant
  leaves after `graph_room_agent_presence_seconds` (30 s) from the last edit, each edit
  restarts both, and a revoked token, a member who lost access, a closed Project or at
  most 16 agents per Project end it sooner. It lives only in the hub's memory: never in a
  checkpoint, and no token id, prefix or label crosses the wire.

- **View sessions have their own lifetime.** Each open inspection has its own
  participant id, including simultaneous inspections by one token. The room sends
  `view_session` with the session id, view id, revision and focused pane. Rows,
  filters and candidates stay off the presence channel. Only the owning PAT can
  update the session. A browser following it needs both `view_project` and
  `view_artifacts` to read details. Reading never renews the session. A successful
  update renews its five-minute lifetime. The hub drops the session on close,
  expiry, revocation or eviction. A reconnecting browser can resume from the
  current pointer in `room.ready` while the inspection is still live.

## Where it lives in the web client

The authored document and the rendered scene have separate types. Each vertical
slice under `features/workbench/` keeps its allowed import boundaries as
described in [ADR 0001](../adr/0001-workbench-feature-architecture.md) and
enforced by `apps/web/src/architecture.test.ts`.

- [`authoring/graph-document.ts`](../../apps/web/src/features/workbench/authoring/graph-document.ts)
  owns the graph document as a value: pure application of commands
  (`applyGraphCommandNormalized`), the authored document a save serializes to, and the
  nodes an execution change invalidates. It imports no renderer type.
- [`cell-canvas/cell-document-adapter.ts`](../../apps/web/src/features/workbench/cell-canvas/cell-document-adapter.ts)
  derives the CellCanvas scene from the authored document and maps canvas moves,
  resizes, and removals to graph commands. Execution overlays stay in view state.
- [`collaboration/`](../../apps/web/src/features/workbench/collaboration) is the collaboration seam:
  `protocol.ts` (wire types and the strict parser), `graph-room-session.ts` (socket,
  confirmed head, presence throttle, reconnect and terminal states), `command-outbox.ts`
  (single in-flight batch, queue cap, head-rehydration gate), `room-command-bridge.ts`
  (accepted commands folded onto the Project head), `useProjectRoomSession.ts` (the React
  surface: head, capability gates, participants, Runs with `runsRevision`, instances with
  `instancesRevision`), `graph-readiness.ts` (one trust policy for every consumer of the
  displayed document) and `project-room-url.ts`.
- `shell/Workbench.tsx` composes; [`execution/useRunExecution.ts`](../../apps/web/src/features/workbench/execution/useRunExecution.ts)
  is the Run surface (a room push is the event, a REST read is the answer, polling only
  while there is no room); [`collaboration/useSavedGraphLifecycle.ts`](../../apps/web/src/features/workbench/collaboration/useSavedGraphLifecycle.ts)
  creates a Project from a new draft and projects the active Graph from the live head.

The draft at `/projects/new` supports manual Save (⌘S, the project menu's "Save now") and
a one-second autosave after editing pauses. Creation writes the draft and its first
checkpoint in one transaction. A retry of the same draft reuses the Project and command
IDs for that creation. Once the Project exists, canvas edits are live-saved through room
commands. The project bar's sync word shows `Saving…` while commands await confirmation
and `Saved` when synced.

The draft autosave never fires while something holds it. Alongside a running Run, a
Project operation in flight, an unavailable registry and an open leave prompt, the holds
are: a canvas gesture (drag, pan, marquee, resize, connect — `gesture`), words not yet in
the document (`textDraft`: a config field or inline editor mid-edit, and a text, JSON or
scalar artifact card that is focused, unsaved or storing its new artifact), and each file
upload in flight (`upload`). A save by hand is refused under the first four and waits for
a gesture, an open editor or an upload to end. It blurs the focused field first, so only
an editor that does not commit on blur, or is still storing what it committed, makes it
wait. A rejected save is not retried automatically: the sync word shows `Couldn't save`
and the notice offers Retry, which saves by hand. The first save keeps the canvas as it is when
the room's first head matches it. Nothing pending carries over to another draft: the
autosave resets when the route, the Workspace or the draft changes.

Leaving an unsaved draft asks first, Back and Forward included. The question follows what
the canvas holds, not the address: a draft stays at risk until a head replaces it or its
Project exists. Until Back or Forward is approved, the new address reaches neither the room
nor the canvas: a room's first head would replace the draft, and Stay must leave the same
draft an in-flight upload was started on. A question about unconfirmed room commands stays
open after the room confirms them, because its answer is where the person goes.
Review decisions are not room commands: they stay in the open review until its Save writes
a decisions table, and they are lost if the review closes. While any are unsaved the sync
word counts them instead of saying `Saved`, and leaving the review asks first.
For a Project, dirtiness reflects unsynced edits, queued commands, in-flight commands
and head recovery. Runs can start once the canvas is synced and authorized. They read
the live head directly, even with an automatic checkpoint still pending.

One rule holds these apart: a durable gesture may act only on a confirmed head. A session
that is not `ready`, or has no confirmed head, is untrusted
([`graph-readiness.ts:12`](../../apps/web/src/features/workbench/collaboration/graph-readiness.ts)),
and [`apps/web/src/architecture.test.ts`](../../apps/web/src/architecture.test.ts) fails
the build on a module cycle or a feature reaching into a route module.

## State ownership

| State                                                                                                                                                                                                          | Owner                                                | Durable                                              | Shared                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| Project name; each Graph's name, nodes, positions, configuration, plugs, artifact-type bindings, edges, projections, conversions, collection modes, origins, layout; artifact cards, links, bindings and annotations | Project head, via accepted batches                   | On acceptance                                        | Yes                                       |
| Cursor, remote selection, editing activity, soft claim, drag preview                                                                                                                                           | room session                                         | No; expires                                          | Yes, to room participants                 |
| Active Runs, who started each                                                                                                                                                                                  | `RunService` rows; room frames announce              | Run records are durable; in-flight scheduling is not | Yes                                       |
| Node instance state (fresh, queued, running, failed, stale)                                                                                                                                                    | derived from document + result store + in-flight set | Never stored                                         | Yes                                       |
| Last result and last failure pointer per instance                                                                                                                                                              | result store plus the per-instance pointer           | Yes (append-only, no GC yet)                         | Yes                                       |
| Viewport, zoom, local selection, open panels, field drafts, outbox, private viewer interaction                                                                                                                | browser                                              | No                                                   | No                                        |
| Secret values                                                                                                                                                                                                  | encrypted Workspace credential store                          | Yes                                                  | Never                                     |
| Secret configured/unconfigured metadata                                                                                                                                                                        | node-secret module over protected HTTP               | Yes                                                  | Refetched per Graph by authorized clients |

Nothing Project-scoped is persisted in the browser today: the local keys that exist
(`grafy-theme`, `grafy-side-panel-*`, the canvas grid setting) are device-wide
preferences, which is where such a preference belongs. Anything Project-scoped that ever
is persisted must never be keyed by a workspace slug and a Graph id alone — slug-to-id
resolution is not atomic, so a reused slug could load someone else's layout. Key it by
`(user_id, workspace_id, project_id)`, clear it on sign-out, actor change or view
revocation, and re-key only after an authorized bootstrap. Card structure is
not browser state at all: it lives on the shared head.

## Node secrets, the head, and four traps

Secret values stay behind the Workspace credential API and never enter room
frames. Binding changes require `edit_project` and assert the current Project
head. Secret revisions affect node fingerprints, so a binding change triggers
instance derivation after the binding is saved.

1. **The listing and the binding endpoint address a Graph differently.**
   `GET …/projects/{id}/node-secrets` takes `graph_id` as a query parameter and
   defaults to the main Graph. The binding endpoint includes the Graph in its
   path, `/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/shared-binding`.
2. **The binding response carries status without a head sequence.**
   The service locks the head, compares its sequence, and saves the binding
   outside the Graph document. The sequence from the listing remains current
   until another operation moves the head.
3. **A fresh head's sequence really is `0`, and `ge=0` does not mean `0` is a safe
   guess.** A new Project's head opens at `collaboration_sequence = 0`
   ([`domain/collaboration.py:1245-1262`](../../libs/core/src/grafy_core/domain/collaboration.py))
   and the delete route declares `expected_sequence: int | None = Query(ge=0)`
   ([`features/projects/router.py`](../../apps/api/src/grafy_api/features/projects/router.py)).
   A zero therefore validates and then asserts a real precondition, so a client that has
   not read a listing must send **nothing** rather than a plausible-looking `0`: with no
   pair supplied, the server refuses an uncheckpointed head instead of deleting what
   nobody looked at
   ([`application/collaboration/rooms.py`](../../libs/core/src/grafy_core/application/collaboration/rooms.py)).
   The web client encodes this by omitting both parameters unless it holds both
   ([`lib/api/projects.ts:84-102`](../../apps/web/src/lib/api/projects.ts)).
4. **A secret listing's head sequence can go stale between reads and writes.**
   The client refreshes statuses when the accepted Graph changes a secret binding.
   Unrelated edits still move the same head sequence. If a write receives a 409,
   the client re-reads the listing and retries once using the sequence returned by
   the server. [`useNodeSecrets.ts`](../../apps/web/src/features/workbench/execution/useNodeSecrets.ts)

### Engine picker and Undo

Placing a consumer does not connect an engine. The person connects one by
clicking **Pick** on the service port, or by dropping a wire from that port
onto empty canvas and confirming a provider. **Pick** places the provider to
the left of the consumer. The wire drop places it at the drop. Both send the
provider node and the service edge in one authoring batch. A remote edit,
undo, or load cannot arm the choice.

Undo removes that provider and its edge and leaves the consumer. A Shared
binding lives outside the Graph document. The client queues the binding until
the provider is on the confirmed room head, then writes it. Removing the
provider first drops the queued binding. The node-secret service resolves
bindings only for nodes in the current Graph.

The API reports deployment-default availability for existing nodes on a saved
Graph. The picker shows that as ready when the configuration matches. A secret
with no deployment default binds automatically only when the Workspace has
exactly one usable key for it. The toast names the key after the write lands.

## Authorization and sensitive state

Login, membership and workspace tenancy belong to the
[authentication and workspace design](authentication-and-workspace-tenancy.md). For
collaboration:

- Every room frame, HTTP command, checkpoint, Run, secret and delete operation is
  authorized at handling time against the effective capability (role ∩ PAT scope ∩
  capability). Socket admission is not continuing authority: the heartbeat loop is the
  backstop for an authority change the post-commit invalidation missed.
- Membership and role changes close affected sessions rather than rewriting their
  capability snapshot in place. A still-authorized browser rejoins and gets a fresh
  snapshot and authorization version before resuming protected traffic.
- `view_project` revocation closes with `4004`; the client must not fall back to its
  network-failure behavior. It stops HTTP work, clears the Project document, Run and
  artifact references, purges actor/workspace/Project-scoped caches and personal state,
  and navigates to a safe authorized route without a local confirmation that could
  retain the revoked data.
- Auth-session expiry is not revocation: it pauses protected traffic and requires a fresh
  join. Renewal for the same actor may resolve in-flight command ids; a different actor
  purges the previous actor's drafts, batches and personal state, and replays none of it.
- Identity is server-derived. Workspace id, project id, actor id, room session id and the
  effective authorization are never trusted from a frame; the HMAC is computed over the
  server-derived scope.
- Bounded models everywhere: `extra="forbid"`, capped id lists, capped details, capped
  error text.
- Audit records are metadata-only — operation, outcome, resource id, error code — and
  never copy a command body, a configuration value or a secret
  ([`application/collaboration/guard.py`](../../libs/core/src/grafy_core/application/collaboration/guard.py)).
  Logs carry ids, kind, sequence, outcome and safe error code, never a whole frame.
- Secret values must never appear in a snapshot, an accepted batch, a presence frame, a
  protocol error or a captured log. The secret suite covers storage, binding, head
  gating and key rotation
  ([`apps/api/tests/features/node_secrets/integration/test_node_secrets.py`](../../apps/api/tests/features/node_secrets/integration/test_node_secrets.py));
  no test yet asserts the room's silence about a configured value, so treat that as
  required coverage before anything secret-shaped is added to a frame.

## Failure behavior

| Failure                                    | Required behavior                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Socket interruption                        | Keep the confirmed head visible, mark the session `unsynchronized`, expire remote presence, drop the active-Run view, reconnect with a full snapshot, replay unacknowledged batches under their original ids. |
| Reconnect attempts exhausted               | Stop with `reconnect_exhausted`, reject queued batches, and offer an explicit retry rather than an infinite loop.                                                                                             |
| Auth session expired                       | Stop commands and observation, re-authenticate, rejoin. Resolve pending ids only for the same actor; purge rather than replay after an actor change.                                                          |
| Role or capabilities changed               | Close with `4003`; rebuild from the newly authorized head without unsent optimistic commands; retain at most explicitly copyable draft text while view remains.                                               |
| View capability revoked                    | Close with `4004`; clear presence and all actor/workspace/Project-sensitive client state and navigate away. Do not leave the Project visible.                                                                 |
| Project deleted (locally or remotely)      | Close with `4010`; the remote delete already committed and cannot wait for local confirmation.                                                                                                                |
| Batch acknowledgement lost                 | Resubmit the same command id; a committed batch returns its original receipt as `idempotent_replay` and moves nothing.                                                                                        |
| Batch rejected                             | Restore confirmed server state, keep unrelated pending batches, show the operation and the index that failed.                                                                                                 |
| Batch the server cannot parse              | A `project.command.submit` frame with a readable `command_id` whose batch fails the model is rejected as `invalid_command` and the room stays open. A batch in flight for two `4008` closes is rejected client-side as `invalid_command` rather than replayed: every `room.ready` resets the reconnect budget, so replay would loop. |
| Head sequence gap                          | Pause sending, request a full head snapshot, resume once it lands.                                                                                                                                            |
| Presence update dropped                    | Nothing to do; a later update supersedes it.                                                                                                                                                                  |
| Slow collaborator                          | Drop presence at depth 48, close at depth 64 with `4009`, recover from a snapshot.                                                                                                                            |
| Instance derivation fails for the document | Open the room with no instances and log it; the room is the way to fix the document.                                                                                                                          |
| API restart                                | Heads, receipts and checkpoints survive. Unfinished Runs are marked `interrupted`, stored results stay fresh, so a rerun resumes from the fresh frontier. All presence disappears.                            |
| Graph edited while a Run is active         | No lock. Affected instances go stale; computations in flight still store under their original fingerprint.                                                                                                    |

## Operational hazards

- **One API owner.** In-flight scheduling, per-Project publish coalescing and presence
  are process state, so startup takes an exclusive file lock and refuses a second owner;
  `WEB_CONCURRENCY`/`UVICORN_WORKERS` other than 1 fails startup
  ([`bootstrap/single_owner.py`](../../apps/api/src/grafy_api/bootstrap/single_owner.py)).
  Horizontal ownership needs leases, shared publication, shared scheduling and
  connection draining — none of which is provided by adding another socket.
- **Do not add a broker abstraction before a second owner exists.** Presence and
  publication have one adapter on purpose.
- **The result store grows without bound.** It has no garbage collection; collecting
  results no instance pointer or checkpoint references is required before production use
  (ADR 0020 consequence).
- **The heartbeat is the authority backstop.** With it disabled
  (`graph_room_heartbeat_seconds = 0`, which tests do), a membership change only reaches
  a session through the post-commit invalidation path.
- **Instance state is derived on demand.** Nothing stores it, so a room that cannot read
  the catalog cannot describe its own document — which is why that failure degrades to an
  empty instance list instead of a closed room.

## What proves it

Tests cross the same interfaces production uses
([`tests/architecture/test_import_boundaries.py`](../../tests/architecture/test_import_boundaries.py)
keeps the route/execution/realtime seams honest):

- [`libs/core/tests/unit/application/test_collaboration.py`](../../libs/core/tests/unit/application/test_collaboration.py)
  — batch acceptance, idempotency, checkpointing, restore, copy, delete.
- [`apps/api/tests/features/collaboration/unit/test_project_auto_checkpointing.py`](../../apps/api/tests/features/collaboration/unit/test_project_auto_checkpointing.py)
  — idle debounce, immediate flushes, cancellation and shutdown.
- [`apps/api/tests/features/projects/unit/test_project_head_transport.py`](../../apps/api/tests/features/projects/unit/test_project_head_transport.py)
  — head transport and command submission shapes.
- [`apps/api/tests/features/node_secrets/unit/test_project_node_secrets.py`](../../apps/api/tests/features/node_secrets/unit/test_project_node_secrets.py)
  — secret addressing, head assertion, capability split.
- [`apps/api/tests/features/collaboration/integration/test_project_room.py`](../../apps/api/tests/features/collaboration/integration/test_project_room.py)
  — admission, initial state and join ordering.
- [`apps/api/tests/features/collaboration/integration/test_presence.py`](../../apps/api/tests/features/collaboration/integration/test_presence.py)
  — presence, heartbeats and access revocation.
- [`apps/api/tests/features/collaboration/integration/test_run_events.py`](../../apps/api/tests/features/collaboration/integration/test_run_events.py)
  — shared Run frames and stale instance state.
- [`apps/api/tests/features/collaboration/integration/test_collaboration_acceptance.py`](../../apps/api/tests/features/collaboration/integration/test_collaboration_acceptance.py)
  — two editors, a viewer and a role change.
- [`apps/api/tests/features/runs/unit`](../../apps/api/tests/features/runs/unit) — Run service, instance state, results.
- [`apps/api/tests/features/node_secrets/integration/test_node_secrets.py`](../../apps/api/tests/features/node_secrets/integration/test_node_secrets.py)
  — a secret is addressed by Project and Graph, only writes are head-gated, and an
  unavailable operator leaves a secret dormant rather than dropping it.
- [`collaboration/graph-room-session.test.ts`](../../apps/web/src/features/workbench/collaboration/graph-room-session.test.ts),
  [`command-outbox.ts`](../../apps/web/src/features/workbench/collaboration/command-outbox.ts)
  tests — reconnect, replay, queue caps, head replacement.
- [`apps/api/tests/features/collaboration/fixtures/project_room_ready.v2.json`](../../apps/api/tests/features/collaboration/fixtures/project_room_ready.v2.json)
  keeps the Python and TypeScript protocol shapes compatible.

## Open questions

These are places where the code looks wrong rather than merely undocumented. They are
recorded here rather than written down as intended behavior:

1. **The client's `room.heartbeat` handling is unreachable.** `handleMessage` returns
   early for any frame whose `type` is `room.heartbeat` before parsing
   ([`graph-room-session.ts:525-532`](../../apps/web/src/features/workbench/collaboration/graph-room-session.ts)),
   so the handler that would update `authorizationVersion` and fire
   `onAuthorizationVersionChange`
   ([`graph-room-session.ts:628-634`](../../apps/web/src/features/workbench/collaboration/graph-room-session.ts))
   never runs, and no consumer passes that listener anyway — the hook's options do not
   offer it. The heartbeat's _server_ half is load-bearing (it is what re-authorizes and
   closes), so the frame is not dead; the client half is. Authorization changes reach the
   client through the close it triggers, never through the frame. The dead branch, the
   listener and the `authorizationVersion` field it would be the only writer of after
   join are removable.
2. **No order is promised for `activeRuns`.** The `room.ready` snapshot comes from a
   listing ordered `created_at DESC`
   ([`repositories/runs.py:213`](../../libs/persistence/src/grafy_persistence/adapters/repositories/runs.py),
   [`in_memory.py:1042`](../../libs/core/src/grafy_core/runtime/in_memory.py)) while a
   locally observed `run.started` appends, so a client that joined before a Run began and one
   that joined after can see the two in the opposite order. Nothing may depend on it: the
   activity bar filters by Graph and counts, and a Run is addressed by its id. A surface that
   ever wants "the newest Run" must sort on `created_at` rather than trust the list.

## Gone

Removed from this document rather than kept beside the new text, because ADR 0020 removed
the thing itself:

- rooms, heads, revisions, commands, presence and execution slots keyed by
  `(workspace_id, graph_id)`;
- `graph.command.submit/accepted/receipt/rejected/resolve` and the epoch-reset
  `graph.command.resolve` round trip (a resubmitted idempotent batch replaced it);
- the one-active-execution-per-graph invariant, its active slot, `ActiveExecutionSummary`
  and the start-race that returned the same summary to the loser;
- the execution event journal, its SSE endpoint, bounded replay, `replay_truncated`,
  polling fallback and the per-node "observation snapshot";
- saved-graph revision as the identity of an execution or of materialized outputs, and
  the checkpoint-that-a-run-start-creates-or-reuses;
- the graph-head persistence sketch (tables, room-epoch reset on full-document
  replacement, sequence-1 bootstrap), superseded by the Project head and its checkpoint
  pair;
- Module publication, releases and pins, and the materialized output binding — see ADR
  0020 and ADR 0016, which it supersedes;
- the seven-phase migration plan and its per-phase exit criteria, all of which have been
  executed.

Alternatives that ADR 0020 does not already record, and which still hold: a general CRDT
document (the graph's invariants still need a server-side command module, and offline
authoring and character-level text merge are non-goals), arbitrary JSON Patch (callers
would need the storage shape and compound invariants would be fragile), and a broker
abstraction before a second API owner exists.
