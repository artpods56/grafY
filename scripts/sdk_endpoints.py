"""Generate typed asynchronous endpoint classes from the grafY OpenAPI document."""

from __future__ import annotations

import keyword
import re
from dataclasses import dataclass

from pydantic import BaseModel, Field, JsonValue

from scripts.sdk_models import Schema, identifier

_GENERATED_HEADER = (
    "# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py."
)
# The upload route consumes Request.stream(), so OpenAPI cannot describe its body.
_RAW_CONTENT_OPERATIONS = frozenset({"receive_upload_content"})
# These routes return Response or StreamingResponse despite an empty JSON schema.
_BINARY_RESPONSE_OPERATIONS = frozenset(
    {
        "get_artifact_content",
        "get_artifact_download",
        "stream_node_preview",
    }
)
# The OIDC routes return RedirectResponse, not the schema's placeholder JSON.
_REDIRECT_OPERATIONS = frozenset({"oidc_callback", "oidc_login"})


class _Parameter(BaseModel):
    name: str
    location: str = Field(alias="in")
    required: bool = False
    schema_: Schema = Field(default_factory=Schema, alias="schema")


class _MediaType(BaseModel):
    schema_: Schema = Field(default_factory=Schema, alias="schema")


class _RequestBody(BaseModel):
    required: bool = False
    content: dict[str, _MediaType] = Field(default_factory=dict)


class _Response(BaseModel):
    content: dict[str, _MediaType] = Field(default_factory=dict)


class _Operation(BaseModel):
    operation_id: str = Field(alias="operationId")
    parameters: list[_Parameter] = Field(default_factory=list)
    request_body: _RequestBody | None = Field(default=None, alias="requestBody")
    responses: dict[str, _Response] = Field(default_factory=dict)


class _PathItem(BaseModel):
    parameters: list[_Parameter] = Field(default_factory=list)
    get: _Operation | None = None
    post: _Operation | None = None
    put: _Operation | None = None
    patch: _Operation | None = None
    delete: _Operation | None = None


class _Components(BaseModel):
    schemas: dict[str, Schema] = Field(default_factory=dict)


class _Document(BaseModel):
    paths: dict[str, _PathItem]
    components: _Components = Field(default_factory=_Components)


@dataclass(frozen=True, slots=True)
class _Spec:
    path: str
    method: str
    name: str
    domain: str
    operation: _Operation
    schemas: dict[str, Schema]


@dataclass(frozen=True, slots=True)
class _NamedParameter:
    parameter: _Parameter
    name: str


def _argument_identifier(name: str) -> str:
    argument = identifier(name)
    if not argument or argument[0].isdigit():
        argument = f"_{argument}"
    if keyword.iskeyword(argument):
        argument = f"{argument}_"
    return argument


def _class_name(domain: str) -> str:
    return "".join(part.capitalize() for part in domain.split("_")) + "Endpoints"


def _method_name(operation_id: str) -> str:
    name = operation_id.split("_v1_", 1)[0]
    if not name.isidentifier() or keyword.iskeyword(name):
        raise ValueError(
            f"Operation id does not have a usable method prefix: {operation_id}"
        )
    return name


def _domain(path: str) -> str:
    """Assign routes by their public resource, with the nested-route exceptions."""

    segments = set(path.split("/"))
    if path == "/v1/auth" or path.startswith("/v1/auth/"):
        return "auth"
    if path.startswith("/v1/feedback") or path.startswith("/v1/admin/feedback"):
        return "feedback"
    if path.startswith("/v1/admin/"):
        return "admin"
    if "reviews" in segments:
        return "reviews"
    if "view-sessions" in segments:
        return "view_sessions"
    if "node-secrets" in segments or "secrets" in segments:
        return "node_secrets"
    if "uploads" in segments:
        return "uploads"
    if "credentials" in segments:
        return "credentials"
    if "agents" in segments:
        return "agents"
    if "library" in segments:
        return "library"
    if segments.intersection(
        {
            "runs",
            "instances",
            "instance-history",
            "instance-result",
            "instance-results",
            "call",
            "preview-stream",
        }
    ):
        return "runs"
    if "/projects/" in path and "render" in segments:
        return "renders"
    if "artifacts" in segments:
        return "artifacts"
    if segments.intersection({"nodes", "packs"}):
        return "catalog"
    if "projects" in segments or "project-folders" in segments:
        return "projects"
    if path.startswith("/v1/me/projects"):
        return "projects"
    if path.startswith("/v1/workspaces") or path.startswith("/v1/me/"):
        return "workspaces"
    raise ValueError(f"No endpoint domain configured for route: {path}")


