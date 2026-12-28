"""Record lineage: item-level derivations between stored artifacts (ADR 0031).

The model tests pin the stored contract (locators, mappings, documents, the
descriptor), the builder tests pin how port-relative registrations resolve
against materialization provenance, and the graph tests walk a production-
shaped pipeline (register + OCR -> match_places -> apply_decisions ->
to_features -> map_document) where two identically named settlements must
stay distinguishable by exact item keys, not by label.
"""

from hashlib import sha256
from io import BytesIO
from collections.abc import Sequence
from typing import Any, ClassVar, cast, override
from uuid import UUID, uuid4

import pytest
from pydantic import BaseModel, ConfigDict, ValidationError

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    NoConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.artifacts.lineage import (
    RECORD_LINEAGE_FORMAT,
    RECORD_LINEAGE_METADATA_KEY,
    ExplicitLineageMapping,
    IdentityLineageMapping,
    ItemKey,
    ItemLocator,
    LineageArtifactNode,
    LineageSource,
    PortExplicitLineage,
    PortIdentityLineage,
    PortLineageRegistration,
    RecordLineageDescriptor,
    RecordLineageDocument,
    RecordLineageMapping,
    ResolvedLineageItem,
    build_record_lineage_document,
    extract_artifact_provenance_parents,
    find_related_artifacts,
    load_record_lineage,
    parse_record_lineage_descriptor,
    resolve_lineage,
    step_downstream,
    step_upstream,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    OutputContract,
    OutputPortSpec,
    PortShape,
)
from grafy_core.ports.storage import FileStoragePort, SaveFileCommand, StoredFile
from grafy_core.runtime.artifact_values import (
    Artifact,
    ArtifactFiles,
    ArtifactValues,
    EncodedArtifact,
    StoredArtifact,
    encode_inline_model,
)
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
from grafy_core.runtime.resolvers import ArtifactContractError

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000b0")

REGISTER_ID = UUID("00000000-0000-4000-8000-0000000000a1")
OCR_ID = UUID("00000000-0000-4000-8000-0000000000a2")
MATCHES_ID = UUID("00000000-0000-4000-8000-0000000000a3")
DECISIONS_ID = UUID("00000000-0000-4000-8000-0000000000a4")
FEATURES_ID = UUID("00000000-0000-4000-8000-0000000000a5")
MAP_ID = UUID("00000000-0000-4000-8000-0000000000a6")
ISLAND_ID = UUID("00000000-0000-4000-8000-0000000000a7")

SHARED_ID = UUID("00000000-0000-4000-8000-0000000000b1")
LEFT_ID = UUID("00000000-0000-4000-8000-0000000000b2")
RIGHT_ID = UUID("00000000-0000-4000-8000-0000000000b3")

BASE_ID = UUID("00000000-0000-4000-8000-0000000000c1")
MID_ID = UUID("00000000-0000-4000-8000-0000000000c2")
TOP_ID = UUID("00000000-0000-4000-8000-0000000000c3")

GOOD_ID = UUID("00000000-0000-4000-8000-0000000000d1")
BETTER_ID = UUID("00000000-0000-4000-8000-0000000000d2")
BLIND_ID = UUID("00000000-0000-4000-8000-0000000000d3")


def _row(key: int | str) -> ItemLocator:
    return ItemLocator.from_key("row", key)


def _feature(index: int) -> ItemLocator:
    return ItemLocator.from_key("feature", index)


def _region(key: int | str) -> ItemLocator:
    return ItemLocator.from_key("region", key)


def _matches_document() -> RecordLineageDocument:
    """``table.match_places`` output: one row per register/OCR pair.

    Register row 2 matches two OCR regions (outputs 2 and 3); every other
    register row matches exactly one region. Roles name which side of the
    join an item came from.
    """

    return RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="register",
                artifact_id=REGISTER_ID,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            ),
            LineageSource(
                input_port="places",
                artifact_id=OCR_ID,
                artifact_type="ocr.places_table",
                schema_version=1,
                item_kind="region",
            ),
        ],
        mappings=[
            ExplicitLineageMapping(
                source_index=0,
                pairs=[(0, 0), (1, 1), (2, 2), (3, 2)],
                role="reference",
            ),
            ExplicitLineageMapping(
                source_index=1,
                pairs=[(0, 1), (1, 3), (2, 1), (3, 4)],
                role="candidate",
            ),
        ],
    )


def _decisions_document() -> RecordLineageDocument:
    """``table.apply_decisions`` output: accepted matches keep their order.

    Match 3 was rejected, so only outputs 0..2 survive as a 1:1 slice.
    """

    return RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="matches",
                artifact_id=MATCHES_ID,
                artifact_type="table.matches",
                schema_version=1,
                item_kind="row",
            ),
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=3)],
    )


def _features_document() -> RecordLineageDocument:
    """``gis.table.to_features`` output: one feature per accepted match."""

    return RecordLineageDocument(
        output_kind="feature",
        sources=[
            LineageSource(
                input_port="decisions",
                artifact_id=DECISIONS_ID,
                artifact_type="table.decisions",
                schema_version=1,
                item_kind="row",
            ),
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=3)],
    )


def _pipeline_nodes() -> dict[UUID, LineageArtifactNode]:
    """register + OCR -> match_places -> apply_decisions -> to_features -> map."""

    return {
        REGISTER_ID: LineageArtifactNode(
            artifact_id=REGISTER_ID,
            artifact_type="table.data",
            schema_version=1,
        ),
        OCR_ID: LineageArtifactNode(
            artifact_id=OCR_ID,
            artifact_type="ocr.places_table",
            schema_version=1,
        ),
        MATCHES_ID: LineageArtifactNode(
            artifact_id=MATCHES_ID,
            artifact_type="table.matches",
            schema_version=1,
            parent_edges=(("register", REGISTER_ID), ("places", OCR_ID)),
            record_lineage=_matches_document(),
        ),
        DECISIONS_ID: LineageArtifactNode(
            artifact_id=DECISIONS_ID,
            artifact_type="table.decisions",
            schema_version=1,
            parent_edges=(("matches", MATCHES_ID),),
            record_lineage=_decisions_document(),
        ),
        FEATURES_ID: LineageArtifactNode(
            artifact_id=FEATURES_ID,
            artifact_type="geo.feature_collection",
            schema_version=1,
            parent_edges=(("decisions", DECISIONS_ID),),
            record_lineage=_features_document(),
        ),
        MAP_ID: LineageArtifactNode(
            artifact_id=MAP_ID,
            artifact_type="geo.map_document",
            schema_version=1,
            parent_edges=(("base", FEATURES_ID),),
            map_layer_sources=(("base", FEATURES_ID),),
        ),
        ISLAND_ID: LineageArtifactNode(
            artifact_id=ISLAND_ID,
            artifact_type="table.data",
            schema_version=1,
        ),
    }


