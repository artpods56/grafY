"""The single-canvas preflight against synthetic Projects in a temporary database."""

import json
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa
from scripts import preflight_single_canvas
from scripts.preflight_single_canvas import (
    FindingKind,
    IdCollision,
    OrphanedHistory,
    inspect_database,
)

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000001")

#: Stored JSON of schema version 7, which today's document models no longer describe.
type Stored = Mapping[str, object]

V7 = sa.MetaData()


def _project_table(name: str, *columns: sa.Column[Any]) -> sa.Table:
    return sa.Table(
        name,
        V7,
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        *columns,
    )


# The columns the preflight reads, as the database holds them before the migration.
sa.Table(
    "projects",
    V7,
    sa.Column("workspace_id", sa.Uuid(), nullable=False),
    sa.Column("id", sa.Uuid(), primary_key=True),
)
_project_table("project_heads", sa.Column("document", sa.JSON(), nullable=False))
_project_table(
    "project_checkpoints",
    sa.Column("revision", sa.Integer(), nullable=False),
    sa.Column("document", sa.JSON(), nullable=False),
)
_project_table(
    "instance_pointers",
    sa.Column("instance_digest", sa.String(), nullable=False),
    sa.Column("graph_id", sa.String(), nullable=False),
    sa.Column("call_path", sa.JSON(), nullable=False),
    sa.Column("node_id", sa.String(), nullable=False),
)
_project_table(
    "instance_result_history", sa.Column("instance_digest", sa.String(), nullable=False)
)
_project_table(
    "project_runs",
    sa.Column("graph_id", sa.String(), nullable=False),
    sa.Column("targets", sa.JSON(), nullable=False),
)
for _name in ("output_checks", "node_shared_credential_bindings"):
    _project_table(
        _name,
        sa.Column("graph_id", sa.String(), nullable=False),
        sa.Column("node_id", sa.String(), nullable=False),
    )
for _name in ("agent_conversations", "agent_turns", "agent_keys", "feedback_reports"):
    sa.Table(_name, V7, sa.Column("id", sa.Uuid(), primary_key=True))


def graph(
    graph_id: str,
    *,
    nodes: Sequence[Stored] = (),
    edges: Sequence[Stored] = (),
    origins: Sequence[Stored] = (),
    cards: Sequence[Stored] = (),
    annotations: Sequence[Stored] = (),
    views: Sequence[Stored] = (),
) -> Stored:
    return {
        "id": graph_id,
        "name": f"Graph {graph_id}",
        "document": {
            "schema_version": 7,
            "nodes": list(nodes),
            "edges": list(edges),
            "origins": list(origins),
            "presentation": {
                "cards": list(cards),
                "annotations": list(annotations),
                "views": list(views),
            },
        },
    }


def project(*graphs: Stored) -> Stored:
    return {"graphs": list(graphs)}


def node(node_id: str) -> Stored:
    return {"id": node_id, "kind": "builtin", "operator_id": "value.integer"}


def call(node_id: str, callee: str) -> Stored:
    return {"id": node_id, "kind": "call", "operator_id": callee}


def edge(
    edge_id: str,
    from_node: str,
    to_node: str,
    *,
    to_plug: str | None = None,
    enabled: bool = True,
) -> Stored:
    return {
        "id": edge_id,
        "from_node": from_node,
        "from_port": "result",
        "to_node": to_node,
        "to_port": "value",
        "to_plug": to_plug,
        "enabled": enabled,
    }


def origin(
    origin_id: str, node_id: str, cards: Sequence[str | None] | None = None
) -> Stored:
    return {
        "id": origin_id,
        "to_node": node_id,
        "to_port": "value",
        "source_card_ids": cards,
    }


def note(note_id: str) -> Stored:
    return {"id": note_id, "kind": "text"}


def section(section_id: str, title: str, members: Sequence[str] = ()) -> Stored:
    return {
        "id": section_id,
        "kind": "section",
        "title": title,
        "member_ids": list(members),
    }


def live_tool(graph_id: str, node_id: str | None = None) -> Stored:
    return {"kind": "live-tool", "graph_id": graph_id, "node_id": node_id}


