"""Revision 0016 folds the Graphs of a Project onto one canvas (ADR 0041)."""

import asyncio
import json
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from grafy_api.shared.settings import get_settings
from grafy_core.artifacts import ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import ArtifactTypeVariable, InputPortSpec, OutputPortSpec
from grafy_core.nodes.ports import PortShape
from grafy_core.plugins import NodeCachePolicy
from grafy_persistence import schema
from grafy_persistence.adapters.repositories.result_pointers import instance_digest
from grafy_testkit.kernel.builders import FakeOperator, FakePorts
from sqlalchemy import (
    JSON,
    DateTime,
    LargeBinary,
    Uuid,
    column,
    inspect,
    select,
    table,
)
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.types import TypeEngine

from infra.tests.unit.canvas_documents import (
    MigratedCanvas,
    canvas_of,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]
FIXTURE = Path(__file__).parent / "fixtures" / "single_canvas_project.json"

BEFORE = "0015_derived_graph_ports"
REVISION = "0016_single_project_canvas"


def _renamed(graph_id: str, old_id: str) -> str:
    """The id a node, card or wire gets when an earlier Graph holds ``old_id``."""
    return f"{old_id}-{sha256(f'{graph_id}\0{old_id}'.encode()).hexdigest()[:6]}"


# --- Documents of the previous release --------------------------------------------


def _node(node_id: str, x: float = 0, y: float = 0, **values: Any) -> dict[str, Any]:
    return {
        "kind": "builtin",
        "id": node_id,
        "operator_id": "number",
        "operator_version": 1,
        "config": {},
        "position": {"x": x, "y": y},
        **values,
    }


def _call(node_id: str, graph_id: str, **values: Any) -> dict[str, Any]:
    return _node(node_id, kind="call", operator_id=graph_id, **values)


def _wire(
    edge_id: str, source: tuple[str, str], target: tuple[str, str], **values: Any
) -> dict[str, Any]:
    return {
        "id": edge_id,
        "from_node": source[0],
        "from_port": source[1],
        "to_node": target[0],
        "to_port": target[1],
        **values,
    }


def _graph(
    graph_id: str,
    nodes: Sequence[dict[str, Any]] = (),
    edges: Sequence[dict[str, Any]] = (),
    origins: Sequence[dict[str, Any]] = (),
    **presentation: Any,
) -> dict[str, Any]:
    return {
        "id": graph_id,
        "name": graph_id.capitalize(),
        "refresh_generations": {},
        "document": {
            "nodes": [*nodes],
            "edges": [*edges],
            "origins": [*origins],
            "presentation": presentation,
        },
    }


def _section(annotation_id: str, title: str, *member_ids: str) -> dict[str, Any]:
    return {
        "id": annotation_id,
        "kind": "section",
        "position": {"x": 10, "y": 20},
        "layout": {"width": 300, "height": 200},
        "title": title,
        "color": "#2563EB",
        "member_ids": [*member_ids],
    }


def _view(view_id: str, *sources: dict[str, Any]) -> dict[str, Any]:
    """A View with one pane per source, split down the right side."""
    root: dict[str, Any] = {"kind": "leaf", "pane_id": "pane-0"}
    for index in range(1, len(sources)):
        second = {"kind": "leaf", "pane_id": f"pane-{index}"}
        root = {
            "kind": "split",
            "id": f"split-{index}",
            "axis": "row",
            "ratio": 0.5,
            "first": root,
            "second": second,
        }
    panes = [
        {"id": f"pane-{index}", "source": source}
        for index, source in enumerate(sources)
    ]
    return {"id": view_id, "title": "View", "root": root, "panes": panes}


def _reference(number: int) -> dict[str, Any]:
    return {
        "artifact_id": str(UUID(int=number)),
        "artifact_type": "scalar.integer",
        "schema_version": 1,
    }


def _node_ids(canvas: MigratedCanvas) -> list[str]:
    return [node.id for node in canvas.document.nodes]


# --- Every stored result still answers for its step --------------------------------

NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)
ANY_TYPE = ArtifactTypeVariable("T")


def _number_input(name: str) -> InputPortSpec:
    return InputPortSpec(name=name, accepts=NUMBER, required=False)


RESULT = OutputPortSpec(name="result", produces=NUMBER)
ITEMS = InputPortSpec(
    name="items", accepts=ANY_TYPE, variadic=True, instance_plugs=True, required=False
)
#: What the fixture was frozen with, on the last release that had several canvases.
FROZEN_PORTS = FakePorts(
    {
        "number": FakeOperator(
            "Number", inputs=(_number_input("value"),), outputs=(RESULT,)
        ),
        "add": FakeOperator(
            "Add", inputs=(_number_input("a"), _number_input("b")), outputs=(RESULT,)
        ),
        "draw": FakeOperator(
            "Draw", inputs=(_number_input("seed"),), outputs=(RESULT,)
        ),
        "collect": FakeOperator(
            "Collect",
            inputs=(ITEMS,),
            outputs=(
                OutputPortSpec(name="list", produces=ANY_TYPE, shape=PortShape.MANY),
            ),
        ),
    }
)


