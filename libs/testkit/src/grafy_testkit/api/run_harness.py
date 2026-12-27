"""In-memory fakes for the Run service, its facts and its seams.

Nothing here reaches a database, a room or a sandbox. The service is tested
against the kernel's real ``InMemoryResultStore`` and a real ``PluginRegistry``
and ``RegistryImplementationDigests`` built over a throwaway family written to
``tmp_path``, so the two catalog questions a Run answers — what does this node
run, and may its result be reused — are answered by real code. What is faked is
the four seams the service is built on: the head document source, the run unit of
work, the computation runner, and the event fan-out.

The fake runner moves only on ``asyncio.Event`` objects and the fake events land
in an ``asyncio.Queue``: a test states which moment of a computation it observes,
and nothing races a clock.
"""

import asyncio
import hashlib
import sys
from collections.abc import Iterable, Mapping, Sequence
from copy import copy
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal, Self
from uuid import UUID

import pytest
from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.service import RunService
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.contracts.artifacts import INTEGER_VALUE, TEXT_VALUE
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import CanvasEdge, CanvasNode, CanvasOrigin
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.domain.runs import Run, RunStatus, RunStep, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.results import (
    FailureRecord,
    InstanceHistoryEntry,
    InstancePointer,
    ResultStore,
    StoredItemResult,
    StoredResult,
)
from grafy_core.kernel.scheduler import ComputationRequest, ComputationRunner
from grafy_core.kernel.state import InstanceState
from grafy_core.nodes import Node
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes.ports import (
    InputContract,
    InputPortSpec,
    OutputContract,
    OutputPortSpec,
)
from grafy_core.plugins import (
    NodeCachePolicy,
    NodeHttpEgressContract,
    NodeHttpEgressInput,
    NodeSecretInput,
    Plugin,
    PluginRegistry,
)
from grafy_core.ports.node_secrets import NodeSecretUnavailableError
from grafy_core.runtime.in_memory.artifacts import InMemoryArtifactRepository
from grafy_core.runtime.in_memory.runs import listed_after
from grafy_core.runtime.in_memory.store import InMemoryDataStore, newest_first
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import Field

from grafy_testkit.kernel.builders import (
    in_graph,
    make_call,
    make_edge,
    make_graph,
    make_node,
    make_origin,
)

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000a01")
OTHER_WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000a02")
PROJECT_ID = UUID("00000000-0000-0000-0000-000000000b01")
OTHER_PROJECT_ID = UUID("00000000-0000-0000-0000-000000000b02")
USER_ID = UUID("00000000-0000-0000-0000-000000000c01")
ARTIFACT_ID = UUID("00000000-0000-0000-0000-000000000d01")

VALUE_OPERATOR = "test.value"
NEVER_OPERATOR = "test.never"
CALLEE_OUTPUT_PORT = "value"  # the output port ``child_graph`` leaves open
SECRET_OPERATOR = "test.secret"
GHOST_OPERATOR = "test.ghost"
LIVE_OPERATOR = "test.live_call"

#: Turns a scheduler or an event queue that stops moving into a failed test.
HANG_GUARD_SECONDS = 10


# --- Documents ---------------------------------------------------------------


def value_node(node_id: str, *, value: int = 1) -> CanvasNode:
    return make_node(node_id, operator_id=VALUE_OPERATOR, config={"value": value})


def never_node(node_id: str) -> CanvasNode:
    return make_node(node_id, operator_id=NEVER_OPERATOR)


def secret_node(node_id: str, *, credential: str = "prod") -> CanvasNode:
    return make_node(
        node_id,
        operator_id=SECRET_OPERATOR,
        config={"credential": credential},
    )


def ghost_node(node_id: str) -> CanvasNode:
    """A node the catalog does not register: no digest, no cache policy."""
    return make_node(node_id, operator_id=GHOST_OPERATOR)


def live_node(node_id: str, *, page: int = 1) -> CanvasNode:
    """``test.live_call``: a few overridable scalars, and settings that stay typed in."""
    return make_node(
        node_id,
        operator_id=LIVE_OPERATOR,
        config={
            "page": page,
            "width": 8,
            "scope": "local",
            "base_url": "https://example.test",
            "credential": "prod",
            "pages": "one",
            "entries": "kept",
        },
    )


def call_node(node_id: str, callee: str) -> CanvasNode:
    return make_call(node_id, callee)


def edge(
    from_node: str,
    to_node: str,
    *,
    from_port: str = "value",
    to_port: str = "value",
    edge_id: str | None = None,
    enabled: bool = True,
) -> CanvasEdge:
    return make_edge(
        f"{from_node}->{to_node}" if edge_id is None else edge_id,
        from_node,
        to_node,
        from_port=from_port,
        to_port=to_port,
        enabled=enabled,
    )