def _parameters(item: _PathItem, operation: _Operation) -> list[_Parameter]:
    merged: dict[tuple[str, str], _Parameter] = {}
    for parameter in (*item.parameters, *operation.parameters):
        merged[(parameter.location, parameter.name)] = parameter
    return list(merged.values())


def _named_parameters(parameters: list[_Parameter]) -> list[_NamedParameter]:
    used = {"self", "headers", "body", "content", "files", "data"}
    named: list[_NamedParameter] = []
    for parameter in parameters:
        base = _argument_identifier(parameter.name)
        name = base
        while name in used:
            name = f"{name}_"
        used.add(name)
        named.append(_NamedParameter(parameter, name))
    return named


def _resolve_schema(schema: Schema, schemas: dict[str, Schema]) -> Schema:
    seen: set[str] = set()
    while schema.ref is not None:
        name = schema.ref.rsplit("/", 1)[-1]
        if name in seen:
            raise ValueError(f"Circular schema reference: {name}")
        seen.add(name)
        try:
            schema = schemas[name]
        except KeyError:
            raise ValueError(f"Unknown schema reference: {schema.ref}") from None
    return schema


def _variants(schema: Schema) -> list[Schema]:
    return schema.anyOf or schema.oneOf


def _allows_none(schema: Schema) -> bool:
    return any(variant.type == "null" for variant in _variants(schema))


def _is_binary(schema: Schema) -> bool:
    if schema.format == "binary" or schema.contentMediaType is not None:
        return True
    return any(_is_binary(variant) for variant in _variants(schema))


def _literal(values: list[JsonValue]) -> str | None:
    if not values:
        return None
    if all(value is None or isinstance(value, (str, int, bool)) for value in values):
        return f"Literal[{', '.join(repr(value) for value in values)}]"
    return None


def _annotation(schema: Schema, *, parameter: bool = False) -> str:
    if schema.ref is not None:
        return f"wire.{identifier(schema.ref.rsplit('/', 1)[-1])}"
    variants = _variants(schema)
    if variants:
        return " | ".join(
            dict.fromkeys(
                _annotation(variant, parameter=parameter) for variant in variants
            )
        )
    if "const" in schema.model_fields_set:
        literal = _literal([schema.const])
        if literal is not None:
            return literal
    if schema.enum:
        literal = _literal(schema.enum)
        if literal is not None:
            return literal
    if schema.type == "array":
        if schema.items is None:
            return "list[wire.JsonValue]"
        return f"list[{_annotation(schema.items, parameter=parameter)}]"
    if schema.type == "object":
        value = schema.additionalProperties
        value_annotation = (
            _annotation(value, parameter=parameter)
            if isinstance(value, Schema)
            else "wire.JsonValue"
        )
        return f"dict[str, {value_annotation}]"
    if _is_binary(schema):
        return "bytes"
    if schema.format == "uuid":
        return "UUID | str" if parameter else "UUID"
    if schema.format == "date-time":
        return "datetime | str" if parameter else "datetime"
    if schema.type == "null":
        return "None"
    if schema.type == "boolean":
        return "bool"
    if schema.type == "integer":
        return "int"
    if schema.type == "number":
        return "float"
    if schema.type == "string":
        return "str"
    return "wire.JsonValue"


def _optional(annotation: str, schema: Schema) -> str:
    if _allows_none(schema) or annotation == "None":
        return annotation
    return f"{annotation} | None"


def _path_expression(path: str, named: list[_NamedParameter]) -> str:
    path_names = {
        parameter.parameter.name: parameter.name
        for parameter in named
        if parameter.parameter.location == "path"
    }
    cursor = 0
    pieces: list[str] = []
    dynamic = False
    for match in re.finditer(r"\{([^{}]+)\}", path):
        static = path[cursor : match.start()]
        pieces.append(_fstring_static(static))
        wire_name = match.group(1)
        if wire_name not in path_names:
            raise ValueError(f"Path parameter {wire_name} is not documented for {path}")
        pieces.append("{segment(" + path_names[wire_name] + ")}")
        dynamic = True
        cursor = match.end()
    pieces.append(_fstring_static(path[cursor:]))
    if not dynamic:
        return repr(path)
    return 'f"' + "".join(pieces) + '"'