class FrozenFacts:
    def implementation_digest(self, node: CanvasNode) -> str:
        return f"impl-{node.operator_id}"

    def cache_policy(self, node: CanvasNode) -> NodeCachePolicy:
        if node.operator_id == "draw":
            return NodeCachePolicy.NEVER
        return NodeCachePolicy.EXACT

    def secret_revisions(self, key: InstanceKey) -> Mapping[str, str]:
        return {}


@pytest.fixture
def frozen() -> dict[str, Any]:
    """A rich Project of the previous release and the fingerprints it gave there."""
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def test_every_fingerprint_survives_the_move(frozen: dict[str, Any]) -> None:
    canvas = canvas_of(frozen["project"])

    expanded = canvas.expand("p", FROZEN_PORTS)
    fingerprints = compute_fingerprints(expanded, FrozenFacts())

    before = {
        canvas.instance(
            "p", item["run_graph_id"], item["call_path"], item["node_id"]
        ): item["fingerprint"]
        for item in frozen["fingerprints"]
    }
    assert expanded.broken == ()
    assert len(before) == len(frozen["fingerprints"])
    assert fingerprints == before


# --- Ids --------------------------------------------------------------------------


def test_the_first_graph_keeps_an_id_and_the_others_get_a_suffix() -> None:
    canvas = canvas_of(
        {
            "graphs": [
                _graph("main", [_node("read"), _node("free")]),
                _graph("lib", [_node("read"), _node("own")]),
            ]
        }
    )

    assert _node_ids(canvas) == ["read", "free", _renamed("lib", "read"), "own"]


def test_a_suffix_that_is_taken_gets_a_number() -> None:
    taken = _renamed("lib", "read")
    canvas = canvas_of(
        {
            "graphs": [
                _graph("main", [_node("read"), _node(taken)]),
                _graph("lib", [_node("read"), _node(f"{taken}-2")]),
            ]
        }
    )

    assert _node_ids(canvas) == ["read", taken, f"{taken}-3", f"{taken}-2"]


def test_a_long_id_stays_within_the_limit() -> None:
    long_id = "n" * 255
    canvas = canvas_of(
        {
            "graphs": [
                _graph("main", [_node(long_id)]),
                _graph("lib", [_node(long_id)]),
            ]
        }
    )

    first, second = _node_ids(canvas)
    assert first == long_id
    assert second != long_id
    assert len(second) == 255


def test_required_prefixes_stay_in_front_of_a_new_id() -> None:
    def graph(graph_id: str) -> dict[str, Any]:
        card = {"id": "card-1", "position": {"x": 0, "y": 0}}
        note = {
            "id": "annotation-1",
            "kind": "text",
            "text": "Note",
            "position": {"x": 0, "y": 0},
            "layout": {"width": 100, "height": 50},
        }
        binding = {
            "id": "card-binding-1",
            "source_card_id": "card-1",
            "target_card_id": "card-2",
            "mappings": [{"source_field": "id", "target_field": "id"}],
            "effects": ["filter"],
        }
        return _graph(
            graph_id,
            cards=[card, {**card, "id": "card-2"}],
            bindings=[binding],
            annotations=[note],
            views=[_view("view-1", {"kind": "card", "card_id": "card-1"})],
        )

    canvas = canvas_of({"graphs": [graph("main"), graph("lib")]}).document

    assert [card.id for card in canvas.cards][2:] == [
        _renamed("lib", "card-1"),
        _renamed("lib", "card-2"),
    ]
    assert canvas.notes[1].id == _renamed("lib", "annotation-1")
    assert canvas.views[1].id == _renamed("lib", "view-1")
    assert canvas.views[1].panes[0].model_dump()["source"] == {
        "kind": "card",
        "card_id": _renamed("lib", "card-1"),
    }
    binding = canvas.bindings[1]
    assert binding.id == _renamed("lib", "card-binding-1")
    assert binding.source_card_id == _renamed("lib", "card-1")
    assert binding.target_card_id == _renamed("lib", "card-2")


def test_an_input_plug_keeps_its_id() -> None:
    plugs = [{"id": "p1", "port": "items"}, {"id": "p2", "port": "items"}]
    collect = _node("collect", operator_id="collect", input_plugs=plugs)
    wire = _wire("wire", ("read", "result"), ("collect", "items"), to_plug="p2")
    graphs = [
        _graph(graph_id, [_node("read"), collect], [wire])
        for graph_id in ("main", "lib")
    ]

    canvas = canvas_of({"graphs": graphs}).document

    moved = canvas.get_node(_renamed("lib", "collect"))
    assert [plug.id for plug in moved.input_plugs] == ["p1", "p2"]
    assert canvas.edges[1].to_plug == "p2"


# --- Port names -------------------------------------------------------------------


