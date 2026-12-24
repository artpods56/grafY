"""Compose map nodes, run by the engine and read back by the map services."""

from collections.abc import Sequence
from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from grafy_api.bootstrap.workbench import (
    WorkbenchComponents,
    build_workbench_components,
)
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.geo.queries import FeatureQueries
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_api.features.catalog.schemas import NodeRegistryResponse
from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_api.ports.tiler import TilerPort
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactRefSequence,
    JsonObject,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.artifacts.lineage import ItemLocator
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphInputPlug,
    GraphNode,
    GraphOrigin,
    GraphPoint,
)
from grafy_core.kernel.expansion import expand_graph
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.scheduler import ComputationRequest
from grafy_core.nodes import Ref, UserFacingNodeError
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.runtime.execution import NodeRunError
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.spatial.contracts import (
    GeoFeatureArtifactSource,
    GeoFeatureCollection,
    GeoMapDocument,
    GeoMapLayer,
    GeoVectorStyle,
)
from grafy_shared.config.catalog import CatalogOverrides
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    WS,
    CanvasTiler,
    InMemoryObjectStore,
    store_feature_collection,
    tiler_config,
)

PROJECT_ID = UUID(int=41)


class Maps:
    """One workspace whose stored artifacts feed a Compose map node."""

    def __init__(self, tmp_path: Path) -> None:
        self.uow = InMemoryUnitOfWork()
        self.objects = InMemoryObjectStore()
        storage = cast(FileStoragePort, self.objects)
        self.components: WorkbenchComponents = build_workbench_components(
            workspace=tmp_path, unit_of_work=self.uow, storage=storage
        )
        availability = ArtifactAvailability(self.uow)
        self.queries = FeatureQueries(self.uow, storage, availability)
        self.geo = ArtifactGeoService(
            self.uow,
            storage,
            availability=availability,
            tiler=cast(
                TilerPort, CanvasTiler(Image.new("RGB", (512, 512)), max_level=0)
            ),
            tiler_config=tiler_config(),
        )

    async def add(self, artifact: ArtifactObject) -> ArtifactObject:
        async with self.uow as uow:
            await uow.artifacts.add(artifact)
            await uow.commit()
        return artifact

    async def features(self, name: str, x: float, y: float) -> ArtifactObject:
        feature: JsonObject = {
            "type": "Feature",
            "properties": {"name": name},
            "geometry": {"type": "Point", "coordinates": [x, y]},
        }
        return await store_feature_collection(
            self.uow, self.objects, GeoFeatureCollection.from_features([feature], name)
        )

    async def layer(self, title: str, features: ArtifactObject) -> ArtifactObject:
        layer = GeoMapLayer(
            title=title,
            opacity=0.5,
            source=GeoFeatureArtifactSource(artifact=features.ref()),
            style=GeoVectorStyle(),
        )
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="geo.map_layer",
                schema_version=1,
                content_type="application/json",
                inline_payload=cast(JsonObject, layer.model_dump(mode="json")),
            )
        )

    async def tiff(self, name: str) -> ArtifactObject:
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="file.tiff",
                schema_version=1,
                content_type="image/tiff",
                bucket="bucket",
                object_key=name,
                byte_size=4,
                sha256="a" * 64,
                metadata={"original_filename": name},
            )
        )

    async def virtual(self, tiff: ArtifactObject) -> ArtifactObject:
        raster = VirtualRaster(
            source=Ref[TiffFile].model_validate(tiff.ref().model_dump())
        )
        return await self.add(
            ArtifactObject(
                workspace_id=WS,
                artifact_type="image.virtual_raster",
                schema_version=1,
                content_type="application/json",
                inline_payload=cast(JsonObject, raster.model_dump(mode="json")),
            )
        )

    async def run(
        self, node: GraphNode, origins: Sequence[GraphOrigin]
    ) -> ArtifactObject:
        """Compute one saved Compose map node and return the map it stored."""
        project = ProjectDocument(
            graphs=(
                GraphDefinition(
                    id="main",
                    name="Main",
                    document=GraphDocument(nodes=(node,), origins=tuple(origins)),
                ),
            )
        )
        graph = expand_graph(project, "main", project_id=str(PROJECT_ID))
        [instance] = graph.instances.values()
        runner = self.components.runner_factory.for_project(
            workspace_id=WS, project_id=PROJECT_ID, store=InMemoryResultStore()
        )
        outputs = await runner(
            ComputationRequest(
                fingerprint="map", instance=instance, upstream_fingerprints={}
            )
        )
        ref = outputs["map"]
        assert isinstance(ref, ArtifactRef)
        async with self.uow as uow:
            stored = await uow.artifacts.get(WS, ref.artifact_id)
        assert stored is not None
        return stored

    async def compose(
        self, *values: ArtifactRef | ArtifactRefSequence
    ) -> ArtifactObject:
        """Run v2 with one plug per value and the spare plug the canvas keeps."""
        return await self.run(
            GraphNode(
                kind="builtin",
                id="map",
                operator_id="gis.map.compose",
                operator_version=2,
                config={},
                position=GraphPoint(x=0, y=0),
                input_plugs=(
                    *(
                        GraphInputPlug(id=f"plug-{index}", port="layers")
                        for index in range(len(values))
                    ),
                    GraphInputPlug(id="spare", port="layers"),
                ),
            ),
            [
                GraphOrigin(
                    id=f"origin-{index}",
                    to_node="map",
                    to_port="layers",
                    to_plug=f"plug-{index}",
                    value=value,
                )
                for index, value in enumerate(values)
            ],
        )


