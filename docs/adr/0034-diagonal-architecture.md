# 0034. Diagonal Architecture in grafY

Accepted

An API change used to span several trees organised by technical layer. A feature
now owns its HTTP or WebSocket entry points, schemas, workflows and private
runtime under `grafy_api.features`. Simple reads may stay in a router. Extract
a workflow when it coordinates policy, effects or lifecycle. Keep mutable
runtime state with one owner in `_engine`.

Features may depend on another feature's public contracts, events and errors.
Keep these modules independent of transport and implementation. The feature
graph must be acyclic. Promote a rule to Core when it belongs to the domain
across callers. Keep application wiring in `bootstrap`, common API mechanics
in `shared`, and API integration interfaces and implementations in `ports`
and `adapters`. Core owns domain ports. Persistence and Storage implement them.
MCP still calls REST through the Python client (ADR 0023).

The workflow that enters a write transaction decides when to commit. A helper
using a borrowed unit of work may stage changes only. Read and validate inputs,
perform slow external I/O outside the transaction, then recheck mutable
preconditions before writing. Publish accepted changes after commit. Library deletion can then
release the original object of a completed upload if no other artifact names it.
The upload owns a reserved key. A row count alone cannot establish ownership
of digest-addressed or registered bytes because a writer may have stored or
read them before its metadata transaction starts. Defer their reclamation
until all writers have stopped. For Review (ADR 0033), the artifact row, Project head
and command receipt commit together. A rejection rolls back the staged work
before a separate transaction records the denial. A digest-addressed file may
already be shared, so rollback cannot safely delete it.

Tests live with their owner. Root tests cover architecture and end-to-end
scenarios. Static checks enforce dependency direction and compare declared PAT
scopes with reachable authorization checks. Behavioral tests cover rollback,
concurrency and publication ordering that import checks cannot prove.
