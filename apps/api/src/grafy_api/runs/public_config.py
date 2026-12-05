"""The public face of a step's settings: what may be shown and stored beside a result.

A node's secrets are not part of its config, so its saved config is public. These
helpers still drop any ``SecretStr`` so a credential can never ride into output
metadata or an instance's output history.

``step_settings`` is what an output history entry records of the step that
produced it: its operator and public config, and the same for each engine (a
service-providing step) connected to it.
"""

from collections.abc import Mapping
from typing import cast

from grafy_core.artifacts import JsonObject
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from pydantic import SecretStr


def public_config(config: Mapping[str, object]) -> dict[str, object]:
    """The saved config, with any secret value removed."""

    return {key: public_value(value) for key, value in config.items()}


def public_value(value: object) -> object:
    if isinstance(value, SecretStr):
        return ""
    if isinstance(value, dict):
        mapping = cast(dict[object, object], value)
        return {str(key): public_value(item) for key, item in mapping.items()}
    if isinstance(value, list):
        items = cast(list[object], value)
        return [public_value(item) for item in items]
    return value


def step_settings(
    instance: ExpandedInstance,
    service_sources: Mapping[InstanceKey, ExpandedInstance],
) -> JsonObject:
    """The step's operator and public config, and each connected engine's."""

    engines: list[JsonObject] = []
    for connection in instance.connections:
        source = service_sources.get(connection.source)
        if source is None:
            continue
        engines.append(
            {
                "input": connection.edge.to_port,
                "operator_id": source.node.operator_id,
                "operator_version": source.node.operator_version,
                "config": public_config(source.node.config_dict()),
            }
        )
    return {
        "operator_id": instance.node.operator_id,
        "operator_version": instance.node.operator_version,
        "config": public_config(instance.node.config_dict()),
        "engines": cast(list[object], engines),
    }


__all__ = ["public_config", "public_value", "step_settings"]