def origin(
    to_node: str,
    *,
    to_port: str = "value",
    origin_id: str | None = None,
    mark: str = "one",
) -> CanvasOrigin:
    return make_origin(
        f"o-{to_node}" if origin_id is None else origin_id,
        to_node,
        to_port=to_port,
        value=artifact(mark),
    )


def artifact(mark: str) -> ArtifactRef:
    return ArtifactRef(
        artifact_id=ARTIFACT_ID,
        artifact_type="scalar.integer",
        schema_version=1,
        content_hash=hashlib.sha256(mark.encode("utf-8")).hexdigest(),
    )


def graph(
    graph_id: str,
    nodes: Sequence[CanvasNode],
    edges: Sequence[CanvasEdge] = (),
    origins: Sequence[CanvasOrigin] = (),
    *,
    refresh: Mapping[str, int] | None = None,
) -> CanvasDocument:
    """A canvas that holds one Graph; ``join_canvases`` puts several on one.

    Not validated by itself: a step may call a Graph that another part brings, so the
    joined canvas is the first one that can be checked.
    """
    generations = refresh or {}
    members = (
        node.model_copy(update={"refresh_generation": generations.get(node.id, 0)})
        for node in nodes
    )
    return CanvasDocument.model_construct(
        graphs=(make_graph(graph_id, name=f"Graph {graph_id}"),),
        nodes=in_graph(graph_id, *members),
        edges=tuple(edges),
        origins=tuple(origins),
    )


def main_graph(*, value: int = 1, with_sink: bool = True) -> CanvasDocument:
    """``main``: ``value`` -> ``sink``. ``value`` is the node every test edits."""
    nodes: list[CanvasNode] = [value_node("value", value=value)]
    edges: list[CanvasEdge] = []
    if with_sink:
        nodes.append(never_node("sink"))
        edges.append(edge("value", "sink"))
    return graph("main", nodes, edges)


def side_graph(node_id: str = "solo", *, value: int = 7) -> CanvasDocument:
    """A second Graph beside ``main``: nothing calls it.

    Its own value on purpose: a node computing the same thing as one in ``main``
    would share that computation rather than be a second piece of work.
    """
    return graph("side", [value_node(node_id, value=value)])


def child_graph(
    *,
    credential: str = "prod",
    refresh: Mapping[str, int] | None = None,
) -> CanvasDocument:
    """``child``: one secret-carrying step ``f``.

    Nothing inside feeds or reads it, so the Graph exposes its input and its
    output, both named ``value``.
    """
    return graph(
        "child",
        [secret_node("f", credential=credential)],
        refresh=refresh,
    )


def caller_graph(*call_node_ids: str, mark: str | None = None) -> CanvasDocument:
    """``main`` calling ``child`` once per named call node, then reading it.

    Each call site feeds its callee a value of its own unless ``mark`` names one
    value for them all, which is when the two calls become one computation.
    """
    nodes: list[CanvasNode] = [call_node(node_id, "child") for node_id in call_node_ids]
    nodes.extend(never_node(f"seen-by-{node_id}") for node_id in call_node_ids)
    # The callee's own output port is what the caller reads, which is how expansion
    # knows to rewire the edge onto the instance the call placed.
    edges = [
        edge(node_id, f"seen-by-{node_id}", from_port=CALLEE_OUTPUT_PORT)
        for node_id in call_node_ids
    ]
    origins = [
        origin(node_id, mark=mark or f"fed-by-{node_id}") for node_id in call_node_ids
    ]
    return graph("main", nodes, edges, origins)


def _syspath(monkeypatch: pytest.MonkeyPatch, path: str) -> None:
    # pytest's own syspath_prepend is unannotated; setattr is typed.
    monkeypatch.setattr(sys, "path", [path, *sys.path])


# --- The catalog -------------------------------------------------------------


class ValueConfig(NodeConfig):
    value: int = 0


class CredentialConfig(NodeConfig):
    credential: str = "default"


class NoInput(NodeInput):
    pass


class NoOutput(NodeOutput):
    pass


def _value_input(*, required: bool) -> InputContract[NoInput]:
    """The one input a plain stand-in takes, so that a Graph can leave it open."""
    return InputContract(
        model=NoInput,
        ports={
            "value": InputPortSpec(
                name="value", accepts=INTEGER_VALUE.key, required=required
            )
        },
    )


_VALUE_OUTPUT: OutputContract[NoOutput] = OutputContract(
    model=NoOutput,
    ports={"value": OutputPortSpec(name="value", produces=INTEGER_VALUE.key)},
)


#: No test executes a node: the Run service plans and announces, a runner runs.
_NOT_EXECUTABLE = "the Run service never executes an operator itself"


class ValueNode(Node[ValueConfig, NoInput, NoOutput]):
    """Stands in for a plain operator whose whole job is its configured value."""

    async def run(self, context: object, config: object, inputs: object, /) -> NoOutput:
        raise AssertionError(_NOT_EXECUTABLE)


