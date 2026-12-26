"""Value classes noted before a node contract is derived.

A node class derives its ports when the class body runs. That is often before
``ArtifactValues`` exists. Core notes its own value classes next to their
contracts, and ``Plugin.register`` notes a family's. Noting the same class and
key again is a no-op. Noting the same class for a different key fails.
"""

from grafy_core.artifacts import ArtifactTypeKey

_keys: dict[type[object], ArtifactTypeKey] = {}
_value_types: dict[ArtifactTypeKey, type[object] | None] = {}


def note_declaration(value_type: type[object], key: ArtifactTypeKey) -> None:
    existing = _keys.get(value_type)
    if existing is None:
        _keys[value_type] = key
        # Separate registries may associate different classes with one key.
        # Without a registry we can only materialize an unambiguous declaration.
        _value_types[key] = None if key in _value_types else value_type
        return
    if existing == key:
        return
    raise ValueError(
        f"Artifact value class {value_type.__module__}.{value_type.__qualname__} "
        "is declared for both "
        f"{existing.id}@{existing.schema_version} and "
        f"{key.id}@{key.schema_version}"
    )


def declared_key(value_type: type[object]) -> ArtifactTypeKey | None:
    return _keys.get(value_type)


def declared_value_type(key: ArtifactTypeKey) -> type[object] | None:
    """The unique value class noted for a key, if there is one."""
    return _value_types.get(key)
