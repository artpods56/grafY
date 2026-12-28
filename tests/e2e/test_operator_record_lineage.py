"""Operator record lineage (ADR 0031, Phase 2A).

Instrumented operators register port-relative lineage via
``context.record_lineage(...)``. These tests pin that registration directly on
the operator classes, and then run a production-shaped pipeline through
``NodeRuntime`` (filter -> collect -> match -> apply_decisions -> to_features
-> to_table) to prove the persisted sidecars resolve a pin on
``gis.table.to_features`` all the way back to the source ``TiffRecognizedText``
region through ``resolve_lineage``.
"""

from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NoConfig,
)
from grafy_core.contracts.ocr import (
    TextReading,
    TiffRecognizedRegion,
    TiffRecognizedText,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.artifacts.lineage import (
    ExplicitLineageMapping,
    IdentityLineageMapping,
    ItemLocator,
    LineageArtifactNode,
    PortExplicitLineage,
    PortIdentityLineage,
    RecordLineageDocument,
    extract_artifact_provenance_parents,
    load_record_lineage,
    parse_record_lineage_descriptor,
    resolve_lineage,
)
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes.ports import Ref
from grafy_core.nodes import Node
from grafy_core.plugins import PluginRegistry
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import (
    ArtifactWriteContext,
    OutputPersister,
    PersistedNodeOutput,
)
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
    TableColumn,
    TableValueType,
)
from grafy_core.raster.windows import TiffPixelWindow
from grafy_storage import LocalFileObjectStore

from grafy_plugin_gis.artifacts import GEO_FEATURE_COLLECTION
from grafy_plugin_gis.features.from_table import (
    TableToGeoFeaturesConfig,
    TableToGeoFeaturesInput,
    TableToGeoFeaturesNode,
    table_to_geo_features,
)
from grafy_plugin_gis.features.to_table import (
    GeoFeaturesToTableConfig,
    GeoFeaturesToTableInput,
    GeoFeaturesToTableNode,
    geo_features_to_table,
)
from grafy_plugin_gis.plugin import GIS
from grafy_plugin_map_toponyms.places.collect_places import (
    CollectMapPlacesInput,
    CollectMapPlacesNode,
)
from grafy_plugin_map_toponyms.places.match_places import (
    MatchPlacesConfig,
    MatchPlacesInput,
    MatchPlacesNode,
)
from grafy_plugin_map_toponyms.places.places_table import (
    PlacesTableInput,
    PlacesTableNode,
)
from grafy_plugin_map_toponyms.plugin import MAP_TOPONYMS
from grafy_plugin_map_toponyms.recognition.filter_readings import (
    FilterReadingsConfig,
    FilterReadingsInput,
    FilterReadingsNode,
)
from grafy_plugin_map_toponyms.transliteration import (
    TransliterateCyrillicNode,
    TransliterateConfig,
    TransliterateInput,
)
from grafy_workbench.table.concat import (
    ConcatTablesConfig,
    ConcatTablesInput,
    ConcatTablesNode,
)
from grafy_workbench.table.decisions import (
    DECISION_KEY_COL,
    DECISION_STATUS_COL,
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ReviewEvidence,
)
from grafy_workbench.table.join_tables import JoinTablesNode
from grafy_workbench.table.plugin import TABLES

WORKSPACE_ID = UUID("00000000-0000-4000-8000-000000000aa1")
OCR_TEXT_KEY = ArtifactTypeKey("ocr.tiff_recognized_text", 1)


def _col(
    column_id: str, value_type: TableValueType = TableValueType.TEXT
) -> TableColumn:
    return TableColumn(id=column_id, title=column_id, value_type=value_type)


def _ctx() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=uuid4())


def _region(
    index: int,
    text: str | None,
    confidence: float | None,
    *,
    y: float = 0.0,
    with_reading: bool = True,
) -> TiffRecognizedRegion:
    top = y
    bottom = y + 20.0
    return TiffRecognizedRegion(
        polygon=[(0.0, top), (50.0, top), (50.0, bottom), (0.0, bottom)],
        text=None if with_reading else "detector text",
        score=0.7,
        reading=None
        if not with_reading or text is None
        else TextReading(text=text, confidence=confidence, model="test"),
    )


# --- Direct operator registrations ---