# --- Stored-contract models ---


def test_item_locator_accepts_exactly_one_of_index_or_id() -> None:
    by_index = ItemLocator(kind="row", index=3)
    by_id = ItemLocator(kind="feature", id="pin-1")

    assert by_index.key() == 3
    assert by_id.key() == "pin-1"
    assert ItemLocator.from_key("row", 3) == by_index
    assert ItemLocator.from_key("feature", "pin-1") == by_id


@pytest.mark.parametrize(
    "payload",
    [
        {"kind": "row", "index": 3, "id": "both"},
        {"kind": "row"},
        {"kind": "row", "index": -1},
        {"kind": "row", "id": ""},
        {"kind": "row", "id": " pin-1"},
        {"kind": "row", "id": "pin-1 "},
    ],
)
def test_item_locator_rejects_ambiguous_or_malformed_keys(
    payload: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        ItemLocator.model_validate(payload)


def test_item_locator_is_frozen_and_closed() -> None:
    locator = ItemLocator(kind="row", index=0)
    with pytest.raises(ValidationError):
        ItemLocator.model_validate({"kind": "row", "index": 0, "extra": 1})
    with pytest.raises(ValidationError):
        locator.index = 5


def test_port_identity_lineage_defaults_and_validates() -> None:
    identity = PortIdentityLineage(input_port="source", item_kind="row", count=10)
    assert identity.kind == "identity"
    assert identity.input_index == 0
    assert identity.output_offset == 0
    assert identity.source_offset == 0
    assert identity.role is None
    with pytest.raises(ValidationError):
        PortIdentityLineage(input_port="source", item_kind="row", count=-1)
    with pytest.raises(ValidationError):
        PortIdentityLineage(
            input_port="source", item_kind="row", count=1, input_index=-2
        )


def test_port_explicit_lineage_validates_pairs() -> None:
    explicit = PortExplicitLineage(
        input_port="source",
        item_kind="row",
        pairs=((0, "r-1"), ("out-1", 2)),
        role="reference",
    )
    assert explicit.pairs == ((0, "r-1"), ("out-1", 2))
    with pytest.raises(ValidationError):
        PortExplicitLineage(input_port="source", item_kind="row", pairs=((0, -1),))
    with pytest.raises(ValidationError):
        PortExplicitLineage(input_port="source", item_kind="row", pairs=((" x", 0),))


def test_record_lineage_document_round_trips_int_and_string_keys() -> None:
    document = RecordLineageDocument(
        output_kind="region",
        sources=[
            LineageSource(
                input_port="pages",
                artifact_id=OCR_ID,
                artifact_type="file.tiff",
                schema_version=1,
                item_kind="page",
            )
        ],
        mappings=[
            IdentityLineageMapping(source_index=0, count=2),
            ExplicitLineageMapping(
                source_index=0,
                pairs=[("r-1", "p-2"), (4, "p-3")],
                role="scan",
            ),
        ],
    )
    assert document.format == RECORD_LINEAGE_FORMAT

    restored = RecordLineageDocument.model_validate(document.model_dump(mode="json"))
    assert restored == document
    assert isinstance(restored.mappings[0], IdentityLineageMapping)
    explicit = restored.mappings[1]
    assert isinstance(explicit, ExplicitLineageMapping)
    assert explicit.pairs == [("r-1", "p-2"), (4, "p-3")]


def test_record_lineage_document_defaults_to_derivation() -> None:
    document = RecordLineageDocument.model_validate(
        {"output_kind": "row", "sources": [], "mappings": []}
    )

    assert document.relation is False


def test_record_lineage_document_rejects_dangling_source_index() -> None:
    with pytest.raises(ValidationError, match="source index 1"):
        RecordLineageDocument(
            output_kind="row",
            sources=[
                LineageSource(
                    input_port="source",
                    artifact_id=REGISTER_ID,
                    artifact_type="table.data",
                    schema_version=1,
                    item_kind="row",
                )
            ],
            mappings=[IdentityLineageMapping(source_index=1, count=1)],
        )


def test_record_lineage_descriptor_requires_a_content_digest() -> None:
    descriptor = RecordLineageDescriptor(
        bucket="artifacts",
        object_key=f"workspaces/{WORKSPACE_ID}/artifacts/lineage/{'a' * 64}.json",
        byte_size=12,
        sha256="a" * 64,
        output_kind="row",
        source_artifact_ids=[str(REGISTER_ID)],
    )
    assert descriptor.format == RECORD_LINEAGE_FORMAT
    with pytest.raises(ValidationError):
        RecordLineageDescriptor.model_validate(
            descriptor.model_dump(mode="json") | {"sha256": "not-a-digest"}
        )


# --- Persistence-time builder and metadata readers ---


def _ref(artifact_id: UUID, artifact_type: str) -> ArtifactRef:
    return ArtifactRef(
        artifact_id=artifact_id,
        artifact_type=artifact_type,
        schema_version=1,
    )


def test_build_record_lineage_document_resolves_ports_and_dedupes_sources() -> None:
    registration = PortLineageRegistration(
        output_kind="row",
        mappings=(
            PortIdentityLineage(input_port="register", item_kind="row", count=3),
            PortExplicitLineage(
                input_port="register",
                item_kind="row",
                pairs=((10, 1),),
                role="reference",
            ),
            PortIdentityLineage(
                input_port="places",
                item_kind="region",
                count=2,
                role="candidate",
            ),
        ),
    )

    document = build_record_lineage_document(
        registration,
        {
            "register": (_ref(REGISTER_ID, "table.data"),),
            "places": (_ref(OCR_ID, "ocr.places_table"),),
        },
    )

    assert document is not None
    assert document.output_kind == "row"
    assert [source.artifact_id for source in document.sources] == [
        REGISTER_ID,
        OCR_ID,
    ]
    assert document.sources[0].item_kind == "row"
    assert document.sources[1].input_port == "places"
    identity, explicit, places = document.mappings
    assert isinstance(identity, IdentityLineageMapping)
    assert identity.source_index == 0
    assert identity.count == 3
    assert isinstance(explicit, ExplicitLineageMapping)
    assert explicit.source_index == 0
    assert explicit.pairs == [(10, 1)]
    assert explicit.role == "reference"
    assert isinstance(places, IdentityLineageMapping)
    assert places.source_index == 1
    assert places.role == "candidate"


def test_build_record_lineage_document_preserves_relation_intent() -> None:
    registration = PortLineageRegistration(
        output_kind="row",
        mappings=(
            PortIdentityLineage(input_port="left", item_kind="row", count=1),
            PortIdentityLineage(input_port="right", item_kind="row", count=1),
        ),
        relation=True,
    )

    document = build_record_lineage_document(
        registration,
        {
            "left": (_ref(LEFT_ID, "table.data"),),
            "right": (_ref(RIGHT_ID, "table.data"),),
        },
    )

    assert document is not None
    assert document.relation is True


def test_node_context_records_relation_intent() -> None:
    context = NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="links")

    context.record_lineage(
        "table",
        output_kind="row",
        mappings=(PortIdentityLineage(input_port="left", item_kind="row", count=1),),
        relation=True,
    )

    assert context.output_lineage["table"].relation is True


