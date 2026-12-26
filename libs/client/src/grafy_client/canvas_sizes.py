"""How many cells a node takes on the canvas, from its catalog entry.

The Web measures a node while it draws it (``cell-operator-adapter.ts`` and
``cell-config-plan.ts``). A client that only holds the document and the catalog
repeats that count here: header, port rows, plug rows, configuration shelves and
the space a Run's outputs will take. A setting this module does not know counts
as one labelled control, so an estimate is close rather than exact.
"""

import math
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Final, Literal, cast

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.layout import CELL_SIZE

type Json = Mapping[str, object]

COLLECT_OPERATOR: Final = "sequence.collect"
SCHEMA_BUILDER_OPERATOR: Final = "schema.builder"
SELECT_AREA_OPERATOR: Final = "image.select_tiff_window"

_DEFAULT_WIDTH = 300
_COLLECT_WIDTH = 250
_MIN_WIDTH_CELLS = 11
_MIN_HEIGHT_CELLS = 4
_FIRST_PORT_ROW = 1
_AREA_CELLS = 12
_MAX_FIELD_DEPTH = 4


@dataclass(frozen=True, slots=True)
class PortRow:
    """What the canvas needs to know of a port to give it a row."""

    name: str
    kind: Literal["artifact", "service"] = "artifact"
    instance_plugs: bool = False
    artifact_type: ArtifactTypeKey | None = None


@dataclass(frozen=True, slots=True)
class NodeFace:
    """What a node shows: its ports, its settings, and which of them are wired.

    ``wired_settings`` maps the port of a config field to that field. The Web
    shows such a setting as an input row instead of a control.
    """

    inputs: Sequence[PortRow] = ()
    outputs: Sequence[PortRow] = ()
    config_schema: Json | None = None
    wired_ports: Collection[str] = ()
    wired_settings: Mapping[str, str] | None = None

    @property
    def fixed_inputs(self) -> list[str]:
        ports = [port.name for port in self.inputs if not port.instance_plugs]
        return [*ports, *(self.wired_settings or {})]


def port_rows(node: CanvasNode, face: NodeFace) -> dict[tuple[str, str | None], int]:
    """The row of each input, by port and plug, from the top of the node."""
    if node.operator_id == COLLECT_OPERATOR:
        # A Collect strip has a taller header.
        return {(p.port, p.id): 2 + row for row, p in enumerate(node.input_plugs)}
    rows: dict[tuple[str, str | None], int] = {
        (name, None): _FIRST_PORT_ROW + row
        for row, name in enumerate(face.fixed_inputs)
    }
    band = _port_band(face)
    for port in face.inputs:
        if not port.instance_plugs:
            continue
        for plug in node.input_plugs:
            if plug.port == port.name:
                rows[(port.name, plug.id)] = band
                band += 1
        band += _plug_group_tail(node, port)
    return rows


def _port_band(face: NodeFace) -> int:
    rows = max(len(face.fixed_inputs), len(face.outputs))
    return _FIRST_PORT_ROW + (rows + 1 if rows else 0)


def _plug_group_tail(node: CanvasNode, port: PortRow) -> int:
    """The "Add" row and the empty one under it. A Schema Builder has no "Add"."""
    if node.operator_id != SCHEMA_BUILDER_OPERATOR:
        return 2
    return int(any(plug.port == port.name for plug in node.input_plugs))


def node_size(node: CanvasNode, face: NodeFace) -> tuple[int, int]:
    """Width and height in cells."""
    layout = node.layout
    is_collect = node.operator_id == COLLECT_OPERATOR
    default_width = _COLLECT_WIDTH if is_collect else _DEFAULT_WIDTH
    drawn_width = layout.width if layout is not None and layout.width else default_width
    width = max(_MIN_WIDTH_CELLS, _round(drawn_width / CELL_SIZE))
    if is_collect:
        return width, 4 + len(node.input_plugs)

    band = _port_band(face)
    for port in face.inputs:
        if port.instance_plugs:
            band += sum(plug.port == port.name for plug in node.input_plugs)
            band += _plug_group_tail(node, port)
    config = _config_rows(
        face.config_schema or {},
        node.config_dict(),
        hidden=frozenset((face.wired_settings or {}).values()),
        wired_ports=frozenset(face.wired_ports),
    )
    results = _result_rows(node, face.outputs)
    if node.operator_id == SELECT_AREA_OPERATOR:
        band += _AREA_CELLS
        results = 0
    tail = results or (1 if config else 0)
    height = max(_MIN_HEIGHT_CELLS, band + config + tail)
    if layout is not None and layout.body_height is not None:
        height = max(height, _round(layout.body_height / CELL_SIZE) + results)
    return width, height


