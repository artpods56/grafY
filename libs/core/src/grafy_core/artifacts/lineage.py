"""Record lineage: item-level derivations between stored artifacts (ADR 0031).

An operator that derives one artifact's items from upstream items registers
port-relative mappings on ``NodeExecutionContext``. At persistence time the
runtime resolves those ports against the materialization provenance and stores
a content-addressed :class:`RecordLineageDocument` sidecar next to the artifact,
pointed at by a small :class:`RecordLineageDescriptor` in the artifact's
metadata. This module owns the document models, the persistence-time builder,
and the pure multi-hop graph engine that propagates selected items across a
graph's artifacts (upstream, downstream, and across common ancestors).

The module is pure core: no HTTP host, no adapter, no storage implementation.
``FileStoragePort`` is only named as the port a caller supplies to
:func:`load_record_lineage`.
"""

from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Annotated, Final, Literal, Self, cast
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)

from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.ports.storage import FileStoragePort
from grafy_core.artifacts.stored_models import load_stored_model

RECORD_LINEAGE_FORMAT: Final = "grafy.record-lineage.v1"
RECORD_LINEAGE_METADATA_KEY: Final = "record_lineage"

type LineageItemKind = Literal["row", "feature", "region", "page", "item"]
type ItemKey = StrictInt | StrictStr
type LineageRelationship = Literal[
    "self", "downstream", "upstream", "sibling", "linked", "unrelated"
]


class ItemLocator(BaseModel):
    """One item inside an artifact: a 0-based index or a nonblank string id."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: LineageItemKind
    index: StrictInt | None = Field(default=None, ge=0)
    id: StrictStr | None = Field(default=None, min_length=1, max_length=255)

    @model_validator(mode="after")
    def _exactly_one_locator(self) -> Self:
        if (self.index is None) == (self.id is None):
            raise ValueError("ItemLocator needs exactly one of index or id")
        if self.id is not None and self.id.strip() != self.id:
            raise ValueError("ItemLocator id must not carry surrounding whitespace")
        return self

    def key(self) -> int | str:
        """The bare index or id, without the kind."""
        if self.index is not None:
            return self.index
        if self.id is None:
            raise RuntimeError("ItemLocator carries neither index nor id")
        return self.id

    @classmethod
    def from_key(cls, kind: LineageItemKind, key: int | str) -> Self:
        """Build the locator for one bare key, validating the key itself."""
        if isinstance(key, str):
            return cls(kind=kind, id=key)
        return cls(kind=kind, index=key)


class PortIdentityLineage(BaseModel):
    """Port-relative 1:1 contiguous slice mapping emitted by an operator."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["identity"] = "identity"
    input_port: StrictStr = Field(min_length=1, max_length=255)
    input_index: StrictInt = Field(default=0, ge=0)
    item_kind: LineageItemKind
    output_offset: StrictInt = Field(default=0, ge=0)
    source_offset: StrictInt = Field(default=0, ge=0)
    count: StrictInt = Field(ge=0)
    role: StrictStr | None = Field(default=None, min_length=1, max_length=64)


class PortExplicitLineage(BaseModel):
    """Port-relative explicit mapping emitted by an operator.

    ``pairs`` holds ``(output_key, source_key)`` for every derived item, so
    joins, filters, groups, and explosions stay exact.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["explicit"] = "explicit"
    input_port: StrictStr = Field(min_length=1, max_length=255)
    input_index: StrictInt = Field(default=0, ge=0)
    item_kind: LineageItemKind
    pairs: tuple[tuple[ItemKey, ItemKey], ...]
    role: StrictStr | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def _pairs_carry_valid_keys(self) -> Self:
        for output_key, source_key in self.pairs:
            for key in (output_key, source_key):
                if isinstance(key, int) and key < 0:
                    raise ValueError("Explicit lineage keys must not be negative")
                if isinstance(key, str) and key.strip() != key:
                    raise ValueError(
                        "Explicit lineage keys must not carry surrounding whitespace"
                    )
        return self


PortLineageMapping = Annotated[
    PortIdentityLineage | PortExplicitLineage,
    Field(discriminator="kind"),
]


class PortLineageRegistration(BaseModel):
    """What an operator attaches to NodeExecutionContext for one output port."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    output_kind: LineageItemKind
    mappings: tuple[PortLineageMapping, ...]
    relation: StrictBool = False