@pytest.fixture
def nested_names() -> dict[str, Any]:
    """``main`` calls ``middle``, which calls ``lib``. All of them have a ``read``."""
    value = "value@read@in%40ner"
    main = _graph(
        "main",
        [
            _node("read"),
            _call(
                "outer",
                "middle",
                input_plugs=[{"id": "p1", "port": "items@read"}],
                artifact_type_bindings=[
                    {
                        "variable": "T@read@in%40ner",
                        "artifact_type": {"id": "scalar.integer", "schema_version": 1},
                    }
                ],
            ),
        ],
        [
            _wire("in", ("read", "result"), ("outer", value)),
            _wire("out", ("outer", "result@read"), ("read", "value@read")),
        ],
        [
            {
                "id": "held",
                "to_node": "outer",
                "to_port": "seed@read",
                "value": _reference(1),
            }
        ],
        cards=[{"id": "card-1", "position": {"x": 0, "y": 0}}],
        links=[
            {
                "id": "card-link-1",
                "source_node_id": "outer",
                "source_port_name": "result@read@in%40ner",
                "target_card_id": "card-1",
            }
        ],
        views=[
            _view(
                "view-1",
                {"kind": "output", "node_id": "outer", "port": "result@read"},
                {
                    "kind": "live-tool",
                    "graph_id": "middle",
                    "output_port": "result@read@in%40ner",
                },
                {
                    "kind": "live-tool",
                    "graph_id": "middle",
                    "node_id": "in@ner",
                    "output_port": "result@read",
                },
            )
            | {
                "coordinator_kind": "sequence-review",
                "coordinator_node_id": "outer",
                "coordinator_port": "list@read",
            }
        ],
    )
    middle = _graph("middle", [_node("read"), _call("in@ner", "lib")])
    return {"graphs": [main, middle, _graph("lib", [_node("read")])]}


def test_a_port_name_follows_the_node_ids_in_it(nested_names: dict[str, Any]) -> None:
    in_middle, in_lib = _renamed("middle", "read"), _renamed("lib", "read")

    canvas = canvas_of(nested_names).document

    call = canvas.get_node("outer")
    assert canvas.edges[0].to_port == f"value@{in_lib}@in%40ner"
    assert canvas.edges[1].from_port == f"result@{in_middle}"
    assert canvas.origins[0].to_port == f"seed@{in_middle}"
    assert call.input_plugs[0].port == f"items@{in_middle}"
    assert call.artifact_type_bindings[0].variable == f"T@{in_lib}@in%40ner"
    assert canvas.cards[0].model_dump()["source"]["port"] == (
        f"result@{in_lib}@in%40ner"
    )


def test_a_port_name_in_a_view_follows_the_graph_it_runs(
    nested_names: dict[str, Any],
) -> None:
    in_middle, in_lib = _renamed("middle", "read"), _renamed("lib", "read")

    view = canvas_of(nested_names).document.views[0]

    output, whole_graph, one_step = [pane.model_dump()["source"] for pane in view.panes]
    assert output["port"] == f"result@{in_middle}"
    assert whole_graph["output_port"] == f"result@{in_lib}@in%40ner"
    assert one_step["node_id"] == "in@ner"
    assert one_step["output_port"] == f"result@{in_lib}"
    assert view.coordinator_port == f"list@{in_middle}"


def test_a_name_that_only_looks_derived_stays_as_it_is(
    nested_names: dict[str, Any],
) -> None:
    # ``read`` is no call, so its port name belongs to its operator.
    canvas = canvas_of(nested_names).document

    assert canvas.edges[1].to_port == "value@read"


def test_a_port_name_that_grows_past_the_limit_matches_no_port() -> None:
    long_id = "n" * 245
    main = _graph(
        "main",
        [_node(long_id), _call("run", "lib")],
        [_wire("wire", (long_id, "result"), ("run", f"value@{long_id}"))],
    )

    canvas = canvas_of({"graphs": [main, _graph("lib", [_node(long_id)])]}).document

    stored = canvas.edges[0].to_port
    assert len(stored) <= 255
    # ``%~`` is never written by the ADR 0040 escape.
    assert "@%~" in stored


# --- Graphs -----------------------------------------------------------------------


def test_the_main_canvas_opens_up_and_its_sections_become_graphs() -> None:
    main = _graph(
        "main",
        [_node("read"), _node("free")],
        cards=[{"id": "card-1", "position": {"x": 0, "y": 0}}],
        annotations=[
            _section("annotation-a", "Read", "read", "card-1", "annotation-b"),
            {
                "id": "annotation-b",
                "kind": "text",
                "text": "Note",
                "position": {"x": 0, "y": 0},
                "layout": {"width": 100, "height": 50},
            },
        ],
    )

    canvas = canvas_of({"graphs": [main]}).document

    [graph] = canvas.graphs
    assert (graph.id, graph.name, graph.color) == ("annotation-a", "Read", "#2563EB")
    assert canvas.get_node("read").graph_id == "annotation-a"
    assert canvas.get_node("free").graph_id is None
    assert canvas.cards[0].graph_id == "annotation-a"
    assert canvas.notes[0].graph_id == "annotation-a"


def test_an_empty_section_keeps_its_place() -> None:
    main = _graph("main", annotations=[_section("annotation-a", "Later")])

    [graph] = canvas_of({"graphs": [main]}).document.graphs

    assert graph.empty_position is not None
    assert (graph.empty_position.x, graph.empty_position.y) == (10, 20)