def layer_sequence(*layers: ArtifactObject) -> ArtifactRefSequence:
    return ArtifactRefSequence(
        artifact_type="geo.map_layer",
        schema_version=1,
        item_refs=[layer.ref() for layer in layers],
    )


@pytest.fixture
def maps(tmp_path: Path) -> Maps:
    return Maps(tmp_path)


async def test_a_saved_v1_graph_still_runs(maps: Maps) -> None:
    first = await maps.layer("First", await maps.features("one", 10.0, 50.0))
    second = await maps.layer("Second", await maps.features("two", 12.0, 52.0))
    saved_node = GraphNode(
        kind="builtin",
        id="map",
        operator_id="gis.map.compose",
        operator_version=1,
        config={"basemap": "none"},
        position=GraphPoint(x=0, y=0),
    )
    saved_input = GraphOrigin(
        id="layers",
        to_node="map",
        to_port="layers",
        value=layer_sequence(first, second),
    )

    document = await maps.run(saved_node, [saved_input])
    descriptor = await maps.geo.load_geo_render(document, workspace_id=WS)

    assert descriptor.basemap == "none"
    assert [layer.title for layer in descriptor.layers] == ["First", "Second"]
    assert descriptor.initial_bounds == (10.0, 50.0, 12.0, 52.0)


def test_the_catalog_offers_only_v2(maps: Maps) -> None:
    registry = maps.components.plugin_registry
    policy = CatalogPolicy(registry, CatalogOverrides())

    catalog = NodeRegistryResponse.from_snapshot(
        CatalogSnapshot.from_registry(registry),
        policy,
        frozenset(policy.default_workspace_pack_slugs) | {"maps"},
    )

    visible = {
        node.operator_version: node.catalog_visible
        for node in catalog.nodes
        if node.operator_id == "gis.map.compose"
    }
    assert visible == {1: False, 2: True}