def test_build_record_lineage_document_skips_unresolved_optional_ports() -> None:
    registration = PortLineageRegistration(
        output_kind="row",
        mappings=(
            PortIdentityLineage(input_port="register", item_kind="row", count=3),
            PortIdentityLineage(input_port="absent", item_kind="row", count=1),
            PortIdentityLineage(
                input_port="register",
                input_index=5,
                item_kind="row",
                count=1,
            ),
        ),
    )

    document = build_record_lineage_document(
        registration,
        {"register": (_ref(REGISTER_ID, "table.data"),)},
    )

    assert document is not None
    assert len(document.mappings) == 1
    assert document.sources[0].artifact_id == REGISTER_ID


def test_build_record_lineage_document_returns_none_without_resolved_mappings() -> None:
    registration = PortLineageRegistration(
        output_kind="row",
        mappings=(PortIdentityLineage(input_port="absent", item_kind="row", count=1),),
    )
    assert build_record_lineage_document(registration, {"register": ()}) is None


def test_parse_record_lineage_descriptor_reads_metadata() -> None:
    descriptor = RecordLineageDescriptor(
        bucket="artifacts",
        object_key=f"workspaces/{WORKSPACE_ID}/artifacts/lineage/{'b' * 64}.json",
        byte_size=48,
        sha256="b" * 64,
        output_kind="feature",
        source_artifact_ids=[str(REGISTER_ID), str(OCR_ID)],
    )
    metadata = {RECORD_LINEAGE_METADATA_KEY: descriptor.model_dump(mode="json")}

    assert parse_record_lineage_descriptor(metadata) == descriptor
    assert parse_record_lineage_descriptor({}) is None
    assert parse_record_lineage_descriptor({RECORD_LINEAGE_METADATA_KEY: None}) is None


def test_extract_artifact_provenance_parents_skips_malformed_entries() -> None:
    metadata = {
        "provenance": {
            "register": [
                {"artifact_id": str(REGISTER_ID)},
                {"artifact_id": "not-a-uuid"},
                {"no_artifact_id": True},
                "not-an-entry",
            ],
            "places": [{"artifact_id": str(OCR_ID)}],
            "broken": "not-a-list",
        }
    }

    assert extract_artifact_provenance_parents(metadata) == [
        ("register", REGISTER_ID),
        ("places", OCR_ID),
    ]
    assert extract_artifact_provenance_parents({}) == []
    assert extract_artifact_provenance_parents({"provenance": 17}) == []


# --- Single-document steps ---


def test_step_upstream_maps_identity_and_explicit_pairs() -> None:
    matches = step_upstream(_matches_document(), [0, 3])

    assert matches[REGISTER_ID] == [
        (_row(0), "reference"),
        (_row(2), "reference"),
    ]
    assert matches[OCR_ID] == [
        (_region(1), "candidate"),
        (_region(4), "candidate"),
    ]


def test_step_upstream_identity_only_translates_integer_ranges() -> None:
    matches = step_upstream(_features_document(), [0, 5])

    assert matches == {DECISIONS_ID: [(_row(0), None)]}


def test_explicit_string_keys_step_in_both_directions() -> None:
    document = RecordLineageDocument(
        output_kind="region",
        sources=[
            LineageSource(
                input_port="pages",
                artifact_id=OCR_ID,
                artifact_type="file.tiff",
                schema_version=1,
                item_kind="page",
            )
        ],
        mappings=[
            ExplicitLineageMapping(
                source_index=0,
                pairs=[("r-1", "p-2")],
                role="scan",
            )
        ],
    )

    assert step_downstream(document, OCR_ID, ["p-2"]) == [(_region("r-1"), "scan")]
    assert step_upstream(document, ["r-1"]) == {
        OCR_ID: [(ItemLocator.from_key("page", "p-2"), "scan")]
    }


def test_step_downstream_is_the_inverse_of_step_upstream() -> None:
    assert step_downstream(_matches_document(), REGISTER_ID, [2]) == [
        (_row(2), "reference"),
        (_row(3), "reference"),
    ]
    # The rejected match never reaches the decisions table.
    assert step_downstream(_decisions_document(), MATCHES_ID, [3]) == []
    assert step_downstream(_features_document(), DECISIONS_ID, [2]) == [
        (_feature(2), None)
    ]


