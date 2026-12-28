"""One invocation inside the disposable Python image. No grafY dependencies."""

import base64
import datetime
import json
import math
import os
import shutil
import sys
import tarfile
import traceback
import types
import typing
from decimal import Decimal
from pathlib import Path

if typing.TYPE_CHECKING:
    import numpy as np
    from pandas.api.extensions import ExtensionDtype
    from polars import DataType

INPUT = Path("/input")
OUTPUT = Path("/work/output")
MAX_LINEAGE_DECLARATIONS = 64
MAX_LINEAGE_PAIRS = 100_000
MAX_LINEAGE_KEY_PAIRS = 16


def _is_sequence(value: object) -> typing.TypeGuard[typing.Sequence[object]]:
    return isinstance(value, (list, tuple))


class _ColumnId(typing.NamedTuple):
    value: str


class InvalidLineageKeys(ValueError):
    pass


class InvalidLineageOptions(ValueError):
    pass


class _LineageDeclarations:
    """Small declaration-only API exposed to untrusted user code."""

    def __init__(self) -> None:
        self.declarations: list[dict[str, object]] = []

    def _append(self, declaration: dict[str, object]) -> None:
        if len(self.declarations) >= MAX_LINEAGE_DECLARATIONS:
            raise ValueError("Too many lineage declarations")
        self.declarations.append(declaration)

    @staticmethod
    def _base(output: object, source: object, role: object) -> dict[str, object]:
        if not isinstance(output, str) or not isinstance(source, str):
            raise TypeError("Lineage output and source must be port names")
        if role is not None and not isinstance(role, str):
            raise TypeError("Lineage role must be text")
        return {"output": output, "source": source, "role": role}

    def identity(self, *, output: str, source: str, role: str | None = None) -> None:
        self._append({"kind": "identity", **self._base(output, source, role)})

    def explicit(
        self, *, output: str, source: str, pairs: object, role: str | None = None
    ) -> None:
        if not _is_sequence(pairs):
            raise TypeError("Lineage pairs must be a list or tuple")
        if len(pairs) > MAX_LINEAGE_PAIRS:
            raise ValueError("Too many explicit lineage pairs")
        checked: list[list[int]] = []
        for pair in pairs:
            if not _is_sequence(pair) or len(pair) != 2:
                raise TypeError("Each lineage pair needs two row indices")
            output_index, source_index = pair
            if (
                type(output_index) is not int
                or type(source_index) is not int
                or output_index < 0
                or source_index < 0
            ):
                raise ValueError("Lineage row indices must be non-negative integers")
            checked.append([output_index, source_index])
        self._append(
            {
                "kind": "explicit",
                **self._base(output, source, role),
                "pairs": checked,
            }
        )

    @staticmethod
    def column_id(value: object) -> _ColumnId:
        if not isinstance(value, str):
            raise InvalidLineageKeys("Lineage column ID must be text")
        if not 1 <= len(value) <= 255:
            raise InvalidLineageKeys("Invalid lineage column ID length")
        return _ColumnId(value)

    @staticmethod
    def _columns(value: object) -> list[dict[str, str]]:
        columns = (
            typing.cast(list[object], value) if isinstance(value, list) else [value]
        )
        if not 1 <= len(columns) <= MAX_LINEAGE_KEY_PAIRS:
            raise InvalidLineageKeys("Invalid number of lineage key columns")
        references: list[dict[str, str]] = []
        for column in columns:
            if isinstance(column, _ColumnId):
                references.append({"kind": "id", "value": column.value})
            elif isinstance(column, str):
                if not 1 <= len(column) <= 1_024:
                    raise InvalidLineageKeys("Invalid lineage column name length")
                references.append({"kind": "auto", "value": column})
            else:
                raise InvalidLineageKeys(
                    "Use a column name or lineage.column_id() for each key"
                )
        return references

    def by_key(
        self,
        *,
        output: str,
        source: str,
        on: object = None,
        output_on: object = None,
        source_on: object = None,
        role: str | None = None,
        cardinality: str = "many_to_many",
        strict_text: bool = True,
    ) -> None:
        if on is not None:
            if output_on is not None or source_on is not None:
                raise InvalidLineageKeys(
                    "Use either on or both output_on and source_on"
                )
            output_keys = source_keys = self._columns(on)
        else:
            if output_on is None or source_on is None:
                raise InvalidLineageKeys("Provide on or both output_on and source_on")
            if isinstance(output_on, list) != isinstance(source_on, list):
                raise InvalidLineageKeys(
                    "Use two single columns or two lists of columns"
                )
            output_keys = self._columns(output_on)
            source_keys = self._columns(source_on)
            if len(output_keys) != len(source_keys):
                raise InvalidLineageKeys(
                    "output_on and source_on must have equal lengths"
                )
        if type(strict_text) is not bool:
            raise InvalidLineageOptions("Lineage strict_text must be a boolean")
        if cardinality not in (
            "one_to_one",
            "one_to_many",
            "many_to_one",
            "many_to_many",
        ):
            raise InvalidLineageOptions("Invalid lineage cardinality")
        self._append(
            {
                "kind": "by_key",
                **self._base(output, source, role),
                "on": list(zip(output_keys, source_keys, strict=True)),
                "cardinality": cardinality,
                "strict_text": strict_text,
            }
        )