async def test_concat_records_one_identity_slice_per_nonempty_input() -> None:
    first = Table(columns=[_col("name")], rows=[{"name": "a"}, {"name": "b"}])
    empty = Table(columns=[_col("name")], rows=[])
    third = Table(columns=[_col("name")], rows=[{"name": "c"}])

    context = _ctx()
    result = await ConcatTablesNode().run(
        context,
        ConcatTablesConfig(add_source_index=True),
        ConcatTablesInput(tables=[first, empty, third]),
    )

    assert [row["source_index"] for row in result.table.rows] == [1, 1, 3]
    registration = context.output_lineage["table"]
    assert registration.output_kind == "row"
    assert registration.mappings == (
        PortIdentityLineage(
            input_port="tables",
            input_index=0,
            item_kind="row",
            output_offset=0,
            source_offset=0,
            count=2,
        ),
        PortIdentityLineage(
            input_port="tables",
            input_index=2,
            item_kind="row",
            output_offset=2,
            source_offset=0,
            count=1,
        ),
    )


async def test_transliterate_records_identity_lineage() -> None:
    table = Table(
        columns=[_col("name")], rows=[{"name": "Корма"}, {"name": "Городище"}]
    )

    context = _ctx()
    result = await TransliterateCyrillicNode().run(
        context, TransliterateConfig(), TransliterateInput(table=table)
    )

    assert [row["name_latin"] for row in result.table.rows] == [
        "Korma",
        "Gorodishche",
    ]
    registration = context.output_lineage["table"]
    assert registration.output_kind == "row"
    assert registration.mappings == (
        PortIdentityLineage(input_port="table", item_kind="row", count=2),
    )


async def test_filter_readings_records_explicit_region_pairs() -> None:
    regions = [
        _region(0, None, None, with_reading=False),  # dropped: no reading
        _region(1, "Городище", 0.9),  # kept
        _region(2, "ab", 0.9),  # dropped: too few letters
        _region(3, "Корма", 0.8),  # kept
    ]
    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    recognized = TiffRecognizedText(
        source=source,
        window=TiffPixelWindow(page=0, col=0, row=0, width=200, height=200),
        regions=regions,
    )

    context = _ctx()
    result = await FilterReadingsNode().run(
        context, FilterReadingsConfig(), FilterReadingsInput(text=recognized)
    )

    assert [r.reading.text for r in result.text.regions if r.reading] == [
        "Городище",
        "Корма",
    ]
    registration = context.output_lineage["text"]
    assert registration.output_kind == "region"
    assert registration.mappings == (
        PortExplicitLineage(
            input_port="text", item_kind="region", pairs=((0, 1), (1, 3))
        ),
    )


async def test_places_table_keeps_region_pairs_across_the_sort() -> None:
    # Input order is Корма first (low on the page), Городище second (top);
    # the output sorts by y, so the pairs must swap with the rows.
    regions = [
        _region(0, "Корма", 0.8, y=100.0),
        _region(1, "Городище", 0.9, y=0.0),
    ]
    source = Ref[TiffFile](
        artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
    )
    recognized = TiffRecognizedText(
        source=source,
        window=TiffPixelWindow(page=0, col=0, row=0, width=200, height=200),
        regions=regions,
    )

    context = _ctx()
    result = await PlacesTableNode().run(
        context, NoConfig(), PlacesTableInput(text=recognized)
    )

    assert [row["name"] for row in result.places.rows] == ["Городище", "Корма"]
    registration = context.output_lineage["places"]
    assert registration.output_kind == "row"
    assert registration.mappings == (
        PortExplicitLineage(
            input_port="text", item_kind="region", pairs=((0, 1), (1, 0))
        ),
    )