# --- Multi-hop resolution ---


def test_resolve_keeps_identical_names_on_distinct_items() -> None:
    """Two ``Городище`` pins resolve to distinct register rows and regions."""

    results = resolve_lineage(
        _pipeline_nodes(),
        source_artifact_id=FEATURES_ID,
        items=[_feature(0), _feature(1)],
        target_artifact_ids=[REGISTER_ID, OCR_ID, MATCHES_ID, MAP_ID],
    )

    register = results[REGISTER_ID]
    assert register.status == "resolved"
    assert register.relationship == "upstream"
    assert register.hops == 3
    assert register.artifact_type == "table.data"
    assert register.matches == (
        ResolvedLineageItem(
            artifact_id=REGISTER_ID, locator=_row(0), roles=("reference",)
        ),
        ResolvedLineageItem(
            artifact_id=REGISTER_ID, locator=_row(1), roles=("reference",)
        ),
    )

    ocr = results[OCR_ID]
    assert ocr.status == "resolved"
    assert ocr.relationship == "upstream"
    assert ocr.hops == 3
    assert ocr.matches == (
        ResolvedLineageItem(
            artifact_id=OCR_ID, locator=_region(1), roles=("candidate",)
        ),
        ResolvedLineageItem(
            artifact_id=OCR_ID, locator=_region(3), roles=("candidate",)
        ),
    )

    matches = results[MATCHES_ID]
    assert matches.status == "resolved"
    assert matches.hops == 2
    assert matches.matches == (
        ResolvedLineageItem(artifact_id=MATCHES_ID, locator=_row(0)),
        ResolvedLineageItem(artifact_id=MATCHES_ID, locator=_row(1)),
    )

    # The map container resolves through its layer: the pins ARE the active
    # feature collection, so the layer match is the input itself.
    map_document = results[MAP_ID]
    assert map_document.status == "resolved"
    assert map_document.relationship == "self"
    assert map_document.hops == 0
    assert map_document.matches == (
        ResolvedLineageItem(
            artifact_id=FEATURES_ID, locator=_feature(0), layer_id="base"
        ),
        ResolvedLineageItem(
            artifact_id=FEATURES_ID, locator=_feature(1), layer_id="base"
        ),
    )


def test_resolve_downstream_from_register_keeps_only_surviving_matches() -> None:
    """Register row 2 matched twice; the rejected match reaches no feature."""

    results = resolve_lineage(
        _pipeline_nodes(),
        source_artifact_id=REGISTER_ID,
        items=[_row(2)],
        target_artifact_ids=[FEATURES_ID],
    )

    features = results[FEATURES_ID]
    assert features.status == "resolved"
    assert features.relationship == "downstream"
    assert features.hops == 3
    assert features.matches == (
        ResolvedLineageItem(
            artifact_id=FEATURES_ID,
            locator=_feature(2),
            roles=("reference",),
        ),
    )


def test_resolve_a_rejected_row_ends_with_no_matches_at_all() -> None:
    """Register row 3's only match was dropped, so it reaches no feature."""

    results = resolve_lineage(
        _pipeline_nodes(),
        source_artifact_id=REGISTER_ID,
        items=[_row(3)],
        target_artifact_ids=[FEATURES_ID],
    )

    features = results[FEATURES_ID]
    assert features.status == "resolved"
    assert features.relationship == "downstream"
    assert features.hops == 3
    assert features.matches == ()


def test_resolve_self_returns_the_input_items() -> None:
    results = resolve_lineage(
        _pipeline_nodes(),
        source_artifact_id=REGISTER_ID,
        items=[_row(0)],
        target_artifact_ids=[REGISTER_ID],
    )

    self_result = results[REGISTER_ID]
    assert self_result.status == "resolved"
    assert self_result.relationship == "self"
    assert self_result.hops == 0
    assert self_result.matches == (
        ResolvedLineageItem(artifact_id=REGISTER_ID, locator=_row(0)),
    )


def _sibling_nodes() -> dict[UUID, LineageArtifactNode]:
    shared_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="source",
                artifact_id=SHARED_ID,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=2)],
    )
    right_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="source",
                artifact_id=SHARED_ID,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[
            ExplicitLineageMapping(
                source_index=0,
                pairs=[(0, 0)],
                role="peer",
            )
        ],
    )
    return {
        SHARED_ID: LineageArtifactNode(SHARED_ID, "table.data", 1),
        LEFT_ID: LineageArtifactNode(
            LEFT_ID,
            "table.left",
            1,
            parent_edges=(("source", SHARED_ID),),
            record_lineage=shared_document,
        ),
        RIGHT_ID: LineageArtifactNode(
            RIGHT_ID,
            "table.right",
            1,
            parent_edges=(("source", SHARED_ID),),
            record_lineage=right_document,
        ),
    }


def test_resolve_sibling_across_a_common_ancestor() -> None:
    results = resolve_lineage(
        _sibling_nodes(),
        source_artifact_id=LEFT_ID,
        items=[_row(0)],
        target_artifact_ids=[RIGHT_ID],
    )

    right = results[RIGHT_ID]
    assert right.status == "resolved"
    assert right.relationship == "sibling"
    assert right.hops == 2
    assert right.matches == (
        ResolvedLineageItem(artifact_id=RIGHT_ID, locator=_row(0), roles=("peer",)),
    )


def _link_document(
    left_id: UUID,
    right_id: UUID,
    *,
    left_pairs: Sequence[tuple[ItemKey, ItemKey]],
    right_pairs: Sequence[tuple[ItemKey, ItemKey]],
    relation: bool = True,
) -> RecordLineageDocument:
    mappings: list[RecordLineageMapping] = [
        ExplicitLineageMapping(
            source_index=0,
            pairs=list(left_pairs),
            role="left",
        ),
        ExplicitLineageMapping(
            source_index=1,
            pairs=list(right_pairs),
            role="right",
        ),
    ]
    return RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="left",
                artifact_id=left_id,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            ),
            LineageSource(
                input_port="right",
                artifact_id=right_id,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            ),
        ],
        mappings=mappings,
        relation=relation,
    )