def view(view_id: str, source: Stored | None = None) -> Stored:
    return {
        "id": view_id,
        "title": view_id,
        "panes": [{"id": "pane", "source": source or {"kind": "flow"}}],
    }


@dataclass(frozen=True)
class Store:
    """A SQLite file as it was before the migration, filled row by row."""

    path: Path
    engine: sa.Engine

    @property
    def url(self) -> str:
        return f"sqlite:///{self.path}"

    def insert(self, table: str, **values: object) -> None:
        with self.engine.begin() as connection:
            connection.execute(sa.insert(V7.tables[table]).values(**values))

    def add_project(self, head: Stored, checkpoints: Sequence[Stored] = ()) -> UUID:
        """A Project with its head and its older checkpoints, oldest first."""
        project_id = uuid4()
        self.insert("projects", id=project_id, workspace_id=WORKSPACE_ID)
        for revision, document in enumerate(checkpoints, start=1):
            self.insert(
                "project_checkpoints",
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                revision=revision,
                document=document,
            )
        self.insert(
            "project_heads",
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            document=head,
        )
        return project_id

    def add_pointer(
        self,
        project_id: UUID,
        digest: str,
        graph_id: str,
        node_id: str,
        call_path: Sequence[str] = (),
    ) -> None:
        self.insert(
            "instance_pointers",
            workspace_id=WORKSPACE_ID,
            instance_digest=digest,
            project_id=project_id,
            graph_id=graph_id,
            call_path=list(call_path),
            node_id=node_id,
        )

    def add_history(self, project_id: UUID, digest: str) -> None:
        self.insert(
            "instance_result_history",
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            instance_digest=digest,
        )


@pytest.fixture
def store(tmp_path: Path) -> Iterator[Store]:
    path = tmp_path / "grafy.sqlite3"
    engine = sa.create_engine(f"sqlite:///{path}")
    V7.create_all(engine)
    yield Store(path, engine)
    engine.dispose()


# Projects, Views and ids


async def test_a_project_of_one_plain_graph_needs_nothing_special(
    store: Store,
) -> None:
    plain = project(graph("main", nodes=[node("a")], views=[view("view-1")]))
    project_id = store.add_project(plain, [plain])

    report = await inspect_database(store.url)

    (summary,) = report.projects
    assert summary.project_id == project_id
    assert (summary.graphs, summary.views, summary.checkpoints) == (1, 1, 1)
    assert report.id_collisions == []
    assert report.findings == []
    assert report.pointers.issues == []
    assert report.orphaned_history == []


async def test_graphs_and_views_are_counted_per_document(store: Store) -> None:
    head = project(graph("main", views=[view("view-1")]))
    older = project(
        graph("main", views=[view("view-1"), view("view-2")]),
        graph("other", views=[view("view-3")]),
    )
    store.add_project(head, [older])

    report = await inspect_database(store.url)

    (summary,) = report.projects
    assert (summary.graphs, summary.most_graphs) == (1, 2)
    assert (summary.views, summary.most_views) == (1, 3)


async def test_an_id_two_graphs_share_is_a_collision(store: Store) -> None:
    head = project(
        *(
            graph(
                graph_id,
                nodes=[node("a"), node("b")],
                edges=[edge("e", "a", "b")],
                origins=[origin("o", "a")],
                cards=[{"id": "card-1"}],
                annotations=[note("annotation-1")],
                views=[view("view-1")],
            )
            for graph_id in ("main", "other")
        )
    )
    store.add_project(head)

    report = await inspect_database(store.url)

    collisions = {(item.category, item.id) for item in report.id_collisions}
    assert collisions == {
        ("nodes", "a"),
        ("nodes", "b"),
        ("edges", "e"),
        ("origins", "o"),
        ("cards", "card-1"),
        ("annotations", "annotation-1"),
        ("views", "view-1"),
    }
    assert all(item.in_head for item in report.id_collisions)


