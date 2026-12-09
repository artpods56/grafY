# Runs ownership

This package owns Runs inside the API application (ADR 0020). HTTP endpoints and
their models stay in `v1/routes/runs`; room fan-out stays in `realtime/run_events.py`.
It replaces the former `grafy_api.execution` package, whose manager, activity markers,
cutover fences, saved-graph history, materializations and Module execution are gone.

| Module | Responsibility |
| --- | --- |
| `service.py` | `RunService`: start, cancel, list, instance state, restart recovery. One kernel scheduler per `(Workspace, Project)`. |
| `facts.py` | `FingerprintFacts` for one document: implementation digests, cache policy, secret revisions. |
| `state.py` | `InstanceStateTracker`: last published instance states, diffed into room deltas. |
| `node_runner.py` | The kernel `ComputationRunner`: executes one node instance from stored upstream results. |
| `node_execution.py`, `edge_values.py`, `contract.py` | ONCE/MAP semantics, edge projection and conversion, node contract resolution. |
| `persistence.py` | `PersistentResultStore` (Workspace-bound `ResultStore`) and the repository-backed document source. |
| `ports.py`, `errors.py` | Seams the service depends on and its errors. |

```mermaid
flowchart LR
    Routes[v1/routes/runs] --> Service[RunService]
    Service --> Kernel[Kernel: expand, fingerprint, plan, scheduler]
    Kernel --> Runner[Node computation runner]
    Runner --> Store[(Result store)]
    Runner --> Runtime[Core NodeRuntime in-process]
    Service --> Events[Room events]
```

## How a Run goes

1. `start` reads the live head document, expands the root Graph (call nodes inlined),
   fingerprints every instance, and plans only the stale part of the targets' upstream
   closure. A target set that is already fresh finishes the Run immediately.
2. The Run row is persisted as `running`, the plan is submitted to the Project's
   scheduler, and the room hears `run.started`.
3. Computations are single-flight per fingerprint across the Project's Runs. The
   runner reads upstream outputs from the store by fingerprint; the scheduler appends
   the result under the fingerprint the computation started with and moves the
   instance pointers. An edit during a Run therefore leaves the instance stale rather
   than corrupting it.
4. Cancelling a Run withdraws its demand; a computation is cancelled only when no
   other active Run still needs it.
5. When the Run's computations are terminal the Run row is finished and the room
   hears `run.finished`. Instance-state deltas are published after every scheduler
   transition and after every accepted command batch, serialized and coalesced per
   Project.

## Tool calls

`call_tool` is how an Agent runs a node (ADR 0021). It is `start` with three
differences: the node's instance is copied with the model's arguments as origins on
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
`POST /v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/call`.
It requires `view_project` and `start_run`, and every artifact id in the
arguments must belong to that Workspace.

## Decisions that bind this package

- Fingerprints exclude node ids, the instance key and layout; identical content with
  identical upstream computes once.
- Secret revisions resolve by `(project, graph, node)` secret state, never by call path,
  and are opaque digests, never the secret.
- An operator the build does not register rejects the Run (`unknown_operator`). Nothing
  defaults to the `NEVER` cache policy. Boundary nodes (`graph.input`, `graph.output`)
  are pass-through and `EXACT`.
- In-flight state lives in the single API owner. On startup every `running` Run, in
  every Workspace, is marked `interrupted`; stored results stay fresh, so a rerun
  resumes from the fresh frontier.
- A mapped step remembers each finished item in `map_item_results` (ADR 0027), keyed by
  its item base and the item's artifact ids; a re-run reads only the items it has no
  row for. `GRAFY_MAP_ITEM_MEMO=false` turns that off.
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

Run `tests/unit/runs`, `tests/unit/kernel` and `tests/unit/architecture`. Concurrency
tests wait on `asyncio.Event`, never on sleeps. Persistence behaviour needs
`GRAFY_TEST_POSTGRES_URL` for the relational path.
