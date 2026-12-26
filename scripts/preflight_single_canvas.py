"""Report what the single-canvas migration will meet in a database (ADR 0041).

The migration folds every Graph of a Project onto one canvas. This reads a copy
of a database and names the Projects, rows and documents that need one of its
special rules: ids two Graphs share, sections that become Graphs, calls and live
tools aimed at the first Graph, results no Graph can reach any more.

It never writes. SQLite is opened with ``mode=ro`` and PostgreSQL in a read-only
transaction. Documents are read as stored JSON, without the domain models, so a
document today's code would refuse is reported instead of stopping the run.

    uv run python -m scripts.preflight_single_canvas --database-url sqlite:///grafy.sqlite3
    GRAFY_DATABASE_URL=postgresql://… uv run python -m scripts.preflight_single_canvas --json
"""

import argparse
import asyncio
import os
import sys
from collections import Counter, defaultdict
from collections.abc import AsyncIterator, Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import quote
from uuid import UUID

import sqlalchemy as sa
from pydantic import BaseModel, Field, TypeAdapter, ValidationError
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine

#: Views one Project may hold once its Graphs share a canvas (it was 20 per Graph).
PROJECT_VIEWS_MAX_COUNT = 100

CHECKPOINT_PAGE_SIZE = 50

#: Tables the migration drops, rewrites or leaves alone; their size is worth knowing.
COUNTED_TABLES = (
    "agent_conversations",
    "agent_turns",
    "agent_keys",
    "feedback_reports",
    "instance_pointers",
    "instance_result_history",
    "node_shared_credential_bindings",
    "output_checks",
    "project_runs",
)


class PreflightError(RuntimeError):
    pass


# --- Stored documents, only the fields the report reads ---------------------------


class StoredNode(BaseModel):
    id: str
    kind: str = "builtin"
    operator_id: str = ""


class StoredEdge(BaseModel):
    id: str
    enabled: bool = True
    to_node: str
    to_port: str
    to_plug: str | None = None


class StoredOrigin(BaseModel):
    id: str
    source_card_ids: list[str | None] | None = None


class StoredItem(BaseModel):
    """A card or a binding: only its id matters here."""

    id: str


class StoredAnnotation(BaseModel):
    id: str
    kind: str
    title: str = ""
    member_ids: list[str] = Field(default_factory=list)


class StoredPaneSource(BaseModel):
    kind: str
    graph_id: str | None = None
    node_id: str | None = None


class StoredPane(BaseModel):
    id: str
    source: StoredPaneSource


class StoredView(BaseModel):
    id: str
    panes: list[StoredPane] = Field(default_factory=list[StoredPane])


class StoredPresentation(BaseModel):
    cards: list[StoredItem] = Field(default_factory=list[StoredItem])
    bindings: list[StoredItem] = Field(default_factory=list[StoredItem])
    annotations: list[StoredAnnotation] = Field(default_factory=list[StoredAnnotation])
    views: list[StoredView] = Field(default_factory=list[StoredView])


class StoredDocument(BaseModel):
    nodes: list[StoredNode] = Field(default_factory=list[StoredNode])
    edges: list[StoredEdge] = Field(default_factory=list[StoredEdge])
    origins: list[StoredOrigin] = Field(default_factory=list[StoredOrigin])
    presentation: StoredPresentation = Field(default_factory=StoredPresentation)


class StoredGraph(BaseModel):
    id: str
    name: str = ""
    document: StoredDocument = Field(default_factory=StoredDocument)


class StoredProject(BaseModel):
    graphs: list[StoredGraph]


class StoredRunTarget(BaseModel):
    node_id: str
    call_path: list[str]


CALL_PATH = TypeAdapter(list[str])
RUN_TARGETS = TypeAdapter(list[StoredRunTarget])


# --- The report -------------------------------------------------------------------

IdCategory = Literal[
    "nodes", "edges", "origins", "cards", "bindings", "views", "annotations"
]