def load_item(
    spec: dict[str, typing.Any], path: Path, input_titles: dict[str, dict[str, str]]
) -> typing.Any:
    kind = spec["artifact_type"]
    if kind.startswith("file."):
        return path
    if kind == "image.raster":
        from PIL import Image

        image = Image.open(path)
        image.load()
        return image
    with path.open(encoding="utf-8") as stream:
        value = json.load(stream)
    if kind != "table.data":
        return value
    if spec["shape"] != "many":
        input_titles[spec["name"]] = {
            col["id"]: col["title"] for col in value["columns"]
        }
    if spec["annotation_hint"] == "table":
        return value
    columns = [col["id"] for col in value["columns"]]
    if spec["annotation_hint"] == "pandas":
        import pandas as pd

        if not value["rows"]:
            types = {
                "integer": "Int64",
                "number": "Float64",
                "boolean": "boolean",
                "text": "string",
                "datetime": "datetime64[ns]",
            }
            return pd.DataFrame(
                {
                    col["id"]: pd.Series(
                        dtype=types.get(col.get("value_type"), "object")
                    )
                    for col in value["columns"]
                }
            )
        return pd.DataFrame(value["rows"], columns=columns)
    import polars as pl

    if not value["rows"]:
        types = {
            "integer": pl.Int64,
            "number": pl.Float64,
            "boolean": pl.Boolean,
            "text": pl.String,
            "date": pl.Date,
            "datetime": pl.Datetime,
            "binary": pl.Binary,
            "decimal": pl.Decimal,
        }
        return pl.DataFrame(
            schema={
                col["id"]: types.get(col.get("value_type"), pl.Null)
                for col in value["columns"]
            }
        )
    return pl.DataFrame(value["rows"], schema=columns, infer_schema_length=None)


def check_float(value: float, *, missing_allowed: bool = False) -> float | None:
    if math.isinf(value):
        raise ValueError("Non-finite float (Infinity/-Infinity) is not supported")
    if math.isnan(value):
        if missing_allowed:
            return None
        raise ValueError("NaN is not supported")
    return value


