"""What a step's output history records of its settings (spec B7): never a secret."""

from grafy_api.features.runs._engine.public_config import public_config, step_settings
from grafy_core.kernel.instances import Connection, ExpandedInstance, InstanceKey
from grafy_testkit.kernel.builders import (
    DEFAULT_GRAPH_ID,
    DEFAULT_PROJECT_ID,
    make_edge,
    make_node,
)
from pydantic import SecretStr


def test_a_secret_value_never_reaches_the_public_config() -> None:
    config: dict[str, object] = {
        "model": "gpt",
        "api_key": SecretStr("sk-live-123"),
        "nested": {"token": SecretStr("t-456"), "items": [SecretStr("x-789"), 3]},
    }

    public = public_config(config)

    assert public == {
        "model": "gpt",
        "api_key": "",
        "nested": {"token": "", "items": ["", 3]},
    }
    assert "sk-live-123" not in repr(public)


def test_the_settings_name_the_step_and_each_connected_engine() -> None:
    engine = ExpandedInstance(
        key=InstanceKey(
            project_id=DEFAULT_PROJECT_ID,
            graph_id=DEFAULT_GRAPH_ID,
            call_path=(),
            node_id="engine",
        ),
        node=make_node(
            "engine",
            operator_id="ocr.engine",
            config={"model": "fast", "credential": "p"},
        ),
        connections=(),
        origins=(),
    )
    upstream = ExpandedInstance(
        key=InstanceKey(
            project_id=DEFAULT_PROJECT_ID,
            graph_id=DEFAULT_GRAPH_ID,
            call_path=(),
            node_id="pages",
        ),
        node=make_node("pages", operator_id="pdf.pages", config={"dpi": 300}),
        connections=(),
        origins=(),
    )
    step = ExpandedInstance(
        key=InstanceKey(
            project_id=DEFAULT_PROJECT_ID,
            graph_id=DEFAULT_GRAPH_ID,
            call_path=(),
            node_id="read",
        ),
        node=make_node("read", operator_id="ocr.read", config={"language": "pl"}),
        connections=(
            Connection(
                source=engine.key,
                edge=make_edge("e1", "engine", "read", to_port="engine"),
            ),
            Connection(
                source=upstream.key,
                edge=make_edge("e2", "pages", "read", to_port="pages"),
            ),
        ),
        origins=(),
    )

    settings = step_settings(step, {engine.key: engine})

    assert settings == {
        "operator_id": "ocr.read",
        "operator_version": 1,
        "config": {"language": "pl"},
        "engines": [
            {
                "input": "engine",
                "operator_id": "ocr.engine",
                "operator_version": 1,
                "config": {"model": "fast", "credential": "p"},
            }
        ],
    }