FindingKind = Literal[
    "call_to_first_graph",
    "live_tool_to_first_graph",
    "orphaned_live_tool",
    "section_in_first_graph",
    "section_in_other_graph",
    "section_with_empty_title",
    "section_with_repeated_title",
    "section_with_cards",
    "section_with_notes",
    "several_edges_on_one_port",
    "origin_with_missing_card",
    "unreadable_document",
]

FINDING_TITLES: dict[FindingKind, str] = {
    "call_to_first_graph": "Call nodes that call the first Graph",
    "live_tool_to_first_graph": "Live tools that run the first Graph",
    "orphaned_live_tool": "Live tools whose Graph or node is gone",
    "section_in_first_graph": "Sections in the first Graph (they become Graphs)",
    "section_in_other_graph": "Sections in any other Graph (they are flattened)",
    "section_with_empty_title": "Sections without a title",
    "section_with_repeated_title": "Sections titled like another section or Graph",
    "section_with_cards": "Sections holding cards",
    "section_with_notes": "Sections holding notes",
    "several_edges_on_one_port": "Ports with several active edges and no plug",
    "origin_with_missing_card": "Origins naming a card that is gone",
    "unreadable_document": "Documents this script could not read",
}


class ProjectSummary(BaseModel):
    project_id: UUID
    graphs: int
    """Graphs in the head document."""
    most_graphs: int
    """The most any one stored document of the Project holds, checkpoints included."""
    views: int
    most_views: int
    checkpoints: int


class IdCollision(BaseModel):
    """One id used by several Graphs of a Project; all but one will be renamed."""

    project_id: UUID
    category: IdCategory
    id: str
    graph_ids: list[str]
    in_head: bool


class Finding(BaseModel):
    """One special case, listed once however many checkpoints repeat it."""

    project_id: UUID
    kind: FindingKind
    subject: str
    in_head: bool
    checkpoints: int


class PointerIssue(BaseModel):
    project_id: UUID
    kind: Literal["ambiguous", "orphaned"]
    instance_digest: str
    graph_id: str
    call_path: list[str]
    node_id: str


class PointerSummary(BaseModel):
    in_head: int = 0
    only_in_checkpoints: int = 0
    ambiguous: int = 0
    """Several Graphs could be the root of the call path, so it names several nodes."""
    orphaned: int = 0
    """Neither the head nor any checkpoint holds the node at that call path."""
    issues: list[PointerIssue] = Field(default_factory=list[PointerIssue])


class OrphanedHistory(BaseModel):
    project_id: UUID
    rows: int


class PreflightReport(BaseModel):
    database: str
    views_limit: int = PROJECT_VIEWS_MAX_COUNT
    projects: list[ProjectSummary] = Field(default_factory=list[ProjectSummary])
    id_collisions: list[IdCollision] = Field(default_factory=list[IdCollision])
    findings: list[Finding] = Field(default_factory=list[Finding])
    pointers: PointerSummary = Field(default_factory=PointerSummary)
    orphaned_history: list[OrphanedHistory] = Field(
        default_factory=list[OrphanedHistory]
    )
    table_rows: dict[str, int | None] = Field(default_factory=dict[str, int | None])
    """Rows per table; ``None`` for a table this database does not have."""


# --- One document -----------------------------------------------------------------


def document_ids(project: StoredProject) -> Iterable[tuple[IdCategory, str, str]]:
    """Every ``(category, id, graph id)`` of one document."""
    for graph in project.graphs:
        document = graph.document
        presentation = document.presentation
        categories: dict[IdCategory, Sequence[str]] = {
            "nodes": [node.id for node in document.nodes],
            "edges": [edge.id for edge in document.edges],
            "origins": [origin.id for origin in document.origins],
            "cards": [card.id for card in presentation.cards],
            "bindings": [binding.id for binding in presentation.bindings],
            "views": [view.id for view in presentation.views],
            "annotations": [item.id for item in presentation.annotations],
        }
        for category, ids in categories.items():
            for entity_id in ids:
                yield category, entity_id, graph.id