def table_cell(value: object, *, dataframe: bool = False) -> tuple[str | None, object]:
    if value is None or type(value).__name__ in {"NAType", "NaTType"}:
        return None, None
    if isinstance(value, bool):
        return "boolean", value
    if isinstance(value, int):
        return "integer", value
    if isinstance(value, float):
        number = check_float(value, missing_allowed=dataframe)
        return ("number", number) if number is not None else (None, None)
    if isinstance(value, Decimal):
        if not value.is_finite():
            raise ValueError("Non-finite decimal is not supported")
        return "decimal", str(value)
    if isinstance(value, datetime.datetime):
        return "datetime", value.isoformat()
    if isinstance(value, datetime.date):
        return "date", value.isoformat()
    if isinstance(value, bytes):
        return "binary", base64.b64encode(value).decode("ascii")
    if _is_sequence(value):
        return "json", [table_cell(item)[1] for item in value]
    if isinstance(value, dict):
        nested = typing.cast(dict[object, object], value)
        return "json", {key: table_cell(item)[1] for key, item in nested.items()}
    if isinstance(value, str):
        return "text", value
    raise TypeError("Unsupported table cell type")


def polars_type(dtype: "DataType") -> str:
    import polars as pl

    if dtype.is_integer():
        return "integer"
    if dtype.is_float():
        return "number"
    names: dict[object, str] = {
        pl.Boolean: "boolean",
        pl.String: "text",
        pl.Binary: "binary",
        pl.Date: "date",
        pl.Datetime: "datetime",
        pl.Decimal: "decimal",
        pl.List: "json",
        pl.Struct: "json",
        pl.Array: "json",
        pl.Categorical: "text",
        pl.Enum: "text",
    }
    return names.get(dtype.base_type(), "unknown")


def pandas_type(dtype: "np.dtype[typing.Any] | ExtensionDtype") -> str:
    from pandas.api import types

    if types.is_bool_dtype(dtype):
        return "boolean"
    if types.is_integer_dtype(dtype):
        return "integer"
    if types.is_float_dtype(dtype):
        return "number"
    if types.is_datetime64_any_dtype(dtype):
        return "datetime"
    if not types.is_object_dtype(dtype) and types.is_string_dtype(dtype):
        return "text"
    return "unknown"


def dataframe_titles(
    output: str,
    frame: object,
    inputs: dict[str, object],
    input_titles: dict[str, dict[str, str]],
    declarations: list[dict[str, object]],
) -> dict[str, str]:
    """Keep titles for unchanged IDs from the returned or declared source frames."""
    for name, titles in input_titles.items():
        if inputs[name] is frame:
            return titles
    sources = {
        source
        for declaration in declarations
        if declaration["output"] == output
        and isinstance(source := declaration["source"], str)
    }
    inherited: dict[str, str] = {}
    for source in sources:
        for column_id, title in input_titles.get(source, {}).items():
            if inherited.setdefault(column_id, title) != title:
                # Two sources disagree. Retain the DataFrame's own label.
                inherited[column_id] = column_id
    return inherited


class DuplicateDataFrameColumns(ValueError):
    """Duplicate fields would overwrite cells during record conversion."""


def table_payload(frame: typing.Any, titles: dict[str, str]) -> dict[str, typing.Any]:
    declared: dict[str, str] = {}
    columns: list[dict[str, typing.Any]]
    rows: typing.Iterable[typing.Mapping[typing.Any, typing.Any]]
    if isinstance(frame, dict):
        table = typing.cast(dict[str, typing.Any], frame)
        columns = [dict(col) for col in table["columns"]]
        rows = table["rows"]
    else:
        if "polars" in sys.modules and isinstance(
            frame, sys.modules["polars"].DataFrame
        ):
            rows = frame.iter_rows(named=True)
            declared = {
                name: polars_type(dtype) for name, dtype in frame.schema.items()
            }
        elif "pandas" in sys.modules and isinstance(
            frame, sys.modules["pandas"].DataFrame
        ):
            names = [str(name) for name in frame.columns]
            if not frame.columns.is_unique or len(names) != len(set(names)):
                raise DuplicateDataFrameColumns(
                    "DataFrame column names must be unique as text"
                )
            rows = frame.to_dict(orient="records")
            declared = {
                str(name): pandas_type(dtype) for name, dtype in frame.dtypes.items()
            }
        else:
            raise TypeError("Expected a DataFrame or Table")
        columns = [
            {"id": str(key), "title": titles.get(str(key), str(key))}
            for key in frame.columns
        ]
    kinds: dict[str, set[str]] = {col["id"]: set() for col in columns}
    normalized: list[dict[str, object]] = []
    for row in rows:
        converted: dict[str, object] = {}
        for key, item in row.items():
            kind, converted[str(key)] = table_cell(
                item, dataframe=not isinstance(frame, dict)
            )
            if kind:
                kinds[str(key)].add(kind)
        normalized.append(converted)
    for col in columns:
        seen = kinds[col["id"]]
        if len(seen) == 1:
            inferred = next(iter(seen))
        elif not seen:
            inferred = declared.get(col["id"], "unknown")
        elif seen == {"integer", "number"}:
            inferred = "number"
        else:
            inferred = "mixed"
        col.setdefault("value_type", inferred)
    return {"columns": columns, "rows": normalized}


