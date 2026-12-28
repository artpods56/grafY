"""Stage scoped artifacts and validate the untrusted Python wire values."""

import asyncio
import json
import math
import re
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, replace
from hashlib import sha256
from pathlib import Path
from threading import Event
from typing import BinaryIO, Literal, cast
from uuid import UUID

import ijson  # pyright: ignore[reportMissingTypeStubs]
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    ArtifactTypeSpec,
)
from grafy_core.artifacts.documents import FILE_ARTIFACTS
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.artifacts import (
    BooleanValuePayload,
    HtmlPage,
    IntegerValuePayload,
    MarkdownValue,
    NumberValuePayload,
)
from grafy_core.contracts.code_execution import (
    MAX_PYTHON_LINEAGE_DECLARATIONS,
    MAX_PYTHON_LINEAGE_PAIRS,
    PythonExecutionRequest,
    PythonExecutionResult,
    PythonExplicitLineage,
    PythonIdentityLineage,
    PythonInputSpec,
    PythonLineageColumn,
    PythonLineageDeclaration,
)
from grafy_core.contracts.schema import JsonData
from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumnLookupError,
    resolve_lineage_column,
)
from grafy_core.nodes import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    NodeExecutionContext,
    PortShape,
    UserFacingNodeError,
)
from grafy_core.ports.storage import ChunkReader
from grafy_core.raster.codec import verify_staged_png
from grafy_core.runtime.artifact_values import ArtifactValues, StoredArtifact
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_core.spatial.features import GeoFeatureCollection
from grafy_core.workers import await_completion
from pydantic import BaseModel, ValidationError

from grafy_workbench.table.row_matching import match_rows

MAX_STAGED_INPUT_BYTES = 1024 * 1024 * 1024
MAX_JSON_OUTPUT_MEMBER_BYTES = 32 * 1024 * 1024
MAX_AGGREGATE_JSON_OUTPUT_BYTES = 64 * 1024 * 1024
MAX_OUTPUT_SEQUENCE_ITEMS = 10_000
MAX_JSON_NESTING_DEPTH = 32
MAX_JSON_FILE_TOKEN_BYTES = 1024 * 1024
MAX_TABLE_OUTPUT_ROWS = 100_000
MAX_TABLE_OUTPUT_CELLS = 2_000_000

_FILES = {declaration.spec.key: declaration for declaration in FILE_ARTIFACTS}


def _remaining(available: int, size: int) -> int:
    if size > available:
        raise UserFacingNodeError("Python exceeded the staged input byte limit.")
    return available - size


def _copy(
    reader: ChunkReader, path: Path, row: ArtifactObject, available: int, cancel: Event
) -> int:
    digest = sha256()
    copied = 0
    with path.open("xb") as target:
        while not cancel.is_set():
            chunk = reader.read(1024 * 1024)
            if not chunk:
                break
            available = _remaining(available, len(chunk))
            copied += len(chunk)
            digest.update(chunk)
            target.write(chunk)
    if row.byte_size is not None and copied != row.byte_size:
        raise UserFacingNodeError(
            "Python input file size does not match the stored artifact."
        )
    if row.sha256 is not None and digest.hexdigest() != row.sha256:
        raise UserFacingNodeError(
            "Python input file digest does not match the stored artifact."
        )
    return available


def _write_json(path: Path, value: object, available: int, cancel: Event) -> int:
    if isinstance(value, JsonData):
        value = value.value
    elif isinstance(value, MarkdownValue):
        value = value.markdown
    elif isinstance(value, BaseModel):
        value = value.model_dump(mode="json")
    encoder = json.JSONEncoder(allow_nan=False, ensure_ascii=False)
    with path.open("xb") as target:
        for part in encoder.iterencode(value):
            if cancel.is_set():
                break
            data = part.encode("utf-8")
            available = _remaining(available, len(data))
            target.write(data)
    return available


def _refs(spec: PythonInputSpec) -> tuple[ArtifactRef, ...]:
    if not spec.present:
        return ()
    if isinstance(spec.value, ArtifactRefSequence) and spec.value.ordered:
        return tuple(spec.value.item_refs)
    if isinstance(spec.value, ArtifactRef):
        return (spec.value,)
    raise UserFacingNodeError(
        "Python inputs must be artifacts or ordered artifact sequences."
    )