async def test_ids_collide_across_the_head_a_checkpoint_and_the_tables(
    store: Store,
) -> None:
    head = project(graph("main", nodes=[node("old"), node("checked")]))
    older = project(graph("main"), graph("dropped", nodes=[node("old")]))
    project_id = store.add_project(head, [older])
    store.insert(
        "output_checks",
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="forgotten",
        node_id="checked",
    )

    report = await inspect_database(store.url)

    assert report.id_collisions == [
        IdCollision(
            project_id=project_id,
            category="nodes",
            id="checked",
            graph_ids=["forgotten", "main"],
            in_head=False,
        ),
        IdCollision(
            project_id=project_id,
            category="nodes",
            id="old",
            graph_ids=["dropped", "main"],
            in_head=False,
        ),
    ]


async def test_a_run_target_inside_a_call_names_the_call_node_of_its_graph(
    store: Store,
) -> None:
    head = project(
        graph("main", nodes=[call("c", "inner")]),
        graph("inner", nodes=[node("n")]),
    )
    project_id = store.add_project(head)
    store.insert(
        "project_runs",
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        targets=[{"node_id": "n", "call_path": ["c"]}],
    )

    report = await inspect_database(store.url)

    assert report.id_collisions == []


async def test_projects_do_not_collide_with_each_other(store: Store) -> None:
    store.add_project(project(graph("one", nodes=[node("a")])))
    store.add_project(project(graph("two", nodes=[node("a")])))

    report = await inspect_database(store.url)

    assert len(report.projects) == 2
    assert report.id_collisions == []


# Special cases of a document


@pytest.mark.parametrize(
    ("document", "kind", "subject"),
    [
        pytest.param(
            project(graph("main"), graph("other", nodes=[call("c", "main")])),
            "call_to_first_graph",
            "other/c",
            id="call-to-first-graph",
        ),
        pytest.param(
            project(
                graph("main"),
                graph(
                    "other",
                    views=[
                        view(
                            "view-1",
                            live_tool("main"),
                        )
                    ],
                ),
            ),
            "live_tool_to_first_graph",
            "other/view-1/pane",
            id="live-tool-to-first-graph",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    views=[
                        view(
                            "view-1",
                            live_tool("gone"),
                        )
                    ],
                )
            ),
            "orphaned_live_tool",
            "main/view-1/pane",
            id="live-tool-of-a-missing-graph",
        ),
        pytest.param(
            project(
                graph("main", annotations=[section("annotation-1", "Clean up")]),
            ),
            "section_in_first_graph",
            "main/annotation-1",
            id="section-in-first-graph",
        ),
        pytest.param(
            project(
                graph("main"),
                graph("other", annotations=[section("annotation-1", "Clean up")]),
            ),
            "section_in_other_graph",
            "other/annotation-1",
            id="section-in-another-graph",
        ),
        pytest.param(
            project(graph("main", annotations=[section("annotation-1", "  ")])),
            "section_with_empty_title",
            "main/annotation-1",
            id="section-with-a-blank-title",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    annotations=[
                        section("annotation-1", "Clean up"),
                        section("annotation-2", "clean UP "),
                    ],
                )
            ),
            "section_with_repeated_title",
            "main/annotation-2",
            id="sections-with-one-title",
        ),
        pytest.param(
            project(graph("main", annotations=[section("annotation-1", "graph main")])),
            "section_with_repeated_title",
            "main/annotation-1",
            id="section-titled-like-a-graph",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    cards=[{"id": "card-1"}],
                    annotations=[section("annotation-1", "Clean up", ["card-1"])],
                )
            ),
            "section_with_cards",
            "main/annotation-1",
            id="section-with-a-card",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    annotations=[
                        section("annotation-1", "Clean up", ["annotation-2"]),
                        note("annotation-2"),
                    ],
                )
            ),
            "section_with_notes",
            "main/annotation-1",
            id="section-with-a-note",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    nodes=[node("a"), node("b")],
                    edges=[edge("e1", "a", "b"), edge("e2", "a", "b")],
                )
            ),
            "several_edges_on_one_port",
            "main/b.value",
            id="two-active-edges-on-one-port",
        ),
        pytest.param(
            project(
                graph(
                    "main",
                    nodes=[node("a")],
                    origins=[origin("o", "a", ("card-gone",))],
                )
            ),
            "origin_with_missing_card",
            "main/o -> card-gone",
            id="origin-of-a-missing-card",
        ),
    ],
)
async def test_a_special_case_is_reported_where_it_is(
    store: Store, document: Stored, kind: FindingKind, subject: str
) -> None:
    store.add_project(document)

    report = await inspect_database(store.url)

    found = [finding for finding in report.findings if finding.kind == kind]
    assert subject in [finding.subject for finding in found]
    assert all(finding.in_head for finding in found)