def write_json(path: Path, value: object) -> None:
    with path.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, allow_nan=False, separators=(",", ":"))


def save_item(kind: str, value: typing.Any, stem: str, titles: dict[str, str]) -> str:
    if kind.startswith("file."):
        path = OUTPUT / (stem + ".bin")
        if isinstance(value, Path):
            source = value.resolve(strict=True)
            if not source.is_file() or not (
                source.is_relative_to("/work") or source.is_relative_to(INPUT)
            ):
                raise ValueError("Expected a file in /work or /input")
            shutil.copyfile(source, path)
        elif isinstance(value, (bytes, bytearray)):
            path.write_bytes(value)
        elif isinstance(value, str) and kind in {
            "file.txt",
            "file.csv",
            "file.json",
            "file.geojson",
        }:
            path.write_text(value, encoding="utf-8")
        else:
            raise TypeError("Expected a path or file content")
    elif kind == "image.raster":
        from PIL import Image

        if not isinstance(value, Image.Image):
            raise TypeError("Expected a PIL image")
        path = OUTPUT / (stem + ".png")
        value.save(path, format="PNG")
    else:
        if kind == "table.data":
            value = table_payload(value, titles)
        elif kind == "scalar.number":
            if type(value) not in (int, float):
                raise TypeError("Expected a finite number")
            value = check_float(float(value))
        else:
            expected = {
                "scalar.integer": int,
                "scalar.text": str,
                "scalar.boolean": bool,
                "json.data": dict,
                "text.markdown": str,
                "html.page": dict,
                "geo.feature_collection": dict,
            }[kind]
            if type(value) is not expected:
                raise TypeError(f"Expected {expected.__name__} for {kind}")
        path = OUTPUT / (stem + ".json")
        write_json(path, value)
    return path.name


def _matches_named_outputs(value: object, fields: tuple[str, ...]) -> bool:
    return getattr(value, "_fields", None) == fields and isinstance(value, tuple)