def test_resolve_crosses_an_explicit_relation_in_both_directions() -> None:
    left_id, right_id, links_id = (uuid4() for _ in range(3))
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0), (1, 1), (2, 1)],
                right_pairs=[(0, 2), (1, 0), (2, 1)],
            ),
        ),
    }

    forward = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(1)],
        target_artifact_ids=[right_id],
    )[right_id]
    backward = resolve_lineage(
        nodes,
        source_artifact_id=right_id,
        items=[_row(2)],
        target_artifact_ids=[left_id],
    )[left_id]

    assert forward.status == "resolved"
    assert forward.relationship == "linked"
    assert forward.hops == 2
    assert [match.locator for match in forward.matches] == [_row(0), _row(1)]
    assert all(match.roles == ("left", "right") for match in forward.matches)
    assert backward.status == "resolved"
    assert backward.relationship == "linked"
    assert backward.hops == 2
    assert [match.locator for match in backward.matches] == [_row(0)]


def test_resolve_does_not_cross_an_ordinary_common_child() -> None:
    left_id, right_id, joined_id = (uuid4() for _ in range(3))
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        joined_id: LineageArtifactNode(
            joined_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 0)],
                relation=False,
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id],
    )[right_id]

    assert result.status == "unrelated"
    assert result.relationship == "unrelated"


def test_resolve_composes_relation_links_and_honors_the_hop_bound() -> None:
    left_id, middle_id, right_id, left_links_id, right_links_id = (
        uuid4() for _ in range(5)
    )
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        middle_id: LineageArtifactNode(middle_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        left_links_id: LineageArtifactNode(
            left_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                middle_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 3)],
            ),
        ),
        right_links_id: LineageArtifactNode(
            right_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                middle_id,
                right_id,
                left_pairs=[(0, 3)],
                right_pairs=[(0, 7)],
            ),
        ),
    }

    too_close = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id],
        max_hops=3,
    )[right_id]
    results = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id, middle_id],
        max_hops=4,
    )

    resolved = results[right_id]
    assert too_close.status == "unrelated"
    assert results[middle_id].hops == 2
    assert [match.locator for match in results[middle_id].matches] == [_row(3)]
    assert resolved.status == "resolved"
    assert resolved.relationship == "linked"
    assert resolved.hops == 4
    assert [match.locator for match in resolved.matches] == [_row(7)]


def test_resolve_relation_excludes_unmapped_provenance_inputs() -> None:
    left_id, right_id, mapping_id, links_id = (uuid4() for _ in range(4))
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        mapping_id: LineageArtifactNode(mapping_id, "table.data", 1),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            parent_edges=(("mapping", mapping_id),),
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 0)],
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=mapping_id,
        items=[_row(0)],
        target_artifact_ids=[left_id],
    )[left_id]

    assert result.status == "unrelated"


def test_explicit_relation_repairs_an_artifact_only_direct_path() -> None:
    source_id, derived_id, links_id = (uuid4() for _ in range(3))
    nodes = {
        source_id: LineageArtifactNode(source_id, "table.data", 1),
        derived_id: LineageArtifactNode(
            derived_id,
            "table.data",
            1,
            parent_edges=(("source", source_id),),
        ),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                source_id,
                derived_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 4)],
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=source_id,
        items=[_row(0)],
        target_artifact_ids=[derived_id],
    )[derived_id]
    related = find_related_artifacts(
        nodes,
        artifact_id=source_id,
        candidate_artifact_ids=[derived_id],
    )

    assert result.status == "resolved"
    assert result.relationship == "linked"
    assert [match.locator for match in result.matches] == [_row(4)]
    assert related[0].relationship == "linked"
    assert related[0].has_record_lineage


def test_shorter_precise_sibling_route_wins_over_a_relation_chain() -> None:
    shared_id, left_id, bridge_id, right_id, first_links_id, second_links_id = (
        uuid4() for _ in range(6)
    )
    left_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="source",
                artifact_id=shared_id,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=1)],
    )
    right_document = left_document.model_copy(deep=True)
    nodes = {
        shared_id: LineageArtifactNode(shared_id, "table.data", 1),
        left_id: LineageArtifactNode(
            left_id, "table.data", 1, record_lineage=left_document
        ),
        bridge_id: LineageArtifactNode(bridge_id, "table.data", 1),
        right_id: LineageArtifactNode(
            right_id, "table.data", 1, record_lineage=right_document
        ),
        first_links_id: LineageArtifactNode(
            first_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                bridge_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 0)],
            ),
        ),
        second_links_id: LineageArtifactNode(
            second_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                bridge_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 0)],
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id],
    )[right_id]
    related = find_related_artifacts(
        nodes,
        artifact_id=left_id,
        candidate_artifact_ids=[right_id],
    )

    assert result.status == "resolved"
    assert result.relationship == "sibling"
    assert result.hops == 2
    assert related[0].relationship == "sibling"


def test_direct_relation_wins_a_same_length_sibling_route() -> None:
    shared_id, left_id, right_id, links_id = (uuid4() for _ in range(4))

    def derived_document() -> RecordLineageDocument:
        return RecordLineageDocument(
            output_kind="row",
            sources=[
                LineageSource(
                    input_port="source",
                    artifact_id=shared_id,
                    artifact_type="table.data",
                    schema_version=1,
                    item_kind="row",
                )
            ],
            mappings=[IdentityLineageMapping(source_index=0, count=1)],
        )

    nodes = {
        shared_id: LineageArtifactNode(shared_id, "table.data", 1),
        left_id: LineageArtifactNode(
            left_id, "table.data", 1, record_lineage=derived_document()
        ),
        right_id: LineageArtifactNode(
            right_id, "table.data", 1, record_lineage=derived_document()
        ),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 0)],
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id],
    )[right_id]
    related = find_related_artifacts(
        nodes,
        artifact_id=left_id,
        candidate_artifact_ids=[right_id],
    )

    assert result.status == "resolved"
    assert result.relationship == "linked"
    assert result.hops == 2
    assert related[0].relationship == "linked"