def _round(value: float) -> int:
    """Halves go up, as in JavaScript."""
    return math.floor(value + 0.5)


def _result_rows(node: CanvasNode, outputs: Sequence[PortRow]) -> int:
    """The drawer a Run opens under the node, reserved before the first Run."""
    produced = sum(port.kind == "artifact" for port in outputs)
    rows = min(max(3, 2 + 2 * produced), 8) if produced else 0
    if node.layout is not None and node.layout.appendix_height is not None:
        rows = max(rows, 4, math.ceil(node.layout.appendix_height / CELL_SIZE))
    return rows


# --- Configuration shelves ---------------------------------------------------


def _json_object(value: object) -> Json:
    return cast(Json, value) if isinstance(value, Mapping) else {}


def _json_list(value: object) -> Sequence[object]:
    return cast(Sequence[object], value) if isinstance(value, (list, tuple)) else ()


def _resolved(schema: Json, root: Json) -> tuple[Json, bool]:
    """A field without its reference and its ``null`` option, and if it had one."""
    nullable = False
    merged: dict[str, object] = dict(schema)
    for _ in range(_MAX_FIELD_DEPTH):
        reference = merged.pop("$ref", None)
        if isinstance(reference, str):
            target: Json = root
            for part in reference.removeprefix("#/").split("/"):
                target = _json_object(target.get(part))
            merged = {**target, **merged}
            continue
        branches = [_json_object(branch) for branch in _json_list(merged.get("anyOf"))]
        kept = [branch for branch in branches if branch.get("type") != "null"]
        if len(kept) == len(branches):
            break
        nullable = True
        del merged["anyOf"]
        if len(kept) > 1:
            merged["anyOf"] = kept
            break
        merged = {**kept[0], **merged} if kept else merged
    return merged, nullable


def _is_visible(
    condition: object, values: Json, defaults: Json, wired_ports: frozenset[str]
) -> bool:
    """``x-grafy-visible-when``. A condition on a type counts as met."""
    predicate = _json_object(condition)
    if "all" in predicate or "any" in predicate:
        combine = all if "all" in predicate else any
        children = _json_list(predicate.get("all", predicate.get("any")))
        return combine(
            _is_visible(child, values, defaults, wired_ports) for child in children
        )
    if "not" in predicate:
        return not _is_visible(predicate["not"], values, defaults, wired_ports)
    if "portConnected" in predicate:
        expected = predicate.get("is", True)
        return (predicate["portConnected"] in wired_ports) == expected
    field = predicate.get("field")
    if not isinstance(field, str):
        return True
    value = values.get(field, defaults.get(field))
    if "eq" in predicate:
        return value == predicate["eq"]
    if "neq" in predicate:
        return value != predicate["neq"]
    if "in" in predicate:
        return value in _json_list(predicate["in"])
    return bool(value) == predicate.get("truthy", True)


def _shelf_rows(controls: Sequence[tuple[bool, int]]) -> int:
    """Rows of ``(is_wide, rows)`` controls. Two narrow ones share a shelf."""
    total = 0
    waiting: int | None = None
    for is_wide, rows in controls:
        if is_wide:
            total += (waiting or 0) + rows
            waiting = None
        elif waiting is None:
            waiting = rows
        else:
            total += max(waiting, rows)
            waiting = None
    return total + (waiting or 0)


def _visible_fields(
    schema: Json,
    root: Json,
    values: Json,
    *,
    nested: bool,
    wired_ports: frozenset[str] = frozenset(),
) -> dict[str, tuple[Json, bool]]:
    fields = {
        name: _resolved(_json_object(field), root)
        for name, field in _json_object(schema.get("properties")).items()
    }
    defaults = {name: field.get("default") for name, (field, _) in fields.items()}
    return {
        name: (field, nullable)
        for name, (field, nullable) in fields.items()
        if field.get("x-grafy-hidden") is not True
        and not (nested and ("const" in field or field.get("x-grafy-auto-id") is True))
        and (
            "x-grafy-visible-when" not in field
            or _is_visible(field["x-grafy-visible-when"], values, defaults, wired_ports)
        )
    }