def test_section_titles_become_distinct_graph_names() -> None:
    titles = ["  Read ", "read", "", " ", "LIB", "x" * 160]
    main = _graph(
        "main",
        annotations=[
            _section(f"annotation-{index}", title) for index, title in enumerate(titles)
        ],
    )

    canvas = canvas_of({"graphs": [main, _graph("lib")]}).document

    assert [graph.name for graph in canvas.graphs] == [
        "Read",
        "read (2)",
        "Untitled graph",
        "Untitled graph (2)",
        "LIB (2)",
        "x" * 150,
        "Lib",
    ]


def test_another_graph_becomes_a_frame_and_its_sections_dissolve() -> None:
    lib = _graph(
        "lib",
        [_node("read"), _node("free")],
        annotations=[_section("annotation-a", "Inner", "read")],
    )

    canvas = canvas_of({"graphs": [_graph("main"), lib]}).document

    assert [graph.id for graph in canvas.graphs] == ["lib"]
    assert {node.graph_id for node in canvas.nodes} == {"lib"}


@pytest.mark.parametrize("used_by", ["call", "live-tool"])
def test_the_first_graph_becomes_a_frame_when_something_runs_it(used_by: str) -> None:
    other = _graph("other", [_call("again", "main")])
    if used_by == "live-tool":
        live_tool = {"kind": "live-tool", "graph_id": "main"}
        other = _graph("other", views=[_view("view-1", live_tool)])

    canvas = canvas_of({"graphs": [_graph("main", [_node("read")]), other]}).document

    assert [graph.id for graph in canvas.graphs] == ["main", "other"]
    assert canvas.get_node("read").graph_id == "main"


def test_graphs_stand_side_by_side() -> None:
    wide = {"width": 610, "body_height": None}
    canvas = canvas_of(
        {
            "graphs": [
                _graph("main", [_node("a", 100, 40), _node("b", 500, 90, layout=wide)]),
                _graph("lib", [_node("c", -333, 900), _node("d", 0, 1000)]),
                _graph("empty"),
                _graph("last", [_node("e", 0, 0)]),
            ]
        }
    ).document

    at = {node.id: (node.position.x, node.position.y) for node in canvas.nodes}
    empty_position = canvas.get_graph("empty").empty_position
    assert (at["a"], at["b"]) == ((100, 40), (500, 90))
    # The gap is at least 200 px and the whole Graph moves by grid steps.
    assert 1310 <= at["c"][0] < 1335
    assert (at["c"][0] + 333) % 25 == 0
    assert at["d"] == (at["c"][0] + 333, at["c"][1] + 100)
    assert abs(at["c"][1] - 40) <= 12.5
    assert empty_position is not None
    assert empty_position.x >= at["d"][0] + 300 + 200
    assert at["e"][0] >= empty_position.x + 300 + 200


# --- What a Graph held ------------------------------------------------------------


def test_a_held_value_stays_exact_and_becomes_a_constant() -> None:
    value = {
        "sequence_id": str(UUID(int=9)),
        "artifact_type": "scalar.integer",
        "schema_version": 1,
        "item_refs": [{**_reference(1), "content_hash": "a" * 64}, _reference(2)],
    }
    origin = {
        "id": "held",
        "to_node": "read",
        "to_port": "value",
        "value": value,
        "collection_mode": "map",
        "source_card_ids": ["card-1", "card-gone"],
    }
    card = {"id": "card-1", "position": {"x": 0, "y": 0}}
    main = _graph("main", [_node("read")], origins=[origin], cards=[card])

    [held] = canvas_of({"graphs": [main]}).document.origins

    assert held.value == ArtifactRefSequence.model_validate(value)
    assert held.role == "constant"
    assert held.collection_mode == "map"
    # The card is gone, and the item it brought stays.
    assert held.source_card_ids == ("card-1", None)


def test_a_card_carries_what_it_shows() -> None:
    at = {"position": {"x": 0, "y": 0}}
    link = {
        "id": "card-link-1",
        "source_node_id": "read",
        "source_port_name": "result",
        "target_card_id": "card-output",
        "projection": {"path": ["rows"]},
        "route_offset": {"x": 5, "y": -5},
    }
    main = _graph(
        "main",
        [_node("read")],
        cards=[
            {"id": "card-output", **at},
            {"id": "card-held", "artifact_ref": _reference(1), **at},
            {"id": "card-blank", **at},
        ],
        links=[link],
    )

    cards = canvas_of({"graphs": [main]}).document.cards

    output, held, blank = [
        card.model_dump(mode="json", exclude_none=True).get("source") for card in cards
    ]
    assert output == {
        "kind": "output",
        "node_id": "read",
        "port": "result",
        "projection": {"path": ["rows"]},
        "route_offset": {"x": 5, "y": -5},
    }
    assert held == {"kind": "artifact", "artifact_ref": _reference(1)}
    assert blank is None