def test_relation_composes_with_descendants_and_map_containers() -> None:
    left_id, right_id, links_id, features_id, map_id = (uuid4() for _ in range(5))
    feature_document = RecordLineageDocument(
        output_kind="feature",
        sources=[
            LineageSource(
                input_port="table",
                artifact_id=right_id,
                artifact_type="table.data",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=1)],
    )
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 3)],
                right_pairs=[(0, 0)],
            ),
        ),
        features_id: LineageArtifactNode(
            features_id,
            "geo.features",
            1,
            record_lineage=feature_document,
        ),
        map_id: LineageArtifactNode(
            map_id,
            "geo.map_document",
            1,
            map_layer_sources=(("settlements", features_id),),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(3)],
        target_artifact_ids=[map_id],
    )[map_id]

    assert result.status == "resolved"
    assert result.relationship == "linked"
    assert result.hops == 3
    assert result.matches == (
        ResolvedLineageItem(
            artifact_id=features_id,
            locator=_feature(0),
            layer_id="settlements",
            roles=("left", "right"),
        ),
    )


def test_relation_unions_matches_across_parallel_shortest_routes() -> None:
    left_id, right_id, first_links_id, second_links_id = (uuid4() for _ in range(4))
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        first_links_id: LineageArtifactNode(
            first_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 10)],
            ),
        ),
        second_links_id: LineageArtifactNode(
            second_links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 20)],
            ),
        ),
    }

    result = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id],
    )[right_id]

    assert result.status == "resolved"
    assert result.relationship == "linked"
    assert {match.locator.key() for match in result.matches} == {10, 20}


def test_relation_cycle_stays_bounded_and_uses_the_shortest_link() -> None:
    left_id, middle_id, right_id, island_id, *link_ids = (uuid4() for _ in range(7))
    pairs = (
        (left_id, middle_id, 0),
        (middle_id, right_id, 1),
        (left_id, right_id, 2),
    )
    nodes = {
        artifact_id: LineageArtifactNode(artifact_id, "table.data", 1)
        for artifact_id in (left_id, middle_id, right_id, island_id)
    }
    for links_id, (first_id, second_id, second_row) in zip(
        link_ids, pairs, strict=True
    ):
        nodes[links_id] = LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                first_id,
                second_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, second_row)],
            ),
        )

    results = resolve_lineage(
        nodes,
        source_artifact_id=left_id,
        items=[_row(0)],
        target_artifact_ids=[right_id, island_id],
        max_hops=16,
    )

    assert results[right_id].status == "resolved"
    assert results[right_id].relationship == "linked"
    assert results[right_id].hops == 2
    assert [match.locator for match in results[right_id].matches] == [_row(2)]
    assert results[island_id].status == "unrelated"


def _blind_nodes() -> dict[UUID, LineageArtifactNode]:
    top_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="in",
                artifact_id=MID_ID,
                artifact_type="table.mid",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=1)],
    )
    return {
        BASE_ID: LineageArtifactNode(BASE_ID, "table.base", 1),
        MID_ID: LineageArtifactNode(
            MID_ID,
            "table.mid",
            1,
            parent_edges=(("in", BASE_ID),),
        ),
        TOP_ID: LineageArtifactNode(
            TOP_ID,
            "table.top",
            1,
            parent_edges=(("mid", MID_ID),),
            record_lineage=top_document,
        ),
    }


def test_resolve_degrades_to_artifact_only_without_a_hop_document() -> None:
    nodes = _blind_nodes()

    # The hop between MID and BASE has no document in either direction, so
    # nothing below MID can be resolved at record level.
    for source, target in ((TOP_ID, BASE_ID), (BASE_ID, TOP_ID)):
        results = resolve_lineage(
            nodes,
            source_artifact_id=source,
            items=[_row(0)],
            target_artifact_ids=[target],
        )
        degraded = results[target]
        assert degraded.status == "artifact_only"
        assert degraded.matches == ()
        assert degraded.hops == 2
        assert degraded.relationship in {"upstream", "downstream"}

    # TOP's own document still resolves one hop up to MID.
    adjacent = resolve_lineage(
        nodes,
        source_artifact_id=TOP_ID,
        items=[_row(0)],
        target_artifact_ids=[MID_ID],
    )
    assert adjacent[MID_ID].status == "resolved"
    assert adjacent[MID_ID].hops == 1
    assert adjacent[MID_ID].matches == (
        ResolvedLineageItem(artifact_id=MID_ID, locator=_row(0)),
    )


def test_resolve_reports_unrelated_for_disconnected_or_distant_targets() -> None:
    nodes = _pipeline_nodes()
    unknown_id = uuid4()

    unrelated = resolve_lineage(
        nodes,
        source_artifact_id=FEATURES_ID,
        items=[_feature(0)],
        target_artifact_ids=[ISLAND_ID, unknown_id],
    )
    assert unrelated[ISLAND_ID].status == "unrelated"
    assert unrelated[ISLAND_ID].relationship == "unrelated"
    assert unrelated[ISLAND_ID].hops is None
    assert unrelated[ISLAND_ID].matches == ()
    assert unrelated[unknown_id].status == "unrelated"
    assert unrelated[unknown_id].artifact_type == ""

    # Three hops are needed from the features back to the register; two do not
    # reach, and the register stays honestly unrelated.
    beyond = resolve_lineage(
        nodes,
        source_artifact_id=FEATURES_ID,
        items=[_feature(0)],
        target_artifact_ids=[REGISTER_ID],
        max_hops=2,
    )
    assert beyond[REGISTER_ID].status == "unrelated"
    assert beyond[REGISTER_ID].hops is None


# --- Related-artifact ranking ---


def test_find_related_reports_explicit_relation_routes() -> None:
    left_id, right_id, links_id = (uuid4() for _ in range(3))
    nodes = {
        left_id: LineageArtifactNode(left_id, "table.data", 1),
        right_id: LineageArtifactNode(right_id, "table.data", 1),
        links_id: LineageArtifactNode(
            links_id,
            "table.data",
            1,
            record_lineage=_link_document(
                left_id,
                right_id,
                left_pairs=[(0, 0)],
                right_pairs=[(0, 2)],
            ),
        ),
    }

    entries = find_related_artifacts(
        nodes,
        artifact_id=left_id,
        candidate_artifact_ids=[right_id],
    )

    assert len(entries) == 1
    entry = entries[0]
    assert entry.relationship == "linked"
    assert entry.hops == 2
    assert entry.has_record_lineage
    assert entry.roles == ("left", "right")
    assert entry.via_input_ports == ("left", "right")


