"""Spatial contract modules keep their use-case boundaries.

The facade `grafy_core.spatial_contracts` re-exports the public definitions of
the five split modules; the leaves never import the facade and only use the
allowed dependency edges between each other.
"""

import ast
import importlib
from importlib.util import resolve_name
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
CORE_DIR = REPO_ROOT / "libs" / "core" / "src" / "grafy_core"

FACADE = "spatial_contracts"
SPLIT_MODULES = (
    "spatial_bounds",
    "spatial.styles",
    "spatial_features",
    "spatial.maps",
    "spatial.metadata",
)
GRAFY_CORE_PREFIX = "grafy_core."
ALLOWED_EDGES: dict[str, frozenset[str]] = {
    "spatial_bounds": frozenset(),
    "spatial.styles": frozenset(),
    "spatial_features": frozenset({"spatial_bounds"}),
    "spatial.maps": frozenset({"spatial_bounds", "spatial.styles"}),
    "spatial.metadata": frozenset({"spatial_bounds"}),
}
EXPECTED_PRIVATE_DEFINITIONS: dict[str, frozenset[str]] = {
    "spatial_bounds": frozenset(),
    "spatial.styles": frozenset(),
    "spatial_features": frozenset(
        {"_UploadedFeatureCollection", "_validate_geometry", "_collect_positions"}
    ),
    "spatial.maps": frozenset({"_validate_ref"}),
    "spatial.metadata": frozenset(),
}


def _source(module: str) -> str:
    return (
        CORE_DIR.joinpath(*module.split("."))
        .with_suffix(".py")
        .read_text(encoding="utf-8")
    )


def _referenced_split_modules(node: ast.AST, source: str = FACADE) -> set[str]:
    candidates: list[str] = []
    if isinstance(node, ast.Import):
        candidates = [alias.name for alias in node.names]
    elif isinstance(node, ast.ImportFrom):
        package = (GRAFY_CORE_PREFIX + source).rpartition(".")[0]
        try:
            module = resolve_name("." * node.level + (node.module or ""), package)
        except ImportError:
            return set()
        candidates = [module, *(f"{module}.{alias.name}" for alias in node.names)]
    return {
        candidate.removeprefix(GRAFY_CORE_PREFIX)
        for candidate in candidates
        if candidate.startswith(GRAFY_CORE_PREFIX)
        and candidate.removeprefix(GRAFY_CORE_PREFIX) in (*SPLIT_MODULES, FACADE)
    }


def _imported_split_modules(tree: ast.Module, source: str = FACADE) -> set[str]:
    modules: set[str] = set()
    for node in ast.walk(tree):
        modules.update(_referenced_split_modules(node, source))
    return modules


def _top_level_definitions(tree: ast.Module) -> list[str]:
    names: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.TypeAlias):
            target = node.name
            assert isinstance(target, ast.Name)
            names.append(target.id)
        elif isinstance(node, ast.ClassDef | ast.FunctionDef | ast.AsyncFunctionDef):
            names.append(node.name)
        elif isinstance(node, ast.Assign):
            names.extend(
                target.id for target in node.targets if isinstance(target, ast.Name)
            )
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names.append(node.target.id)
    return names


def _public_leaf_definitions() -> dict[str, str]:
    definitions: dict[str, str] = {}
    for module_name in SPLIT_MODULES:
        for name in _top_level_definitions(ast.parse(_source(module_name))):
            if name.startswith("_"):
                continue
            assert name not in definitions, f"{name} defined in more than one leaf"
            definitions[name] = module_name
    return definitions


def test_leaves_use_only_the_allowed_dependency_edges() -> None:
    for module_name in SPLIT_MODULES:
        imported = _imported_split_modules(ast.parse(_source(module_name)), module_name)
        allowed = ALLOWED_EDGES[module_name]
        assert imported <= allowed, (
            f"{module_name} imports {sorted(imported - allowed)}; allowed edges "
            f"are {sorted(allowed)}"
        )


def test_facade_imports_every_split_module() -> None:
    imported = _imported_split_modules(ast.parse(_source(FACADE)))
    assert imported == set(SPLIT_MODULES)


def test_no_split_module_imports_a_private_name() -> None:
    for module_name in (FACADE, *SPLIT_MODULES):
        tree = ast.parse(_source(module_name))
        for node in ast.walk(tree):
            if not isinstance(node, ast.ImportFrom):
                continue
            referenced = _referenced_split_modules(node, module_name)
            if not referenced:
                continue
            for alias in node.names:
                assert not alias.name.startswith("_"), (
                    f"{module_name} imports private {alias.name!r} from "
                    f"{sorted(referenced)}"
                )