def document_findings(project: StoredProject) -> set[tuple[FindingKind, str]]:
    """Every special case of one document as ``(kind, subject)``."""
    if not project.graphs:
        return set()
    found: set[tuple[FindingKind, str]] = set()
    first_id = project.graphs[0].id
    nodes_of = {
        graph.id: {node.id for node in graph.document.nodes} for graph in project.graphs
    }
    titles = Counter(graph.name.strip().casefold() for graph in project.graphs)
    for graph in project.graphs:
        for annotation in graph.document.presentation.annotations:
            if annotation.kind == "section":
                titles[annotation.title.strip().casefold()] += 1

    for graph in project.graphs:
        document = graph.document
        cards = {card.id for card in document.presentation.cards}
        notes = {
            item.id
            for item in document.presentation.annotations
            if item.kind != "section"
        }

        for node in document.nodes:
            if node.kind == "call" and node.operator_id == first_id:
                found.add(("call_to_first_graph", f"{graph.id}/{node.id}"))

        edges_on = Counter(
            (edge.to_node, edge.to_port)
            for edge in document.edges
            if edge.enabled and edge.to_plug is None
        )
        for (node_id, port), count in edges_on.items():
            if count > 1:
                found.add(("several_edges_on_one_port", f"{graph.id}/{node_id}.{port}"))

        for origin in document.origins:
            for card_id in origin.source_card_ids or ():
                if card_id is not None and card_id not in cards:
                    subject = f"{graph.id}/{origin.id} -> {card_id}"
                    found.add(("origin_with_missing_card", subject))

        for view in document.presentation.views:
            for pane in view.panes:
                source = pane.source
                if source.kind != "live-tool":
                    continue
                subject = f"{graph.id}/{view.id}/{pane.id}"
                if source.graph_id == first_id:
                    found.add(("live_tool_to_first_graph", subject))
                target_nodes = nodes_of.get(source.graph_id or graph.id)
                if target_nodes is None or (
                    source.node_id is not None and source.node_id not in target_nodes
                ):
                    found.add(("orphaned_live_tool", subject))

        for section in document.presentation.annotations:
            if section.kind != "section":
                continue
            subject = f"{graph.id}/{section.id}"
            if graph.id == first_id:
                found.add(("section_in_first_graph", subject))
            else:
                found.add(("section_in_other_graph", subject))
            title = section.title.strip().casefold()
            if title == "":
                found.add(("section_with_empty_title", subject))
            elif titles[title] > 1:
                found.add(("section_with_repeated_title", subject))
            if not cards.isdisjoint(section.member_ids):
                found.add(("section_with_cards", subject))
            if not notes.isdisjoint(section.member_ids):
                found.add(("section_with_notes", subject))
    return found


# --- Instance pointers ------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Pointer:
    instance_digest: str
    graph_id: str
    call_path: tuple[str, ...]
    node_id: str


#: Per Graph, its node ids; a call node maps to the Graph it calls.
CallMap = dict[str, dict[str, str | None]]


def call_map(project: StoredProject) -> CallMap:
    return {
        graph.id: {
            node.id: node.operator_id if node.kind == "call" else None
            for node in graph.document.nodes
        }
        for graph in project.graphs
    }


def pointer_roots(calls: CallMap, pointer: Pointer) -> int:
    """How many Graphs the pointer's call path could start from.

    A pointer names the Graph its node sits in and the call nodes passed on the
    way, but not the Graph the Run started from. Two roots reaching the same
    place through call nodes with the same id share one pointer row.
    """
    if pointer.node_id not in calls.get(pointer.graph_id, {}):
        return 0
    if not pointer.call_path:
        return 1
    roots = 0
    for root in calls:
        current: str | None = root
        for call_id in pointer.call_path:
            current = calls.get(current, {}).get(call_id)
            if current is None:
                break
        if current == pointer.graph_id:
            roots += 1
    return roots


# --- Reading the database ---------------------------------------------------------


def _project_table(name: str, *columns: sa.ColumnClause[Any]) -> sa.TableClause:
    return sa.table(
        name,
        sa.column("workspace_id", sa.Uuid()),
        sa.column("project_id", sa.Uuid()),
        *columns,
    )