class NeverNode(Node[ValueConfig, NoInput, NoOutput]):
    """Stands in for an operator whose runs are never cached."""

    async def run(self, context: object, config: object, inputs: object, /) -> NoOutput:
        raise AssertionError(_NOT_EXECUTABLE)


class SecretNode(Node[CredentialConfig, NoInput, NoOutput]):
    """Stands in for an operator that needs a node secret to run."""

    async def run(self, context: object, config: object, inputs: object, /) -> NoOutput:
        raise AssertionError(_NOT_EXECUTABLE)


# The stand-ins declare no fields, so their ports are installed by hand.
ValueNode.input_contract = _value_input(required=False)
ValueNode.output_contract = _VALUE_OUTPUT
NeverNode.input_contract = _value_input(required=False)
NeverNode.output_contract = _VALUE_OUTPUT
SecretNode.input_contract = _value_input(required=True)
SecretNode.output_contract = _VALUE_OUTPUT


class LiveCallConfig(NodeConfig):
    page: int = Field(default=1, ge=1)
    width: int = Field(default=1, ge=1)
    scope: str = ""
    base_url: str = "https://example.test"
    credential: str = "prod"
    pages: Literal["one", "many"] = "one"
    entries: str = Field(default="", json_schema_extra=field_ui(hidden=True))


class LiveCallNode(Node[LiveCallConfig, NoInput, NoOutput]):
    """Stands in for an operator with a few bindable settings and several that are not."""

    async def run(self, context: object, config: object, inputs: object, /) -> NoOutput:
        raise AssertionError(_NOT_EXECUTABLE)


# No annotation derives a shape field, so the port is installed by hand after decoration.
LiveCallNode.input_contract = InputContract(
    model=NoInput,
    ports={
        "page": InputPortSpec(
            name="page",
            accepts=TEXT_VALUE.key,
            shape_field="pages",
        )
    },
)


@dataclass(frozen=True, slots=True)
class FakeCatalog:
    """What the deployment knows at startup: a catalog and its implementation digests."""

    registry: PluginRegistry
    digests: RegistryImplementationDigests


def build_catalog(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    registers: Sequence[str] = (VALUE_OPERATOR, NEVER_OPERATOR, SECRET_OPERATOR),
) -> FakeCatalog:
    """A real registry and real digests over a throwaway family in ``tmp_path``.

    Every registered operator points at the same family module, so two operators
    differ in implementation identity only by id and version — which is what a
    fingerprint test needs to see move. ``registers`` is what the deployment of the
    test claims to know: leave one out to see what a document naming it meets.
    """
    family = tmp_path / "fake_runs_family"
    family.mkdir(parents=True, exist_ok=True)
    (family / "__init__.py").write_text("", encoding="utf-8")
    (family / "nodes.py").write_text("NODE = 1\n", encoding="utf-8")
    # pytest's own syspath_prepend is unannotated; setattr is typed.
    _syspath(monkeypatch, str(tmp_path))
    lock = tmp_path / "uv.lock"
    lock.write_text(
        "version = 1\n\n"
        '[[package]]\nname = "fake-runs-family"\nversion = "0.1.0"\n'
        'source = { virtual = "." }\n',
        encoding="utf-8",
    )

    plugin = Plugin(slug="fake.runs", title="Fake runs")
    api_key = NodeSecretInput(
        name="api_key",
        title="API key",
        config_dependencies=("credential",),
    )
    if VALUE_OPERATOR in registers:
        plugin.node(
            operator_id=VALUE_OPERATOR,
            version=1,
            title="Value",
            cache_policy=NodeCachePolicy.EXACT,
        )(ValueNode)
    if NEVER_OPERATOR in registers:
        plugin.node(
            operator_id=NEVER_OPERATOR,
            version=1,
            title="Never",
            cache_policy=NodeCachePolicy.NEVER,
        )(NeverNode)
    if SECRET_OPERATOR in registers:
        plugin.node(
            operator_id=SECRET_OPERATOR,
            version=1,
            title="Secret",
            cache_policy=NodeCachePolicy.EXACT,
            secret_inputs=(api_key,),
            required_capabilities=(PluginRuntimeCapability.NODE_SECRETS,),
        )(SecretNode)
    if LIVE_OPERATOR in registers:
        plugin.node(
            operator_id=LIVE_OPERATOR,
            version=1,
            title="Live call",
            cache_policy=NodeCachePolicy.EXACT,
            secret_inputs=(
                NodeSecretInput(
                    name="token",
                    title="Token",
                    config_dependencies=("credential",),
                ),
            ),
            http_egress=NodeHttpEgressContract(
                configured_inputs=(NodeHttpEgressInput(config_field="base_url"),)
            ),
            required_capabilities=(
                PluginRuntimeCapability.NODE_SECRETS,
                PluginRuntimeCapability.NETWORK_EGRESS,
            ),
        )(LiveCallNode)

    registry = PluginRegistry()
    registry.install(plugin)
    module = "fake_runs_family.nodes"
    return FakeCatalog(
        registry=registry,
        digests=RegistryImplementationDigests(
            {
                (operator_id, 1): module
                for operator_id in (
                    VALUE_OPERATOR,
                    NEVER_OPERATOR,
                    SECRET_OPERATOR,
                    LIVE_OPERATOR,
                )
            },
            uv_lock=lock,
        ),
    )