async def test_collect_map_places_shifts_each_sheet_by_its_row_offset() -> None:
    def recognized(regions: list[TiffRecognizedRegion]) -> TiffRecognizedText:
        return TiffRecognizedText(
            source=Ref[TiffFile](
                artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1
            ),
            window=TiffPixelWindow(page=0, col=0, row=0, width=200, height=200),
            regions=regions,
        )

    sheet_a = recognized(
        [_region(0, "Городище", 0.9), _region(1, "Корма", 0.8, y=100.0)]
    )
    sheet_b = recognized(
        [_region(0, "Кричевъ", 0.9), _region(1, "Рясна", 0.8, y=100.0)]
    )

    context = _ctx()
    result = await CollectMapPlacesNode().run(
        context, NoConfig(), CollectMapPlacesInput(readings=[sheet_a, sheet_b])
    )

    assert [row["name"] for row in result.places.rows] == [
        "Городище",
        "Корма",
        "Кричевъ",
        "Рясна",
    ]
    registration = context.output_lineage["places"]
    assert registration.output_kind == "row"
    first, second = registration.mappings
    assert isinstance(first, PortExplicitLineage)
    assert isinstance(second, PortExplicitLineage)
    assert first.input_port == "readings"
    assert first.input_index == 0
    assert first.item_kind == "region"
    assert first.pairs == ((0, 0), (1, 1))
    assert second.input_index == 1
    assert second.pairs == ((2, 0), (3, 1))


async def test_match_places_tracks_reference_and_candidate_rows_across_sort() -> None:
    reference = Table(
        columns=[_col("record_key"), _col("seat_name")],
        rows=[
            {"record_key": "r1", "seat_name": "Городище"},
            {"record_key": "r2", "seat_name": "Городище"},
            {"record_key": "r3", "seat_name": "Несуществующее"},
        ],
    )
    candidates = Table(
        columns=[_col("name")],
        rows=[{"name": "Городище"}, {"name": "Корма"}],
    )

    context = _ctx()
    result = await MatchPlacesNode().run(
        context,
        MatchPlacesConfig(sort_by="score_desc"),
        MatchPlacesInput(reference=reference, candidates=candidates),
    )

    rows = result.matched.rows
    assert [row["match_status"] for row in rows] == [
        "matched",
        "matched",
        "unmatched",
    ]
    assert [row["record_key"] for row in rows] == ["r1", "r2", "r3"]
    registration = context.output_lineage["matched"]
    assert registration.output_kind == "row"
    reference_mapping, candidate_mapping = registration.mappings
    assert isinstance(reference_mapping, PortExplicitLineage)
    assert isinstance(candidate_mapping, PortExplicitLineage)
    assert reference_mapping.input_port == "reference"
    assert reference_mapping.role == "reference"
    # Both identical Городище rows land on output rows 0 and 1 after the sort.
    assert reference_mapping.pairs == ((0, 0), (1, 1), (2, 2))
    assert candidate_mapping.input_port == "candidates"
    assert candidate_mapping.role == "candidate"
    # Both matches picked candidate row 0; the unmatched row has no candidate.
    assert candidate_mapping.pairs == ((0, 0), (1, 0))


async def test_apply_decisions_records_both_output_ports_and_dropped_rows() -> None:
    items = Table(
        columns=[_col("record_key"), _col("name")],
        rows=[
            {"record_key": "r1", "name": "A"},
            {"record_key": "r2", "name": "B"},
            {"record_key": "r3", "name": "C"},
        ],
    )
    config = ApplyTableDecisionsConfig(key_column="record_key", drop_rejected=True)
    evidence = ReviewEvidence(config, items)
    decisions = Table(
        columns=[
            _col(DECISION_KEY_COL),
            _col(DECISION_STATUS_COL),
            _col("based_on_hash"),
        ],
        rows=[
            {
                DECISION_KEY_COL: "r1",
                DECISION_STATUS_COL: "approved",
                "based_on_hash": evidence.snapshot("r1"),
            },
            {
                DECISION_KEY_COL: "r2",
                DECISION_STATUS_COL: "rejected",
                "based_on_hash": evidence.snapshot("r2"),
            },
        ],
    )

    context = _ctx()
    result = await ApplyTableDecisionsNode().run(
        context,
        config,
        ApplyTableDecisionsInput(items=items, decisions=decisions),
    )

    assert [row["record_key"] for row in result.resolved.rows] == ["r1", "r3"]
    assert [row[DECISION_STATUS_COL] for row in result.resolved.rows] == [
        "approved",
        "pending",
    ]
    assert [row["record_key"] for row in result.decisions.rows] == ["r1"]

    resolved = context.output_lineage["resolved"]
    assert resolved.output_kind == "row"
    resolved_item, resolved_decision = resolved.mappings
    assert isinstance(resolved_item, PortExplicitLineage)
    assert isinstance(resolved_decision, PortExplicitLineage)
    assert resolved_item.input_port == "items"
    assert resolved_item.role == "item"
    # r2 was rejected and dropped from the resolved output.
    assert resolved_item.pairs == ((0, 0), (1, 2))
    assert resolved_decision.input_port == "decisions"
    assert resolved_decision.role == "decision"
    assert resolved_decision.pairs == ((0, 0),)

    verified = context.output_lineage["decisions"]
    assert verified.output_kind == "row"
    verified_item, verified_decision = verified.mappings
    assert isinstance(verified_item, PortExplicitLineage)
    assert isinstance(verified_decision, PortExplicitLineage)
    assert verified_item.pairs == ((0, 0),)
    assert verified_decision.pairs == ((0, 0),)