def test_agents_leave_the_document() -> None:
    main = _graph(
        "main",
        [_node("read")],
        annotations=[_section("annotation-a", "Agent only", "agent-1")],
    )
    main["document"]["agents"] = [
        {"id": "agent-1", "name": "Archivist", "position": {"x": 0, "y": 0}}
    ]

    canvas = canvas_of({"graphs": [main]}).document

    assert "agents" not in canvas.model_dump()
    # Its section held nothing else, so the Graph is an empty one.
    assert canvas.graphs[0].empty_position is not None


def test_a_live_tool_that_runs_something_gone_is_pruned() -> None:
    views = [
        _view(
            "view-1",
            {"kind": "live-tool", "graph_id": "gone"},
            {"kind": "output", "node_id": "read", "port": "result"},
            {
                "kind": "live-tool",
                "graph_id": "lib",
                "target_map_pane_ids": ["pane-1", "pane-0"],
            },
            {"kind": "live-tool", "graph_id": "lib", "node_id": "gone"},
        ),
        _view("view-2", {"kind": "live-tool", "graph_id": "gone"}),
    ]
    main = _graph("main", [_node("read")], views=views)

    [view] = canvas_of({"graphs": [main, _graph("lib")]}).document.views

    assert view.id == "view-1"
    assert [pane.id for pane in view.panes] == ["pane-1", "pane-2"]
    assert view.panes[1].model_dump()["source"]["target_map_pane_ids"] == ("pane-1",)
    assert view.root.model_dump(include={"kind", "first", "second"}) == {
        "kind": "split",
        "first": {"kind": "leaf", "pane_id": "pane-1"},
        "second": {"kind": "leaf", "pane_id": "pane-2"},
    }


DOCUMENTS_WITH_HOLES: list[dict[str, Any]] = [
    {"graphs": []},
    {"graphs": [None, "text", {}, {"id": 1}]},
    {"graphs": [{"id": "g", "name": "G", "document": None}]},
    {"graphs": [{"id": "g", "name": "G", "document": {"nodes": [None, "x"]}}]},
    {"graphs": [{"id": "g", "name": "G", "document": {"presentation": {"views": {}}}}]},
]


@pytest.mark.parametrize("project", DOCUMENTS_WITH_HOLES)
def test_a_document_with_holes_still_becomes_a_canvas(project: dict[str, Any]) -> None:
    canvas = canvas_of(project).document

    assert canvas.nodes == ()


# --- The database -----------------------------------------------------------------

WORKSPACE = UUID(int=1)
USER = UUID(int=2)
PROJECT = UUID(int=3)
EPOCH = UUID(int=4)
NOW = datetime(2026, 1, 1, tzinfo=UTC)

_STORED_TYPES: dict[type[Any], TypeEngine[Any]] = {
    UUID: Uuid(),
    dict: JSON(),
    list: JSON(),
    datetime: DateTime(timezone=True),
    bytes: LargeBinary(),
}


def _insert(connection: Connection, name: str, /, **values: Any) -> None:
    """One row, in the columns a table had before the revision."""
    columns = [
        column(key, _STORED_TYPES.get(value.__class__)) for key, value in values.items()
    ]
    connection.execute(table(name, *columns).insert().values(**values))


@dataclass
class OldDatabase:
    """A database at revision 0015 with one Project in it."""

    url: str
    config: Config

    def run[T](self, work: Callable[[Connection], T]) -> T:
        async def in_transaction() -> T:
            engine = create_async_engine(self.url)
            try:
                async with engine.begin() as connection:
                    return await connection.run_sync(work)
            finally:
                await engine.dispose()

        return asyncio.run(in_transaction())

    def seed_project(self, head: dict[str, Any], *checkpoints: dict[str, Any]) -> None:
        """The Project with its head and its checkpoints, oldest first."""

        def seed(connection: Connection) -> None:
            stamps = {"created_at": NOW, "updated_at": NOW}
            _insert(
                connection,
                "workspaces",
                id=WORKSPACE,
                slug="maps",
                name="Maps",
                kind="shared",
                **stamps,
            )
            _insert(
                connection,
                "projects",
                id=PROJECT,
                workspace_id=WORKSPACE,
                name="Project",
                **stamps,
            )
            _insert(
                connection,
                "project_heads",
                **IN_PROJECT,
                room_epoch=EPOCH,
                collaboration_sequence=7,
                checkpoint_sequence=5,
                checkpoint_revision=max(1, len(checkpoints)),
                name="Project",
                document=head,
                updated_at=NOW,
            )
            for revision, document in enumerate(checkpoints, start=1):
                _insert(
                    connection,
                    "project_checkpoints",
                    **IN_PROJECT,
                    revision=revision,
                    name="Project",
                    document=document,
                    created_at=NOW,
                )

        self.run(seed)

    def insert(self, name: str, /, **values: Any) -> None:
        self.run(lambda connection: _insert(connection, name, **values))

    def upgrade(self) -> None:
        command.upgrade(self.config, REVISION)

    def rows(self, stored: Any, *columns: str) -> list[tuple[Any, ...]]:
        """The rows of one table of today's schema, sorted as text."""
        query = select(*(stored.c[name] for name in columns))
        found = self.run(lambda connection: connection.execute(query).all())
        return sorted((tuple(row) for row in found), key=str)

    def documents(self, name: str) -> list[dict[str, Any]]:
        """The stored JSON of the head, or of every checkpoint, oldest first."""
        order = "revision" if name == "project_checkpoints" else "project_id"
        stored = table(name, column("document", JSON()), column(order))
        query = select(stored.c.document).order_by(stored.c[order])
        return self.run(lambda connection: list(connection.scalars(query)))