class FakeSecretRevisionResolver:
    """``SecretRevisionResolver`` standing where the secret store would.

    Every call is recorded with the identity it was asked under, so a test can see
    that one node's secret is read once however many call paths reach it, and can
    make one secret unset to see what the facts do then.
    """

    def __init__(self, revisions: Mapping[str, str] | None = None) -> None:
        self.revisions: dict[str, str] = dict(revisions or {})
        self.unset: set[str] = set()
        self.calls: list[tuple[str, str, str, tuple[tuple[str, str], ...]]] = []

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str | None,
        node_id: str,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str:
        del workspace_id, graph_id
        self.calls.append(
            (
                str(project_id),
                node_id,
                name,
                tuple(sorted((key, str(value)) for key, value in dependencies.items())),
            )
        )
        if name in self.unset:
            raise NodeSecretUnavailableError(f"secret {name!r} has never been set")
        return self.revisions.get(name, f"revision-of-{name}")


def facts_factory(
    catalog: FakeCatalog,
    secrets: FakeSecretRevisionResolver | None = None,
) -> ApplicationFactsFactory:
    return ApplicationFactsFactory(
        registry=catalog.registry,
        digests=catalog.digests,
        secrets=secrets if secrets is not None else FakeSecretRevisionResolver(),
    )


# --- The head document -------------------------------------------------------


class MissingProjectError(LookupError):
    """What the document source says about a Project it does not hold."""