async def test_gis_nodes_record_identity_lineage() -> None:
    table = Table(
        columns=[_col("geometry_wkt"), _col("name")],
        rows=[
            {"geometry_wkt": "POINT (30.0 54.0)", "name": "A"},
            {"geometry_wkt": "POINT (31.0 53.0)", "name": "B"},
        ],
    )

    context = _ctx()
    features = await TableToGeoFeaturesNode().run(
        context,
        TableToGeoFeaturesConfig(
            geometry_column="geometry_wkt", source_crs="EPSG:4326"
        ),
        TableToGeoFeaturesInput(table=table),
    )
    assert len(features.features.features) == 2
    features_registration = context.output_lineage["features"]
    assert features_registration.output_kind == "feature"
    assert features_registration.mappings == (
        PortIdentityLineage(input_port="table", item_kind="row", count=2),
    )

    context = _ctx()
    back = await GeoFeaturesToTableNode().run(
        context,
        GeoFeaturesToTableConfig(),
        GeoFeaturesToTableInput(features=features.features),
    )
    assert len(back.table.rows) == 2
    table_registration = context.output_lineage["table"]
    assert table_registration.output_kind == "row"
    assert table_registration.mappings == (
        PortIdentityLineage(input_port="features", item_kind="feature", count=2),
    )

    # The direct-call wrappers still work for tests that call them as functions.
    direct = await table_to_geo_features(
        TableToGeoFeaturesConfig(
            geometry_column="geometry_wkt", source_crs="EPSG:4326"
        ),
        TableToGeoFeaturesInput(table=table),
    )
    assert len(direct.features.features) == 2
    round_trip = await geo_features_to_table(
        GeoFeaturesToTableConfig(), GeoFeaturesToTableInput(features=direct.features)
    )
    assert len(round_trip.table.rows) == 2


# --- End to end through NodeRuntime, persisted sidecars, resolve_lineage ---


class _Harness:
    def __init__(self, tmp_path: Path) -> None:
        registry = PluginRegistry()
        registry.install(TABLES)
        registry.install(MAP_TOPONYMS)
        registry.install(GIS)
        registry.freeze()
        self.uow = InMemoryUnitOfWork()
        self.storage = LocalFileObjectStore(tmp_path / "objects")
        self.values = ArtifactValues(
            registry.artifacts,
            uow=self.uow,
            storage=self.storage,
            bucket="artifacts",
            storage_backend="local",
        )
        self.runtime = NodeRuntime(
            materializer=InputMaterializer(self.values),
            persister=OutputPersister(self.values),
        )

    async def seed(
        self, key: ArtifactTypeKey, value: object, node_id: str
    ) -> ArtifactRef:
        return await self.values.write(
            key,
            value,
            ArtifactWriteContext(
                node_context=NodeExecutionContext(
                    workspace_id=WORKSPACE_ID, node_id=node_id
                ),
                provenance=MaterializationProvenance(refs_by_input={}),
            ),
        )

    async def run(
        self,
        node: Node[Any, Any, Any],
        node_id: str,
        inputs: dict[str, object],
        config: dict[str, object] | None = None,
    ) -> PersistedNodeOutput:
        result = await self.runtime.run_node(
            node,
            NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id=node_id),
            inputs,
            config,
        )
        assert isinstance(result, PersistedNodeOutput)
        return result

    async def lineage_document(self, ref: ArtifactRef) -> RecordLineageDocument | None:
        async with self.uow as entered:
            row = await entered.artifacts.get(WORKSPACE_ID, ref.artifact_id)
        assert row is not None
        return await load_record_lineage(row, self.storage)

    async def graph_node(self, ref: ArtifactRef) -> LineageArtifactNode:
        async with self.uow as entered:
            row = await entered.artifacts.get(WORKSPACE_ID, ref.artifact_id)
        assert row is not None
        descriptor = parse_record_lineage_descriptor(row.metadata)
        document = await load_record_lineage(row, self.storage)
        if document is None:
            assert descriptor is None
        else:
            assert descriptor is not None
            assert descriptor.output_kind == document.output_kind
        return LineageArtifactNode(
            artifact_id=ref.artifact_id,
            artifact_type=ref.artifact_type,
            schema_version=ref.schema_version,
            parent_edges=tuple(extract_artifact_provenance_parents(row.metadata)),
            record_lineage=document,
        )