def invoke(
    manifest: dict[str, typing.Any],
) -> tuple[dict[str, list[str]], list[dict[str, object]]]:
    module = types.ModuleType("user_code")
    sys.modules[module.__name__] = module
    source = INPUT / "user_code.py"
    module.__file__ = str(source)
    namespace = vars(module)
    lineage_declarations = _LineageDeclarations()
    namespace["lineage"] = lineage_declarations
    namespace["Path"] = Path
    for name in (
        "Any",
        "Annotated",
        "NamedTuple",
        "List",
        "Sequence",
        "Optional",
        "Union",
    ):
        namespace[name] = getattr(typing, name)
    for name in (
        "BlobFile",
        "CsvFile",
        "TextFile",
        "JsonFile",
        "ExcelFile",
        "PdfFile",
        "GeoJsonFile",
        "GeoPackageFile",
        "TiffFile",
        "PngFile",
        "JpegFile",
        "WebpFile",
        "BmpFile",
    ):
        namespace[name] = Path
    namespace.update(
        Table=dict,
        JsonObject=dict,
        JsonData=dict,
        Markdown=str,
        MarkdownValue=str,
        HtmlPage=dict,
        GeoFeatureCollection=dict,
    )
    from PIL import Image

    namespace.update(RasterImage=Image.Image, Image=Image.Image)
    code = compile(source.read_text(encoding="utf-8"), str(source), "exec")
    if any(
        port["artifact_type"] == "table.data"
        for port in manifest["inputs"] + manifest["outputs"]
    ):
        import polars as pl

        namespace.update(DataFrame=pl.DataFrame, pl=pl, polars=pl)
        import pandas as pd

        namespace.update(pd=pd, pandas=pd)
    exec(code, namespace)
    kwargs: dict[str, typing.Any] = {}
    input_titles: dict[str, dict[str, str]] = {}
    for spec in manifest["inputs"]:
        name = spec["name"]
        if not spec["present"]:
            if not spec["has_default"]:
                kwargs[name] = None
            continue
        items = [load_item(spec, INPUT / path, input_titles) for path in spec["paths"]]
        kwargs[name] = items if spec["shape"] == "many" else items[0]
    result: object = module.run(**kwargs)
    outputs: dict[str, list[str]] = {}
    specs = manifest["outputs"]
    named = manifest["return_mode"] == "namedtuple"
    if named and not _matches_named_outputs(result, tuple(s["name"] for s in specs)):
        raise TypeError("Expected a NamedTuple matching the declared fields")
    for index, spec in enumerate(specs):
        name = spec["name"]
        value: object = getattr(result, name) if named else result
        if value is None and not spec["required"]:
            continue
        if spec["shape"] == "many":
            if not _is_sequence(value):
                raise TypeError("Expected a list or tuple")
            output_items = value
        else:
            output_items = [value]
        # Numeric names avoid collisions with result.json and filesystem limits.
        outputs[name] = []
        for i, item in enumerate(output_items):
            titles: dict[str, str] = {}
            if spec["artifact_type"] == "table.data" and not isinstance(item, dict):
                titles = dataframe_titles(
                    name, item, kwargs, input_titles, lineage_declarations.declarations
                )
            filename = save_item(spec["artifact_type"], item, f"o{index}_{i}", titles)
            outputs[name].append(filename)
    return outputs, lineage_declarations.declarations


def main() -> int:
    with os.fdopen(os.dup(1), "wb") as protocol:
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        OUTPUT.mkdir()
        try:
            outputs, lineage_declarations = invoke(
                json.loads((INPUT / "manifest.json").read_bytes())
            )
            try:
                peak = int(Path("/sys/fs/cgroup/memory.peak").read_text())
            except (OSError, ValueError):
                peak = None
            result: dict[str, object] = {
                "status": "ok",
                "peak_memory_bytes": peak,
                "outputs": outputs,
            }
            files = [name for names in outputs.values() for name in names]
            if lineage_declarations:
                write_json(
                    OUTPUT / "lineage.json",
                    {"declarations": lineage_declarations},
                )
                result["lineage"] = "lineage.json"
                files.append("lineage.json")
        except BaseException as exc:
            files = []
            result = {
                "status": "error",
                "error_type": type(exc).__name__[:80],
                "message": str(exc)[:500],
                "traceback": traceback.format_exc(limit=10)[-2048:],
            }
        write_json(OUTPUT / "result.json", result)
        with tarfile.open(
            fileobj=protocol, mode="w|", format=tarfile.USTAR_FORMAT
        ) as archive:
            for name in ["result.json", *files]:
                archive.add(OUTPUT / name, arcname=name, recursive=False)
    return int(result["status"] != "ok")


if __name__ == "__main__":
    sys.exit(main())