class FakeProjectDocumentSource:
    """The live head documents, with the edits a collaborator would make."""

    def __init__(
        self,
        project: CanvasDocument | None = None,
        *,
        other_project: CanvasDocument | None = None,
    ) -> None:
        self.documents: dict[UUID, CanvasDocument] = {}
        if project is not None:
            self.documents[PROJECT_ID] = project
        if other_project is not None:
            self.documents[OTHER_PROJECT_ID] = other_project
        self.reads = 0

    @property
    def document(self) -> CanvasDocument:
        """The head of the Project every test here starts from."""
        return self.documents[PROJECT_ID]

    def edit(self, document: CanvasDocument) -> None:
        """Move the head, the way a committed command batch would."""
        self.documents[PROJECT_ID] = document

    async def head_document(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> CanvasDocument:
        del workspace_id
        self.reads += 1
        try:
            return self.documents[project_id]
        except KeyError:
            raise MissingProjectError(f"no project {project_id}") from None


# --- Run rows ----------------------------------------------------------------


class FakeRunRepository:
    """Run rows in a list. Every read returns a detached copy, as a table would."""

    def __init__(self) -> None:
        self.rows: list[Run] = []
        self.added: list[UUID] = []
        self.saved: list[UUID] = []

    def insert(self, run: Run) -> None:
        """Seed a row directly, the way a previous process left it behind."""
        self.rows.append(copy(run))

    async def add(self, run: Run) -> None:
        if any(row.id == run.id for row in self.rows):
            raise AssertionError(f"run {run.id} added twice")
        self.rows.append(copy(run))
        self.added.append(run.id)

    async def get(
        self,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
    ) -> Run | None:
        for row in reversed(self.rows):
            if (
                row.id == run_id
                and row.workspace_id == workspace_id
                and row.project_id == project_id
            ):
                return copy(row)
        return None

    async def save_steps(self, run: Run, steps: tuple[RunStep, ...]) -> None:
        for stored in self.rows:
            if stored.id == run.id:
                updated = list(stored.steps)
                for step in steps:
                    updated[step.ordinal] = step
                stored.steps = tuple(updated)
                return

    async def save(self, run: Run) -> None:
        for index, row in enumerate(self.rows):
            if row.id == run.id:
                self.rows[index] = copy(run)
                self.saved.append(run.id)
                return
        raise AssertionError(f"run {run.id} is not a stored row")

    async def list_for_project(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        active_only: bool = False,
        scope_graph_id: str | None = None,
        before: Run | None = None,
        limit: int = 50,
    ) -> list[Run]:
        rows = [
            row
            for row in self.rows
            if row.workspace_id == workspace_id and row.project_id == project_id
        ]
        if active_only:
            rows = [row for row in rows if row.is_active]
        if scope_graph_id is not None:
            rows = [row for row in rows if row.scope_graph_id == scope_graph_id]
        if before is not None:
            rows = [row for row in rows if listed_after(row, before)]
        rows = newest_first(
            rows, stamp=lambda row: row.created_at, ident=lambda row: row.id
        )
        return [copy(row) for row in rows[:limit]]

    async def interrupt_unfinished(self, *, at: datetime, error: str) -> list[Run]:
        unfinished = [row for row in self.rows if row.is_active]
        for row in unfinished:
            row.finish(
                RunStatus.INTERRUPTED, error=error, error_code="interrupted", at=at
            )
        return [copy(row) for row in unfinished]


class FakeResultStoreRepository:
    """The results half of the unit of work.

    The service reads and writes results through the Workspace-scoped
    ``ResultStore``, never through a transaction, so this repository exists to
    make the unit of work a real one rather than a half-implemented stand-in.
    """

    def __init__(self) -> None:
        self.results: dict[tuple[UUID, str], StoredResult] = {}
        self.pointers: dict[tuple[UUID, InstanceKey], InstancePointer] = {}
        self.items: dict[tuple[UUID, str], StoredItemResult] = {}
        # Newest first, as the port promises.
        self.history: dict[tuple[UUID, InstanceKey], list[InstanceHistoryEntry]] = {}

    async def artifact_is_referenced(
        self, workspace_id: UUID, artifact_id: UUID
    ) -> bool:
        for (workspace, _), result in self.results.items():
            if workspace != workspace_id:
                continue
            for value in result.outputs.values():
                refs = (
                    value.item_refs
                    if isinstance(value, ArtifactRefSequence)
                    else (value,)
                )
                if any(ref.artifact_id == artifact_id for ref in refs):
                    return True
        return False

    async def existing_fingerprints(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> set[str]:
        return {fp for fp in fingerprints if (workspace_id, fp) in self.results}

    async def get_results(
        self, workspace_id: UUID, fingerprints: set[str]
    ) -> dict[str, StoredResult]:
        found: dict[str, StoredResult] = {}
        for fingerprint in fingerprints:
            result = await self.get_result(workspace_id, fingerprint)
            if result is not None:
                found[fingerprint] = result
        return found

    async def get_result(
        self,
        workspace_id: UUID,
        fingerprint: str,
    ) -> StoredResult | None:
        return self.results.get((workspace_id, fingerprint))

    async def put_result_if_absent(
        self,
        workspace_id: UUID,
        fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        *,
        created_at: datetime,
    ) -> StoredResult:
        key = (workspace_id, fingerprint)
        existing = self.results.get(key)
        if existing is not None:
            return existing
        stored = StoredResult(
            fingerprint=fingerprint,
            outputs=dict(outputs),
            created_at=created_at,
        )
        self.results[key] = stored
        return stored

    async def get_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
    ) -> InstancePointer | None:
        return self.pointers.get((workspace_id, instance))

    async def list_pointers(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> Mapping[InstanceKey, InstancePointer]:
        del project_id
        return {
            instance: pointer
            for (workspace, instance), pointer in self.pointers.items()
            if workspace == workspace_id
        }

    async def set_success_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        fingerprint: str,
    ) -> None:
        self.pointers[(workspace_id, instance)] = InstancePointer(
            last_result_fingerprint=fingerprint,
            last_failure=None,
        )

    async def set_failure_pointer(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        failure: FailureRecord,
    ) -> None:
        existing = self.pointers.get((workspace_id, instance))
        self.pointers[(workspace_id, instance)] = InstancePointer(
            last_result_fingerprint=(
                None if existing is None else existing.last_result_fingerprint
            ),
            last_failure=failure,
        )

    async def get_item_result(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
    ) -> StoredItemResult | None:
        return self.items.get((workspace_id, item_fingerprint))

    async def put_item_result_if_absent(
        self,
        workspace_id: UUID,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
        *,
        created_at: datetime,
    ) -> StoredItemResult:
        key = (workspace_id, item_fingerprint)
        existing = self.items.get(key)
        if existing is not None:
            return existing
        stored = StoredItemResult(
            item_fingerprint=item_fingerprint,
            outputs=dict(outputs),
            output_metadata=dict(output_metadata),
            created_at=created_at,
        )
        self.items[key] = stored
        return stored

    async def add_history_entry_if_new(
        self,
        workspace_id: UUID,
        entry: InstanceHistoryEntry,
        *,
        keep: int,
    ) -> InstanceHistoryEntry | None:
        history = self.history.setdefault((workspace_id, entry.instance), [])
        if any(held.fingerprint == entry.fingerprint for held in history):
            return None
        history.insert(0, entry)
        del history[keep:]
        return entry

    async def list_history(
        self,
        workspace_id: UUID,
        instance: InstanceKey,
        *,
        limit: int,
    ) -> list[InstanceHistoryEntry]:
        return list(self.history.get((workspace_id, instance), [])[:limit])


class FakeRunUnitOfWork:
    """A run unit of work whose commit is a counter: the rows are already written."""

    def __init__(
        self,
        runs: FakeRunRepository,
        results: FakeResultStoreRepository,
        artifacts: InMemoryArtifactRepository,
    ) -> None:
        self._runs = runs
        self._results = results
        self.artifacts = artifacts
        self.commits = 0
        self.rollbacks = 0

    @property
    def runs(self) -> FakeRunRepository:
        return self._runs

    @property
    def results(self) -> FakeResultStoreRepository:
        return self._results

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: object,
    ) -> None:
        del exc_type, exc, traceback

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        self.rollbacks += 1