def _fstring_static(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("{", "{{")
        .replace("}", "}}")
        .replace("\n", "\\n")
        .replace("\r", "\\r")
    )


def _json_media(request_body: _RequestBody) -> _MediaType | None:
    for content_type, media in request_body.content.items():
        if content_type == "application/json" or content_type.endswith("+json"):
            return media
    return None


def _multipart_media(request_body: _RequestBody) -> _MediaType | None:
    for content_type, media in request_body.content.items():
        if content_type.startswith("multipart/"):
            return media
    return None


def _binary_request_media(request_body: _RequestBody) -> _MediaType | None:
    for content_type, media in request_body.content.items():
        if content_type == "application/json" or content_type.endswith("+json"):
            continue
        if content_type.startswith("multipart/"):
            continue
        return media
    return None


def _response_model(spec: _Spec) -> tuple[str, str]:
    if spec.name in _REDIRECT_OPERATIONS:
        return "None", "type(None)"
    if spec.name in _BINARY_RESPONSE_OPERATIONS:
        return "bytes", "bytes"
    success: list[tuple[int, _Response]] = []
    for code, response in spec.operation.responses.items():
        if code.isdigit() and 200 <= int(code) < 300:
            success.append((int(code), response))
    if not success:
        raise ValueError(f"Operation has no successful response: {spec.name}")
    response = min(success, key=lambda candidate: candidate[0])[1]
    if not response.content:
        return "None", "type(None)"
    json_media = _json_media(_RequestBody(content=response.content))
    if json_media is not None:
        schema = json_media.schema_
        if not schema.model_fields_set:
            return "bytes", "bytes"
        if _is_binary(schema):
            return "bytes", "bytes"
        annotation = _annotation(schema)
        # Aliases and unions are validation schemas rather than Python classes.
        if " | " in annotation or annotation in {
            "wire.UploadTargetResponse",
            "wire.JsonValue",
        }:
            return annotation, f"TypeAdapter[{annotation}]({annotation})"
        model = "type(None)" if annotation == "None" else annotation
        return annotation, model
    # Image, GeoJSON, SSE, and other undocumented success payloads stay bytes.
    return "bytes", "bytes"


def _render_operation(spec: _Spec) -> str:
    parameters = _named_parameters(spec.operation.parameters)
    path_parameters = [item for item in parameters if item.parameter.location == "path"]
    query_parameters = [
        item for item in parameters if item.parameter.location == "query"
    ]
    arguments: list[str] = []
    for item in path_parameters:
        arguments.append(
            f"{item.name}: {_annotation(item.parameter.schema_, parameter=True)}"
        )
    for item in query_parameters:
        annotation = _annotation(item.parameter.schema_, parameter=True)
        if item.parameter.required:
            arguments.append(f"{item.name}: {annotation}")
        else:
            arguments.append(
                f"{item.name}: {_optional(annotation, item.parameter.schema_)} = None"
            )

    request_body = spec.operation.request_body
    json_body = _json_media(request_body) if request_body is not None else None
    multipart = _multipart_media(request_body) if request_body is not None else None
    binary_request = (
        _binary_request_media(request_body) if request_body is not None else None
    )
    raw_content = spec.name in _RAW_CONTENT_OPERATIONS or binary_request is not None
    call_arguments: list[str] = []
    if raw_content:
        required = request_body.required if request_body is not None else True
        annotation = "bytes" if required else "bytes | None"
        default = "" if required else " = None"
        arguments.append(f"content: {annotation}{default}")
        call_arguments.append("content=content")
    elif multipart is not None:
        schema = _resolve_schema(multipart.schema_, spec.schemas)
        required_properties = set(schema.required)
        binary_properties = {
            name for name, prop in (schema.properties or {}).items() if _is_binary(prop)
        }
        body_required = bool(request_body and request_body.required)
        data_required = body_required and bool(required_properties - binary_properties)
        files_required = body_required and bool(required_properties & binary_properties)
        data_annotation = "Mapping[str, str]"
        files_annotation = "Mapping[str, tuple[str, bytes, str]]"
        arguments.append(
            f"data: {data_annotation}{'' if data_required else ' | None = None'}"
        )
        arguments.append(
            f"files: {files_annotation}{'' if files_required else ' | None = None'}"
        )
        call_arguments.extend(("files=files", "data=data"))
    elif json_body is not None:
        schema = json_body.schema_
        annotation = _annotation(schema)
        required = bool(request_body and request_body.required) and not _allows_none(
            schema
        )
        if not required:
            annotation = _optional(annotation, schema)
        arguments.append(f"body: {annotation}{'' if required else ' = None'}")
        call_arguments.append("body=body")

    arguments.append("headers: Mapping[str, str] | None = None")
    if query_parameters:
        params = ", ".join(
            f"{item.parameter.name!r}: {item.name}" for item in query_parameters
        )
        call_arguments.append(f"params={{{params}}}")
    call_arguments.append("headers=headers")
    response_annotation, response_model = _response_model(spec)
    path_expression = _path_expression(spec.path, parameters)
    call_lines = [
        "        return await self._request(",
        f"            {spec.name!r},",
        f"            {spec.method.upper()!r},",
        f"            {path_expression},",
        f"            {response_model},",
    ]
    call_lines.extend(f"            {argument}," for argument in call_arguments)
    call_lines.append("        )")
    signature = ",\n".join(f"        {argument}" for argument in arguments)
    return (
        f"    async def {spec.name}(\n"
        "        self,\n"
        "        *,\n"
        f"{signature},\n"
        f"    ) -> ApiResponse[{response_annotation}]:\n" + "\n".join(call_lines)
    )