PROJECTS = sa.table(
    "projects", sa.column("workspace_id", sa.Uuid()), sa.column("id", sa.Uuid())
)
HEADS = _project_table("project_heads", sa.column("document", sa.JSON()))
CHECKPOINTS = _project_table(
    "project_checkpoints",
    sa.column("revision", sa.Integer()),
    sa.column("document", sa.JSON()),
)
POINTERS = _project_table(
    "instance_pointers",
    sa.column("instance_digest", sa.String()),
    sa.column("graph_id", sa.String()),
    sa.column("call_path", sa.JSON()),
    sa.column("node_id", sa.String()),
)
HISTORY = _project_table(
    "instance_result_history", sa.column("instance_digest", sa.String())
)
RUNS = _project_table(
    "project_runs",
    sa.column("graph_id", sa.String()),
    sa.column("targets", sa.JSON()),
)
NODE_TABLES = tuple(
    _project_table(
        name,
        sa.column("graph_id", sa.String()),
        sa.column("node_id", sa.String()),
    )
    for name in ("output_checks", "node_shared_credential_bindings")
)


def read_only_url(database_url: str) -> URL:
    """The URL with the async driver the project ships, opened for reading only."""
    try:
        url = make_url(database_url)
    except (ArgumentError, ValueError):
        raise PreflightError("The database URL is not valid") from None
    backend = url.get_backend_name()
    if backend in ("postgresql", "postgres"):
        return url.set(drivername="postgresql+asyncpg")
    if backend != "sqlite":
        raise PreflightError("Only SQLite and PostgreSQL databases are supported")
    if url.query or not url.database or url.database == ":memory:":
        raise PreflightError("A SQLite URL must name a plain database file")
    path = Path(url.database).expanduser().resolve()
    if not path.is_file():
        raise PreflightError(f"No database file at {path}")
    return url.set(
        drivername="sqlite+aiosqlite",
        database=f"file:{quote(str(path))}",
        query={"mode": "ro", "uri": "true"},
    )


def _of_project(
    table: sa.TableClause, workspace_id: UUID, project_id: UUID
) -> sa.ColumnElement[bool]:
    return sa.and_(
        table.c.workspace_id == workspace_id, table.c.project_id == project_id
    )


async def _checkpoints(
    connection: AsyncConnection, workspace_id: UUID, project_id: UUID
) -> AsyncIterator[tuple[int, object]]:
    """Checkpoints newest first, in pages so a long history never sits in memory."""
    page = (
        sa.select(CHECKPOINTS.c.revision, CHECKPOINTS.c.document)
        .where(_of_project(CHECKPOINTS, workspace_id, project_id))
        .order_by(CHECKPOINTS.c.revision.desc())
        .limit(CHECKPOINT_PAGE_SIZE)
    )
    query = page
    while rows := (await connection.execute(query)).all():
        for row in rows:
            yield cast(int, row.revision), cast(object, row.document)
        query = page.where(CHECKPOINTS.c.revision < rows[-1].revision)


async def _pointers(
    connection: AsyncConnection, workspace_id: UUID, project_id: UUID
) -> list[Pointer]:
    rows = await connection.execute(
        sa.select(
            POINTERS.c.instance_digest,
            POINTERS.c.graph_id,
            POINTERS.c.call_path,
            POINTERS.c.node_id,
        )
        .where(_of_project(POINTERS, workspace_id, project_id))
        .order_by(POINTERS.c.instance_digest)
    )
    return [
        Pointer(
            instance_digest=cast(str, row.instance_digest),
            graph_id=cast(str, row.graph_id),
            call_path=tuple(CALL_PATH.validate_python(row.call_path)),
            node_id=cast(str, row.node_id),
        )
        for row in rows
    ]