async def test_mixed_layers_render_in_plug_order(maps: Maps) -> None:
    tiff = await maps.tiff("sheet.tif")
    virtual = await maps.virtual(await maps.tiff("masked.tif"))
    first = await maps.layer("First", await maps.features("one", 9.0, 39.0))
    second = await maps.layer("Second", await maps.features("two", 12.0, 42.0))
    third = await maps.layer("Third", await maps.features("three", 10.0, 40.0))
    places = await maps.features("Places", 13.0, 43.0)

    document = await maps.compose(
        tiff.ref(),
        virtual.ref(),
        layer_sequence(first, second),
        third.ref(),
        places.ref(),
    )
    descriptor = await maps.geo.load_geo_render(document, workspace_id=WS)

    assert descriptor.kind == "map_document"
    assert [layer.id for layer in descriptor.layers] == [
        str(artifact.id) for artifact in (tiff, virtual, first, second, third, places)
    ]
    assert [layer.title for layer in descriptor.layers] == [
        "sheet.tif",
        "masked.tif",
        "First",
        "Second",
        "Third",
        "Places",
    ]
    assert [layer.source.kind for layer in descriptor.layers] == [
        "raster",
        "raster",
        "geojson",
        "geojson",
        "geojson",
        "geojson",
    ]
    assert [layer.opacity for layer in descriptor.layers] == [1, 1, 0.5, 0.5, 0.5, 1]
    assert descriptor.initial_bounds == (9.0, 39.0, 13.0, 43.0)


async def test_mixed_layers_name_their_feature_sources_once(maps: Maps) -> None:
    styled = await maps.features("Styled", 9.0, 39.0)
    layer = await maps.layer("Layer", styled)
    places = await maps.features("Places", 13.0, 43.0)
    tiff = await maps.tiff("sheet.tif")
    virtual = await maps.virtual(tiff)
    document = await maps.compose(
        places.ref(), tiff.ref(), virtual.ref(), layer.ref(), styled.ref()
    )

    source_ids = await maps.queries.feature_source_ids(document, workspace_id=WS)

    assert source_ids == [places.id, styled.id]


async def test_lineage_names_the_layer_the_map_draws(maps: Maps) -> None:
    places = await maps.features("Places", 13.0, 43.0)
    layer = await maps.layer("Layer", await maps.features("Styled", 9.0, 39.0))
    tiff = await maps.tiff("sheet.tif")
    virtual = await maps.virtual(tiff)
    document = await maps.compose(
        places.ref(), layer_sequence(layer), tiff.ref(), virtual.ref()
    )
    lineage = maps.components.artifact_lineage

    resolved = await lineage.resolve(
        WS,
        source_artifact_id=places.id,
        items=[ItemLocator(kind="feature", index=0)],
        target_artifact_ids=[document.id],
        graph_artifact_ids=[],
    )
    descriptor = await maps.geo.load_geo_render(document, workspace_id=WS)

    assert resolved is not None
    [match] = resolved[document.id].matches
    assert match.artifact_id == places.id
    assert match.layer_id == descriptor.layers[0].id == str(places.id)


@pytest.mark.parametrize("bare", ["features", "tiff", "virtual"])
async def test_a_map_is_downstream_of_each_bare_layer(maps: Maps, bare: str) -> None:
    tiff = await maps.tiff("sheet.tif")
    layers = {
        "features": await maps.features("Places", 13.0, 43.0),
        "tiff": tiff,
        "virtual": await maps.virtual(tiff),
    }
    document = await maps.compose(*(layer.ref() for layer in layers.values()))

    related = await maps.components.artifact_lineage.related(
        WS,
        artifact_id=layers[bare].id,
        candidate_artifact_ids=[document.id],
    )

    assert related is not None
    [entry] = related
    assert entry.artifact_id == document.id
    assert entry.relationship == "downstream"


async def test_an_artifact_connected_twice_fails_the_run(maps: Maps) -> None:
    places = await maps.features("Places", 13.0, 43.0)

    with pytest.raises(NodeRunError, match="connected more than once") as failure:
        await maps.compose(places.ref(), places.ref())

    assert isinstance(failure.value.__cause__, UserFacingNodeError)


async def test_a_stored_document_without_bare_layers_is_unchanged(maps: Maps) -> None:
    layer = await maps.layer("Layer", await maps.features("one", 9.0, 39.0))

    document = await maps.compose(layer.ref())

    assert document.inline_payload == GeoMapDocument(layers=[layer.ref()]).model_dump(
        mode="json"
    )