IN_PROJECT = {"workspace_id": WORKSPACE, "project_id": PROJECT}


@pytest.fixture
def old_database(
    round_trip_url: str, monkeypatch: pytest.MonkeyPatch
) -> Iterator[OldDatabase]:
    monkeypatch.setenv("GRAFY_DATABASE_URL", round_trip_url)
    get_settings.cache_clear()
    config = Config(REPOSITORY_ROOT / "alembic.ini")
    command.upgrade(config, BEFORE)
    yield OldDatabase(round_trip_url, config)
    get_settings.cache_clear()


#: ``main`` runs ``lib``, which runs ``deep``. Each of them has a ``read``.
CURRENT: dict[str, Any] = {
    "graphs": [
        _graph("main", [_node("read"), _call("run", "lib")]),
        _graph("lib", [_node("read"), _call("inner", "deep")]),
        _graph("deep", [_node("read")]),
    ]
}
#: An earlier state, with a Graph that was deleted since.
EARLIER: dict[str, Any] = {
    "graphs": [
        _graph("main", [_node("read"), _call("old-run", "gone")]),
        _graph("gone", [_node("read"), _node("step")]),
    ]
}


def test_the_head_and_every_checkpoint_become_one_canvas(
    old_database: OldDatabase, frozen: dict[str, Any]
) -> None:
    project = frozen["project"]
    # More than one page of them.
    old_database.seed_project(project, *[project] * 101)

    old_database.upgrade()

    [head] = old_database.documents("project_heads")
    checkpoints = old_database.documents("project_checkpoints")
    expected = canvas_of(project).document
    assert CanvasDocument.model_validate(head) == expected
    assert len(checkpoints) == 101
    for checkpoint in checkpoints:
        assert CanvasDocument.model_validate(checkpoint) == expected


def test_more_than_one_page_of_projects_is_migrated(old_database: OldDatabase) -> None:
    old_database.seed_project(CURRENT)

    def seed_more(connection: Connection) -> None:
        for number in range(100, 200):
            project_id = UUID(int=number)
            _insert(
                connection,
                "projects",
                id=project_id,
                workspace_id=WORKSPACE,
                name="Project",
                created_at=NOW,
                updated_at=NOW,
            )
            _insert(
                connection,
                "project_heads",
                workspace_id=WORKSPACE,
                project_id=project_id,
                room_epoch=EPOCH,
                collaboration_sequence=0,
                checkpoint_sequence=0,
                checkpoint_revision=1,
                name="Project",
                document=CURRENT,
                updated_at=NOW,
            )

    old_database.run(seed_more)

    old_database.upgrade()

    heads = old_database.documents("project_heads")
    assert len(heads) == 101
    assert {head["schema_version"] for head in heads} == {8}


def test_one_node_has_one_id_in_the_whole_history(old_database: OldDatabase) -> None:
    # ``lib`` had no rival for ``read`` in the first checkpoint, and has one now.
    alone = {"graphs": [_graph("main"), _graph("lib", [_node("read")])]}
    old_database.seed_project(CURRENT, alone, EARLIER)

    old_database.upgrade()

    documents = [
        CanvasDocument.model_validate(document)
        for document in (
            *old_database.documents("project_checkpoints"),
            *old_database.documents("project_heads"),
        )
    ]
    in_lib = _renamed("lib", "read")
    assert [[node.id for node in document.nodes] for document in documents] == [
        [in_lib],
        ["read", "old-run", _renamed("gone", "read"), "step"],
        ["read", "run", in_lib, "inner", _renamed("deep", "read")],
    ]


def _seed_result(old: OldDatabase, fingerprint: str) -> None:
    old.insert(
        "node_results",
        workspace_id=WORKSPACE,
        fingerprint=fingerprint,
        outputs=[{"kept": fingerprint}],
        created_at=NOW,
    )


def _seed_pointer(
    old: OldDatabase,
    digest: str,
    graph_id: str,
    call_path: list[str],
    node_id: str,
    **values: Any,
) -> None:
    old.insert(
        "instance_pointers",
        **IN_PROJECT,
        instance_digest=digest,
        graph_id=graph_id,
        call_path=call_path,
        node_id=node_id,
        **values,
    )


