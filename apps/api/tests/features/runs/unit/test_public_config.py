"""What a step's output history records of its settings (spec B7): never a secret."""

from grafy_api.features.runs._engine.public_config import public_config, step_settings
from grafy_core.kernel.instances import Connection, ExpandedInstance
from pydantic import SecretStr

from grafy_testkit.kernel.builders import make_edge, make_key, make_node


def _instance(node_id: str, *, operator_id: str, config: dict[str, object]):
    return ExpandedInstance(
        key=make_key(node_id),
        node=make_node(node_id, operator_id=operator_id, config=config),
        connections=(),
        origins=(),
    )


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
    engine = _instance(
        "engine", operator_id="ocr.engine", config={"model": "fast", "credential": "p"}
    )
    upstream = _instance("pages", operator_id="pdf.pages", config={"dpi": 300})
    step = ExpandedInstance(
        key=make_key("read"),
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
