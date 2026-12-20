"""Rebuild or check the typed SDK and blocking test bindings from checked-in OpenAPI.

Run with `uv run python -m scripts.generate_sdk [--check]` at the repository root.
"""

import argparse
import ast
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from scripts.sdk_endpoints import generate
from scripts.sdk_models import generate_models

ROOT = Path(__file__).resolve().parents[1]
CLIENT = Path("libs/client/src/grafy_client")
TESTKIT = Path("libs/testkit/src/grafy_testkit/api/_bindings.py")


def bindings(modules: dict[str, str]) -> str:
    """Bind the SDK methods through ParamSpec so test signatures cannot drift."""
    lines = [
        "# Generated from the async SDK by scripts/generate_sdk.py.",
        "from grafy_client._endpoints.resources import Resources",
        "from grafy_testkit.api._portal import Portal",
    ]
    resources: list[str] = []
    for path, source in sorted(modules.items()):
        group = Path(path).stem
        for node in ast.parse(source).body:
            if not isinstance(node, ast.ClassDef) or not node.name.endswith(
                "Endpoints"
            ):
                continue
            cls = node.name.removesuffix("Endpoints") + "Calls"
            lines += [
                f"class {cls}:",
                "    def __init__(self, resources: Resources, portal: Portal) -> None:",
            ]
            for method in node.body:
                if isinstance(method, ast.AsyncFunctionDef):
                    lines.append(
                        f"        self.{method.name} = portal.bind(resources.{group}.{method.name})"
                    )
            resources.append(f"        self.{group} = {cls}(resources, portal)")
    lines += [
        "class Calls:",
        "    def __init__(self, resources: Resources, portal: Portal) -> None:",
        *resources,
    ]
    return "\n".join(lines) + "\n"


def generated() -> dict[Path, str]:
    document: dict[str, object] = json.loads(
        (ROOT / "apps/web/openapi/grafy.json").read_bytes()
    )
    modules = generate(document)
    files = {CLIENT / "_endpoints" / name: source for name, source in modules.items()}
    files[CLIENT / "wire.py"] = generate_models(document)
    files[TESTKIT] = bindings(modules)
    with TemporaryDirectory() as work:
        for path, source in files.items():
            dest = Path(work) / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(source)
        subprocess.run(
            [
                "ruff",
                "format",
                "--quiet",
                "--config",
                str(ROOT / "pyproject.toml"),
                work,
            ],
            check=True,
        )
        return {path: (Path(work) / path).read_text() for path in files}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    drift: list[str] = []
    for path, source in generated().items():
        target = ROOT / path
        if args.check:
            if not target.is_file() or source != target.read_text():
                drift.append(str(path))
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(source)
    if drift:
        raise SystemExit(
            "Run uv run python -m scripts.generate_sdk to refresh " + ", ".join(drift)
        )


if __name__ == "__main__":
    main()