@pytest.mark.parametrize(
    ("graph_id", "call_path", "node_id", "new_path", "new_id"),
    [
        ("main", [], "read", [], "read"),
        ("lib", [], "read", [], _renamed("lib", "read")),
        ("lib", ["run"], "read", ["run"], _renamed("lib", "read")),
        ("deep", ["run", "inner"], "read", ["run", "inner"], _renamed("deep", "read")),
        # Only the checkpoint still has the call that led here.
        ("gone", ["old-run"], "step", ["old-run"], "step"),
        # No document has the node, but nothing about its path is unknown.
        ("lost", [], "read", [], _renamed("lost", "read")),
    ],
)
@pytest.mark.parametrize("map_index", [None, 2])
def test_a_pointer_and_its_history_follow_their_step(
    old_database: OldDatabase,
    graph_id: str,
    call_path: list[str],
    node_id: str,
    new_path: list[str],
    new_id: str,
    map_index: int | None,
) -> None:
    old_database.seed_project(CURRENT, EARLIER)
    _seed_result(old_database, "f" * 64)
    _seed_pointer(
        old_database,
        "1" * 64,
        graph_id,
        call_path,
        node_id,
        last_result_fingerprint="f" * 64,
        **({} if map_index is None else {"map_index": map_index}),
    )
    old_database.insert(
        "instance_result_history",
        **IN_PROJECT,
        id=uuid4(),
        instance_digest="1" * 64,
        fingerprint="f" * 64,
        recorded_at=NOW,
    )

    old_database.upgrade()

    key = InstanceKey(str(PROJECT), tuple(new_path), new_id, map_index)
    digest = instance_digest(key)
    assert old_database.rows(
        schema.instance_pointers,
        "instance_digest",
        "node_id",
        "map_index",
        "last_result_fingerprint",
    ) == [(digest, new_id, map_index, "f" * 64)]
    assert old_database.rows(schema.instance_pointers, "call_path") == [(new_path,)]
    assert old_database.rows(
        schema.instance_result_history, "instance_digest", "fingerprint"
    ) == [(digest, "f" * 64)]


def test_a_pointer_nothing_explains_goes_and_its_result_stays(
    old_database: OldDatabase,
) -> None:
    old_database.seed_project(CURRENT)
    _seed_result(old_database, "f" * 64)
    _seed_pointer(old_database, "1" * 64, "lib", ["lost"], "read")
    _seed_pointer(old_database, "2" * 64, "main", [], "read")
    for digest in ("1" * 64, "2" * 64):
        old_database.insert(
            "instance_result_history",
            **IN_PROJECT,
            id=uuid4(),
            instance_digest=digest,
            fingerprint="f" * 64,
            recorded_at=NOW,
        )

    old_database.upgrade()

    kept = instance_digest(InstanceKey(str(PROJECT), (), "read"))
    assert old_database.rows(schema.instance_pointers, "instance_digest") == [(kept,)]
    assert old_database.rows(schema.instance_result_history, "instance_digest") == [
        (kept,)
    ]
    assert old_database.rows(schema.node_results, "fingerprint") == [("f" * 64,)]


#: A step of a Run: its id and the calls on the way there.
type _Step = tuple[str, list[str]]

RUN_TARGETS: list[tuple[str, _Step, str | None, _Step]] = [
    ("main", ("read", []), None, ("read", [])),
    ("lib", ("read", []), "lib", (_renamed("lib", "read"), [])),
    ("main", ("read", ["run"]), None, (_renamed("lib", "read"), ["run"])),
    ("lib", ("read", ["inner"]), "lib", (_renamed("deep", "read"), ["inner"])),
    ("gone", ("read", []), "gone", (_renamed("gone", "read"), [])),
    # A path nothing explains stays as the Run wrote it.
    ("lib", ("read", ["lost"]), "lib", ("read", ["lost"])),
]


@pytest.mark.parametrize(("graph_id", "target", "scope", "expected"), RUN_TARGETS)
def test_a_run_names_its_scope_and_its_steps(
    old_database: OldDatabase,
    graph_id: str,
    target: tuple[str, list[str]],
    scope: str | None,
    expected: tuple[str, list[str]],
) -> None:
    old_database.seed_project(CURRENT, EARLIER)
    old_database.insert(
        "project_runs",
        **IN_PROJECT,
        id=uuid4(),
        graph_id=graph_id,
        targets=[{"node_id": target[0], "call_path": target[1]}],
        status="failed",
        created_at=NOW,
        finished_at=NOW,
    )

    old_database.upgrade()

    [(stored_scope, targets)] = old_database.rows(
        schema.project_runs, "scope_graph_id", "targets"
    )
    assert stored_scope == scope
    assert targets == [{"node_id": expected[0], "call_path": expected[1]}]


def test_checks_and_credential_bindings_follow_their_node(
    old_database: OldDatabase,
) -> None:
    old_database.seed_project(CURRENT)
    for graph_id, node_id, port in (
        ("main", "read", "result"),
        ("lib", "read", "result"),
        ("main", "run", "result@read"),
    ):
        old_database.insert(
            "output_checks",
            **IN_PROJECT,
            graph_id=graph_id,
            node_id=node_id,
            port=port,
            item_key="whole",
            seen_artifact_id=UUID(int=8),
            checked_at=NOW,
        )
    for graph_id in ("main", "lib"):
        old_database.insert(
            "node_shared_credential_bindings",
            **IN_PROJECT,
            graph_id=graph_id,
            node_id="read",
            name="key",
            mode="deployment_default",
            created_at=NOW,
            updated_at=NOW,
        )

    old_database.upgrade()

    in_lib = _renamed("lib", "read")
    assert old_database.rows(schema.output_checks, "node_id", "port") == [
        ("read", "result"),
        (in_lib, "result"),
        ("run", f"result@{in_lib}"),
    ]
    assert old_database.rows(schema.node_shared_credential_bindings, "node_id") == [
        ("read",),
        (in_lib,),
    ]