def test_find_related_ranks_downstream_by_hops_and_unpacks_map_layers() -> None:
    entries = find_related_artifacts(
        _pipeline_nodes(),
        artifact_id=REGISTER_ID,
        candidate_artifact_ids=[
            MAP_ID,
            FEATURES_ID,
            OCR_ID,
            MATCHES_ID,
            DECISIONS_ID,
            REGISTER_ID,
            uuid4(),
        ],
    )

    assert [entry.artifact_id for entry in entries] == [
        MATCHES_ID,
        DECISIONS_ID,
        FEATURES_ID,
        MAP_ID,
    ]
    by_id = {entry.artifact_id: entry for entry in entries}

    matches = by_id[MATCHES_ID]
    assert matches.relationship == "downstream"
    assert matches.hops == 1
    assert matches.has_record_lineage
    assert matches.roles == ("reference",)
    assert matches.via_input_ports == ("register",)

    features = by_id[FEATURES_ID]
    assert features.relationship == "downstream"
    assert features.hops == 3
    assert features.has_record_lineage
    assert features.roles == ("reference",)
    assert features.via_input_ports == ("register", "matches", "decisions")

    # The map document is reached through its layer's feature collection.
    map_document = by_id[MAP_ID]
    assert map_document.artifact_type == "geo.map_document"
    assert map_document.relationship == "downstream"
    assert map_document.hops == 3
    assert map_document.has_record_lineage
    assert map_document.roles == ("reference",)
    assert map_document.via_input_ports == ("register", "matches", "decisions")


def test_find_related_carries_ocr_roles_and_ports_from_the_scan_side() -> None:
    entries = find_related_artifacts(
        _pipeline_nodes(),
        artifact_id=OCR_ID,
        candidate_artifact_ids=[MATCHES_ID, MAP_ID],
    )

    assert [entry.artifact_id for entry in entries] == [MATCHES_ID, MAP_ID]
    matches, map_document = entries

    assert matches.relationship == "downstream"
    assert matches.hops == 1
    assert matches.has_record_lineage
    assert matches.roles == ("candidate",)
    assert matches.via_input_ports == ("places",)

    assert map_document.relationship == "downstream"
    assert map_document.hops == 3
    assert map_document.has_record_lineage
    assert map_document.roles == ("candidate",)
    assert map_document.via_input_ports == ("places", "matches", "decisions")


def test_find_related_sorts_record_lineage_before_hop_count() -> None:
    """A two-hop fully documented artifact outranks a blind one-hop neighbor."""

    root_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="source",
                artifact_id=BASE_ID,
                artifact_type="table.base",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=1)],
    )
    better_document = RecordLineageDocument(
        output_kind="row",
        sources=[
            LineageSource(
                input_port="source",
                artifact_id=GOOD_ID,
                artifact_type="table.good",
                schema_version=1,
                item_kind="row",
            )
        ],
        mappings=[IdentityLineageMapping(source_index=0, count=1)],
    )
    nodes = {
        BASE_ID: LineageArtifactNode(BASE_ID, "table.base", 1),
        GOOD_ID: LineageArtifactNode(
            GOOD_ID,
            "table.good",
            1,
            parent_edges=(("source", BASE_ID),),
            record_lineage=root_document,
        ),
        BETTER_ID: LineageArtifactNode(
            BETTER_ID,
            "table.better",
            1,
            parent_edges=(("source", GOOD_ID),),
            record_lineage=better_document,
        ),
        # Reached from BASE in one hop, but with no record lineage.
        BLIND_ID: LineageArtifactNode(
            BLIND_ID,
            "table.blind",
            1,
            parent_edges=(("source", BASE_ID),),
        ),
    }

    entries = find_related_artifacts(
        nodes,
        artifact_id=BASE_ID,
        candidate_artifact_ids=[BLIND_ID, BETTER_ID, GOOD_ID],
    )

    assert [entry.artifact_id for entry in entries] == [GOOD_ID, BETTER_ID, BLIND_ID]
    assert [entry.has_record_lineage for entry in entries] == [True, True, False]
    assert [entry.hops for entry in entries] == [1, 2, 1]


def test_find_related_reports_siblings_with_their_route_ports() -> None:
    entries = find_related_artifacts(
        _sibling_nodes(),
        artifact_id=LEFT_ID,
        candidate_artifact_ids=[RIGHT_ID],
    )

    assert len(entries) == 1
    right = entries[0]
    assert right.relationship == "sibling"
    assert right.hops == 2
    assert right.has_record_lineage
    assert right.roles == ("peer",)
    assert right.via_input_ports == ("source",)


# --- End to end: NodeRuntime -> OutputPersister -> ArtifactValues.write ---

LINEAGE_SOURCE = ArtifactTypeSpec(
    key=ArtifactTypeKey("test.lineage_source", 1),
    title="Lineage source",
)
LINEAGE_RESULT = ArtifactTypeSpec(
    key=ArtifactTypeKey("test.lineage_result", 1),
    title="Lineage result",
)


class LineageSourceValue(int):
    pass


class LineageResultValue(int):
    pass


note_declaration(LineageSourceValue, LINEAGE_SOURCE.key)
note_declaration(LineageResultValue, LINEAGE_RESULT.key)


class _IntegerPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: int


def _integer_artifact[T](
    spec: ArtifactTypeSpec,
    value_type: type[T],
) -> Artifact[T]:
    async def resolve(stored: StoredArtifact) -> T:
        payload = stored.row.inline_payload
        if not isinstance(payload, dict) or not isinstance(payload.get("value"), int):
            raise ArtifactContractError(
                f"Artifact {stored.row.id} does not store an integer value"
            )
        return cast(T, cast(Any, value_type)(payload["value"]))

    async def write(value: T, _files: ArtifactFiles) -> EncodedArtifact:
        return encode_inline_model(_IntegerPayload(value=int(cast(Any, value))))

    return Artifact(
        spec=spec,
        value_type=value_type,
        resolve=resolve,
        write=write,
    )