def _recognized(
    artifact_id: UUID, regions: list[TiffRecognizedRegion]
) -> TiffRecognizedText:
    return TiffRecognizedText(
        source=Ref[TiffFile](
            artifact_id=artifact_id, artifact_type="file.tiff", schema_version=1
        ),
        window=TiffPixelWindow(page=0, col=0, row=0, width=200, height=200),
        regions=regions,
    )


def _ref(output: PersistedNodeOutput, port: str) -> ArtifactRef:
    value = output[port]
    assert isinstance(value, ArtifactRef)
    return value


@pytest.mark.asyncio
async def test_curated_crosswalk_connects_only_the_declared_pairs(
    tmp_path: Path,
) -> None:
    harness = _Harness(tmp_path)
    register = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[_col("district"), _col("name")],
            rows=[
                {"district": "E", "name": "Mill"},
                {"district": "W", "name": "Mill"},
            ],
        ),
        "register",
    )
    crosswalk = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[_col("area"), _col("place"), _col("ref")],
            rows=[
                {"area": "W", "place": "Mill", "ref": "b"},
                {"area": "E", "place": "Mill", "ref": "a"},
                {"area": "E", "place": "Mill", "ref": "c"},
            ],
        ),
        "curated",
    )
    gazetteer = await harness.seed(
        TABLE_DATA.key,
        Table(columns=[_col("id")], rows=[{"id": "c"}, {"id": "b"}, {"id": "a"}]),
        "gazetteer",
    )

    left = await harness.run(
        JoinTablesNode(),
        "register-links",
        {"left": register, "right": crosswalk},
        {
            "how": "links_only",
            "keys": [
                {"left": "name", "right": "place"},
                {"left": "district", "right": "area"},
            ],
        },
    )
    right = await harness.run(
        JoinTablesNode(),
        "gazetteer-links",
        {"left": crosswalk, "right": gazetteer},
        {"how": "links_only", "keys": [{"left": "ref", "right": "id"}]},
    )
    refs = (register, crosswalk, gazetteer, _ref(left, "table"), _ref(right, "table"))
    nodes = {ref.artifact_id: await harness.graph_node(ref) for ref in refs}
    forward = resolve_lineage(
        nodes,
        source_artifact_id=register.artifact_id,
        items=[ItemLocator(kind="row", index=0)],
        target_artifact_ids=[gazetteer.artifact_id],
    )[gazetteer.artifact_id]

    assert forward.relationship == "linked"
    assert {item.locator.index for item in forward.matches} == {0, 2}

    reverse = resolve_lineage(
        nodes,
        source_artifact_id=gazetteer.artifact_id,
        items=[ItemLocator(kind="row", index=1)],
        target_artifact_ids=[register.artifact_id],
    )[register.artifact_id]

    assert reverse.relationship == "linked"
    assert [item.locator.index for item in reverse.matches] == [1]


