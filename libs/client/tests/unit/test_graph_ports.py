"""The client derives the same Graph interfaces as Core, from the catalog (ADR 0040).

``libs/core/tests/unit/fixtures/graph_interfaces.json`` is the shared account of
the rules. Core reads it with operator specs, the client with catalog entries.
"""

import json
from pathlib import Path

import pytest
from grafy_client import CatalogPortResolver, NodeCatalog, graph_interface
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.kernel.interface import InterfacePort
from grafy_core.kernel.project import CanvasDocument

_FIXTURE = json.loads(
    (
        Path(__file__).parents[3]
        / "core"
        / "tests"
        / "unit"
        / "fixtures"
        / "graph_interfaces.json"
    ).read_text()
)
_PROJECT = CanvasDocument.model_validate(_FIXTURE["project"])
_CATALOG = NodeCatalog.model_validate(
    {
        "packs": [],
        "areas": [],
        "tasks": [],
        "plugins": [],
        "artifact_types": [],
        "nodes": _FIXTURE["catalog"],
        "artifact_conversions": [],
    }
)


def _type_fact(key: ArtifactTypeKey) -> dict[str, object]:
    return {"id": key.id, "schema_version": key.schema_version}


def _wire(port: InterfacePort) -> dict[str, object]:
    contract = port.contract
    artifact_type = contract.artifact_type
    return {
        "name": port.name,
        "title": port.title,
        "node_id": port.node_id,
        "source": {
            "call_path": list(port.source.call_path),
            "node_id": port.source.node_id,
            "port": port.source.port,
        },
        "description": contract.description,
        "kind": contract.kind,
        "artifact_type": None if artifact_type is None else _type_fact(artifact_type),
        "artifact_type_variable": contract.artifact_type_variable,
        "also_accepts": [_type_fact(key) for key in contract.also_accepts],
        "service_contracts": [
            {"id": key.id, "version": key.version} for key in contract.service_contracts
        ],
        "shape": contract.shape.value,
        "accepted_shapes": [shape.value for shape in contract.accepted_shapes],
        "required": contract.required,
        "variadic": contract.variadic,
        "instance_plugs": contract.instance_plugs,
        "exclusive_group": contract.exclusive_group,
    }


@pytest.mark.parametrize("graph_id", [graph.id for graph in _PROJECT.graphs])
def test_the_catalog_resolver_exposes_what_the_shared_fixture_says(
    graph_id: str,
) -> None:
    resolver = CatalogPortResolver(_CATALOG)

    interface = graph_interface(_PROJECT, graph_id, resolver)

    exposed = {
        "inputs": [_wire(port) for port in interface.inputs],
        "outputs": [_wire(port) for port in interface.outputs],
    }
    assert exposed == _FIXTURE["interfaces"][graph_id]


@pytest.mark.parametrize(
    ("graph_id", "shapes"),
    [
        ("mapped-edge", {"table": "many"}),
        ("mapped-disabled", {"list": "many", "table": "one"}),
        ("mapped-origin", {"table": "many"}),
        ("nested-mapped", {"table": "many"}),
        (
            "mapped-call",
            {"table@disabled.load@both": "one", "table@disabled.clean@both": "many"},
        ),
        ("mapped-call-twice", {"candidates": "many"}),
    ],
)
def test_a_step_that_runs_once_per_item_exposes_lists(
    graph_id: str, shapes: dict[str, str]
) -> None:
    interface = graph_interface(_PROJECT, graph_id, _CATALOG)

    exposed = {port.name: port.contract.shape.value for port in interface.outputs}
    assert exposed == shapes


def test_a_catalog_can_be_passed_in_place_of_a_resolver() -> None:
    resolved = graph_interface(_PROJECT, "nested", CatalogPortResolver(_CATALOG))

    interface = graph_interface(_PROJECT, "nested", _CATALOG)

    assert interface == resolved
    assert interface.inputs