async def test_a_live_tool_aimed_at_a_missing_node_is_orphaned(store: Store) -> None:
    tool = live_tool("other", "gone")
    store.add_project(
        project(
            graph("main", views=[view("view-1", tool)]),
            graph("other", nodes=[node("a")]),
        )
    )

    report = await inspect_database(store.url)

    assert [(item.kind, item.subject) for item in report.findings] == [
        ("orphaned_live_tool", "main/view-1/pane")
    ]


async def test_legal_wiring_is_not_reported(store: Store) -> None:
    plugged = node("b")
    document = project(
        graph(
            "main",
            nodes=[node("a"), plugged, node("c")],
            edges=[
                edge("e1", "a", "b", to_plug="p1"),
                edge("e2", "a", "b", to_plug="p2"),
                edge("e3", "a", "c"),
                edge("e4", "b", "c", enabled=False),
            ],
            origins=[origin("o", "a", (None,))],
        )
    )
    store.add_project(document)

    report = await inspect_database(store.url)

    assert report.findings == []


async def test_a_case_repeated_by_checkpoints_is_listed_once(store: Store) -> None:
    untitled = project(graph("main", annotations=[section("annotation-1", "")]))
    store.add_project(project(graph("main")), [untitled, untitled])

    report = await inspect_database(store.url)

    listed = {item.kind: (item.in_head, item.checkpoints) for item in report.findings}
    assert listed == {
        "section_in_first_graph": (False, 2),
        "section_with_empty_title": (False, 2),
    }