class LineageNodeInput(NodeInput):
    source: LineageSourceValue


class LineageNodeOutput(NodeOutput):
    value: LineageResultValue


class LineageNode(Node[NoConfig, LineageNodeInput, LineageNodeOutput]):
    operator_id: ClassVar[str] = "test.lineage"
    operator_version: ClassVar[int] = 1

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: NoConfig,
        inputs: LineageNodeInput,
        /,
    ) -> LineageNodeOutput:
        context.record_lineage(
            "value",
            output_kind="row",
            mappings=(
                PortIdentityLineage(input_port="source", item_kind="row", count=1),
            ),
        )
        return LineageNodeOutput(value=LineageResultValue(int(inputs.source) + 1))


class _MemoryStorage:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}

    async def save(self, command: SaveFileCommand) -> StoredFile:
        content = command.stream.read()
        digest = sha256(content).hexdigest()
        self.objects[(command.bucket, command.path)] = content
        return StoredFile(
            bucket=command.bucket,
            path=command.path,
            etag=None,
            version_id=None,
            byte_size=len(content),
            sha256=digest,
        )

    async def load(self, bucket: str, path: str) -> BytesIO:
        return BytesIO(self.objects[(bucket, path)])


@pytest.mark.asyncio
async def test_runtime_persists_and_reloads_the_record_lineage_sidecar() -> None:
    storage = _MemoryStorage()
    uow = InMemoryUnitOfWork()
    values = ArtifactValues(
        (
            _integer_artifact(LINEAGE_SOURCE, LineageSourceValue),
            _integer_artifact(LINEAGE_RESULT, LineageResultValue),
        ),
        uow=uow,
        storage=cast(FileStoragePort, storage),
        bucket="artifacts",
        storage_backend="local",
    )
    seed_context = ArtifactWriteContext(
        node_context=NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="seed"),
        provenance=MaterializationProvenance(refs_by_input={}),
    )
    source_ref = await values.write(
        LINEAGE_SOURCE.key, LineageSourceValue(41), seed_context
    )

    runtime = NodeRuntime(
        materializer=InputMaterializer(values),
        persister=OutputPersister(values),
    )
    result = await runtime.run_node(
        LineageNode(),
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="lineage"),
        {"source": source_ref},
    )

    assert isinstance(result, PersistedNodeOutput)
    output = result["value"]
    assert isinstance(output, ArtifactRef)
    assert output.artifact_type == "test.lineage_result"
    assert await values.resolve(output, WORKSPACE_ID) == LineageResultValue(42)

    async with uow as entered:
        row = await entered.artifacts.get(WORKSPACE_ID, output.artifact_id)
        source_row = await entered.artifacts.get(WORKSPACE_ID, source_ref.artifact_id)
    assert row is not None
    assert source_row is not None

    # The seed artifact predates lineage: no descriptor, no sidecar.
    assert parse_record_lineage_descriptor(source_row.metadata) is None
    assert await load_record_lineage(source_row, cast(FileStoragePort, storage)) is None

    descriptor = parse_record_lineage_descriptor(row.metadata)
    assert descriptor is not None
    assert descriptor.bucket == "artifacts"
    assert descriptor.output_kind == "row"
    assert descriptor.source_artifact_ids == [str(source_ref.artifact_id)]
    assert (
        descriptor.sha256
        == sha256(
            storage.objects[(descriptor.bucket, descriptor.object_key)]
        ).hexdigest()
    )
    assert descriptor.object_key == (
        f"workspaces/{WORKSPACE_ID}/artifacts/lineage/{descriptor.sha256}.json"
    )
    assert descriptor.byte_size == len(
        storage.objects[(descriptor.bucket, descriptor.object_key)]
    )

    document = await load_record_lineage(row, cast(FileStoragePort, storage))
    assert document is not None
    assert document.relation is False
    assert document.output_kind == "row"
    assert [source.artifact_id for source in document.sources] == [
        source_ref.artifact_id
    ]
    mapping = document.mappings[0]
    assert isinstance(mapping, IdentityLineageMapping)
    assert mapping.count == 1
    assert step_upstream(document, [0]) == {source_ref.artifact_id: [(_row(0), None)]}


class ManyLineageOutput(NodeOutput):
    values: list[LineageResultValue]


@pytest.mark.asyncio
async def test_many_output_items_carry_no_port_lineage() -> None:
    """Sequence items keep their own artifact identities, so none carries the
    port-level sidecar the operator registered."""

    storage = _MemoryStorage()
    uow = InMemoryUnitOfWork()
    values = ArtifactValues(
        (_integer_artifact(LINEAGE_RESULT, LineageResultValue),),
        uow=uow,
        storage=cast(FileStoragePort, storage),
        bucket="artifacts",
        storage_backend="local",
    )
    node_context = NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="many")
    node_context.record_lineage(
        "values",
        output_kind="row",
        mappings=(PortIdentityLineage(input_port="source", item_kind="row", count=2),),
    )
    contract = OutputContract(
        model=ManyLineageOutput,
        ports={
            "values": OutputPortSpec(
                name="values",
                produces=LINEAGE_RESULT.key,
                shape=PortShape.MANY,
            )
        },
    )

    persisted = await OutputPersister(values).persist_validated(
        contract,
        node_context,
        ManyLineageOutput(values=[LineageResultValue(1), LineageResultValue(2)]),
        MaterializationProvenance(refs_by_input={}),
    )

    assert isinstance(persisted, PersistedNodeOutput)
    sequence = persisted["values"]
    assert isinstance(sequence, ArtifactRefSequence)
    assert len(sequence.item_refs) == 2
    async with uow as entered:
        for item in sequence.item_refs:
            row = await entered.artifacts.get(WORKSPACE_ID, item.artifact_id)
            assert row is not None
            assert parse_record_lineage_descriptor(row.metadata) is None
    assert storage.objects == {}
