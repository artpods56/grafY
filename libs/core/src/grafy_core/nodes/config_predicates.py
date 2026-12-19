"""Validate conditional visibility predicates and JSON operands."""

import re
from collections.abc import Collection, Mapping, Sequence
from math import isfinite
from typing import cast

from pydantic import JsonValue

_ARTIFACT_TYPE_KEY = re.compile(r"[^@\s]+@[1-9][0-9]*")


def is_boolean(value: object) -> bool:
    return isinstance(value, bool)


def is_sequence(value: object) -> bool:
    return isinstance(value, Sequence) and not isinstance(
        value, (str, bytes, bytearray)
    )


def nonempty_string(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def as_mapping(value: object) -> Mapping[str, object]:
    if isinstance(value, Mapping):
        return cast(Mapping[str, object], value)
    return {}


def as_list(value: object) -> list[object]:
    if isinstance(value, list):
        return cast(list[object], value)
    return []


def _is_json_value(value: object) -> bool:
    if value is None or isinstance(value, (str, int, bool)):
        return True
    if isinstance(value, float):
        return isfinite(value)
    if isinstance(value, list):
        return all(_is_json_value(item) for item in cast(list[object], value))
    if isinstance(value, dict):
        return all(
            isinstance(key, str) and _is_json_value(item)
            for key, item in cast(dict[object, object], value).items()
        )
    return False


def _artifact_predicate_error(value: object) -> str | None:
    predicate = as_mapping(value)
    if not nonempty_string(predicate.get("port")):
        return "portArtifactType.port must be a non-empty string"
    if predicate.keys() - {"port", "in", "notIn", "whenUnconnected"}:
        return "portArtifactType contains an unknown key"
    if not ("in" in predicate or "notIn" in predicate):
        return "portArtifactType requires in or notIn"
    for key in ("in", "notIn"):
        if key not in predicate:
            continue
        keys = as_list(predicate[key])
        if not keys or not all(
            isinstance(item, str) and _ARTIFACT_TYPE_KEY.fullmatch(item)
            for item in keys
        ):
            return f"portArtifactType.{key} must be a non-empty list of id@version keys"
    if "whenUnconnected" in predicate and predicate["whenUnconnected"] not in (
        "show",
        "hide",
    ):
        return "portArtifactType.whenUnconnected must be 'show' or 'hide'"
    return None


def predicate_error(
    value: object,
    *,
    fields: Collection[str] | None = None,
    field: str | None = None,
    ports: Collection[str] | None = None,
) -> str | None:
    predicate = as_mapping(value)
    keys = set(predicate)
    if "field" in keys:
        name = predicate["field"]
        if not isinstance(name, str) or not nonempty_string(name):
            return "field must be a non-empty string"
        operators = keys - {"field"}
        if len(operators) != 1:
            return "field predicate requires exactly one operator"
        operator = next(iter(operators))
        operand = predicate[operator]
        match operator:
            case "eq" | "neq":
                if not _is_json_value(operand):
                    return f"{operator} must be a JSON value"
            case "in":
                if not isinstance(operand, list) or not all(
                    _is_json_value(item) for item in cast(list[object], operand)
                ):
                    return "in must be a list of JSON values"
            case "truthy":
                if not isinstance(operand, bool):
                    return "truthy must be a boolean"
            case _:
                return f"unknown field operator {operator!r}"
        if field == name:
            return f"field {name!r} references itself"
        if fields is not None and name not in fields:
            return f"unknown sibling field {name!r}"
        return None
    if keys in ({"portConnected"}, {"portConnected", "is"}):
        port = predicate["portConnected"]
        if not nonempty_string(port):
            return "portConnected must be a non-empty string"
        if not isinstance(predicate.get("is", True), bool):
            return "portConnected.is must be a boolean"
    elif keys == {"portArtifactType"}:
        artifact_predicate = predicate["portArtifactType"]
        error = _artifact_predicate_error(artifact_predicate)
        if error:
            return error
        port = as_mapping(artifact_predicate)["port"]
    elif keys == {"not"}:
        return predicate_error(
            predicate["not"], fields=fields, field=field, ports=ports
        )
    elif keys in ({"all"}, {"any"}):
        operator = next(iter(keys))
        children = as_list(predicate[operator])
        if not children:
            return f"{operator} must be a non-empty list of predicates"
        for index, child in enumerate(children):
            error = predicate_error(child, fields=fields, field=field, ports=ports)
            if error:
                return f"{operator}[{index}]: {error}"
        return None
    else:
        return "invalid visibility predicate structure"
    if isinstance(port, str) and ports is not None and port not in ports:
        return f"unknown input port {port!r}"
    return None


def checked_predicate(predicate: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    error = predicate_error(predicate)
    if error:
        raise ValueError(error)
    result = dict(predicate)
    if not _is_json_value(result):
        raise ValueError("visibility predicate must be JSON-serializable")
    return result