class FakeUnitOfWorkFactory:
    """Units of work over shared in-memory repositories."""

    def __init__(self) -> None:
        self.runs = FakeRunRepository()
        self.results = FakeResultStoreRepository()
        self.artifacts = InMemoryArtifactRepository(InMemoryDataStore())
        self.opened = 0
        self._current: FakeRunUnitOfWork | None = None

    def __call__(self) -> FakeRunUnitOfWork:
        self.opened += 1
        self._current = FakeRunUnitOfWork(self.runs, self.results, self.artifacts)
        return self._current


# --- Computations ------------------------------------------------------------


class FakeRunner:
    """``ComputationRunner`` that moves only when a test releases it.

    Gated by node id, which is the name a test has: one gate covers exactly the
    one computation the scheduler runs for that node, however many Runs demand it
    and however many instances share its fingerprint.
    """

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.requests: list[ComputationRequest] = []
        self.cancelled: list[str] = []
        self.released: list[str] = []
        self.failures: dict[str, str | Exception] = {}
        self._started: dict[str, asyncio.Event] = {}
        self._release: dict[str, asyncio.Event] = {}

    def reset(self) -> None:
        """Treat the next computations as a new batch.

        What the runner was asked for is kept, so a later Run's fingerprint can still
        be set against an earlier one's; what has begun, and the gates holding it, are
        forgotten.
        """
        self.calls = []
        self.cancelled = []
        self.released = []
        self._started = {}
        self._release = {}

    def started(self, node_id: str) -> asyncio.Event:
        return self._started.setdefault(node_id, asyncio.Event())

    def release(self, node_id: str) -> asyncio.Event:
        return self._release.setdefault(node_id, asyncio.Event())

    def fail_with(self, node_id: str, failure: str | Exception) -> None:
        """Fail ``node_id`` with a plain message, or with exactly this exception."""
        self.failures[node_id] = failure

    async def run(
        self,
        request: ComputationRequest,
    ) -> Mapping[str, ArtifactOutputValue]:
        node_id = request.instance.key.node_id
        self.calls.append(node_id)
        self.requests.append(request)
        self.started(node_id).set()
        try:
            await self.release(node_id).wait()
        except asyncio.CancelledError:
            self.cancelled.append(node_id)
            raise
        self.released.append(node_id)
        failure = self.failures.get(node_id)
        if isinstance(failure, Exception):
            raise failure
        if failure is not None:
            raise RuntimeError(failure)
        # The output is addressed by the fingerprint it was computed for, so a
        # test can tell which attempt a stored result came from.
        return {"result": artifact(f"output-of-{request.fingerprint}")}


class FakeComputationRunnerFactory:
    """Hands out the one fake runner, recording which Projects asked for one."""

    def __init__(self, runner: FakeRunner) -> None:
        self.runner = runner
        self.built: list[tuple[UUID, UUID]] = []

    def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        store: ResultStore,
    ) -> ComputationRunner:
        del store
        self.built.append((workspace_id, project_id))
        return self.runner.run


# --- Events ------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class RecordedEvent:
    kind: str
    run: Run | None = None
    changed: tuple[InstanceStateSnapshot, ...] = ()
    removed: tuple[InstanceKey, ...] = ()

    def state_of(self, node_id: str) -> InstanceState:
        for snapshot in self.changed:
            if snapshot.key.node_id == node_id:
                return snapshot.state
        raise AssertionError(
            f"node {node_id!r} is not in this publish: "
            + ", ".join(
                f"{snapshot.key.node_id}={snapshot.state}" for snapshot in self.changed
            )
        )

    def has_published(self, node_id: str) -> bool:
        return any(snapshot.key.node_id == node_id for snapshot in self.changed)


