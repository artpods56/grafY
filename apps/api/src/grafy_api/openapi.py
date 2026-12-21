import argparse
import json
from pathlib import Path
from typing import Any

from grafy_api.main import app
from grafy_api.shared.failures import ProblemDetails


def build_openapi_schema() -> dict[str, Any]:
    schema = app.openapi()
    components = schema.setdefault("components", {})
    schemas = components.setdefault("schemas", {})
    schemas["ProblemDetails"] = ProblemDetails.model_json_schema(
        ref_template="#/components/schemas/{model}"
    )
    return schema


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Export the Grafy OpenAPI schema.",
    )
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    output: Path = args.output
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(
            build_openapi_schema(),
            indent=2,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