async def stage_inputs(
    request: PythonExecutionRequest, values: ArtifactValues, workspace_id: UUID
) -> PythonExecutionRequest:
    data = request.workdir / "input" / "data"
    await await_completion(asyncio.to_thread(data.mkdir, parents=True))
    staged: list[PythonInputSpec] = []
    unique: dict[tuple[UUID, ArtifactTypeKey], tuple[Path, StoredArtifact]] = {}
    available = MAX_STAGED_INPUT_BYTES
    for port in request.inputs:
        paths: list[Path] = []
        for ref in _refs(port):
            if ref.key() != port.artifact_type:
                raise UserFacingNodeError(
                    "Python input type does not match the signature."
                )
            key = (ref.artifact_id, ref.key())
            if key not in unique:
                stored = await values.open(ref, workspace_id)
                available = _remaining(available, stored.row.byte_size or 0)
                unique[key] = (data / str(len(unique)), stored)
            path, stored = unique[key]
            if stored.row.sha256 != ref.content_hash:
                raise UserFacingNodeError("Inconsistent Python input digest.")
            paths.append(path)
        staged.append(replace(port, staged_paths=tuple(paths)))

    # Recount actual bytes, including values whose JSON encoding differs from storage.
    available = MAX_STAGED_INPUT_BYTES
    for (_, kind), (path, stored) in unique.items():
        cancel = Event()
        if kind.id.startswith("file.") or kind.id == "image.raster":
            row = stored.row
            if row.bucket is None or row.object_key is None:
                raise UserFacingNodeError("The Python input file is unavailable.")
            reader = await stored.storage.open_chunks(row.bucket, row.object_key)
            try:
                available = await await_completion(
                    asyncio.to_thread(_copy, reader, path, row, available, cancel),
                    cancel_event=cancel,
                )
            finally:
                reader.close()
        else:
            declaration = values.declaration_for(kind)
            if declaration is None:
                raise UserFacingNodeError("Unsupported Python input type.")
            value = await declaration.resolve(stored)
            available = await await_completion(
                asyncio.to_thread(_write_json, path, value, available, cancel),
                cancel_event=cancel,
            )
    return replace(request, inputs=tuple(staged))


