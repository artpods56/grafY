"""The annotation vocabulary shared by signature analysis and source edits."""

import ast
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.nodes.ports import PortShape


@dataclass(frozen=True, slots=True)
class PythonTypeRendering:
    annotation: str
    imports: tuple[str, ...] = ()


_FILES = {
    "BlobFile": "file.blob",
    "CsvFile": "file.csv",
    "TextFile": "file.txt",
    "JsonFile": "file.json",
    "ExcelFile": "file.xlsx",
    "PdfFile": "file.pdf",
    "GeoJsonFile": "file.geojson",
    "GeoPackageFile": "file.gpkg",
    "TiffFile": "file.tiff",
    "PngFile": "file.png",
    "JpegFile": "file.jpeg",
    "WebpFile": "file.webp",
    "BmpFile": "file.bmp",
}

_TYPES = {
    "str": "scalar.text",
    "int": "scalar.integer",
    "float": "scalar.number",
    "bool": "scalar.boolean",
    "dict": "json.data",
    "JsonData": "json.data",
    "JsonObject": "json.data",
    "Table": "table.data",
    "DataFrame": "table.data",
    "pl.DataFrame": "table.data",
    "polars.DataFrame": "table.data",
    "pd.DataFrame": "table.data",
    "pandas.DataFrame": "table.data",
    "Markdown": "text.markdown",
    "MarkdownValue": "text.markdown",
    "HtmlPage": "html.page",
    "Image": "image.raster",
    "Image.Image": "image.raster",
    "PIL.Image": "image.raster",
    "PIL.Image.Image": "image.raster",
    "RasterImage": "image.raster",
    "GeoFeatureCollection": "geo.feature_collection",
    **_FILES,
}


def _renderings() -> Mapping[ArtifactTypeKey, PythonTypeRendering]:
    result: dict[ArtifactTypeKey, PythonTypeRendering] = {}
    for name, identifier in _TYPES.items():
        result.setdefault(ArtifactTypeKey(identifier, 1), PythonTypeRendering(name))
    for identifier in _FILES.values():
        result[ArtifactTypeKey(identifier, 1)] = PythonTypeRendering(
            f'Annotated[Path, "{identifier}"]',
            ("from pathlib import Path", "from typing import Annotated"),
        )
    result[ArtifactTypeKey("table.data", 1)] = PythonTypeRendering(
        "pl.DataFrame", ("import polars as pl",)
    )
    result[ArtifactTypeKey("image.raster", 1)] = PythonTypeRendering(
        "Image.Image", ("from PIL import Image",)
    )
    return MappingProxyType(result)


_RENDERINGS = _renderings()


def supported_python_artifact_types() -> Mapping[ArtifactTypeKey, PythonTypeRendering]:
    return _RENDERINGS


def import_aliases(module: ast.Module) -> dict[str, str]:
    names: dict[str, str] = {}
    for stmt in module.body:
        if isinstance(stmt, ast.Import):
            for alias in stmt.names:
                root = alias.name.split(".")[0]
                names[alias.asname or root] = alias.name if alias.asname else root
        elif isinstance(stmt, ast.ImportFrom) and stmt.module and not stmt.level:
            for alias in stmt.names:
                names[alias.asname or alias.name] = f"{stmt.module}.{alias.name}"
    return names


def qualified(node: ast.expr, aliases: Mapping[str, str]) -> str:
    if isinstance(node, ast.Name):
        return aliases.get(node.id, node.id)
    if isinstance(node, ast.Attribute):
        return f"{qualified(node.value, aliases)}.{node.attr}"
    return ""


def _is_none(node: ast.expr) -> bool:
    return isinstance(node, ast.Constant) and node.value is None


def _unwrap_optional(node: ast.expr, aliases: Mapping[str, str]) -> ast.expr:
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        left, right = node.left, node.right
    elif isinstance(node, ast.Subscript):
        name = qualified(node.value, aliases)
        if name in {"Optional", "typing.Optional"}:
            return node.slice
        if name not in {"Union", "typing.Union"}:
            return node
        if not isinstance(node.slice, ast.Tuple) or len(node.slice.elts) != 2:
            raise ValueError("Only a union of one type with None is supported.")
        left, right = node.slice.elts
    else:
        return node
    if _is_none(left) != _is_none(right):
        return right if _is_none(left) else left
    raise ValueError("Only a union of one type with None is supported.")


_SEQUENCES = {
    "list",
    "List",
    "Sequence",
    "typing.List",
    "typing.Sequence",
    "collections.abc.Sequence",
}


def _element_type(node: ast.expr, aliases: Mapping[str, str]) -> str:
    name = qualified(node, aliases)
    if name in _TYPES:
        return _TYPES[name]
    if isinstance(node, ast.Subscript):
        base = qualified(node.value, aliases)
        if base in _SEQUENCES:
            raise ValueError("Nested sequences are not supported.")
        if isinstance(node.slice, ast.Tuple) and len(node.slice.elts) == 2:
            key, value = node.slice.elts
            if (
                base == "dict"
                and qualified(key, aliases) == "str"
                and qualified(value, aliases) in {"Any", "typing.Any", "object"}
            ):
                return "json.data"
            if (
                base in {"Annotated", "typing.Annotated"}
                and qualified(key, aliases) in {"Path", "pathlib.Path"}
                and isinstance(value, ast.Constant)
                and isinstance(value.value, str)
            ):
                identifier = value.value.removesuffix("@1")
                if identifier in _FILES.values():
                    return identifier
                raise ValueError(
                    "Use a supported file type, such as file.csv or file.blob."
                )
    raise ValueError("Unsupported Python port annotation.")


def port_type(
    node: ast.expr, aliases: Mapping[str, str]
) -> tuple[ArtifactTypeKey, PortShape, bool, str]:
    element = _unwrap_optional(node, aliases)
    required = element is node
    shape = PortShape.ONE
    if (
        isinstance(element, ast.Subscript)
        and qualified(element.value, aliases) in _SEQUENCES
    ):
        shape = PortShape.MANY
        element = element.slice
    identifier = _element_type(element, aliases)
    hint = identifier.split(".")[0]
    if identifier == "table.data":
        name = qualified(element, aliases)
        if name in {"pandas.DataFrame", "pd.DataFrame"}:
            hint = "pandas"
        elif name != "Table":
            hint = "polars"
    elif identifier == "text.markdown":
        hint = "markdown"
    return ArtifactTypeKey(identifier, 1), shape, required, hint
