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

INPUT = Path("/input")
OUTPUT = Path("/work/output")


def load_item(spec, path):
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
    if kind != "table.data" or spec["annotation_hint"] == "table":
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


def check_float(value, *, missing_allowed=False):
    if math.isinf(value):
        raise ValueError("Non-finite float (Infinity/-Infinity) is not supported")
    if math.isnan(value):
        if missing_allowed:
            return None
        raise ValueError("NaN is not supported")
    return value


def table_cell(value, *, dataframe=False):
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
    if isinstance(value, (tuple, list)):
        return "json", [table_cell(item)[1] for item in value]
    if isinstance(value, dict):
        return "json", {key: table_cell(item)[1] for key, item in value.items()}
    if isinstance(value, str):
        return "text", value
    raise TypeError("Unsupported table cell type")


def polars_type(dtype, pl):
    if dtype.is_integer():
        return "integer"
    if dtype.is_float():
        return "number"
    return {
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
    }.get(dtype.base_type(), "unknown")


def pandas_type(dtype, pd):
    types = pd.api.types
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


def table_payload(frame):
    declared = {}
    if isinstance(frame, dict):
        columns = [dict(col) for col in frame["columns"]]
        rows = frame["rows"]
    else:
        if "polars" in sys.modules and isinstance(
            frame, sys.modules["polars"].DataFrame
        ):
            rows = frame.iter_rows(named=True)
            declared = {
                name: polars_type(dtype, sys.modules["polars"])
                for name, dtype in frame.schema.items()
            }
        elif "pandas" in sys.modules and isinstance(
            frame, sys.modules["pandas"].DataFrame
        ):
            rows = frame.to_dict(orient="records")
            declared = {
                str(name): pandas_type(dtype, sys.modules["pandas"])
                for name, dtype in frame.dtypes.items()
            }
        else:
            raise TypeError("Expected a DataFrame or Table")
        columns = [{"id": str(key), "title": str(key)} for key in frame.columns]
    kinds = {col["id"]: set() for col in columns}
    normalized = []
    for row in rows:
        converted = {}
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


def write_json(path, value):
    with path.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, allow_nan=False, separators=(",", ":"))


def save_item(kind, value, stem):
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
            value = table_payload(value)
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


def invoke(manifest):
    module = types.ModuleType("user_code")
    sys.modules[module.__name__] = module
    source = INPUT / "user_code.py"
    module.__file__ = str(source)
    namespace = vars(module)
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
    kwargs = {}
    for spec in manifest["inputs"]:
        name = spec["name"]
        if not spec["present"]:
            if not spec["has_default"]:
                kwargs[name] = None
            continue
        items = [load_item(spec, INPUT / path) for path in spec["paths"]]
        kwargs[name] = items if spec["shape"] == "many" else items[0]
    result = module.run(**kwargs)
    outputs = {}
    specs = manifest["outputs"]
    named = manifest["return_mode"] == "namedtuple"
    if named and (
        not isinstance(result, tuple)
        or getattr(result, "_fields", None) != tuple(s["name"] for s in specs)
    ):
        raise TypeError("Expected a NamedTuple matching the declared fields")
    for index, spec in enumerate(specs):
        name = spec["name"]
        value = getattr(result, name) if named else result
        if value is None and not spec["required"]:
            continue
        if spec["shape"] == "many":
            if not isinstance(value, (list, tuple)):
                raise TypeError("Expected a list or tuple")
            items = value
        else:
            items = [value]
        # Numeric names avoid collisions with result.json and filesystem limits.
        outputs[name] = [
            save_item(spec["artifact_type"], item, f"o{index}_{i}")
            for i, item in enumerate(items)
        ]
    return outputs


def main():
    with os.fdopen(os.dup(1), "wb") as protocol:
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        OUTPUT.mkdir()
        try:
            outputs = invoke(json.loads((INPUT / "manifest.json").read_bytes()))
            try:
                peak = int(Path("/sys/fs/cgroup/memory.peak").read_text())
            except (OSError, ValueError):
                peak = None
            result = {"status": "ok", "peak_memory_bytes": peak, "outputs": outputs}
            files = [name for names in outputs.values() for name in names]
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