def test_private_helpers_live_only_in_their_own_module() -> None:
    for module_name in SPLIT_MODULES:
        defined = {
            name
            for name in _top_level_definitions(ast.parse(_source(module_name)))
            if name.startswith("_")
        }
        assert defined == EXPECTED_PRIVATE_DEFINITIONS[module_name]


def test_no_nested_function_definitions() -> None:
    for module_name in (FACADE, *SPLIT_MODULES):
        tree = ast.parse(_source(module_name))
        for node in ast.walk(tree):
            if not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                continue
            nested = [
                inner
                for inner in ast.walk(node)
                if inner is not node
                and isinstance(inner, ast.FunctionDef | ast.AsyncFunctionDef)
            ]
            assert not nested, (
                f"{module_name}.{node.name} nests {sorted(n.name for n in nested)}"
            )


def test_facade_contains_only_the_docstring_and_same_name_reexports() -> None:
    tree = ast.parse(_source(FACADE))
    exported: set[str] = set()
    for node in tree.body:
        if (
            isinstance(node, ast.Expr)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            continue
        assert isinstance(node, ast.ImportFrom), (
            f"facade statement {type(node).__name__} is not a re-export import"
        )
        referenced = _referenced_split_modules(node)
        assert len(referenced) == 1 and referenced <= set(SPLIT_MODULES)
        for alias in node.names:
            assert alias.asname == alias.name, f"{alias.name} is not same-name"
            assert not alias.name.startswith("_")
            exported.add(alias.name)
    assert exported == set(_public_leaf_definitions())


def test_facade_exports_are_the_same_objects_as_the_leaf_definitions() -> None:
    facade = importlib.import_module(f"{GRAFY_CORE_PREFIX}{FACADE}")
    leaf_modules = {
        module_name: importlib.import_module(f"{GRAFY_CORE_PREFIX}{module_name}")
        for module_name in SPLIT_MODULES
    }
    for name, module_name in _public_leaf_definitions().items():
        leaf = leaf_modules[module_name]
        assert hasattr(facade, name), f"facade does not export {name}"
        assert getattr(facade, name) is getattr(leaf, name), (
            f"facade {name} is not the {module_name} object"
        )


def test_producer_and_reader_feature_models_stay_distinct_objects() -> None:
    facade = importlib.import_module(f"{GRAFY_CORE_PREFIX}{FACADE}")
    spatial_features = importlib.import_module(f"{GRAFY_CORE_PREFIX}spatial_features")
    reader = getattr(facade, "GeoFeatureCollectionPayload")
    producer = getattr(facade, "GeoFeatureCollection")
    assert reader is getattr(spatial_features, "GeoFeatureCollectionPayload")
    assert producer is getattr(spatial_features, "GeoFeatureCollection")
    assert producer is not reader


def test_facade_reexports_the_shared_aliases_as_the_same_objects() -> None:
    facade = importlib.import_module(f"{GRAFY_CORE_PREFIX}{FACADE}")
    alias_owners = {
        "GeoBounds": "spatial_bounds",
        "Bounds": "spatial_bounds",
        "GeoCategoryValue": "spatial.styles",
        "GeoFeatureStyle": "spatial.styles",
        "GeoLayerStyle": "spatial.styles",
        "HexColor": "spatial.styles",
        "RasterResampling": "spatial.styles",
        "GeoLayerSource": "spatial.maps",
        "WmsVersion": "spatial.maps",
        "WmsImageFormat": "spatial.maps",
        "BasemapKind": "spatial.maps",
        "GeoPropertyValueType": "spatial.metadata",
    }
    for name, module_name in alias_owners.items():
        leaf = importlib.import_module(f"{GRAFY_CORE_PREFIX}{module_name}")
        assert getattr(facade, name) is getattr(leaf, name), name


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("from .spatial_contracts import GeoBounds", {"spatial_contracts"}),
        ("from .spatial import maps as maps", {"spatial.maps"}),
        ("from grafy_core.spatial import maps as maps", {"spatial.maps"}),
        (
            "import grafy_core.spatial_bounds, grafy_core.spatial.maps",
            {"spatial_bounds", "spatial.maps"},
        ),
        ("from grafy_core.spatial_bounds import Bounds", {"spatial_bounds"}),
        ("from .spatial_features import _validate_geometry", {"spatial_features"}),
        ("from other_package import maps", set[str]()),
        ("from ..spatial.maps import GeoMapLayer", set[str]()),
    ],
)
def test_import_detection_covers_python_import_forms(
    source: str, expected: set[str]
) -> None:
    assert _imported_split_modules(ast.parse(source)) == expected


def test_relative_imports_resolve_from_the_nested_spatial_package() -> None:
    tree = ast.parse("from . import styles\nfrom ..spatial_contracts import GeoBounds")
    assert _imported_split_modules(tree, "spatial.maps") == {"spatial.styles", FACADE}