def _nested_rows(schema: Json, root: Json, value: object, depth: int) -> int:
    values = _json_object(value)
    fields = _visible_fields(schema, root, values, nested=True)
    return _shelf_rows(
        [
            _control(field, root, values.get(name, field.get("default")), n, depth + 1)
            for name, (field, n) in fields.items()
        ]
    )


def _control(
    field: Json, root: Json, value: object, nullable: bool, depth: int = 0
) -> tuple[bool, int]:
    """Whether a control takes a whole shelf, and its rows."""
    widget = field.get("x-grafy-widget")
    kind = field.get("type")
    if kind == "array":
        return _list_control(field, root, value, depth)
    branches = [
        _resolved(_json_object(branch), root)[0]
        for branch in _json_list(field.get("oneOf") or field.get("anyOf"))
    ]
    if len(branches) > 1 and all(branch.get("type") == "object" for branch in branches):
        chosen = _chosen_branch(branches, _json_object(value))
        if depth >= _MAX_FIELD_DEPTH:
            return True, 1
        return True, 1 + _nested_rows(chosen, root, value, depth)
    if kind == "object":
        is_open = nullable and value is not None and depth < _MAX_FIELD_DEPTH
        return True, 1 + (_nested_rows(field, root, value, depth) if is_open else 0)
    if widget == "textarea" or field.get("format") == "textarea":
        return True, 4
    if widget == "segmented":
        return True, 2
    if kind == "boolean":
        return False, 1
    return False, 2


def _chosen_branch(branches: Sequence[Json], value: Json) -> Json:
    """The branch whose constants the value carries, else the first."""
    for branch in branches:
        constants = {
            name: _json_object(field)["const"]
            for name, field in _json_object(branch.get("properties")).items()
            if "const" in _json_object(field)
        }
        if constants and all(value.get(k) == v for k, v in constants.items()):
            return branch
    return branches[0]


def _list_control(
    field: Json, root: Json, value: object, depth: int
) -> tuple[bool, int]:
    pairs = _json_list(field.get("prefixItems"))
    if pairs:
        return True, 1 + math.ceil(len(pairs) / 2)
    if "x-grafy-column-from-port" in field or (
        "x-grafy-schema-field-from-port" in field
    ):
        return False, 2
    entries = _json_list(value if value is not None else field.get("default"))
    required = field.get("minItems")
    if not entries and isinstance(required, int):
        # The Web starts such a list with the items it cannot do without.
        entries = [None] * required
    items, _ = _resolved(_json_object(field.get("items")), root)
    if field.get("x-grafy-widget") == "schema-fields":
        return True, len(entries) + min(1, len(entries)) + 1
    if items.get("type") != "object" or depth >= _MAX_FIELD_DEPTH:
        return True, 2 + len(entries)
    # The title of an item is its heading, not a control under it.
    properties = {
        name: child
        for name, child in _json_object(items.get("properties")).items()
        if name != "title"
    }
    body = {**items, "properties": properties}
    return True, 2 + sum(
        1 + _nested_rows(body, root, entry, depth) for entry in entries
    )


def _config_rows(
    schema: Json,
    values: Json,
    *,
    hidden: frozenset[str],
    wired_ports: frozenset[str],
) -> int:
    """Rows of the configuration band, with its folds the way a node opens."""
    fields = _visible_fields(
        schema, schema, values, nested=False, wired_ports=wired_ports
    )
    board: list[tuple[bool, int]] = []
    groups: dict[str, list[tuple[bool, int]]] = {}
    open_groups: set[str] = set()
    advanced: list[tuple[bool, int]] = []
    has_fold = False
    for name, (field, nullable) in fields.items():
        if name in hidden:
            continue
        value = values.get(name, field.get("default"))
        control = _control(field, schema, value, nullable)
        is_advanced = field.get("x-grafy-advanced") is True
        is_quiet = is_advanced and (
            name not in values or values[name] == field.get("default")
        )
        group = field.get("x-grafy-group")
        if isinstance(group, str) and group:
            groups.setdefault(group, []).append(control)
            if not is_advanced:
                open_groups.add(group)
        elif is_quiet:
            has_fold = True
        elif is_advanced:
            advanced.append(control)
        else:
            board.append(control)
    rows = _shelf_rows(board)
    for group, controls in groups.items():
        rows += 1 + (_shelf_rows(controls) if group in open_groups else 0)
    return rows + (1 if has_fold else 0) + _shelf_rows(advanced)