class FakeRunEvents:
    """Every announcement the service made, in the order it made them.

    Waiting is by mark, not by consumption: a test says "the announcement made after
    this point, about this Run" and cannot swallow an event another wait wanted, in
    whichever order they happen to be resumed.
    """

    def __init__(self) -> None:
        self.recorded: list[RecordedEvent] = []
        self._waiters: list[asyncio.Future[None]] = []

    def mark(self) -> int:
        """A position in the recording; a later wait looks only past it."""
        return len(self.recorded)

    async def run_started(self, run: Run) -> None:
        self._publish(RecordedEvent(kind="run_started", run=run))

    async def run_finished(self, run: Run) -> None:
        self._publish(RecordedEvent(kind="run_finished", run=run))

    async def instances_changed(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        changed: Sequence[InstanceStateSnapshot],
        removed: Sequence[InstanceKey],
    ) -> None:
        del workspace_id, project_id
        self._publish(
            RecordedEvent(
                kind="instances_changed",
                changed=tuple(changed),
                removed=tuple(removed),
            )
        )

    def _publish(self, event: RecordedEvent) -> None:
        self.recorded.append(event)
        waiters, self._waiters = self._waiters, []
        for waiter in waiters:
            if not waiter.done():
                waiter.set_result(None)

    def _matching(
        self, kind: str, after: int, run_id: UUID | None
    ) -> list[RecordedEvent]:
        found = [event for event in self.recorded[after:] if event.kind == kind]
        if run_id is None:
            return found
        return [
            event for event in found if event.run is not None and event.run.id == run_id
        ]

    async def until(
        self,
        kind: str,
        *,
        after: int = 0,
        run_id: UUID | None = None,
    ) -> RecordedEvent:
        """The first event of ``kind`` recorded after ``after``, for ``run_id``."""
        while True:
            found = self._matching(kind, after, run_id)
            if found:
                return found[0]
            waiter = asyncio.get_running_loop().create_future()
            self._waiters.append(waiter)
            async with asyncio.timeout(HANG_GUARD_SECONDS):
                await waiter

    def published(self) -> list[RecordedEvent]:
        return [event for event in self.recorded if event.kind == "instances_changed"]

    def kinds(self) -> list[str]:
        return [event.kind for event in self.recorded]


# --- Harness -----------------------------------------------------------------


class FakeResultStoreFactory:
    """One store per Workspace: a fingerprint never crosses a Workspace boundary."""

    def __init__(self) -> None:
        self.stores: dict[UUID, InMemoryResultStore] = {}
        self.asks: list[UUID] = []

    def __call__(self, workspace_id: UUID) -> InMemoryResultStore:
        self.asks.append(workspace_id)
        store = self.stores.get(workspace_id)
        if store is None:
            store = InMemoryResultStore()
            self.stores[workspace_id] = store
        return store

    @property
    def store(self) -> InMemoryResultStore:
        return self.stores[WORKSPACE_ID]


@dataclass
class RunServiceHarness:
    """Everything a Run service test needs, wired to one another.

    ``restart`` builds the next API owner over the same rows, documents and
    result store, which is the only way to watch a process boundary from inside a
    single test.
    """

    documents: FakeProjectDocumentSource
    unit_of_work: FakeUnitOfWorkFactory
    store_factory: FakeResultStoreFactory
    builder: FakeComputationRunnerFactory
    runner: FakeRunner
    events: FakeRunEvents
    secrets: FakeSecretRevisionResolver
    catalog: FakeCatalog
    service: RunService
    concurrency: int

    @property
    def store(self) -> InMemoryResultStore:
        return self.store_factory.store

    @property
    def rows(self) -> FakeRunRepository:
        return self.unit_of_work.runs

    async def start(
        self,
        *,
        graph_id: str | None = "main",
        targets: Sequence[RunTarget] = (),
        project_id: UUID = PROJECT_ID,
        workspace_id: UUID = WORKSPACE_ID,
    ) -> Run:
        """Start a Run of one Graph, or of the whole canvas with ``graph_id=None``."""
        started = await self.service.start(
            workspace_id=workspace_id,
            project_id=project_id,
            scope_graph_id=graph_id,
            targets=targets,
            started_by_user_id=USER_ID,
        )
        return started.run

    async def started(self, run_id: UUID | None = None, *, after: int = 0) -> Run:
        """The Run this service announced as started (by default, the next one)."""
        event = await self.events.until("run_started", after=after, run_id=run_id)
        assert event.run is not None
        return event.run

    async def finished(self, run_id: UUID | None = None, *, after: int = 0) -> Run:
        """The Run this service announced as finished (by default, the next one)."""
        event = await self.events.until("run_finished", after=after, run_id=run_id)
        assert event.run is not None
        return event.run

    async def published(self, *, after: int = 0) -> RecordedEvent:
        """The next instance-state delta published after ``after``."""
        return await self.events.until("instances_changed", after=after)

    def mark(self) -> int:
        return self.events.mark()

    async def running(self, *node_ids: str) -> None:
        """Hold until the scheduler has started each named computation."""
        for node_id in node_ids:
            async with asyncio.timeout(HANG_GUARD_SECONDS):
                await self.runner.started(node_id).wait()

    def release(self, *node_ids: str) -> None:
        """Let each named computation run to its end."""
        for node_id in node_ids:
            self.runner.release(node_id).set()

    def reset_runner(self) -> None:
        """Treat the next computations as a new batch, keeping what was requested."""
        self.runner.reset()

    async def complete(self, *node_ids: str, run_id: UUID | None = None) -> Run:
        """Release the named computations and take the Run they belonged to."""
        self.release(*node_ids)
        return await self.finished(run_id)

    async def states(self) -> list[InstanceStateSnapshot]:
        return await self.service.instance_states(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
        )

    def state_of(
        self,
        states: Sequence[InstanceStateSnapshot],
        node_id: str,
    ) -> InstanceState:
        for snapshot in states:
            if snapshot.key.node_id == node_id:
                return snapshot.state
        raise AssertionError(
            f"no state for node {node_id!r}: "
            + ", ".join(
                f"{snapshot.key.node_id}={snapshot.state}" for snapshot in states
            )
        )

    def restart(self) -> "RunServiceHarness":
        """A new API owner over the same rows, documents and stored results."""
        events = FakeRunEvents()
        runner = FakeRunner()
        service = RunService(
            documents=self.documents,
            uow_factory=self.unit_of_work,
            result_store_factory=self.store_factory,
            facts=facts_factory(self.catalog, self.secrets),
            runners=FakeComputationRunnerFactory(runner),
            events=events,
            concurrency=self.concurrency,
            registry=self.catalog.registry,
        )
        return RunServiceHarness(
            documents=self.documents,
            unit_of_work=self.unit_of_work,
            store_factory=self.store_factory,
            builder=FakeComputationRunnerFactory(runner),
            runner=runner,
            events=events,
            secrets=self.secrets,
            catalog=self.catalog,
            service=service,
            concurrency=self.concurrency,
        )

    async def close(self) -> None:
        await self.service.close()


