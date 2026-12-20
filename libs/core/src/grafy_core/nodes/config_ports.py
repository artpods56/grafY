"""Config settings a connection or an origin may set in place of a typed value.

A node's scalar settings are bindable: an edge or an origin whose ``to_port`` is
``config.<field>`` feeds that one setting from a stored artifact, and the value
it carries replaces the typed one before the config is validated. The ports
are derived from the config model, so an operator declares nothing for them.

Only plain scalars qualify. A text field (``str``, ``str | None`` or a
``Literal`` of strings) takes ``scalar.text@1``, an integer field (never a
``bool``) ``scalar.integer@1``, a float field (``float`` or ``float | int``)
``scalar.number@1`` and a ``bool`` field ``scalar.boolean@1``. Nested objects,
lists and secrets are never bindable, and neither is a field the node's
credential lookup, outbound network access or port shapes depend on: those
decide what the node may reach before any value arrives. Every config port is
optional, takes one value and never drives a mapped run.
"""

import types
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from functools import cache
from typing import Final, Literal, Union, cast, get_args, get_origin

from pydantic import BaseModel
from pydantic.fields import FieldInfo

from grafy_core.contracts.artifacts import (
    BOOLEAN_VALUE,
    INTEGER_VALUE,
    NUMBER_VALUE,
    TEXT_VALUE,
)
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.nodes.ports import InputPortSpec, PortShape


CONFIG_PORT_PREFIX: Final = "config."

#: Field UI flags that keep a setting away from the author, and so off the canvas.
_UNBOUND_UI_FLAGS: Final = ("x-grafy-hidden", "x-grafy-auto-id")


def config_port_name(field_name: str) -> str:
    """The ``to_port`` that feeds config field ``field_name``."""

    if field_name.strip() == "" or field_name != field_name.strip():
        raise ValueError("Config field name must be non-empty without whitespace")
    return f"{CONFIG_PORT_PREFIX}{field_name}"


def is_config_port_name(port_name: str) -> bool:
    """Whether ``port_name`` names a config setting rather than an input."""

    return port_name.startswith(CONFIG_PORT_PREFIX)


def parse_config_port_name(port_name: str) -> str | None:
    """The config field a ``config.<field>`` port names, or ``None`` for any other."""

    if not is_config_port_name(port_name):
        return None
    field_name = port_name.removeprefix(CONFIG_PORT_PREFIX)
    if field_name.strip() == "" or field_name != field_name.strip():
        return None
    return field_name


@dataclass(frozen=True, slots=True)
class ConfigInputPort:
    """One bindable config field and the single-value input port that feeds it."""

    config_field: str
    port: InputPortSpec

    @property
    def name(self) -> str:
        return self.port.name

    @property
    def accepts(self) -> ArtifactTypeKey:
        accepts = self.port.accepts
        if not isinstance(accepts, ArtifactTypeKey):
            raise TypeError(f"Config port {self.name!r} has no concrete type")
        return accepts


def config_input_ports(
    config_model: type[BaseModel],
    *,
    excluded_fields: Iterable[str] = (),
) -> tuple[ConfigInputPort, ...]:
    """Every bindable field of ``config_model``, in declaration order.

    ``excluded_fields`` are fields that stay typed in, whatever their type: the
    caller names those a secret, an egress origin or a port shape depends on.
    """

    return _config_input_ports(config_model, frozenset(excluded_fields))


@cache
def _config_input_ports(
    config_model: type[BaseModel],
    excluded_fields: frozenset[str],
) -> tuple[ConfigInputPort, ...]:
    ports: list[ConfigInputPort] = []
    for field_name, field in config_model.model_fields.items():
        if field_name in excluded_fields or _kept_from_canvas(field):
            continue
        accepts = scalar_artifact_type(field.annotation)
        if accepts is None:
            continue
        ports.append(
            ConfigInputPort(
                config_field=field_name,
                port=InputPortSpec(
                    name=config_port_name(field_name),
                    accepts=accepts,
                    title=field.title or field_name.replace("_", " ").capitalize(),
                    description=field.description,
                    shape=PortShape.ONE,
                    accepted_shapes=(PortShape.ONE,),
                    required=False,
                    kind="artifact",
                    agent_default="hidden",
                ),
            )
        )
    return tuple(ports)


def config_input_port_map(
    ports: Collection[ConfigInputPort],
) -> Mapping[str, ConfigInputPort]:
    """The ports keyed by the ``config.<field>`` name an edge targets."""

    return {port.name: port for port in ports}


def scalar_artifact_type(annotation: object) -> ArtifactTypeKey | None:
    """The scalar artifact type that carries a value of ``annotation``, if any.

    ``None`` is stripped from a union first. A ``bool`` is never an integer here,
    even though Python makes it one.
    """

    members = _union_members(annotation)
    members = tuple(member for member in members if member is not type(None))
    if not members:
        return None
    kinds: set[str] = set()
    for member in members:
        kind = _scalar_kind(member)
        if kind is None:
            return None
        kinds.add(kind)
    if kinds == {"text"}:
        return TEXT_VALUE.key
    if kinds == {"boolean"}:
        return BOOLEAN_VALUE.key
    if kinds == {"integer"}:
        return INTEGER_VALUE.key
    if kinds <= {"integer", "number"}:
        return NUMBER_VALUE.key
    return None


def _union_members(annotation: object) -> tuple[object, ...]:
    origin = get_origin(annotation)
    if origin is Union or origin is types.UnionType:
        return get_args(annotation)
    return (annotation,)


def _scalar_kind(member: object) -> str | None:
    if get_origin(member) is Literal:
        kinds = {_literal_kind(value) for value in get_args(member)}
        if len(kinds) != 1 or None in kinds:
            return None
        return next(iter(kinds))
    if member is bool:
        return "boolean"
    if member is str:
        return "text"
    if member is int:
        return "integer"
    if member is float:
        return "number"
    return None


def _literal_kind(value: object) -> str | None:
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, str):
        return "text"
    if isinstance(value, int):
        return "integer"
    return None


def _kept_from_canvas(field: FieldInfo) -> bool:
    extra = field.json_schema_extra
    if not isinstance(extra, Mapping):
        return False
    flags = cast(Mapping[str, object], extra)
    return any(flags.get(flag) is True for flag in _UNBOUND_UI_FLAGS)


__all__ = [
    "CONFIG_PORT_PREFIX",
    "ConfigInputPort",
    "config_input_port_map",
    "config_input_ports",
    "config_port_name",
    "is_config_port_name",
    "parse_config_port_name",
    "scalar_artifact_type",
]