async def _nodes_named_by_tables(
    connection: AsyncConnection, workspace_id: UUID, project_id: UUID
) -> set[tuple[str, str]]:
    """``(node id, graph id)`` pairs the Run, check and credential tables name."""
    named: set[tuple[str, str]] = set()
    for table in NODE_TABLES:
        rows = await connection.execute(
            sa.select(table.c.node_id, table.c.graph_id)
            .where(_of_project(table, workspace_id, project_id))
            .distinct()
        )
        named.update((cast(str, row.node_id), cast(str, row.graph_id)) for row in rows)
    runs = await connection.execute(
        sa.select(RUNS.c.graph_id, RUNS.c.targets).where(
            _of_project(RUNS, workspace_id, project_id)
        )
    )
    for row in runs:
        for target in RUN_TARGETS.validate_python(row.targets):
            # Only the first step of the path sits in the Graph the Run names.
            node_id = target.call_path[0] if target.call_path else target.node_id
            named.add((node_id, cast(str, row.graph_id)))
    return named


# --- One Project ------------------------------------------------------------------


@dataclass
class ProjectAudit:
    """What the head, the checkpoints and the tables of one Project add up to."""

    project_id: UUID
    graphs: int = 0
    most_graphs: int = 0
    views: int = 0
    most_views: int = 0
    checkpoints: int = 0
    owners: defaultdict[tuple[IdCategory, str], set[str]] = field(
        default_factory=lambda: defaultdict(set)
    )
    head_owners: defaultdict[tuple[IdCategory, str], set[str]] = field(
        default_factory=lambda: defaultdict(set)
    )
    head_findings: set[tuple[FindingKind, str]] = field(
        default_factory=set[tuple[FindingKind, str]]
    )
    checkpoint_findings: Counter[tuple[FindingKind, str]] = field(
        default_factory=Counter[tuple[FindingKind, str]]
    )

    def add_head(self, raw: object) -> CallMap:
        try:
            project = StoredProject.model_validate(raw)
        except ValidationError:
            self.head_findings.add(("unreadable_document", "head"))
            return {}
        self._add_document(project)
        self.graphs = self.most_graphs
        self.views = self.most_views
        for category, entity_id, graph_id in document_ids(project):
            self.head_owners[(category, entity_id)].add(graph_id)
        self.head_findings = document_findings(project)
        return call_map(project)

    def add_checkpoint(self, revision: int, raw: object) -> CallMap:
        self.checkpoints += 1
        try:
            project = StoredProject.model_validate(raw)
        except ValidationError:
            subject = f"checkpoint {revision}"
            self.checkpoint_findings[("unreadable_document", subject)] += 1
            return {}
        self._add_document(project)
        self.checkpoint_findings.update(document_findings(project))
        return call_map(project)

    def _add_document(self, project: StoredProject) -> None:
        views = sum(len(graph.document.presentation.views) for graph in project.graphs)
        self.most_graphs = max(self.most_graphs, len(project.graphs))
        self.most_views = max(self.most_views, views)
        for category, entity_id, graph_id in document_ids(project):
            self.owners[(category, entity_id)].add(graph_id)

    def summary(self) -> ProjectSummary:
        return ProjectSummary(
            project_id=self.project_id,
            graphs=self.graphs,
            most_graphs=self.most_graphs,
            views=self.views,
            most_views=self.most_views,
            checkpoints=self.checkpoints,
        )

    def collisions(self) -> list[IdCollision]:
        return [
            IdCollision(
                project_id=self.project_id,
                category=category,
                id=entity_id,
                graph_ids=sorted(graph_ids),
                in_head=len(self.head_owners.get((category, entity_id), ())) > 1,
            )
            for (category, entity_id), graph_ids in sorted(self.owners.items())
            if len(graph_ids) > 1
        ]

    def findings(self) -> list[Finding]:
        keys = self.head_findings | set(self.checkpoint_findings)
        return [
            Finding(
                project_id=self.project_id,
                kind=kind,
                subject=subject,
                in_head=(kind, subject) in self.head_findings,
                checkpoints=self.checkpoint_findings[(kind, subject)],
            )
            for kind, subject in sorted(keys)
        ]


