# 0042. Instance-defined ports and isolated Python execution

Accepted. Amends [ADR 0017](0017-plugins-are-application-code-in-process.md).
Builds on [ADR 0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md)
and [ADR 0040](0040-graph-ports-are-derived.md).

Two steps can use the same operator and have different signatures. A Python
author should be able to wire a function before the deployment has a Python
runtime, and editing a parameter must never silently redirect a caller.

## The instance supplies the missing ports

An operator opts in with `dynamic_ports_config_field`. The named configuration
field holds a typed manifest of artifact ports that augment the operator's
fixed ports. Core resolves the manifest before binding and keeps the generated
Pydantic models in a bounded LRU cache keyed by the base model, reference
handling and resolved port specs. Two instances with the same contract can
share a model even when their code differs.

Core, the SDK and the Web derive Graph interfaces from those same instance
ports. They share the cases in `libs/core/tests/unit/fixtures/graph_interfaces.json`.
A rename is explicit. Preview shows the impact. Apply changes the source and
manifest and rewrites edges, plugs, origins, cards and View bindings in one
collaboration batch. It follows derived interfaces through callers, including
siblings whose names gain or lose a qualifier. An ambiguous rewrite fails
the batch. Removing one port and adding another implies no rename.

## Authoring never runs the source

The builtin `code` family reads a top-level annotated `def run(...)` from the
Python AST. Parameters declare inputs. A return annotation of a supported
type `T` gives one `result`, and a named `NamedTuple` declares one output per
field. Ordinary Python and library types such as `str`, `Annotated[Path, "file.csv"]`
and `polars.DataFrame` need no grafY imports. Bare `Path` is ambiguous and rejected.
Use `Annotated[Path, "file.blob"]` or `BlobFile` for opaque binary inputs and
outputs. Analysis neither imports the
author's modules nor evaluates annotations. Apply saves the source, its SHA-256
and the derived signature together. Binding and execution both reject drift
between them, including edits made outside the Python editor.

## Only the author's code crosses the process boundary

`python.execute@1` consumes the `PythonExecution` Service contract. The
`code.docker@1` Provider runs in the API like every other Provider. Only the
submitted program runs in a disposable container. Plugin releases, sandboxed
families and the old `external.python` presets stay retired.

The deployment operator owns `CodeExecutionPolicy`. Execution is disabled by
default. A Graph can choose an allowlisted environment and request resources
within its ceilings. The container runs unprivileged, offline, with a read-only
root and bounded temporary storage. No host bind mount is writable.

Staging resolves artifacts in the Workspace, deduplicates repeated references
and streams files while checking sizes and digests. The runner reserves stdout
for a bounded tar archive and captures user logs separately under a byte limit.
Output commit has two phases. Validate the entire archive and every declared
value before writing any output, then persist the files and values through
normal artifact storage. Cancellation signals worker loops, waits for pending
I/O and attempts container removal before releasing staging files; failed
removals enter bounded retries and periodic reconciliation.

Table authors may use the sandbox's `lineage` object to declare provenance
per output port. The optional `lineage.json` archive member contains only
port names, roles and mapping instructions. Its independent size limit keeps
large lists of row pairs out of the result manifest. The host checks returned
tables and original staged inputs, resolves composite keys, and validates row
bounds and cumulative mapping limits before committing any output. It registers
the resulting identity slices or explicit pairs through ADR 0031. Only the
host binds artifact identities. The sandbox cannot grant bidirectional
traversal between inputs. Omitting the declarations preserves artifact-level
provenance with no assumption that a transformation kept row order.

The host resolves each Python key reference against its own port. A bare
string can denote an ID or a display title only when both interpretations
lead to a single column. `lineage.column_id` selects an exact ID even if a
different column displays that title. Saved Graph selections retain exact-ID
precedence because the picker writes an ID. The runtime keeps DataFrame field
names equal to IDs and carries over unambiguous display titles for retained
fields from declared sources. It rejects duplicate DataFrame names before
converting rows to dictionaries, where a repeated name would overwrite data.

Refresh runs the code again by default. With `deterministic_cache` the author
asserts that identical inputs, code and environment give identical results.
Planning resolves the image tag to an OCI image ID and pins that ID for both
the consumer fingerprint and execution. Rebuilding the tag invalidates reuse
whenever its resolved OCI image ID changes, even when the Graph has not changed.
