"""Instance-declared artifact ports, read tolerantly for display and strictly for Runs."""

from collections.abc import Mapping, Set
from functools import lru_cache
from types import GenericAlias
from typing import Any, Self, cast

from pydantic import (
    AliasChoices,
    AliasPath,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictStr,
    ValidationError,
    create_model,
    field_validator,
    model_validator,
)

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.artifacts.declared_values import declared_value_type
from grafy_core.nodes.ports import (
    InputPortSpec,
    NodeContractResolutionError,
    OutputPortSpec,
    PortShape,
)

MAX_SCHEMA_VERSION = 9_007_199_254_740_991
MAX_DYNAMIC_PORTS_PER_DIRECTION = 256


def _has_surrounding_whitespace(value: str) -> bool:
    # Include both Python strip() and JavaScript trim() whitespace.
    return (
        value != value.strip()
        or value.startswith(("\x85", "\ufeff"))
        or value.endswith(("\x85", "\ufeff"))
    )


def reserved_field_names(model: type[BaseModel] | None) -> set[str]:
    """Top-level keys used by static fields, including fields without ports."""
    if model is None:
        return set()
    names = set(model.model_fields)
    for field in model.model_fields.values():
        for alias in (field.alias, field.serialization_alias, field.validation_alias):
            if alias is None:
                continue
            choices = alias.choices if isinstance(alias, AliasChoices) else (alias,)
            for choice in choices:
                key = choice.path[0] if isinstance(choice, AliasPath) else choice
                if isinstance(key, str):
                    names.add(key)
    return names


class DynamicPortDeclaration(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: StrictStr = Field(min_length=1, max_length=255)
    artifact_type: ArtifactTypeKey
    shape: PortShape = PortShape.ONE
    required: StrictBool = True
    title: StrictStr | None = None
    description: StrictStr | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, name: str) -> str:
        if (
            _has_surrounding_whitespace(name)
            or "@" in name
            or name.startswith("config.")
        ):
            raise ValueError(
                "Port names cannot have surrounding whitespace, '@' or a 'config.' prefix"
            )
        return name

    @field_validator("artifact_type", mode="before")
    @classmethod
    def validate_key(cls, value: object) -> ArtifactTypeKey:
        # ArtifactTypeKey is a plain dataclass. Check before Pydantic can coerce
        # a JSON boolean, float or string to an integer.
        if isinstance(value, ArtifactTypeKey):
            identifier: object = value.id
            version: object = value.schema_version
        elif isinstance(value, Mapping):
            raw = cast(Mapping[str, object], value)
            if set(raw) != {"id", "schema_version"}:
                raise ValueError(
                    "Artifact type must contain exactly id and schema_version"
                )
            identifier = raw["id"]
            version = raw["schema_version"]
        else:
            raise ValueError("Artifact type must contain exactly id and schema_version")
        if (
            not isinstance(identifier, str)
            or not 1 <= len(identifier) <= 255
            or _has_surrounding_whitespace(identifier)
        ):
            raise ValueError(
                "Artifact type id must be 1..255 characters without surrounding whitespace"
            )
        if type(version) is not int or not 1 <= version <= MAX_SCHEMA_VERSION:
            raise ValueError(
                f"Artifact schema_version must be a positive integer at most {MAX_SCHEMA_VERSION}"
            )
        return ArtifactTypeKey(identifier, version)

    def input_spec(self, *, preserve_refs: bool = False) -> InputPortSpec:
        value_type = None if preserve_refs else declared_value_type(self.artifact_type)
        return InputPortSpec(
            name=self.name,
            accepts=self.artifact_type,
            title=self.title,
            description=self.description,
            shape=self.shape,
            accepted_shapes=(self.shape,),
            required=self.required,
            allows_none=not self.required,
            preserves_ref_container=value_type is None,
            value_types=() if value_type is None else (value_type,),
        )

    def output_spec(self) -> OutputPortSpec:
        return OutputPortSpec(
            name=self.name,
            produces=self.artifact_type,
            title=self.title,
            description=self.description,
            shape=self.shape,
            required=self.required,
            value_type=declared_value_type(self.artifact_type),
        )


class DynamicPortManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    inputs: tuple[DynamicPortDeclaration, ...] = Field(
        default=(), max_length=MAX_DYNAMIC_PORTS_PER_DIRECTION
    )
    outputs: tuple[DynamicPortDeclaration, ...] = Field(
        default=(), max_length=MAX_DYNAMIC_PORTS_PER_DIRECTION
    )

    @model_validator(mode="after")
    def unique_names(self) -> Self:
        for direction, ports in (("input", self.inputs), ("output", self.outputs)):
            names: set[str] = set()
            for port in ports:
                if port.name in names:
                    raise ValueError(
                        f"Duplicate dynamic {direction} port {port.name!r}"
                    )
                names.add(port.name)
        return self


def parse_dynamic_ports(
    value: object, inputs: Set[str], outputs: Set[str]
) -> DynamicPortManifest:
    if value is None:
        return DynamicPortManifest()
    try:
        manifest = DynamicPortManifest.model_validate(value)
    except ValidationError as exc:
        error = exc.errors(include_input=False, include_url=False)[0]
        location = ".".join(map(str, error["loc"]))
        raise NodeContractResolutionError(
            f"Invalid dynamic ports{f' at {location}' if location else ''}: {error['msg']}"
        ) from exc
    for direction, ports, static in (
        ("input", manifest.inputs, inputs),
        ("output", manifest.outputs, outputs),
    ):
        for port in ports:
            if port.name in static:
                raise NodeContractResolutionError(
                    f"Dynamic {direction} port {port.name!r} collides with a static {direction} port, field or alias"
                )
    return manifest


def _read_declarations(
    value: object, static: Set[str]
) -> tuple[DynamicPortDeclaration, ...]:
    if not isinstance(value, list):
        return ()
    seen = set(static)
    ports: list[DynamicPortDeclaration] = []
    for item in cast(list[object], value):
        if len(ports) >= MAX_DYNAMIC_PORTS_PER_DIRECTION:
            break
        try:
            port = DynamicPortDeclaration.model_validate(item)
        except ValidationError:
            continue
        if port.name not in seen:
            ports.append(port)
            seen.add(port.name)
    return tuple(ports)


def read_dynamic_ports(
    value: object, inputs: Set[str], outputs: Set[str]
) -> DynamicPortManifest:
    """Keep the first valid declaration per direction while a graph is being edited."""
    if not isinstance(value, Mapping):
        return DynamicPortManifest()
    raw = cast(Mapping[str, object], value)
    return DynamicPortManifest(
        inputs=_read_declarations(raw.get("inputs"), inputs),
        outputs=_read_declarations(raw.get("outputs"), outputs),
    )


@lru_cache(maxsize=256)
def dynamic_model(
    base_model: type[BaseModel],
    preserve_refs: bool,
    ports: tuple[InputPortSpec | OutputPortSpec, ...],
) -> type[BaseModel]:
    """Cache only resolved, immutable specs so late declarations change the key."""
    if not ports:
        return base_model
    fields: dict[str, Any] = {}
    reserved = reserved_field_names(base_model).union(port.name for port in ports)
    for port in ports:
        annotation: Any
        if isinstance(port, OutputPortSpec):
            # OutputPersister checks stored refs and writes materialized values.
            annotation = object
        elif preserve_refs or port.preserves_ref_container:
            annotation = (
                ArtifactRef if port.shape is PortShape.ONE else ArtifactRefSequence
            )
        else:
            (value_type,) = port.value_types
            annotation = (
                value_type
                if port.shape is PortShape.ONE
                else GenericAlias(list, value_type)
            )
        if not port.required:
            annotation = annotation | None
        name = port.name
        # Graph names may be private names or shadow Pydantic methods. Never
        # pass those as class attributes or create_model keyword arguments.
        if name.startswith(("_", "model_")) or hasattr(base_model, name):
            name = f"dynamic_{len(fields)}"
            while name in reserved or name in fields:
                name += "_"
        fields[name] = (
            annotation,
            Field(
                ... if port.required else None,
                alias=port.name if name != port.name else None,
                title=port.title,
                description=port.description,
            ),
        )
    return create_model(
        f"Dynamic{base_model.__name__}",
        __base__=base_model,
        __config__=ConfigDict(extra="forbid"),
        **fields,
    )