async def _audit_project(
    connection: AsyncConnection,
    report: PreflightReport,
    workspace_id: UUID,
    project_id: UUID,
) -> None:
    audit = ProjectAudit(project_id)
    pointers = await _pointers(connection, workspace_id, project_id)
    for pointer in pointers:
        audit.owners[("nodes", pointer.node_id)].add(pointer.graph_id)
    for node_id, graph_id in await _nodes_named_by_tables(
        connection, workspace_id, project_id
    ):
        audit.owners[("nodes", node_id)].add(graph_id)

    def settle(calls: CallMap, waiting: list[Pointer], *, head: bool) -> list[Pointer]:
        """Place the pointers this document explains; return the others."""
        unplaced: list[Pointer] = []
        for pointer in waiting:
            roots = pointer_roots(calls, pointer)
            if roots == 0:
                unplaced.append(pointer)
                continue
            if head:
                report.pointers.in_head += 1
            else:
                report.pointers.only_in_checkpoints += 1
            if roots > 1:
                report.pointers.ambiguous += 1
                report.pointers.issues.append(
                    _pointer_issue(project_id, "ambiguous", pointer)
                )
        return unplaced

    head = await connection.scalar(
        sa.select(HEADS.c.document).where(_of_project(HEADS, workspace_id, project_id))
    )
    if head is not None:
        pointers = settle(audit.add_head(head), pointers, head=True)
    async for revision, document in _checkpoints(connection, workspace_id, project_id):
        calls = audit.add_checkpoint(revision, document)
        pointers = settle(calls, pointers, head=False)
    report.pointers.orphaned += len(pointers)
    report.pointers.issues.extend(
        _pointer_issue(project_id, "orphaned", pointer) for pointer in pointers
    )

    report.projects.append(audit.summary())
    report.id_collisions.extend(audit.collisions())
    report.findings.extend(audit.findings())


def _pointer_issue(
    project_id: UUID, kind: Literal["ambiguous", "orphaned"], pointer: Pointer
) -> PointerIssue:
    return PointerIssue(
        project_id=project_id,
        kind=kind,
        instance_digest=pointer.instance_digest,
        graph_id=pointer.graph_id,
        call_path=list(pointer.call_path),
        node_id=pointer.node_id,
    )


async def _orphaned_history(connection: AsyncConnection) -> list[OrphanedHistory]:
    """History rows whose instance has no pointer, so nothing says which node it was."""
    pointer = sa.and_(
        POINTERS.c.workspace_id == HISTORY.c.workspace_id,
        POINTERS.c.instance_digest == HISTORY.c.instance_digest,
    )
    rows = await connection.execute(
        sa.select(HISTORY.c.project_id, sa.func.count().label("orphans"))
        .where(~sa.exists().where(pointer))
        .group_by(HISTORY.c.project_id)
        .order_by(HISTORY.c.project_id)
    )
    return [
        OrphanedHistory(
            project_id=cast(UUID, row.project_id), rows=cast(int, row.orphans)
        )
        for row in rows
    ]


async def _table_rows(connection: AsyncConnection) -> dict[str, int | None]:
    present = await connection.run_sync(
        lambda sync: set(sa.inspect(sync).get_table_names())
    )
    counts: dict[str, int | None] = {}
    for name in COUNTED_TABLES:
        if name not in present:
            counts[name] = None
            continue
        query = sa.select(sa.func.count()).select_from(sa.table(name))
        counts[name] = await connection.scalar(query)
    return counts


async def inspect_database(database_url: str) -> PreflightReport:
    url = read_only_url(database_url)
    shown = make_url(database_url).render_as_string(hide_password=True)
    report = PreflightReport(database=shown)
    engine = create_async_engine(url)
    try:
        async with engine.connect() as connection:
            if url.get_backend_name() == "sqlite":
                # One snapshot for the whole report; the driver opens none for reads.
                await connection.exec_driver_sql("BEGIN")
            else:
                await connection.execution_options(
                    isolation_level="REPEATABLE READ", postgresql_readonly=True
                )
            projects = await connection.execute(
                sa.select(PROJECTS.c.workspace_id, PROJECTS.c.id).order_by(
                    PROJECTS.c.id
                )
            )
            for project in projects.all():
                await _audit_project(
                    connection,
                    report,
                    cast(UUID, project.workspace_id),
                    cast(UUID, project.id),
                )
            report.orphaned_history = await _orphaned_history(connection)
            report.table_rows = await _table_rows(connection)
    finally:
        await engine.dispose()
    return report


