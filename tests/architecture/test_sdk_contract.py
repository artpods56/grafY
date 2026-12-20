"""The SDK is driven by the same published contract as the Web client."""

import ast
import json
from pathlib import Path
from typing import cast

from pydantic import BaseModel

from grafy_client import wire
from scripts.generate_sdk import CLIENT, ROOT, generated


def test_generated_sdk_and_blocking_bindings_are_current() -> None:
    expected = generated()
    stale = [
        str(path)
        for path, source in expected.items()
        if not (ROOT / path).is_file() or (ROOT / path).read_text() != source
    ]
    assert not stale, f"Run uv run python -m scripts.generate_sdk for {stale}"
    directory = ROOT / CLIENT / "_endpoints"
    assert {path.name for path in directory.glob("*.py")} == {
        "base.py",
        "__init__.py",
        *(path.name for path in expected if path.parent.name == "_endpoints"),
    }


def _path_template(expression: ast.expr) -> str:
    if isinstance(expression, ast.Constant):
        assert isinstance(expression.value, str)
        return expression.value
    assert isinstance(expression, ast.JoinedStr)
    parts: list[str] = []
    for part in expression.values:
        if isinstance(part, ast.Constant):
            assert isinstance(part.value, str)
            parts.append(part.value)
            continue
        assert isinstance(part, ast.FormattedValue)
        call = part.value
        assert isinstance(call, ast.Call)
        assert isinstance(call.func, ast.Name) and call.func.id == "segment"
        (argument,) = call.args
        assert isinstance(argument, ast.Name)
        parts.append("{" + argument.id + "}")
    return "".join(parts)


def test_every_openapi_operation_has_one_sdk_method() -> None:
    schema = json.loads((ROOT / "apps/web/openapi/grafy.json").read_bytes())
    # This inventory deliberately does not use the generator's route grouping.
    operations = sorted(
        (op["operationId"].split("_v1_")[0], verb.upper(), route)
        for route, path in schema["paths"].items()
        for verb, op in path.items()
    )
    methods: list[tuple[str, str, str]] = []
    for path in (ROOT / CLIENT / "_endpoints").glob("*.py"):
        for function in ast.walk(ast.parse(path.read_bytes())):
            if not isinstance(
                function, ast.AsyncFunctionDef
            ) or function.name.startswith("_"):
                continue
            calls = [
                node
                for node in ast.walk(function)
                if isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "_request"
            ]
            assert len(calls) == 1
            name, method, url = calls[0].args[:3]
            assert ast.literal_eval(name) == function.name
            methods.append(
                (function.name, ast.literal_eval(method), _path_template(url))
            )
    assert sorted(methods) == operations


def test_wire_properties_and_required_fields_match_the_published_schema() -> None:
    document = json.loads((ROOT / "apps/web/openapi/grafy.json").read_bytes())
    for name, schema in document["components"]["schemas"].items():
        if "properties" not in schema:
            continue
        model = cast(type[BaseModel], getattr(wire, name.replace("-", "_")))
        assert set(model.model_fields) == set(schema["properties"]), name
        required = {
            key for key, field in model.model_fields.items() if field.is_required()
        }
        assert required == set(schema.get("required", [])), name
        # Resolve all forward references, including nested discriminated unions.
        assert model.model_json_schema()


def test_sdk_source_is_independent_of_api_and_testkit() -> None:
    forbidden = {
        "grafy_api",
        "grafy_testkit",
        "grafy_persistence",
        "fastapi",
        "starlette",
    }
    offenders: list[tuple[Path, str]] = []
    for path in (ROOT / CLIENT).rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_bytes())):
            if isinstance(node, ast.Import):
                modules = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                assert node.level == 0
                modules = [node.module or ""]
            else:
                continue
            offenders.extend(
                (path, module)
                for module in modules
                if module.partition(".")[0] in forbidden
            )
    assert not offenders