def test_every_room_starts_again_from_the_migrated_canvas(
    old_database: OldDatabase,
) -> None:
    old_database.seed_project(CURRENT, EARLIER, CURRENT)
    for epoch, sequence, revision in (
        (EPOCH, 3, 1),
        (EPOCH, 5, 2),
        (UUID(int=5), 5, 1),
    ):
        old_database.insert(
            "project_checkpoint_mappings",
            **IN_PROJECT,
            room_epoch=epoch,
            collaboration_sequence=sequence,
            checkpoint_revision=revision,
            created_at=NOW,
        )
    old_database.insert(
        "project_command_receipts",
        **IN_PROJECT,
        command_id=uuid4(),
        command_hmac=b"h" * 32,
        hmac_key_version=1,
        actor_kind="user",
        room_epoch=EPOCH,
        accepted_sequence=5,
        outcome="accepted",
        created_at=NOW,
    )

    old_database.upgrade()

    [(epoch, sequence)] = old_database.rows(
        schema.project_heads, "room_epoch", "checkpoint_sequence"
    )
    assert epoch != EPOCH
    assert sequence == 5
    assert old_database.rows(
        schema.project_checkpoint_mappings,
        "room_epoch",
        "collaboration_sequence",
        "checkpoint_revision",
    ) == [(epoch, 5, 2)]
    assert old_database.rows(schema.project_command_receipts, "command_id") == []


def test_the_tables_lose_their_graph_and_the_agents_go(
    old_database: OldDatabase,
) -> None:
    old_database.seed_project(CURRENT)
    old_database.insert(
        "agent_keys",
        **IN_PROJECT,
        graph_id="main",
        agent_id="agent-1",
        key_id="key",
        aad_version=1,
        nonce=b"n" * 12,
        ciphertext=b"c",
        set_by_user_id=USER,
        created_at=NOW,
        updated_at=NOW,
    )

    old_database.upgrade()

    def primary_keys(connection: Connection) -> dict[str, list[str]]:
        inspected = inspect(connection)
        return {
            name: inspected.get_pk_constraint(name)["constrained_columns"]
            for name in inspected.get_table_names()
        }

    keys = old_database.run(primary_keys)
    assert not {name for name in keys if name.startswith("agent_")}
    assert keys["output_checks"] == [
        "workspace_id",
        "project_id",
        "node_id",
        "port",
        "item_key",
    ]
    assert keys["node_shared_credential_bindings"] == [
        "workspace_id",
        "project_id",
        "node_id",
        "name",
    ]
    command.check(old_database.config)


def _declared(connection: Connection, name: str) -> dict[str, Any]:
    """The constraints of one table that ``command.check`` does not compare."""
    inspected = inspect(connection)
    return {
        "checks": {check["name"] for check in inspected.get_check_constraints(name)},
        "foreign_keys": sorted(
            (
                key["constrained_columns"],
                key["referred_table"],
                key.get("options", {}).get("ondelete"),
            )
            for key in inspected.get_foreign_keys(name)
        ),
        "nullable": {
            item["name"]: item["nullable"] for item in inspected.get_columns(name)
        },
    }


@pytest.mark.parametrize(
    "name",
    [
        "instance_pointers",
        "node_shared_credential_bindings",
        "output_checks",
        "project_runs",
    ],
)
def test_a_rebuilt_table_keeps_its_constraints(
    old_database: OldDatabase, name: str
) -> None:
    before = old_database.run(lambda connection: _declared(connection, name))

    old_database.upgrade()

    after = old_database.run(lambda connection: _declared(connection, name))
    if name == "project_runs":
        assert before["nullable"].pop("graph_id") is False
        assert after["nullable"].pop("scope_graph_id") is True
    else:
        assert before["nullable"].pop("graph_id") is False
    assert after == before


def test_a_downgrade_restores_an_empty_database(old_database: OldDatabase) -> None:
    def whole_schema(connection: Connection) -> dict[str, Any]:
        inspected = inspect(connection)
        return {
            name: {
                **_declared(connection, name),
                "primary_key": inspected.get_pk_constraint(name)["constrained_columns"],
                "indexes": {index["name"] for index in inspected.get_indexes(name)},
            }
            for name in inspected.get_table_names()
        }

    before = old_database.run(whole_schema)
    old_database.upgrade()

    command.downgrade(old_database.config, BEFORE)

    assert old_database.run(whole_schema) == before


def test_a_downgrade_refuses_to_break_a_project(old_database: OldDatabase) -> None:
    old_database.seed_project(CURRENT)
    old_database.upgrade()
    migrated = old_database.documents("project_heads")

    with pytest.raises(RuntimeError, match="Restore the backup"):
        command.downgrade(old_database.config, BEFORE)

    assert old_database.documents("project_heads") == migrated