# --- The readable summary ---------------------------------------------------------

EXAMPLES = 5


def _listed(items: Sequence[str]) -> list[str]:
    lines = [f"    {item}" for item in items[:EXAMPLES]]
    if len(items) > EXAMPLES:
        lines.append(f"    … and {len(items) - EXAMPLES} more (see --json)")
    return lines


def render(report: PreflightReport) -> str:
    projects = report.projects
    several = [project for project in projects if project.graphs > 1]
    once_several = [
        project
        for project in projects
        if project.graphs <= 1 and project.most_graphs > 1
    ]
    fullest = max((project.most_views for project in projects), default=0)
    fullest_head = max((project.views for project in projects), default=0)
    over = [project for project in projects if project.most_views > report.views_limit]

    lines = [
        f"Database: {report.database}",
        "",
        f"Projects: {len(projects)}",
        f"  with 2 or more Graphs: {len(several)}",
        f"  with 2 or more Graphs only in a checkpoint: {len(once_several)}",
        f"Checkpoints: {sum(project.checkpoints for project in projects)}",
        f"Most Views in one Project: {fullest_head} in a head, {fullest} in any "
        f"document (limit {report.views_limit})",
    ]
    if over:
        lines.append(f"  over the limit: {len(over)}")
        lines += _listed([str(project.project_id) for project in over])

    lines += ["", f"Ids shared by several Graphs: {len(report.id_collisions)}"]
    in_category = Counter(collision.category for collision in report.id_collisions)
    in_head = Counter(
        collision.category for collision in report.id_collisions if collision.in_head
    )
    for category, count in sorted(in_category.items()):
        lines.append(f"  {category}: {count} ({in_head[category]} in a head)")

    lines += ["", "Special cases"]
    for kind, title in FINDING_TITLES.items():
        found = [finding for finding in report.findings if finding.kind == kind]
        heads = sum(finding.in_head for finding in found)
        lines.append(f"  {title}: {len(found)} ({heads} in a head)")
        lines += _listed([f"{item.project_id} {item.subject}" for item in found])

    pointers = report.pointers
    lines += [
        "",
        "Instance pointers",
        f"  found in the head: {pointers.in_head}",
        f"  found only in a checkpoint: {pointers.only_in_checkpoints}",
        f"  ambiguous call path: {pointers.ambiguous}",
        f"  orphaned: {pointers.orphaned}",
        "Result history without a pointer: "
        f"{sum(orphan.rows for orphan in report.orphaned_history)}",
        "",
        "Rows",
    ]
    for name, count in report.table_rows.items():
        lines.append(f"  {name}: {'no such table' if count is None else count}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Report what the single-canvas migration will meet in a database. "
        "Never writes."
    )
    parser.add_argument(
        "--database-url",
        default=os.environ.get("GRAFY_DATABASE_URL"),
        help="SQLite or PostgreSQL URL (default: GRAFY_DATABASE_URL)",
    )
    parser.add_argument(
        "--json", action="store_true", help="Print the whole report as JSON"
    )
    args = parser.parse_args(argv)
    database_url: str | None = args.database_url
    if not database_url:
        parser.error("give --database-url or set GRAFY_DATABASE_URL")

    try:
        report = asyncio.run(inspect_database(database_url))
    except PreflightError as exc:
        print(f"preflight: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:
        # The driver raises its own errors here, and any message can quote the
        # URL with its password or stored content. The type says enough.
        print(
            f"preflight: Could not read the database ({type(exc).__name__})",
            file=sys.stderr,
        )
        return 1
    print(report.model_dump_json(indent=2) if args.json else render(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
