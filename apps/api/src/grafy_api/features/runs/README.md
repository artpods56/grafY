# Runs ownership

The HTTP router, schemas, queries and workflows live together in this feature
(ADR 0020). Room fan-out lives in `realtime/run_events.py`. Other features
depend on the public types in `contracts.py`.

Each `(Workspace, Project)` has one scheduler and result store. The registry,
admission barrier, watcher tasks and publication queue belong to `_engine/`.
The watcher owns both the initial write and the terminal outcome. Cancellation
waits for admission and reads the durable outcome even on a cache hit.

## How a Run goes

1. `start` reads the live head document, expands the part of the canvas its
   targets depend on (call nodes inlined), fingerprints every instance, and plans only the stale part of the targets' upstream
   closure. A target set that is already fresh finishes the Run immediately. A call
   node is no instance: targeting one demands the steps behind the callee's
   exposed artifact outputs (ADR 0040). A Run without targets asks for one Graph or the
   whole canvas, and then leaves out and names the steps of a Graph that miss an input
   (ADR 0041).
2. The Run row is persisted as `running`, the plan is submitted to the Project's
   scheduler, and the room hears `run.started`.
3. Computations are single-flight per fingerprint across the Project's Runs. The
   runner reads upstream outputs from the store by fingerprint; the scheduler appends
   the result under the fingerprint the computation started with and moves the
   instance pointers. An edit during a Run therefore leaves the instance stale rather
   than corrupting it.
4. Cancelling a Run withdraws its demand. A computation is cancelled only when no
   other active Run still needs it.
5. When the Run's computations are terminal the Run row is finished and the room
   hears `run.finished`. Instance-state deltas are published after every scheduler
   transition and after every accepted command batch, serialized and coalesced per
   Project.

## Tool calls

`call_tool` is how a live tool call runs a node (ADR 0032). It is `start` with three
differences: the node's instance is copied with the caller's arguments as origins on
the argument ports (`kernel/tool_calls.py`), no Run row is written or announced, and
the planned computation for the copy records no instance, so no pointer moves and the
node keeps showing its own result. Everything else is the same path: the copy is
fingerprinted, so equal arguments find the stored result or join the computation in
flight, and it takes a slot of the Project's one concurrency budget. Cancelling the
awaiting task withdraws the demand. The upstream computations the node's wired inputs
need keep their pointers, because those results are what those nodes currently compute.

`config_overrides` merges onto the copy before fingerprinting, so the Result store
caches the overridden call and the live pointer still does not move. Only fields
`NodeRegistration.config_input_ports` publishes are accepted: secret dependencies,
HTTP egress origins, port shape fields, hidden or auto-id settings, and
non-scalars stay on the saved node. A call node accepts arguments (they land on
the callee's inputs) and rejects a non-empty override. The HTTP route is
`POST /v1/workspaces/{workspace_id}/projects/{project_id}/nodes/{node_id}/call`.
It requires `view_project` and `start_run`, and every artifact id in the
arguments must belong to that Workspace.

## Decisions that bind this package

- Fingerprints exclude node ids, the instance key and layout; identical content with
  identical upstream computes once.
- Secret revisions resolve by `(project, node)` secret state, never by call path,
  and are opaque digests, never the secret.
- An operator the build does not register rejects the Run (`unknown_operator`). Nothing
  defaults to the `NEVER` cache policy.
- In-flight state lives in the single API owner. On startup every `running` Run, in
  every Workspace, is marked `interrupted`; stored results stay fresh, so a rerun
  resumes from the fresh frontier.
- A mapped step remembers each finished item in `map_item_results` (ADR 0027), keyed by
  its item base and the item's artifact ids; a re-run reads only the items it has no
  row for. `GRAFY_MAP_ITEM_MEMO=false` turns that off.
- Each Run captures distinct input names in the order of the expanded steps and
  their origins, including cached dependencies. An explicit card title takes
  precedence over the Library name and original filename. Names survive edits
  and deletion, do not affect fingerprints, and stay out of room messages.
  REST returns `source_names` only with `view_artifacts`. A null value means
  the names are unavailable or predate recording. An empty list means no named
  inputs were found.
- Run detail reads `project_run_steps` under the same Project and `view_runs`
  scope as its parent. The plan records each instance, including its call path.
  An interval begins when the scheduler dispatches the work or when this Run
  joins work already in progress. Withdrawal ends only this Run's interval.
  Unstarted instances have no start time. The watcher batches transitions and
  commits the final snapshot with the Run. Restart recovery marks unfinished
  intervals interrupted at recovery time. Old Runs have no reconstructed times.
  Estimates use matching successful instances in the preceding Run and are
  never written as actual times.
- Each instance keeps an output history (`instance_result_history`, spec B7): a row is
  added when a computation, or a Run finding a stored result, moves the pointer to a
  result the instance's history does not hold, with the creating Run, its starter and
  the step's public settings (`runs/public_config.py`, never a secret). Pointing back
  at a held result (Undo, a value set back) adds nothing. The newest 20 are kept,
  trimmed in the inserting transaction.
- The result store has no garbage collection yet. That is required before production
  use and is tracked separately; `map_item_results` rows will be among its roots, and
  so will history rows: each one references its result (the foreign key is
  `RESTRICT`), so a collector must keep every result a history row names.

## Verify a change here

Run `tests/unit/runs`, `tests/unit/kernel` and `tests/architecture`. Concurrency
tests wait on `asyncio.Event`, never on sleeps. Persistence behaviour needs
`GRAFY_TEST_POSTGRES_URL` for the relational path.