@pytest.mark.asyncio
async def test_pipeline_persists_lineage_and_resolves_a_pin_to_the_source_region(
    tmp_path: Path,
) -> None:
    harness = _Harness(tmp_path)

    # Sheet A: only regions 0 (Корма, low on the page) and 4 (Городище, top) survive
    # filtering, so the places sort swaps them relative to the region order.
    tiff_a = await harness.seed(
        OCR_TEXT_KEY,
        _recognized(
            uuid4(),
            [
                _region(0, "Корма", 0.8, y=100.0),
                _region(1, None, None, with_reading=False),
                _region(2, "ab", 0.9),
                _region(3, "Городище", 0.1),
                _region(4, "Городище", 0.9, y=0.0),
            ],
        ),
        "seed-tiff-a",
    )
    tiff_b = await harness.seed(
        OCR_TEXT_KEY,
        _recognized(
            uuid4(),
            [
                _region(0, "Городище", 0.85, y=5.0),
                _region(1, "Кричевъ", 0.9, y=50.0),
            ],
        ),
        "seed-tiff-b",
    )

    filtered_a_ref = _ref(
        await harness.run(FilterReadingsNode(), "filter-a", {"text": tiff_a}), "text"
    )
    filtered_b_ref = _ref(
        await harness.run(FilterReadingsNode(), "filter-b", {"text": tiff_b}), "text"
    )
    places_a_ref = _ref(
        await harness.run(PlacesTableNode(), "places-a", {"text": filtered_a_ref}),
        "places",
    )
    collect_ref = _ref(
        await harness.run(
            CollectMapPlacesNode(),
            "collect",
            {"readings": [filtered_a_ref, filtered_b_ref]},
        ),
        "places",
    )

    # table.concat + table.transliterate_cyrillic through the runtime.
    extra_a = await harness.seed(
        TABLE_DATA.key,
        Table(columns=[_col("name")], rows=[{"name": "Корма"}]),
        "seed-extra-a",
    )
    extra_b = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[_col("name")],
            rows=[{"name": "Кричевъ"}, {"name": "Городище"}],
        ),
        "seed-extra-b",
    )
    concat_ref = _ref(
        await harness.run(
            ConcatTablesNode(),
            "concat",
            {
                "tables": ArtifactRefSequence.from_key(
                    key=TABLE_DATA.key, item_refs=[extra_a, extra_b]
                )
            },
        ),
        "table",
    )
    translit_ref = _ref(
        await harness.run(
            TransliterateCyrillicNode(), "translit", {"table": concat_ref}
        ),
        "table",
    )

    register = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[_col("record_key"), _col("seat_name"), _col("geometry_wkt")],
            rows=[
                {
                    "record_key": "r1",
                    "seat_name": "Городище",
                    "geometry_wkt": "POINT (30.0 54.0)",
                },
                {
                    "record_key": "r2",
                    "seat_name": "Городище",
                    "geometry_wkt": "POINT (31.0 53.0)",
                },
            ],
        ),
        "seed-register",
    )
    match = await harness.run(
        MatchPlacesNode(),
        "match",
        {"reference": register, "candidates": collect_ref},
        {"sort_by": "score_desc"},
    )
    matched_ref = _ref(match, "matched")
    alternatives_ref = _ref(match, "alternatives")
    matched = await harness.values.resolve(matched_ref, WORKSPACE_ID)
    assert isinstance(matched, Table)
    evidence = ReviewEvidence(
        ApplyTableDecisionsConfig(key_column="record_key"), matched
    )
    decisions = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[
                _col(DECISION_KEY_COL),
                _col(DECISION_STATUS_COL),
                _col("based_on_hash"),
            ],
            rows=[
                {
                    DECISION_KEY_COL: "r1",
                    DECISION_STATUS_COL: "approved",
                    "based_on_hash": evidence.snapshot("r1"),
                },
                {
                    DECISION_KEY_COL: "r2",
                    DECISION_STATUS_COL: "rejected",
                    "based_on_hash": evidence.snapshot("r2"),
                },
            ],
        ),
        "seed-decisions",
    )

    alternatives = await harness.values.resolve(alternatives_ref, WORKSPACE_ID)
    assert isinstance(alternatives, Table)
    choices = ReviewEvidence(
        ApplyTableDecisionsConfig(key_column="reference_id"), matched, alternatives
    )
    second = alternatives.rows[1]
    assert second["candidate_rank"] == 2
    choice = await harness.seed(
        TABLE_DATA.key,
        Table(
            columns=[
                _col(DECISION_KEY_COL),
                _col(DECISION_STATUS_COL),
                _col("picked_candidate"),
                _col("picked_candidate_source"),
                _col("based_on_hash"),
            ],
            rows=[
                {
                    DECISION_KEY_COL: second["reference_id"],
                    DECISION_STATUS_COL: "picked",
                    "picked_candidate": second["candidate_id"],
                    "picked_candidate_source": "related",
                    "based_on_hash": choices.snapshot(
                        str(second["reference_id"]), str(second["candidate_id"])
                    ),
                }
            ],
        ),
        "seed-choice",
    )
    picked = await harness.run(
        ApplyTableDecisionsNode(),
        "pick",
        {"items": matched_ref, "candidates": alternatives_ref, "decisions": choice},
        {"key_column": "reference_id"},
    )
    gold_ref = _ref(picked, "decisions")
    gold = await harness.values.resolve(gold_ref, WORKSPACE_ID)
    assert isinstance(gold, Table)
    assert [row["candidate_id"] for row in gold.rows] == [second["candidate_id"]]
    gold_doc = await harness.lineage_document(gold_ref)
    assert gold_doc is not None
    picked_mapping = gold_doc.mappings[-1]
    assert isinstance(picked_mapping, ExplicitLineageMapping)
    assert (
        gold_doc.sources[picked_mapping.source_index].artifact_id
        == alternatives_ref.artifact_id
    )
    assert picked_mapping.pairs == [(0, 1)]

    applied = await harness.run(
        ApplyTableDecisionsNode(),
        "apply",
        {"items": matched_ref, "decisions": decisions},
        {"key_column": "record_key", "drop_rejected": True},
    )
    resolved = _ref(applied, "resolved")
    verified = _ref(applied, "decisions")

    features_ref = _ref(
        await harness.run(
            TableToGeoFeaturesNode(),
            "to-features",
            {"table": resolved},
            {
                "geometry_column": "geometry_wkt",
                "source_crs": "EPSG:4326",
                "source_name": "Lineage test",
            },
        ),
        "features",
    )
    assert features_ref.artifact_type == GEO_FEATURE_COLLECTION.key.id
    back_ref = _ref(
        await harness.run(
            GeoFeaturesToTableNode(), "to-table", {"features": features_ref}
        ),
        "table",
    )

    # --- Persisted sidecars ---

    filtered_a_doc = await harness.lineage_document(filtered_a_ref)
    assert filtered_a_doc is not None
    assert filtered_a_doc.output_kind == "region"
    assert [s.artifact_id for s in filtered_a_doc.sources] == [tiff_a.artifact_id]
    mapping = filtered_a_doc.mappings[0]
    assert isinstance(mapping, ExplicitLineageMapping)
    assert mapping.pairs == [(0, 0), (1, 4)]

    places_a_doc = await harness.lineage_document(places_a_ref)
    assert places_a_doc is not None
    assert places_a_doc.output_kind == "row"
    mapping = places_a_doc.mappings[0]
    assert isinstance(mapping, ExplicitLineageMapping)
    # The (y, x, name) sort swapped the two rows; the pairs follow the rows.
    assert mapping.pairs == [(0, 1), (1, 0)]
    assert filtered_a_doc.sources[0].item_kind == "region"

    collect_doc = await harness.lineage_document(collect_ref)
    assert collect_doc is not None
    assert [s.artifact_id for s in collect_doc.sources] == [
        filtered_a_ref.artifact_id,
        filtered_b_ref.artifact_id,
    ]
    assert collect_doc.sources[0].input_port == "readings"
    sheet_a_mapping, sheet_b_mapping = collect_doc.mappings
    assert isinstance(sheet_a_mapping, ExplicitLineageMapping)
    assert isinstance(sheet_b_mapping, ExplicitLineageMapping)
    assert sheet_a_mapping.source_index == 0
    assert sheet_a_mapping.pairs == [(0, 1), (1, 0)]
    assert sheet_b_mapping.source_index == 1
    assert sheet_b_mapping.pairs == [(2, 0), (3, 1)]

    concat_doc = await harness.lineage_document(concat_ref)
    assert concat_doc is not None
    assert [s.artifact_id for s in concat_doc.sources] == [
        extra_a.artifact_id,
        extra_b.artifact_id,
    ]
    assert concat_doc.mappings == [
        IdentityLineageMapping(
            source_index=0, output_offset=0, source_offset=0, count=1
        ),
        IdentityLineageMapping(
            source_index=1, output_offset=1, source_offset=0, count=2
        ),
    ]

    translit_doc = await harness.lineage_document(translit_ref)
    assert translit_doc is not None
    assert translit_doc.mappings == [IdentityLineageMapping(source_index=0, count=3)]
    assert translit_doc.sources[0].artifact_id == concat_ref.artifact_id

    matched_doc = await harness.lineage_document(matched_ref)
    assert matched_doc is not None
    assert {s.input_port: s.artifact_id for s in matched_doc.sources} == {
        "reference": register.artifact_id,
        "candidates": collect_ref.artifact_id,
    }
    ref_mapping = next(m for m in matched_doc.mappings if m.source_index == 0)
    cand_mapping = next(m for m in matched_doc.mappings if m.source_index == 1)
    assert isinstance(ref_mapping, ExplicitLineageMapping)
    assert isinstance(cand_mapping, ExplicitLineageMapping)
    assert ref_mapping.role == "reference"
    assert ref_mapping.pairs == [(0, 0), (1, 1)]
    assert cand_mapping.role == "candidate"
    assert cand_mapping.pairs == [(0, 0), (1, 0)]

    resolved_doc = await harness.lineage_document(resolved)
    assert resolved_doc is not None
    assert {s.input_port: s.artifact_id for s in resolved_doc.sources} == {
        "items": matched_ref.artifact_id,
        "decisions": decisions.artifact_id,
    }
    item_mapping = next(m for m in resolved_doc.mappings if m.role == "item")
    decision_mapping = next(m for m in resolved_doc.mappings if m.role == "decision")
    assert isinstance(item_mapping, ExplicitLineageMapping)
    assert isinstance(decision_mapping, ExplicitLineageMapping)
    # r2 was rejected and dropped, so resolved holds only matched row 0.
    assert item_mapping.pairs == [(0, 0)]
    assert decision_mapping.pairs == [(0, 0)]

    verified_doc = await harness.lineage_document(verified)
    assert verified_doc is not None
    assert all(
        isinstance(m, ExplicitLineageMapping) and m.pairs == [(0, 0)]
        for m in verified_doc.mappings
    )

    features_doc = await harness.lineage_document(features_ref)
    assert features_doc is not None
    assert features_doc.output_kind == "feature"
    assert features_doc.sources[0].artifact_id == resolved.artifact_id
    assert features_doc.sources[0].item_kind == "row"
    assert features_doc.mappings == [IdentityLineageMapping(source_index=0, count=1)]

    back_doc = await harness.lineage_document(back_ref)
    assert back_doc is not None
    assert back_doc.output_kind == "row"
    assert back_doc.sources[0].artifact_id == features_ref.artifact_id
    assert back_doc.sources[0].item_kind == "feature"
    assert back_doc.mappings == [IdentityLineageMapping(source_index=0, count=1)]

    # --- Multi-hop resolve_lineage from the pin on to_features ---

    refs = [
        tiff_a,
        tiff_b,
        filtered_a_ref,
        filtered_b_ref,
        places_a_ref,
        collect_ref,
        register,
        decisions,
        matched_ref,
        resolved,
        verified,
        features_ref,
        back_ref,
    ]
    nodes = {ref.artifact_id: await harness.graph_node(ref) for ref in refs}

    targets = [
        resolved.artifact_id,
        matched_ref.artifact_id,
        register.artifact_id,
        collect_ref.artifact_id,
        filtered_a_ref.artifact_id,
        tiff_a.artifact_id,
        decisions.artifact_id,
    ]
    results = resolve_lineage(
        nodes,
        source_artifact_id=features_ref.artifact_id,
        items=[ItemLocator.from_key("feature", 0)],
        target_artifact_ids=targets,
    )

    def keys(artifact_id: UUID) -> list[object]:
        target = results[artifact_id]
        assert target.status == "resolved", (artifact_id, target)
        return [match.locator.key() for match in target.matches]

    # Pin on to_features -> resolved row -> matched row -> register row.
    assert keys(resolved.artifact_id) == [0]
    assert keys(matched_ref.artifact_id) == [0]
    assert keys(register.artifact_id) == [0]
    # -> candidates OCR row (collect row 0) -> filtered region 1 -> source region 4.
    assert keys(collect_ref.artifact_id) == [0]
    assert keys(filtered_a_ref.artifact_id) == [1]
    assert keys(tiff_a.artifact_id) == [4]
    # The decision that shaped the resolved row is reachable too.
    assert keys(decisions.artifact_id) == [0]

    collect_target = results[collect_ref.artifact_id]
    assert any(
        match.locator == ItemLocator.from_key("row", 0) and "candidate" in match.roles
        for match in collect_target.matches
    )
    tiff_target = results[tiff_a.artifact_id]
    assert tiff_target.matches[0].locator == ItemLocator.from_key("region", 4)