def harness(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    project: CanvasDocument | None = None,
    other_project: CanvasDocument | None = None,
    secrets: FakeSecretRevisionResolver | None = None,
    concurrency: int = 4,
    registers: Sequence[str] = (VALUE_OPERATOR, NEVER_OPERATOR, SECRET_OPERATOR),
    service_operators: Sequence[tuple[str, int]] = (),
) -> RunServiceHarness:
    """A Run service over fakes, with a real catalog and a real in-memory store."""
    catalog = build_catalog(tmp_path, monkeypatch, registers=registers)
    documents = FakeProjectDocumentSource(project, other_project=other_project)
    uow = FakeUnitOfWorkFactory()
    store_factory = FakeResultStoreFactory()
    runner = FakeRunner()
    builder = FakeComputationRunnerFactory(runner)
    events = FakeRunEvents()
    resolver = secrets if secrets is not None else FakeSecretRevisionResolver()
    service = RunService(
        documents=documents,
        uow_factory=uow,
        result_store_factory=store_factory,
        facts=facts_factory(catalog, resolver),
        runners=builder,
        events=events,
        concurrency=concurrency,
        service_operators=service_operators,
        registry=catalog.registry,
    )
    return RunServiceHarness(
        documents=documents,
        unit_of_work=uow,
        store_factory=store_factory,
        builder=builder,
        runner=runner,
        events=events,
        secrets=resolver,
        catalog=catalog,
        service=service,
        concurrency=concurrency,
    )


def node_ids(snapshots: Iterable[InstanceStateSnapshot]) -> set[str]:
    return {snapshot.key.node_id for snapshot in snapshots}


__all__ = [
    "ARTIFACT_ID",
    "GHOST_OPERATOR",
    "LIVE_OPERATOR",
    "HANG_GUARD_SECONDS",
    "NEVER_OPERATOR",
    "OTHER_PROJECT_ID",
    "OTHER_WORKSPACE_ID",
    "PROJECT_ID",
    "SECRET_OPERATOR",
    "USER_ID",
    "VALUE_OPERATOR",
    "WORKSPACE_ID",
    "FakeCatalog",
    "FakeComputationRunnerFactory",
    "FakeProjectDocumentSource",
    "FakeResultStoreFactory",
    "FakeRunEvents",
    "FakeRunUnitOfWork",
    "FakeRunner",
    "FakeSecretRevisionResolver",
    "FakeUnitOfWorkFactory",
    "MissingProjectError",
    "RecordedEvent",
    "RunServiceHarness",
    "artifact",
    "build_catalog",
    "call_node",
    "live_node",
    "caller_graph",
    "child_graph",
    "edge",
    "facts_factory",
    "graph",
    "harness",
    "side_graph",
    "main_graph",
    "never_node",
    "node_ids",
    "secret_node",
    "value_node",
]