async def test_every_checkpoint_of_a_long_history_is_read(
    store: Store, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(preflight_single_canvas, "CHECKPOINT_PAGE_SIZE", 2)
    untitled = project(graph("main", annotations=[section("annotation-1", "")]))
    plain = project(graph("main"))
    store.add_project(plain, [untitled, plain, plain, plain, plain])

    report = await inspect_database(store.url)

    assert report.projects[0].checkpoints == 5
    assert {finding.checkpoints for finding in report.findings} == {1}


async def test_an_unreadable_document_is_reported_and_the_rest_is_read(
    store: Store,
) -> None:
    broken_id = store.add_project(project(graph("main")))
    whole_id = store.add_project(project(graph("main"), graph("other")))
    with store.engine.begin() as connection:
        connection.execute(
            sa.text("UPDATE project_heads SET document = :raw WHERE project_id = :id"),
            {"raw": json.dumps({"graphs": [{"name": "no id"}]}), "id": broken_id.hex},
        )

    report = await inspect_database(store.url)

    assert [(item.project_id, item.kind) for item in report.findings] == [
        (broken_id, "unreadable_document")
    ]
    graphs = {summary.project_id: summary.graphs for summary in report.projects}
    assert graphs == {broken_id: 0, whole_id: 2}


# Instance pointers and history


async def test_a_pointer_is_found_through_nested_calls(store: Store) -> None:
    document = project(
        graph("main", nodes=[call("c", "middle")]),
        graph("middle", nodes=[call("inner", "leaf")]),
        graph("leaf", nodes=[node("n")]),
    )
    project_id = store.add_project(document)
    store.add_pointer(project_id, "d1", "leaf", "n", ["c", "inner"])
    store.add_pointer(project_id, "d2", "leaf", "n")

    report = await inspect_database(store.url)

    assert report.pointers.in_head == 2
    assert report.pointers.issues == []


async def test_a_call_path_two_graphs_could_start_is_ambiguous(store: Store) -> None:
    document = project(
        graph("main", nodes=[call("c", "leaf")]),
        graph("other", nodes=[call("c", "leaf")]),
        graph("leaf", nodes=[node("n")]),
    )
    project_id = store.add_project(document)
    store.add_pointer(project_id, "d1", "leaf", "n", ["c"])

    report = await inspect_database(store.url)

    assert report.pointers.ambiguous == 1
    (issue,) = report.pointers.issues
    assert (issue.kind, issue.instance_digest) == ("ambiguous", "d1")
    assert (issue.graph_id, issue.call_path, issue.node_id) == ("leaf", ["c"], "n")


async def test_a_pointer_is_looked_for_in_the_checkpoints_before_it_is_an_orphan(
    store: Store,
) -> None:
    head = project(graph("main", nodes=[node("a")]))
    older = project(
        graph("main", nodes=[call("c", "leaf")]), graph("leaf", nodes=[node("n")])
    )
    project_id = store.add_project(head, [older])
    store.add_pointer(project_id, "now", "main", "a")
    store.add_pointer(project_id, "before", "leaf", "n", ["c"])
    store.add_pointer(project_id, "never", "leaf", "n", ["elsewhere"])

    report = await inspect_database(store.url)

    pointers = report.pointers
    assert (pointers.in_head, pointers.only_in_checkpoints) == (1, 1)
    assert pointers.orphaned == 1
    assert [issue.instance_digest for issue in pointers.issues] == ["never"]


async def test_history_without_a_pointer_is_counted_per_project(store: Store) -> None:
    project_id = store.add_project(project(graph("main", nodes=[node("a")])))
    store.add_pointer(project_id, "kept", "main", "a")
    store.add_history(project_id, "kept")
    store.add_history(project_id, "lost")
    store.add_history(project_id, "lost")

    report = await inspect_database(store.url)

    assert report.orphaned_history == [OrphanedHistory(project_id=project_id, rows=2)]


# The run itself


async def test_tables_are_counted_and_a_missing_one_is_named(store: Store) -> None:
    project_id = store.add_project(project(graph("main", nodes=[node("a")])))
    store.add_pointer(project_id, "d1", "main", "a")
    with store.engine.begin() as connection:
        connection.execute(sa.text("DROP TABLE agent_keys"))

    report = await inspect_database(store.url)

    assert report.table_rows["agent_keys"] is None
    assert report.table_rows["agent_conversations"] == 0
    assert report.table_rows["agent_turns"] == 0
    assert report.table_rows["feedback_reports"] == 0
    assert report.table_rows["instance_pointers"] == 1


async def test_the_database_file_is_left_as_it_was(store: Store) -> None:
    store.add_project(project(graph("main")))
    store.engine.dispose()
    before = store.path.read_bytes()

    await inspect_database(store.url)

    assert store.path.read_bytes() == before


def test_the_summary_names_the_findings(
    store: Store, capsys: pytest.CaptureFixture[str]
) -> None:
    project_id = store.add_project(
        project(graph("main"), graph("other", nodes=[call("c", "main")]))
    )

    exit_code = preflight_single_canvas.main(["--database-url", store.url])

    printed = capsys.readouterr().out
    assert exit_code == 0
    assert "with 2 or more Graphs: 1" in printed
    assert "Call nodes that call the first Graph: 1 (1 in a head)" in printed
    assert f"{project_id} other/c" in printed


def test_json_output_reads_the_url_from_the_environment(
    store: Store, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    project_id = store.add_project(project(graph("main"), graph("other")))
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{store.path}")

    exit_code = preflight_single_canvas.main(["--json"])

    printed = json.loads(capsys.readouterr().out)
    assert exit_code == 0
    assert printed["projects"][0]["project_id"] == str(project_id)
    assert printed["projects"][0]["graphs"] == 2


def test_a_missing_database_file_is_not_created(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "missing.sqlite3"

    exit_code = preflight_single_canvas.main(["--database-url", f"sqlite:///{path}"])

    assert exit_code == 1
    assert "No database file" in capsys.readouterr().err
    assert not path.exists()


def test_an_unreachable_server_does_not_print_the_password(
    capsys: pytest.CaptureFixture[str],
) -> None:
    url = "postgresql://user:do-not-print@127.0.0.1:1/grafy"

    exit_code = preflight_single_canvas.main(["--database-url", url])

    output = capsys.readouterr()
    assert exit_code == 1
    assert "Could not read the database" in output.err
    assert "do-not-print" not in output.err + output.out