def _render_module(domain: str, specs: list[_Spec]) -> str:
    methods = "\n\n".join(_render_operation(spec) for spec in specs)
    imports = [
        _GENERATED_HEADER,
        "from __future__ import annotations",
        "",
        "from collections.abc import Mapping",
    ]
    if re.search(r"\bdatetime\b", methods):
        imports.append("from datetime import datetime")
    if "Literal[" in methods:
        imports.append("from typing import Literal")
    if re.search(r"\bUUID\b", methods):
        imports.append("from uuid import UUID")
    if "TypeAdapter[" in methods:
        imports.extend(("", "from pydantic import TypeAdapter"))
    if "wire." in methods:
        imports.extend(("", "from grafy_client import wire"))
    else:
        imports.append("")
    base_names = "ApiResponse, BaseEndpoints"
    if "segment(" in methods:
        base_names += ", segment"
    imports.append(f"from grafy_client._endpoints.base import {base_names}")
    return (
        "\n".join(imports)
        + f"\n\n\nclass {_class_name(domain)}(BaseEndpoints):\n"
        + methods
        + "\n"
    )


def _render_resources(domains: list[str]) -> str:
    imports = [_GENERATED_HEADER, "from __future__ import annotations", ""]
    for domain in domains:
        imports.append(
            f"from grafy_client._endpoints.{domain} import {_class_name(domain)}"
        )
    imports.append("from grafy_client.transport import HttpTransport")
    assignments = "\n".join(
        f"        self.{domain} = {_class_name(domain)}(transport)"
        for domain in domains
    )
    return (
        "\n".join(imports)
        + "\n\n\nclass Resources:\n"
        + "    def __init__(self, transport: HttpTransport) -> None:\n"
        + assignments
        + "\n"
    )


def generate(document: dict[str, object]) -> dict[str, str]:
    """Return generated relative module names and their unformatted Python source."""

    parsed = _Document.model_validate(document)
    grouped: dict[str, list[_Spec]] = {}
    seen_names: set[tuple[str, str]] = set()
    for path, item in parsed.paths.items():
        candidates = (
            ("get", item.get),
            ("post", item.post),
            ("put", item.put),
            ("patch", item.patch),
            ("delete", item.delete),
        )
        for method, operation in candidates:
            if operation is None:
                continue
            # Merge path-level parameters into the operation without mutating the
            # parsed document, so repeated generate calls are independent.
            operation = operation.model_copy(
                update={"parameters": _parameters(item, operation)}
            )
            name = _method_name(operation.operation_id)
            domain = _domain(path)
            key = (domain, name)
            if key in seen_names:
                raise ValueError(f"Duplicate endpoint method: {domain}.{name}")
            seen_names.add(key)
            grouped.setdefault(domain, []).append(
                _Spec(path, method, name, domain, operation, parsed.components.schemas)
            )
    modules: dict[str, str] = {}
    for domain in sorted(grouped):
        specs = sorted(grouped[domain], key=lambda spec: spec.name)
        modules[f"{domain}.py"] = _render_module(domain, specs)
    modules["resources.py"] = _render_resources(sorted(grouped))
    return modules