class LineageSource(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    input_port: StrictStr = Field(min_length=1, max_length=255)
    artifact_id: UUID
    artifact_type: StrictStr = Field(min_length=1, max_length=255)
    schema_version: StrictInt = Field(ge=1)
    item_kind: LineageItemKind


class IdentityLineageMapping(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["identity"] = "identity"
    source_index: StrictInt = Field(ge=0)
    output_offset: StrictInt = Field(default=0, ge=0)
    source_offset: StrictInt = Field(default=0, ge=0)
    count: StrictInt = Field(ge=0)
    role: StrictStr | None = Field(default=None, min_length=1, max_length=64)


class ExplicitLineageMapping(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["explicit"] = "explicit"
    source_index: StrictInt = Field(ge=0)
    pairs: list[tuple[ItemKey, ItemKey]]
    role: StrictStr | None = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def _pairs_carry_valid_keys(self) -> Self:
        for output_key, source_key in self.pairs:
            for key in (output_key, source_key):
                if isinstance(key, int) and key < 0:
                    raise ValueError("Explicit lineage keys must not be negative")
                if isinstance(key, str) and key.strip() != key:
                    raise ValueError(
                        "Explicit lineage keys must not carry surrounding whitespace"
                    )
        return self


RecordLineageMapping = Annotated[
    IdentityLineageMapping | ExplicitLineageMapping,
    Field(discriminator="kind"),
]


class RecordLineageDocument(BaseModel):
    """The persisted, content-addressed record-lineage sidecar of one artifact.

    ``sources`` lists the upstream artifacts the mappings point into, and each
    mapping's ``source_index`` selects one of them.
    """

    model_config = ConfigDict(extra="forbid")

    format: Literal["grafy.record-lineage.v1"] = RECORD_LINEAGE_FORMAT
    output_kind: LineageItemKind
    sources: list[LineageSource]
    mappings: list[RecordLineageMapping]
    relation: StrictBool = False

    @model_validator(mode="after")
    def _mapping_sources_exist(self) -> Self:
        for mapping in self.mappings:
            if mapping.source_index >= len(self.sources):
                raise ValueError(
                    "Record lineage mapping references source index "
                    f"{mapping.source_index} of only {len(self.sources)} sources"
                )
        return self


class RecordLineageDescriptor(BaseModel):
    """Compact descriptor stored in artifact.metadata["record_lineage"]."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    format: Literal["grafy.record-lineage.v1"] = RECORD_LINEAGE_FORMAT
    bucket: StrictStr = Field(min_length=1)
    object_key: StrictStr = Field(min_length=1)
    byte_size: StrictInt = Field(ge=0)
    sha256: StrictStr = Field(pattern=r"^[0-9a-f]{64}$")
    output_kind: LineageItemKind
    source_artifact_ids: list[StrictStr]


def build_record_lineage_document(
    registration: PortLineageRegistration,
    refs_by_input: Mapping[str, Sequence[ArtifactRef]],
) -> RecordLineageDocument | None:
    """Resolve a port-relative registration against the materialized inputs.

    Every ``(input_port, input_index)`` is looked up in ``refs_by_input``.
    Mappings that name an optional port the run did not carry (or an index past
    its edge count) are skipped rather than failing the write; a registration
    whose mappings all miss resolves to ``None`` and no sidecar is stored.
    """

    sources: list[LineageSource] = []
    source_indices: dict[tuple[str, UUID, str], int] = {}
    mappings: list[RecordLineageMapping] = []

    for mapping in registration.mappings:
        refs = refs_by_input.get(mapping.input_port)
        if refs is None or mapping.input_index >= len(refs):
            continue
        ref = refs[mapping.input_index]
        dedupe_key = (mapping.input_port, ref.artifact_id, mapping.item_kind)
        source_index = source_indices.get(dedupe_key)
        if source_index is None:
            source_index = len(sources)
            source_indices[dedupe_key] = source_index
            sources.append(
                LineageSource(
                    input_port=mapping.input_port,
                    artifact_id=ref.artifact_id,
                    artifact_type=ref.artifact_type,
                    schema_version=ref.schema_version,
                    item_kind=mapping.item_kind,
                )
            )
        if isinstance(mapping, PortIdentityLineage):
            mappings.append(
                IdentityLineageMapping(
                    source_index=source_index,
                    output_offset=mapping.output_offset,
                    source_offset=mapping.source_offset,
                    count=mapping.count,
                    role=mapping.role,
                )
            )
        else:
            mappings.append(
                ExplicitLineageMapping(
                    source_index=source_index,
                    pairs=[pair for pair in mapping.pairs],
                    role=mapping.role,
                )
            )

    if not mappings:
        return None
    return RecordLineageDocument(
        output_kind=registration.output_kind,
        sources=sources,
        mappings=mappings,
        relation=registration.relation,
    )


def parse_record_lineage_descriptor(
    metadata: Mapping[str, object],
) -> RecordLineageDescriptor | None:
    """Read the lineage descriptor out of an artifact's metadata.

    Artifacts stored before record lineage carry no descriptor and return
    ``None``. A present-but-malformed descriptor is a broken stored contract
    and raises, so it can never silently read as "no lineage".
    """

    recorded = metadata.get(RECORD_LINEAGE_METADATA_KEY)
    if recorded is None:
        return None
    return RecordLineageDescriptor.model_validate(recorded)


async def load_record_lineage(
    artifact: ArtifactObject,
    storage: FileStoragePort,
) -> RecordLineageDocument | None:
    """Load the record-lineage sidecar of one stored artifact.

    Returns ``None`` for artifacts without a lineage descriptor. Otherwise the
    sidecar is loaded through ``load_stored_model`` and verified against the
    recorded byte size and SHA-256 before it is returned.
    """

    descriptor = parse_record_lineage_descriptor(artifact.metadata)
    if descriptor is None:
        return None
    return await load_stored_model(
        storage,
        bucket=descriptor.bucket,
        object_key=descriptor.object_key,
        model=RecordLineageDocument,
        expected_byte_size=descriptor.byte_size,
        expected_sha256=descriptor.sha256,
    )


def extract_artifact_provenance_parents(
    metadata: Mapping[str, object],
) -> list[tuple[str, UUID]]:
    """Read ``metadata["provenance"]`` into ``(input_port, artifact_id)`` pairs.

    Malformed shapes (a non-mapping provenance block, non-sequence port
    entries, entries without a parseable ``artifact_id``) are skipped rather
    than raising, so a graph built from partially decorated metadata still
    resolves.
    """

    recorded = metadata.get("provenance")
    if not isinstance(recorded, Mapping):
        return []
    provenance = cast(Mapping[str, object], recorded)
    parents: list[tuple[str, UUID]] = []
    for input_name, entries in provenance.items():
        if not isinstance(entries, Sequence) or isinstance(
            entries, str | bytes | bytearray
        ):
            continue
        for entry in cast(Sequence[object], entries):
            if not isinstance(entry, Mapping):
                continue
            raw_artifact_id = cast(Mapping[str, object], entry).get("artifact_id")
            if not isinstance(raw_artifact_id, str):
                continue
            try:
                parents.append((input_name, UUID(raw_artifact_id)))
            except ValueError:
                continue
    return parents


# --- Pure multi-hop graph and propagation engine (zero I/O) ---


@dataclass(frozen=True, slots=True)
class LineageArtifactNode:
    """One artifact's place in the lineage graph.

    ``parent_edges`` come from ``metadata["provenance"]`` (see
    :func:`extract_artifact_provenance_parents`); ``record_lineage`` is the
    loaded sidecar; ``map_layer_sources`` unpack composite map containers
    (``geo.map_document`` / ``geo.map_layer``) into the vector or raster
    artifacts their layers hold.
    """

    artifact_id: UUID
    artifact_type: str
    schema_version: int
    parent_edges: tuple[tuple[str, UUID], ...] = ()
    record_lineage: RecordLineageDocument | None = None
    map_layer_sources: tuple[tuple[str, UUID], ...] = ()


@dataclass(frozen=True, slots=True)
class ResolvedLineageItem:
    """One item the propagation landed on in a target artifact or layer."""

    artifact_id: UUID
    locator: ItemLocator
    layer_id: str | None = None
    roles: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class ResolvedTargetLineage:
    """What one requested target artifact holds for the selected items.

    ``status`` is ``"resolved"`` when every hop of a shortest path carried a
    record-lineage document, ``"artifact_only"`` when the artifacts are related
    but a hop has no item-level lineage (nothing is guessed), and
    ``"unrelated"`` when no path exists within ``max_hops``. ``hops`` is the
    edge count of the shortest path used (``None`` when unrelated), and
    ``matches`` is empty for every status except ``"resolved"``.
    """

    artifact_id: UUID
    artifact_type: str
    status: Literal["resolved", "artifact_only", "unrelated"]
    relationship: LineageRelationship
    hops: int | None
    matches: tuple[ResolvedLineageItem, ...]


@dataclass(frozen=True, slots=True)
class RelatedArtifactEntry:
    """One candidate artifact related to the active artifact."""

    artifact_id: UUID
    artifact_type: str
    relationship: Literal["downstream", "upstream", "sibling", "linked"]
    hops: int
    has_record_lineage: bool
    roles: tuple[str, ...]
    via_input_ports: tuple[str, ...]


type _HopKind = Literal["up", "down"]
type _Hop = tuple[UUID, UUID, _HopKind]
type _KeyState = dict[int | str, set[str]]
type _AttributedMatch = tuple[int | str, ItemLocator, str | None]
type _EndpointEvaluation = tuple[
    Literal["downstream", "upstream", "sibling", "linked"],
    int,
    tuple[str, ...],
    tuple[str, ...],
    bool,
]

_DIRECTION_RANK: Final[Mapping[str, int]] = {
    "downstream": 0,
    "upstream": 1,
    "sibling": 2,
    "linked": 3,
}


def _attributed_upstream(
    doc: RecordLineageDocument,
    keys: Iterable[ItemKey],
) -> dict[UUID, list[_AttributedMatch]]:
    """Per upstream source: ``(output key, source locator, role)`` triples."""
    attributed: dict[UUID, list[_AttributedMatch]] = {
        source.artifact_id: [] for source in doc.sources
    }
    for mapping in doc.mappings:
        source = doc.sources[mapping.source_index]
        bucket = attributed[source.artifact_id]
        if isinstance(mapping, IdentityLineageMapping):
            for key in keys:
                if (
                    isinstance(key, int)
                    and mapping.output_offset
                    <= key
                    < mapping.output_offset + mapping.count
                ):
                    bucket.append(
                        (
                            key,
                            ItemLocator.from_key(
                                source.item_kind,
                                key - mapping.output_offset + mapping.source_offset,
                            ),
                            mapping.role,
                        )
                    )
        else:
            source_keys_by_output: dict[int | str, list[int | str]] = {}
            for output_key, source_key in mapping.pairs:
                source_keys_by_output.setdefault(output_key, []).append(source_key)
            for key in keys:
                for source_key in source_keys_by_output.get(key, ()):
                    bucket.append(
                        (
                            key,
                            ItemLocator.from_key(source.item_kind, source_key),
                            mapping.role,
                        )
                    )
    return attributed


def step_upstream(
    doc: RecordLineageDocument,
    keys: Iterable[ItemKey],
) -> dict[UUID, list[tuple[ItemLocator, str | None]]]:
    """Map output keys of ``doc`` to the items they derive from, per source.

    Identity mappings translate an integer output index inside
    ``[output_offset, output_offset + count)`` to the shifted source index;
    explicit mappings follow their ``(output_key, source_key)`` pairs, so one
    output item can derive from several source items. Sources with no match
    for the given keys hold an empty list.
    """

    attributed = _attributed_upstream(doc, keys)
    return {
        artifact_id: [(locator, role) for _key, locator, role in matches]
        for artifact_id, matches in attributed.items()
    }


def _attributed_downstream(
    doc: RecordLineageDocument,
    source_artifact_id: UUID,
    keys: Iterable[ItemKey],
) -> list[_AttributedMatch]:
    """``(source key, output locator, role)`` triples for one source artifact."""
    attributed: list[_AttributedMatch] = []
    for mapping in doc.mappings:
        source = doc.sources[mapping.source_index]
        if source.artifact_id != source_artifact_id:
            continue
        if isinstance(mapping, IdentityLineageMapping):
            for key in keys:
                if (
                    isinstance(key, int)
                    and mapping.source_offset
                    <= key
                    < mapping.source_offset + mapping.count
                ):
                    attributed.append(
                        (
                            key,
                            ItemLocator.from_key(
                                doc.output_kind,
                                key - mapping.source_offset + mapping.output_offset,
                            ),
                            mapping.role,
                        )
                    )
        else:
            output_keys_by_source: dict[int | str, list[int | str]] = {}
            for output_key, source_key in mapping.pairs:
                output_keys_by_source.setdefault(source_key, []).append(output_key)
            for key in keys:
                for output_key in output_keys_by_source.get(key, ()):
                    attributed.append(
                        (
                            key,
                            ItemLocator.from_key(doc.output_kind, output_key),
                            mapping.role,
                        )
                    )
    return attributed


def step_downstream(
    doc: RecordLineageDocument,
    source_artifact_id: UUID,
    keys: Iterable[ItemKey],
) -> list[tuple[ItemLocator, str | None]]:
    """Inverse of :func:`step_upstream`.

    Given item keys on one of ``doc``'s sources, returns every output item on
    ``doc`` that derives from them.
    """

    return [
        (locator, role)
        for _key, locator, role in _attributed_downstream(doc, source_artifact_id, keys)
    ]


@dataclass(frozen=True, slots=True)
class _Graph:
    """Artifact-level adjacency: parents of each child, children of each parent."""

    parents: Mapping[UUID, tuple[UUID, ...]]
    children: Mapping[UUID, tuple[UUID, ...]]
    input_ports_by_edge: Mapping[tuple[UUID, UUID], tuple[str, ...]]


def _lineage_graph(nodes: Mapping[UUID, LineageArtifactNode]) -> _Graph:
    """Adjacency over the loaded nodes, dropping dangling edges.

    A partially loaded graph (an artifact the caller did not include) cannot
    be traversed anyway -- it carries no document and no type -- so edges that
    name a missing endpoint are dropped rather than crashing propagation.
    """

    ports_by_parent: dict[UUID, dict[UUID, set[str]]] = {}
    for node in nodes.values():
        ports = ports_by_parent.setdefault(node.artifact_id, {})
        declared_edges: list[tuple[str, UUID]] = list(node.parent_edges)
        if node.record_lineage is not None:
            declared_edges.extend(
                (source.input_port, source.artifact_id)
                for source in node.record_lineage.sources
            )
        declared_edges.extend(node.map_layer_sources)
        for input_port, parent_id in declared_edges:
            if parent_id not in nodes:
                continue
            ports.setdefault(parent_id, set()).add(input_port)

    parents: dict[UUID, tuple[UUID, ...]] = {}
    children: dict[UUID, list[UUID]] = {}
    input_ports_by_edge: dict[tuple[UUID, UUID], tuple[str, ...]] = {}
    for child_id, ports in ports_by_parent.items():
        ordered = tuple(ports)
        parents[child_id] = ordered
        for parent_id in ordered:
            children.setdefault(parent_id, []).append(child_id)
            input_ports_by_edge[(parent_id, child_id)] = tuple(sorted(ports[parent_id]))
    return _Graph(
        parents=parents,
        children={parent: tuple(ids) for parent, ids in children.items()},
        input_ports_by_edge=input_ports_by_edge,
    )


def _breadth_first(
    adjacency: Mapping[UUID, tuple[UUID, ...]],
    start: UUID,
    max_hops: int,
) -> tuple[dict[UUID, int], dict[UUID, list[UUID]]]:
    """Depth of every node within ``max_hops`` plus all shortest-path parents."""

    depths: dict[UUID, int] = {start: 0}
    parent_lists: dict[UUID, list[UUID]] = {}
    frontier: list[UUID] = [start]
    depth = 0
    while frontier and depth < max_hops:
        depth += 1
        discovered: list[UUID] = []
        for node in frontier:
            for neighbor in adjacency.get(node, ()):
                if neighbor in depths:
                    if depths[neighbor] == depth:
                        parent_list = parent_lists[neighbor]
                        if node not in parent_list:
                            parent_list.append(node)
                    continue
                depths[neighbor] = depth
                parent_lists[neighbor] = [node]
                discovered.append(neighbor)
        frontier = list(dict.fromkeys(discovered))
    return depths, parent_lists


def _paths_to_root(
    parent_lists: Mapping[UUID, Sequence[UUID]],
    node: UUID,
    start: UUID,
) -> list[list[UUID]]:
    """Every shortest path from ``start`` to ``node``, as start-first chains."""

    if node == start:
        return [[start]]
    chains: list[list[UUID]] = []
    for parent in parent_lists[node]:
        for chain in _paths_to_root(parent_lists, parent, start):
            chains.append([*chain, node])
    return chains


def _shortest_paths(
    adjacency: Mapping[UUID, tuple[UUID, ...]],
    start: UUID,
    goal: UUID,
    max_hops: int,
) -> list[tuple[UUID, ...]]:
    """All minimal-length paths from ``start`` to ``goal`` within ``max_hops``."""

    depths, parent_lists = _breadth_first(adjacency, start, max_hops)
    if goal not in depths:
        return []
    return [tuple(chain) for chain in _paths_to_root(parent_lists, goal, start)]


def _doc_links(doc: RecordLineageDocument, artifact_id: UUID) -> bool:
    return any(source.artifact_id == artifact_id for source in doc.sources)


def _propagate_hops(
    nodes: Mapping[UUID, LineageArtifactNode],
    hops: Sequence[_Hop],
    state: _KeyState,
) -> tuple[bool, _KeyState, list[ItemLocator]]:
    """Carry one key/role state across a path's hops.

    An upstream hop reads the document on the artifact being left; a
    downstream hop reads the document on the artifact being entered. A hop
    whose document is missing, or whose document does not name the other
    artifact as a source, breaks the path: it returns ``complete=False`` and
    the caller reports ``artifact_only`` instead of guessing. Roles ride along
    with the keys they were derived under, so semantic roles survive several
    hops. The returned locators are those produced by the final hop.
    """

    current: _KeyState = {key: set(roles) for key, roles in state.items()}
    locators: list[ItemLocator] = []
    for from_id, to_id, hop_kind in hops:
        if hop_kind == "up":
            doc = nodes[from_id].record_lineage
        else:
            doc = nodes[to_id].record_lineage
        if doc is None:
            return False, {}, []
        linked_artifact_id = to_id if hop_kind == "up" else from_id
        if not _doc_links(doc, linked_artifact_id):
            return False, {}, []
        if not current:
            continue
        if hop_kind == "up":
            attributed = _attributed_upstream(doc, list(current)).get(to_id, [])
        else:
            attributed = _attributed_downstream(doc, from_id, list(current))
        next_state: _KeyState = {}
        next_locators: list[ItemLocator] = []
        for source_key, locator, role in attributed:
            carried = current.get(source_key, set())
            roles = set(carried)
            if role is not None:
                roles.add(role)
            key = locator.key()
            if key in next_state:
                next_state[key].update(roles)
            else:
                next_state[key] = roles
                next_locators.append(locator)
        current = next_state
        locators = next_locators
    return True, current, locators


def _up_hops(path: Sequence[UUID]) -> list[_Hop]:
    return [(path[index], path[index + 1], "up") for index in range(len(path) - 1)]


def _down_hops(path: Sequence[UUID]) -> list[_Hop]:
    return [(path[index], path[index + 1], "down") for index in range(len(path) - 1)]


def _merge_resolved_items(
    items: Iterable[ResolvedLineageItem],
) -> tuple[ResolvedLineageItem, ...]:
    """Deduplicate items preserving order, merging roles for the same item."""

    roles_by_item: dict[tuple[UUID, str | None, ItemLocator], set[str]] = {}
    order: list[tuple[UUID, str | None, ItemLocator]] = []
    for item in items:
        identity = (item.artifact_id, item.layer_id, item.locator)
        if identity not in roles_by_item:
            roles_by_item[identity] = set()
            order.append(identity)
        roles_by_item[identity].update(item.roles)
    return tuple(
        ResolvedLineageItem(
            artifact_id=artifact_id,
            locator=locator,
            layer_id=layer_id,
            roles=tuple(sorted(roles_by_item[(artifact_id, layer_id, locator)])),
        )
        for artifact_id, layer_id, locator in order
    )


def _sibling_routes(
    graph: _Graph,
    source_artifact_id: UUID,
    target_id: UUID,
    max_hops: int,
) -> list[tuple[UUID, int, list[tuple[UUID, ...]], list[tuple[UUID, ...]]]]:
    """Common-ancestor routes between two artifacts.

    Each entry is ``(ancestor, up_hops, up_paths, down_paths)``; all entries
    share the minimal ``(total_hops, up_hops)`` the graph offers. ``self``
    routes never appear: an ancestor equal to either endpoint is the upstream
    or downstream case, which the caller checks first.
    """

    depths, parent_lists = _breadth_first(graph.parents, source_artifact_id, max_hops)
    best: tuple[int, int] | None = None
    best_ancestors: list[tuple[UUID, int, list[tuple[UUID, ...]]]] = []
    for ancestor, up_hops in depths.items():
        if ancestor == source_artifact_id or ancestor == target_id:
            continue
        down_paths = _shortest_paths(
            graph.children, ancestor, target_id, max_hops - up_hops
        )
        if not down_paths:
            continue
        candidate = (up_hops + len(down_paths[0]) - 1, up_hops)
        if best is None or candidate < best:
            best = candidate
            best_ancestors = [(ancestor, up_hops, down_paths)]
        elif candidate == best:
            best_ancestors.append((ancestor, up_hops, down_paths))
    if best is None:
        return []
    routes: list[tuple[UUID, int, list[tuple[UUID, ...]], list[tuple[UUID, ...]]]] = []
    for ancestor, up_hops, down_paths in best_ancestors:
        up_paths = [
            tuple(chain)
            for chain in _paths_to_root(parent_lists, ancestor, source_artifact_id)
        ]
        routes.append((ancestor, up_hops, up_paths, down_paths))
    return routes


type _RouteState = tuple[UUID, UUID | None, _HopKind | None, bool]


@dataclass(slots=True)
class _LinkedStateValue:
    """Aggregated record state for all shortest paths to one search state."""

    keys: _KeyState | None
    locators: dict[ItemKey, ItemLocator]
    roles: set[str]
    input_ports: set[str]


@dataclass(frozen=True, slots=True)
class _LinkedEvaluation:
    hops: int
    record_complete: bool
    keys: _KeyState
    locators: tuple[ItemLocator, ...]
    roles: tuple[str, ...]
    input_ports: tuple[str, ...]


def _merge_linked_state(target: _LinkedStateValue, source: _LinkedStateValue) -> None:
    """Union another shortest-path state without materializing its paths."""

    if source.keys is not None:
        if target.keys is None:
            target.keys = {}
        for key, roles in source.keys.items():
            target.keys.setdefault(key, set()).update(roles)
        for key, locator in source.locators.items():
            target.locators.setdefault(key, locator)
    target.roles.update(source.roles)
    target.input_ports.update(source.input_ports)


type _LinkLookup = Callable[[UUID], _LinkedEvaluation | None]


def _link_lookup(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    source_artifact_id: UUID,
    targets: Sequence[UUID],
    max_hops: int,
    items: Sequence[ItemLocator],
) -> _LinkLookup:
    """Share one lazy search across all panes and map layers in a request."""
    endpoints = set(targets)
    for target_id in targets:
        target = nodes.get(target_id)
        if target is not None:
            endpoints.update(id_ for _, id_ in target.map_layer_sources)
    search = _linked_evaluations(
        nodes, graph, source_artifact_id, endpoints, max_hops, items
    )
    found: dict[UUID, _LinkedEvaluation] = {}

    def lookup(target_id: UUID) -> _LinkedEvaluation | None:
        if target_id not in found:
            for endpoint, result in search:
                found[endpoint] = result
                if endpoint == target_id:
                    break
        return found.get(target_id)

    return lookup


def _linked_evaluations(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    source_artifact_id: UUID,
    endpoints: set[UUID],
    max_hops: int,
    items: Sequence[ItemLocator],
) -> Iterator[tuple[UUID, _LinkedEvaluation]]:
    """Shortest routes that intentionally cross one or more relation outputs.

    Normal lineage paths can move up to an ancestor and then down to a sibling.
    They cannot move down to a common child and back up, because an arbitrary
    join or aggregate is not evidence that its inputs correspond. A document
    carrying ``relation=True`` opts its mapped sources into exactly that turn.

    Record states from equivalent shortest paths are unioned as the breadth-
    first search advances. No path list is materialized, so a diamond-shaped
    graph cannot cause exponential memory growth. Its state space is bounded
    by graph edges and the two possible incoming directions, even with cycles.
    """

    if not any(
        node.record_lineage is not None and node.record_lineage.relation
        for node in nodes.values()
    ):
        return

    start: _RouteState = (source_artifact_id, None, None, False)
    depths: dict[_RouteState, int] = {start: 0}
    frontier: dict[_RouteState, _LinkedStateValue] = {
        start: _LinkedStateValue(
            keys={item.key(): set() for item in items},
            locators={item.key(): item for item in items},
            roles=set(),
            input_ports=set(),
        )
    }

    for depth in range(1, max_hops + 1):
        discovered: dict[_RouteState, _LinkedStateValue] = {}
        for state, value in sorted(
            frontier.items(), key=lambda item: tuple(str(part) for part in item[0])
        ):
            current_id, previous_id, previous_kind, crossed_relation = state
            neighbors: list[tuple[UUID, _HopKind]] = [
                *((parent_id, "up") for parent_id in graph.parents.get(current_id, ())),
                *(
                    (child_id, "down")
                    for child_id in graph.children.get(current_id, ())
                ),
            ]
            neighbors.sort(key=lambda item: (str(item[0]), item[1]))
            for neighbor_id, next_kind in neighbors:
                if neighbor_id == previous_id:
                    continue
                crossing = previous_kind == "down" and next_kind == "up"
                if crossing:
                    doc = nodes[current_id].record_lineage
                    if (
                        doc is None
                        or not doc.relation
                        or previous_id is None
                        or not _doc_links(doc, previous_id)
                        or not _doc_links(doc, neighbor_id)
                    ):
                        continue
                next_state: _RouteState = (
                    neighbor_id,
                    current_id,
                    next_kind,
                    crossed_relation or crossing,
                )
                hop: _Hop = (current_id, neighbor_id, next_kind)
                existing_depth = depths.get(next_state)
                if existing_depth is not None and existing_depth != depth:
                    continue
                depths.setdefault(next_state, depth)

                next_keys: _KeyState | None = None
                next_locators: dict[ItemKey, ItemLocator] = {}
                if value.keys is not None:
                    complete, propagated, locators = _propagate_hops(
                        nodes, [hop], value.keys
                    )
                    if complete:
                        next_keys = propagated
                        next_locators = {locator.key(): locator for locator in locators}
                hop_roles, hop_ports = _collect_route_labels(nodes, graph, [hop])
                candidate = _LinkedStateValue(
                    keys=next_keys,
                    locators=next_locators,
                    roles={*value.roles, *hop_roles},
                    input_ports={*value.input_ports, *hop_ports},
                )
                existing = discovered.get(next_state)
                if existing is None:
                    discovered[next_state] = candidate
                else:
                    _merge_linked_state(existing, candidate)

        targets: dict[UUID, _LinkedStateValue] = {}
        for (target_id, _, _, crossed), value in discovered.items():
            if crossed and target_id in endpoints:
                aggregate = targets.setdefault(
                    target_id, _LinkedStateValue(None, {}, set(), set())
                )
                _merge_linked_state(aggregate, value)
        for target_id, combined in targets.items():
            endpoints.remove(target_id)
            keys = {} if combined.keys is None else combined.keys
            yield (
                target_id,
                _LinkedEvaluation(
                    hops=depth,
                    record_complete=combined.keys is not None,
                    keys=keys,
                    locators=tuple(combined.locators.values()),
                    roles=tuple(sorted(combined.roles)),
                    input_ports=tuple(sorted(combined.input_ports)),
                ),
            )
        frontier = discovered
        if not frontier or not endpoints:
            break


def _propagate_routes(
    nodes: Mapping[UUID, LineageArtifactNode],
    items: Sequence[ItemLocator],
    routes: Iterable[Sequence[_Hop]],
    target_id: UUID,
) -> tuple[bool, list[ResolvedLineageItem]]:
    """Propagate the selected items along several hop paths at once.

    Returns ``complete=True`` when at least one path carried record lineage on
    every hop, together with that path's items. A path whose lineage breaks
    contributes nothing: its matches are unknown, not empty.
    """

    initial: _KeyState = {item.key(): set() for item in items}
    complete_matches: list[ResolvedLineageItem] = []
    any_complete = False
    for hops in routes:
        complete, final_state, locators = _propagate_hops(nodes, hops, initial)
        if not complete:
            continue
        any_complete = True
        for locator in locators:
            complete_matches.append(
                ResolvedLineageItem(
                    artifact_id=target_id,
                    locator=locator,
                    roles=tuple(sorted(final_state.get(locator.key(), set()))),
                )
            )
    return any_complete, complete_matches


def _resolve_leaf_target(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    source_artifact_id: UUID,
    items: Sequence[ItemLocator],
    target_id: UUID,
    max_hops: int,
    links: _LinkLookup,
) -> tuple[
    Literal["resolved", "artifact_only", "unrelated"],
    LineageRelationship,
    int | None,
    tuple[ResolvedLineageItem, ...],
]:
    """Resolve the selected items against one non-container target artifact."""

    if target_id == source_artifact_id:
        matches = _merge_resolved_items(
            ResolvedLineageItem(artifact_id=target_id, locator=locator, roles=())
            for locator in items
        )
        return "resolved", "self", 0, matches

    upstream_paths = _shortest_paths(
        graph.parents, source_artifact_id, target_id, max_hops
    )
    directed_fallback: (
        tuple[
            Literal["artifact_only"],
            LineageRelationship,
            int,
            tuple[ResolvedLineageItem, ...],
        ]
        | None
    ) = None
    if upstream_paths:
        complete, matches = _propagate_routes(
            nodes,
            items,
            [_up_hops(path) for path in upstream_paths],
            target_id,
        )
        hops = len(upstream_paths[0]) - 1
        if complete:
            return (
                "resolved",
                "upstream",
                hops,
                _merge_resolved_items(matches),
            )
        directed_fallback = ("artifact_only", "upstream", hops, ())

    downstream_paths = (
        []
        if directed_fallback is not None
        else _shortest_paths(graph.children, source_artifact_id, target_id, max_hops)
    )
    if downstream_paths:
        complete, matches = _propagate_routes(
            nodes,
            items,
            [_down_hops(path) for path in downstream_paths],
            target_id,
        )
        hops = len(downstream_paths[0]) - 1
        if complete:
            return (
                "resolved",
                "downstream",
                hops,
                _merge_resolved_items(matches),
            )
        directed_fallback = ("artifact_only", "downstream", hops, ())

    linked = links(target_id)
    linked_matches: tuple[ResolvedLineageItem, ...] = ()
    if linked is not None and linked.record_complete:
        linked_matches = _merge_resolved_items(
            ResolvedLineageItem(
                artifact_id=target_id,
                locator=locator,
                roles=tuple(sorted(linked.keys.get(locator.key(), set()))),
            )
            for locator in linked.locators
        )

    if linked is not None and linked.record_complete and directed_fallback is not None:
        return "resolved", "linked", linked.hops, linked_matches

    if directed_fallback is not None:
        return directed_fallback

    sibling_routes = _sibling_routes(graph, source_artifact_id, target_id, max_hops)
    sibling_result: (
        tuple[
            Literal["resolved", "artifact_only"],
            Literal["sibling"],
            int,
            tuple[ResolvedLineageItem, ...],
        ]
        | None
    ) = None
    if sibling_routes:
        routes: list[list[_Hop]] = []
        total_hops: int | None = None
        for _ancestor, up_hops, up_paths, down_paths in sibling_routes:
            for up_path in up_paths:
                for down_path in down_paths:
                    routes.append(_up_hops(up_path) + _down_hops(down_path))
            if total_hops is None:
                total_hops = up_hops + len(down_paths[0]) - 1
        complete, matches = _propagate_routes(nodes, items, routes, target_id)
        if total_hops is None:
            raise RuntimeError("Sibling route did not carry a hop count")
        if complete:
            sibling_result = (
                "resolved",
                "sibling",
                total_hops,
                _merge_resolved_items(matches),
            )
        else:
            sibling_result = ("artifact_only", "sibling", total_hops, ())

    if (
        linked is not None
        and linked.record_complete
        and (
            sibling_result is None
            or sibling_result[0] == "artifact_only"
            or linked.hops <= sibling_result[2]
        )
    ):
        return "resolved", "linked", linked.hops, linked_matches

    if sibling_result is not None:
        return sibling_result

    if linked is not None:
        return "artifact_only", "linked", linked.hops, ()

    return "unrelated", "unrelated", None, ()


def _resolve_container_target(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    source_artifact_id: UUID,
    items: Sequence[ItemLocator],
    target: LineageArtifactNode,
    max_hops: int,
    links: _LinkLookup,
) -> ResolvedTargetLineage:
    """Resolve a composite map container by unpacking its layer sources.

    Each layer's source artifact is resolved as a leaf target and its matches
    are aggregated under the container, tagged with the layer id. The status
    is ``"resolved"`` when at least one related layer resolved at record level,
    ``"artifact_only"`` when layers relate only at artifact level, and
    ``"unrelated"`` when no layer relates at all; relationship and hop count
    come from the closest related layer.
    """

    related: list[
        tuple[
            int,
            int,
            LineageRelationship,
            str,
            Literal["resolved", "artifact_only"],
            tuple[ResolvedLineageItem, ...],
        ]
    ] = []
    for layer_id, layer_source_id in target.map_layer_sources:
        layer_status, relationship, hops, matches = _resolve_leaf_target(
            nodes,
            graph,
            source_artifact_id,
            items,
            layer_source_id,
            max_hops,
            links,
        )
        if layer_status == "unrelated":
            continue
        related.append(
            (
                hops if hops is not None else max_hops + 1,
                _DIRECTION_RANK.get(relationship, 3),
                relationship,
                layer_id,
                layer_status,
                matches,
            )
        )
    if not related:
        return ResolvedTargetLineage(
            artifact_id=target.artifact_id,
            artifact_type=target.artifact_type,
            status="unrelated",
            relationship="unrelated",
            hops=None,
            matches=(),
        )
    related.sort(key=lambda layer: (layer[0], layer[1]))
    best_hops, _best_rank, best_relationship, _layer_id, _status, _matches = related[0]
    status: Literal["resolved", "artifact_only"] = (
        "resolved"
        if any(layer[4] == "resolved" for layer in related)
        else "artifact_only"
    )
    combined: list[ResolvedLineageItem] = []
    for _hops, _rank, _relationship, layer_id, _layer_status, matches in related:
        for match in matches:
            combined.append(
                ResolvedLineageItem(
                    artifact_id=match.artifact_id,
                    locator=match.locator,
                    layer_id=layer_id,
                    roles=match.roles,
                )
            )
    return ResolvedTargetLineage(
        artifact_id=target.artifact_id,
        artifact_type=target.artifact_type,
        status=status,
        relationship=best_relationship,
        hops=best_hops,
        matches=_merge_resolved_items(combined),
    )


def resolve_lineage(
    nodes: Mapping[UUID, LineageArtifactNode],
    *,
    source_artifact_id: UUID,
    items: Sequence[ItemLocator],
    target_artifact_ids: Sequence[UUID],
    max_hops: int = 8,
) -> dict[UUID, ResolvedTargetLineage]:
    """Propagate selected items from one source artifact onto target artifacts.

    The graph is read from ``parent_edges``, ``record_lineage.sources``, and
    ``map_layer_sources``. For each target, the engine follows, in order, the
    shortest upstream path, the shortest downstream path, and the shortest
    common-ancestor path (minimal total hops, then minimal upward hops), or a
    path through an output explicitly marked as a bidirectional relation, all
    bounded by ``max_hops``. Record-level answers require a record-lineage
    document on every hop of a shortest path; a missing document anywhere
    degrades the target to ``artifact_only`` rather than guessing. Composite
    map containers resolve through their layer sources (see
    :func:`_resolve_container_target`).
    """

    graph = _lineage_graph(nodes)
    links = _link_lookup(
        nodes, graph, source_artifact_id, target_artifact_ids, max_hops, items
    )
    results: dict[UUID, ResolvedTargetLineage] = {}
    for target_id in target_artifact_ids:
        target = nodes.get(target_id)
        if target is None:
            results[target_id] = ResolvedTargetLineage(
                artifact_id=target_id,
                artifact_type="",
                status="unrelated",
                relationship="unrelated",
                hops=None,
                matches=(),
            )
            continue
        if target.map_layer_sources:
            results[target_id] = _resolve_container_target(
                nodes,
                graph,
                source_artifact_id,
                items,
                target,
                max_hops,
                links,
            )
            continue
        status, relationship, hops, matches = _resolve_leaf_target(
            nodes,
            graph,
            source_artifact_id,
            items,
            target_id,
            max_hops,
            links,
        )
        results[target_id] = ResolvedTargetLineage(
            artifact_id=target_id,
            artifact_type=target.artifact_type,
            status=status,
            relationship=relationship,
            hops=hops,
            matches=matches,
        )
    return results


def _collect_route_labels(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    hops: Sequence[_Hop],
) -> tuple[set[str], list[str]]:
    """Roles and input ports one hop path carries between two artifacts."""

    roles: set[str] = set[str]()
    via_input_ports: list[str] = []
    for from_id, to_id, hop_kind in hops:
        if hop_kind == "up":
            doc = nodes[from_id].record_lineage
        else:
            doc = nodes[to_id].record_lineage
        linked_artifact_id = to_id if hop_kind == "up" else from_id
        if doc is not None:
            for mapping in doc.mappings:
                source = doc.sources[mapping.source_index]
                if source.artifact_id != linked_artifact_id:
                    continue
                if mapping.role is not None:
                    roles.add(mapping.role)
        edge = (to_id, from_id) if hop_kind == "up" else (from_id, to_id)
        for input_port in graph.input_ports_by_edge.get(edge, ()):
            if input_port not in via_input_ports:
                via_input_ports.append(input_port)
    return roles, via_input_ports


def _evaluate_endpoint(
    nodes: Mapping[UUID, LineageArtifactNode],
    graph: _Graph,
    source_artifact_id: UUID,
    endpoint_id: UUID,
    max_hops: int,
    links: _LinkLookup,
) -> _EndpointEvaluation | None:
    """Best route from the source artifact to one endpoint artifact.

    Returns ``(relationship, hops, roles, via_input_ports, record_complete)``.
    ``record_complete`` is true when every hop of at least one shortest path
    carries a record-lineage document linking the two artifacts it connects.
    Complete directed routes win first. An explicit relation then wins over an
    incomplete directed route or a broad common-ancestor route.
    """

    def route_is_complete(hop_routes: Iterable[list[_Hop]]) -> bool:
        for hops in hop_routes:
            if all(
                _hop_links_artifacts(nodes, from_id, to_id, hop_kind)
                for from_id, to_id, hop_kind in hops
            ):
                return True
        return False

    def route_labels(hop_routes: Iterable[list[_Hop]]) -> tuple[set[str], list[str]]:
        roles: set[str] = set[str]()
        via_input_ports: list[str] = []
        for route in hop_routes:
            route_roles, route_ports = _collect_route_labels(nodes, graph, route)
            roles.update(route_roles)
            for input_port in route_ports:
                if input_port not in via_input_ports:
                    via_input_ports.append(input_port)
        return roles, via_input_ports

    directed_fallback: _EndpointEvaluation | None = None
    downstream_paths = _shortest_paths(
        graph.children, source_artifact_id, endpoint_id, max_hops
    )
    if downstream_paths:
        routes = [_down_hops(path) for path in downstream_paths]
        roles, via_input_ports = route_labels(routes)
        evaluation: _EndpointEvaluation = (
            "downstream",
            len(downstream_paths[0]) - 1,
            tuple(sorted(roles)),
            tuple(via_input_ports),
            route_is_complete(routes),
        )
        if evaluation[4]:
            return evaluation
        directed_fallback = evaluation

    upstream_paths = (
        []
        if directed_fallback is not None
        else _shortest_paths(graph.parents, source_artifact_id, endpoint_id, max_hops)
    )
    if upstream_paths:
        routes = [_up_hops(path) for path in upstream_paths]
        roles, via_input_ports = route_labels(routes)
        evaluation = (
            "upstream",
            len(upstream_paths[0]) - 1,
            tuple(sorted(roles)),
            tuple(via_input_ports),
            route_is_complete(routes),
        )
        if evaluation[4]:
            return evaluation
        directed_fallback = evaluation

    linked = links(endpoint_id)
    if linked is not None and linked.record_complete and directed_fallback is not None:
        return (
            "linked",
            linked.hops,
            linked.roles,
            linked.input_ports,
            True,
        )

    if directed_fallback is not None:
        return directed_fallback

    sibling_routes = _sibling_routes(graph, source_artifact_id, endpoint_id, max_hops)
    sibling_evaluation: _EndpointEvaluation | None = None
    if sibling_routes:
        routes: list[list[_Hop]] = []
        total_hops = 0
        for _ancestor, up_hops, up_paths, down_paths in sibling_routes:
            for up_path in up_paths:
                for down_path in down_paths:
                    routes.append(_up_hops(up_path) + _down_hops(down_path))
            total_hops = up_hops + len(down_paths[0]) - 1
        roles, via_input_ports = route_labels(routes)
        sibling_evaluation = (
            "sibling",
            total_hops,
            tuple(sorted(roles)),
            tuple(via_input_ports),
            route_is_complete(routes),
        )

    if (
        linked is not None
        and linked.record_complete
        and (
            sibling_evaluation is None
            or not sibling_evaluation[4]
            or linked.hops <= sibling_evaluation[1]
        )
    ):
        return (
            "linked",
            linked.hops,
            linked.roles,
            linked.input_ports,
            True,
        )

    if sibling_evaluation is not None:
        return sibling_evaluation

    if linked is not None:
        return (
            "linked",
            linked.hops,
            linked.roles,
            linked.input_ports,
            False,
        )

    return None


def _hop_links_artifacts(
    nodes: Mapping[UUID, LineageArtifactNode],
    from_id: UUID,
    to_id: UUID,
    hop_kind: _HopKind,
) -> bool:
    """Whether one hop's document exists and links the two artifacts."""

    if hop_kind == "up":
        doc = nodes[from_id].record_lineage
        linked_artifact_id = to_id
    else:
        doc = nodes[to_id].record_lineage
        linked_artifact_id = from_id
    return doc is not None and _doc_links(doc, linked_artifact_id)


def find_related_artifacts(
    nodes: Mapping[UUID, LineageArtifactNode],
    *,
    artifact_id: UUID,
    candidate_artifact_ids: Sequence[UUID],
    max_hops: int = 8,
) -> list[RelatedArtifactEntry]:
    """Rank candidate artifacts by how they relate to the active artifact.

    Each candidate is related through itself or, for composite map containers,
    through one of its layer sources; the closest endpoint (minimal hops,
    then downstream before upstream before sibling before linked) decides the entry's
    relationship, roles, and input ports. ``has_record_lineage`` is true when
    every hop of a shortest path -- to the candidate itself or to one of its
    layer sources -- carries a record-lineage document linking the artifacts
    it connects. Results sort record-lineage candidates first, then by
    direction, hop count, and artifact id.
    """

    graph = _lineage_graph(nodes)
    links = _link_lookup(
        nodes, graph, artifact_id, candidate_artifact_ids, max_hops, ()
    )
    entries: list[RelatedArtifactEntry] = []
    for candidate_id in candidate_artifact_ids:
        if candidate_id == artifact_id:
            continue
        candidate = nodes.get(candidate_id)
        if candidate is None:
            continue
        endpoints: list[UUID] = [candidate_id]
        endpoints.extend(
            layer_source_id
            for _layer_id, layer_source_id in candidate.map_layer_sources
        )
        best: _EndpointEvaluation | None = None
        has_record_lineage = False
        for endpoint_id in endpoints:
            evaluation = _evaluate_endpoint(
                nodes, graph, artifact_id, endpoint_id, max_hops, links
            )
            if evaluation is None:
                continue
            if evaluation[4]:
                has_record_lineage = True
            if best is None or (
                evaluation[1],
                _DIRECTION_RANK.get(evaluation[0], 3),
            ) < (best[1], _DIRECTION_RANK.get(best[0], 3)):
                best = evaluation
        if best is None:
            continue
        relationship, hops, roles, via_input_ports, _complete = best
        entries.append(
            RelatedArtifactEntry(
                artifact_id=candidate_id,
                artifact_type=candidate.artifact_type,
                relationship=relationship,
                hops=hops,
                has_record_lineage=has_record_lineage,
                roles=roles,
                via_input_ports=via_input_ports,
            )
        )
    entries.sort(
        key=lambda entry: (
            0 if entry.has_record_lineage else 1,
            _DIRECTION_RANK.get(entry.relationship, 3),
            entry.hops,
            str(entry.artifact_id),
        )
    )
    return entries
