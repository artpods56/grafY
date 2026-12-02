import json
from collections.abc import Mapping


type JsonValue = (
    str | int | float | bool | None | list[JsonValue] | dict[str, JsonValue]
)


class InvalidNodeSecretDependenciesError(ValueError):
    pass


def canonical_node_secret_dependencies(
    dependencies: Mapping[str, JsonValue],
) -> bytes:
    try:
        value = json.dumps(
            dict(dependencies),
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    except (TypeError, ValueError) as exc:
        raise InvalidNodeSecretDependenciesError(
            "Node secret dependencies must be canonical JSON values"
        ) from exc
    return value.encode("utf-8")