def _finite(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite JSON number")
    return number


def _member_size(path: Path) -> int:
    size = path.stat().st_size
    if size > MAX_JSON_OUTPUT_MEMBER_BYTES:
        raise UserFacingNodeError("Python exceeded the JSON output member byte limit.")
    return size


@dataclass
class _TableBudget:
    rows: int = 0
    cells: int = 0


_FILE_TOKENS = re.compile(rb'\\.?|"|[0-9eE+.\-]+')


def _file_chunks(stream: BinaryIO) -> Iterator[bytes]:
    # Decimal conversion can discard arbitrarily many leading zeros in a
    # fraction or exponent. Check the original number before ijson converts it.
    number_end = number_size = offset = 0
    string_start: int | None = None
    escaped = False
    while chunk := stream.read(64 * 1024):
        skip = int(escaped)
        escaped = False
        for match in _FILE_TOKENS.finditer(chunk, skip):
            start = offset + match.start()
            if chunk[match.start()] == ord('"'):
                string_start = start if string_start is None else None
            elif string_start is None:
                if start != number_end:
                    number_size = 0
                number_end = offset + match.end()
                number_size += number_end - start
                if number_size > MAX_JSON_FILE_TOKEN_BYTES:
                    raise ValueError
            escaped = match[0] == b"\\"
        offset += len(chunk)
        # One decoded UTF-8 byte can take up to six bytes as a Unicode escape.
        if (
            string_start is not None
            and offset - string_start > 6 * MAX_JSON_FILE_TOKEN_BYTES + 1
        ):
            raise ValueError
        yield chunk


def _json_root(
    path: Path, *, table: _TableBudget | None = None, file: bool = False
) -> str:
    """Check strict JSON and depth without constructing the document or its rows."""
    depth = rows = entries = columns = 0
    root = ""
    field = None
    with path.open("rb") as stream:
        source = ijson.from_iter(_file_chunks(stream)) if file else stream  # pyright: ignore[reportUnknownMemberType]
        events = cast(Iterator[tuple[str, object]], ijson.basic_parse(source))
        for event, token in events:
            if not root:
                root = event
            if event in {"end_map", "end_array"}:
                depth -= 1
                continue
            if (
                file
                and isinstance(token, str)
                and len(token.encode("utf-8")) > MAX_JSON_FILE_TOKEN_BYTES
            ):
                raise ValueError
            if table is not None:
                if depth == 1 and event == "map_key":
                    field = token
                elif field == "columns" and depth == 2:
                    columns += 1
                    if columns > MAX_TABLE_COLUMNS:
                        raise UserFacingNodeError(
                            "Python exceeded the table column limit."
                        )
                elif field == "rows" and depth == 2:
                    rows += 1
                    if table.rows + rows > MAX_TABLE_OUTPUT_ROWS:
                        raise UserFacingNodeError(
                            "Python exceeded the table row limit."
                        )
                elif field == "rows" and depth == 3 and event == "map_key":
                    entries += 1
                if table.cells + max(entries, rows * columns) > MAX_TABLE_OUTPUT_CELLS:
                    raise UserFacingNodeError("Python exceeded the table cell limit.")
            if event in {"start_map", "start_array"}:
                depth += 1
                if depth > MAX_JSON_NESTING_DEPTH:
                    raise UserFacingNodeError(
                        "Python exceeded the JSON nesting depth limit."
                    )
    if table is not None:
        table.rows += rows
        table.cells += max(entries, rows * columns)
    return root


@contextmanager
def _value_errors(kind: str) -> Iterator[None]:
    try:
        yield
    except ValidationError as error:
        # Even model-validator messages and dict keys can contain private values.
        detail = error.errors(include_input=False, include_context=False)[0]
        raise UserFacingNodeError(
            f"Python returned an invalid {kind} value ({detail['type']})."
        ) from None
    except (
        ijson.JSONError,
        SystemError,
        ValueError,
        OverflowError,
        TypeError,
        RecursionError,
        OSError,
    ):
        raise UserFacingNodeError(f"Python returned an invalid {kind} value.") from None


def _preflight_value(kind: str, path: Path, budget: _TableBudget) -> None:
    with _value_errors(kind):
        _json_root(path, table=budget if kind == "table.data" else None)


def read_value(kind: str, path: Path) -> object:
    with _value_errors(kind):
        _member_size(path)
    _preflight_value(kind, path, _TableBudget())
    return _decode_value(kind, path)


def _decode_value(kind: str, path: Path) -> object:
    with _value_errors(kind):
        value = _parse(kind, path)
        payload = (
            value.model_dump(mode="json", by_alias=True)
            if isinstance(value, BaseModel)
            else value
        )
        # A JSON escape can decode to a lone surrogate. Check the same UTF-8
        # representation used by artifact persistence before writing any file.
        json.dumps(
            payload,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        return value


def _check_table(value: object) -> None:
    if not isinstance(value, dict):
        raise ValueError
    document = cast(dict[str, object], value)
    rows, columns = document.get("rows"), document.get("columns")
    if not isinstance(rows, list) or not isinstance(columns, list):
        raise ValueError
    rows = cast(list[object], rows)
    width = len(cast(list[object], columns))
    for row in rows:
        if not isinstance(row, dict) or len(cast(dict[str, object], row)) != width:
            raise ValueError


def _parse(kind: str, path: Path) -> object:
    with path.open(encoding="utf-8") as stream:
        value: object = json.load(stream, parse_constant=_finite, parse_float=_finite)
    if kind == "scalar.text" and isinstance(value, str):
        return value
    if kind == "scalar.integer":
        return IntegerValuePayload.model_validate({"value": value}).value
    if kind == "scalar.number":
        return NumberValuePayload.model_validate({"value": value}).value
    if kind == "scalar.boolean":
        return BooleanValuePayload.model_validate({"value": value}).value
    if kind == "json.data":
        return JsonData.model_validate({"value": value})
    if kind == "table.data":
        _check_table(value)
        return Table.model_validate(value)
    if kind == "text.markdown":
        return MarkdownValue.model_validate({"markdown": value})
    if kind == "html.page":
        return HtmlPage.model_validate(value)
    if kind == "geo.feature_collection":
        return GeoFeatureCollection.model_validate(value)
    raise UserFacingNodeError("The Python output does not match the declared type.")


def confirm_file(spec: ArtifactTypeSpec, path: Path) -> None:
    rule = spec.confirmation_rule
    if rule.rule == "none":
        return
    if rule.rule == "magic":
        size = max(
            s.offset + len(s.value) for sig in rule.signatures for s in sig.segments
        )
        with path.open("rb") as stream:
            confirmed = rule.confirms(stream.read(size))
    else:
        try:
            root = _json_root(path, file=True)
            confirmed = root == "start_map" or (
                rule.rule == "json_document" and root == "start_array"
            )
        except (ijson.JSONError, ValueError, OverflowError, SystemError):
            confirmed = False
    if not confirmed:
        raise UserFacingNodeError(f"Python output does not match {spec.key.id}.")


@dataclass(frozen=True)
class _File:
    path: Path
    media_type: str
    suffix: str


def _check_output_budgets(
    request: PythonExecutionRequest, result: PythonExecutionResult, cancel: Event
) -> None:
    total_bytes = sequence_items = 0
    members: list[tuple[str, Path]] = []
    for port in request.outputs:
        paths = result.output_files.get(port.name)
        if paths is None and not port.required:
            continue
        if paths is None or (port.shape == PortShape.ONE and len(paths) != 1):
            raise UserFacingNodeError("Missing or invalid Python output.")
        if port.shape == PortShape.MANY:
            sequence_items += len(paths)
            if sequence_items > MAX_OUTPUT_SEQUENCE_ITEMS:
                raise UserFacingNodeError(
                    "Python exceeded the output sequence item limit."
                )
        if port.artifact_type in _FILES or port.artifact_type.id == "image.raster":
            continue
        for path in paths:
            members.append((port.artifact_type.id, path))
            total_bytes += _member_size(path)
            if total_bytes > MAX_AGGREGATE_JSON_OUTPUT_BYTES:
                raise UserFacingNodeError(
                    "Python exceeded the aggregate JSON output byte limit."
                )

    budget = _TableBudget()
    for kind, path in members:
        if cancel.is_set():
            return
        _preflight_value(kind, path, budget)


def _validate(
    request: PythonExecutionRequest, result: PythonExecutionResult, cancel: Event
) -> dict[str, list[object]]:
    _check_output_budgets(request, result, cancel)
    validated: dict[str, list[object]] = {}
    for port in request.outputs:
        paths = result.output_files.get(port.name)
        if paths is None:
            continue
        items: list[object] = []
        for path in paths:
            if cancel.is_set():
                return {}
            declaration = _FILES.get(port.artifact_type)
            if not path.is_file():
                raise UserFacingNodeError("The Python output file is unavailable.")
            if declaration is not None:
                confirm_file(declaration.spec, path)
                cls = declaration.value_type
                items.append(_File(path, cls.media_type, cls.suffix))
            elif port.artifact_type.id == "image.raster":
                verify_staged_png(path)
                items.append(_File(path, "image/png", ".png"))
            else:
                items.append(_decode_value(port.artifact_type.id, path))
        validated[port.name] = items
    return validated


def _lineage_column_id(
    table: Table,
    column: PythonLineageColumn,
    *,
    side: Literal["output", "source"],
    port: str,
) -> str:
    try:
        return resolve_lineage_column(
            table.columns, column.value, explicit_id=column.kind == "id"
        )
    except TableColumnLookupError as exc:
        message = f"Python lineage {side} port {port!r}. {exc}"
        raise UserFacingNodeError(message[:MAX_NODE_ERROR_MESSAGE_LENGTH]) from exc


def _python_lineage_mappings(
    request: PythonExecutionRequest,
    result: PythonExecutionResult,
    validated: dict[str, list[object]],
) -> dict[str, list[PortIdentityLineage | PortExplicitLineage]]:
    """Validate untrusted declarations and resolve them to trusted port mappings."""

    if not result.lineage:
        return {}
    if len(result.lineage) > MAX_PYTHON_LINEAGE_DECLARATIONS:
        raise UserFacingNodeError("Python exceeded the lineage declaration limit.")
    inputs = {port.name: port for port in request.inputs}
    outputs = {port.name: port for port in request.outputs}
    source_tables: dict[Path, Table] = {}
    mappings: dict[str, list[PortIdentityLineage | PortExplicitLineage]] = {}
    total_pairs = 0

    def output_table(declaration: PythonLineageDeclaration) -> Table:
        port = outputs.get(declaration.output)
        items = validated.get(declaration.output)
        if (
            port is None
            or port.artifact_type.id != "table.data"
            or port.shape != PortShape.ONE
            or items is None
            or len(items) != 1
            or not isinstance(items[0], Table)
        ):
            raise UserFacingNodeError(
                "Python lineage output must name one returned table."
            )
        return items[0]

    def source_table(declaration: PythonLineageDeclaration) -> Table:
        port = inputs.get(declaration.source)
        if (
            port is None
            or port.artifact_type.id != "table.data"
            or port.shape != PortShape.ONE
            or not port.present
            or len(port.staged_paths) != 1
        ):
            raise UserFacingNodeError(
                "Python lineage source must name one present input table."
            )
        path = port.staged_paths[0]
        cached = source_tables.get(path)
        if cached is not None:
            return cached
        table = read_value("table.data", path)
        if not isinstance(table, Table):
            raise UserFacingNodeError("Python lineage source is not a table.")
        source_tables[path] = table
        return table

    for declaration in result.lineage:
        output = output_table(declaration)
        source = source_table(declaration)
        mapping: PortIdentityLineage | PortExplicitLineage
        if isinstance(declaration, PythonIdentityLineage):
            if len(output.rows) != len(source.rows):
                raise UserFacingNodeError(
                    "Python identity lineage requires equal table row counts."
                )
            total_pairs += len(output.rows)
            mapping = PortIdentityLineage(
                input_port=declaration.source,
                item_kind="row",
                count=len(output.rows),
                role=declaration.role,
            )
        elif isinstance(declaration, PythonExplicitLineage):
            if len(set(declaration.pairs)) != len(declaration.pairs):
                raise UserFacingNodeError(
                    "Python explicit lineage contains duplicate row pairs."
                )
            for output_index, source_index in declaration.pairs:
                if output_index >= len(output.rows) or source_index >= len(source.rows):
                    raise UserFacingNodeError(
                        "Python explicit lineage references a row outside its table."
                    )
            total_pairs += len(declaration.pairs)
            mapping = PortExplicitLineage(
                input_port=declaration.source,
                item_kind="row",
                pairs=declaration.pairs,
                role=declaration.role,
            )
        else:
            keys = [
                (
                    _lineage_column_id(
                        output, output_key, side="output", port=declaration.output
                    ),
                    _lineage_column_id(
                        source, source_key, side="source", port=declaration.source
                    ),
                )
                for output_key, source_key in declaration.on
            ]
            pairs: list[tuple[int, int]] = []
            for output_index, source_indices in match_rows(
                output,
                source,
                on=keys,
                cardinality=declaration.cardinality,
                strict_text=declaration.strict_text,
            ):
                for source_index in source_indices:
                    total_pairs += 1
                    if total_pairs > MAX_PYTHON_LINEAGE_PAIRS:
                        raise UserFacingNodeError(
                            "Python exceeded the lineage row-pair limit."
                        )
                    pairs.append((output_index, source_index))
            mapping = PortExplicitLineage(
                input_port=declaration.source,
                item_kind="row",
                pairs=tuple(pairs),
                role=declaration.role,
            )
        if total_pairs > MAX_PYTHON_LINEAGE_PAIRS:
            raise UserFacingNodeError("Python exceeded the lineage row-pair limit.")
        mappings.setdefault(declaration.output, []).append(mapping)
    return mappings


async def deserialize_outputs(
    request: PythonExecutionRequest,
    result: PythonExecutionResult,
    values: ArtifactValues,
    context: NodeExecutionContext,
) -> dict[str, object]:
    cancel = Event()
    validated = await await_completion(
        asyncio.to_thread(_validate, request, result, cancel), cancel_event=cancel
    )
    lineage_mappings = await await_completion(
        asyncio.to_thread(_python_lineage_mappings, request, result, validated)
    )
    sources = [
        source
        for items in validated.values()
        for item in items
        if isinstance(item, HtmlPage)
        for source in item.sources.values()
    ]
    if sources:
        refs = await values.references(
            {s.artifact_id for s in sources}, context.workspace_id
        )
        for source in sources:
            ref = refs.get(source.artifact_id)
            if ref is None or ref.key() != ArtifactTypeKey(
                source.artifact_type, source.schema_version
            ):
                raise UserFacingNodeError("Invalid Python HTML page source.")

    for output_port, mappings in lineage_mappings.items():
        context.record_lineage(output_port, output_kind="row", mappings=mappings)

    provenance = context.input_provenance or MaterializationProvenance(
        {p.name: _refs(p) for p in request.inputs}
    )
    outputs: dict[str, object] = {}
    for port in request.outputs:
        if port.name not in validated:
            continue
        items = validated[port.name]
        for index, item in enumerate(items):
            if isinstance(item, _File):
                items[index] = await values.write_staged_file(
                    port.artifact_type,
                    item.path,
                    ArtifactWriteContext(
                        context,
                        provenance,
                        item_index=context.invocation_index,
                        metadata={
                            **context.artifact_metadata,
                            **context.output_metadata,
                        },
                        record_lineage=context.output_lineage.get(port.name),
                    ),
                    content_type=item.media_type,
                    suffix=item.suffix,
                    filename=f"{port.name}{item.suffix}",
                )
        outputs[port.name] = items if port.shape == PortShape.MANY else items[0]
    return outputs
