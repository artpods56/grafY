"""Generate the SDK's independent wire types from the exported OpenAPI document."""

import re
from typing import Self

from pydantic import BaseModel, Field, JsonValue


class Schema(BaseModel):
    ref: str | None = Field(default=None, alias="$ref")
    type: str | None = None
    format: str | None = None
    contentMediaType: str | None = None
    properties: dict[str, Self] | None = None
    required: list[str] = []
    items: Self | None = None
    prefixItems: list[Self] = []
    additionalProperties: bool | Self = True
    anyOf: list[Self] = []
    oneOf: list[Self] = []
    discriminator: dict[str, JsonValue] = {}
    enum: list[JsonValue] = []
    const: JsonValue = None
    default: JsonValue = None
    minLength: int | None = None
    maxLength: int | None = None
    minItems: int | None = None
    maxItems: int | None = None
    minProperties: int | None = None
    maxProperties: int | None = None
    minimum: float | None = None
    maximum: float | None = None
    exclusiveMinimum: float | None = None
    exclusiveMaximum: float | None = None
    pattern: str | None = None
    writeOnly: bool = False

    def annotation(self) -> str:
        inner = self._type()
        constraints = {
            "min_length": self.minLength or self.minItems or self.minProperties,
            "max_length": self.maxLength or self.maxItems or self.maxProperties,
            "ge": self.minimum,
            "le": self.maximum,
            "gt": self.exclusiveMinimum,
            "lt": self.exclusiveMaximum,
            "pattern": self.pattern,
            "discriminator": self.discriminator.get("propertyName"),
        }
        args = ", ".join(f"{k}={v!r}" for k, v in constraints.items() if v is not None)
        return f"Annotated[{inner}, Field({args})]" if args else inner

    def _type(self) -> str:
        if self.ref:
            return identifier(self.ref.rsplit("/", 1)[1])
        if "const" in self.model_fields_set:
            return f"Literal[{self.const!r}]"
        if self.enum:
            return f"Literal[{', '.join(map(repr, self.enum))}]"
        if variants := self.anyOf or self.oneOf:
            return " | ".join(x.annotation() for x in variants)
        if self.prefixItems:
            return "tuple[" + ", ".join(x.annotation() for x in self.prefixItems) + "]"
        if self.type == "array":
            assert self.items is not None
            return f"list[{self.items.annotation()}]"
        if self.type == "object":
            value = self.additionalProperties
            return f"dict[str, {value.annotation() if isinstance(value, Schema) else 'JsonValue'}]"
        if self.format == "uuid":
            return "UUID"
        if self.format == "date-time":
            return "datetime"
        return {
            "boolean": "bool",
            "string": "str",
            "number": "float",
            "integer": "int",
            "null": "None",
            None: "JsonValue",
        }[self.type]

    def _allows_null(
        self, schemas: dict[str, Self], seen: frozenset[str] = frozenset()
    ) -> bool:
        if self.type == "null" or None in self.enum:
            return True
        if "const" in self.model_fields_set and self.const is None:
            return True
        if any(
            variant._allows_null(schemas, seen) for variant in self.anyOf or self.oneOf
        ):
            return True
        if self.ref is None or self.ref in seen:
            return False
        target = schemas.get(self.ref.rsplit("/", 1)[1])
        return target is not None and target._allows_null(schemas, seen | {self.ref})

    def render(self, name: str, schemas: dict[str, Self]) -> str:
        if self.properties is None:
            return f"type {name} = {self.annotation()}"
        lines = [f"class {name}(BaseModel):"]
        if self.additionalProperties is False:
            lines.append("    model_config = ConfigDict(extra='forbid')")
        for key, prop in self.properties.items():
            annotation = prop.annotation()
            default = ""
            if key not in self.required:
                if "default" in prop.model_fields_set:
                    default = f" = {prop.default!r}"
                elif prop.type in ("array", "object"):
                    default = (
                        " = Field(default_factory="
                        + ("list" if prop.type == "array" else "dict")
                        + ")"
                    )
                else:
                    if annotation != "JsonValue" and not prop._allows_null(schemas):
                        annotation = f"Annotated[{annotation} | None, BeforeValidator(_non_null)]"
                    default = " = None"
            signed_target = name == "StorageUploadTargetResponse" and key in {
                "headers",
                "url",
            }
            if signed_target or prop.writeOnly or any(t.writeOnly for t in prop.anyOf):
                annotation = f"Annotated[{annotation}, Field(repr=False)]"
            lines.append(f"    {key}: {annotation}{default}")
        return "\n".join(lines)


def identifier(name: str) -> str:
    return re.sub(r"\W", "_", name)


class Components(BaseModel):
    schemas: dict[str, Schema]


def generate_models(document: dict[str, object]) -> str:
    schemas = Components.model_validate(document["components"]).schemas
    definitions = [
        """# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, JsonValue


def _non_null(value: object) -> object:
    # Some optional properties have a server-side default but do not allow null.
    if value is None:
        raise ValueError("Omit this property to use the server default")
    return value
"""
    ]
    for key, schema in sorted(schemas.items()):
        if key != "JsonValue":
            definitions.append(schema.render(identifier(key), schemas))
    return "\n\n".join(definitions) + "\n"
