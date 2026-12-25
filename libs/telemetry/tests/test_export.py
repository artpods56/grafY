import pytest
from grafy_telemetry.export import otlp_destination


def _logfire_token(region: str, suffix: str = "example") -> str:
    return f"pylf_v1_{region}_{suffix}"


@pytest.mark.parametrize(
    "endpoint", ["http://localhost:4318", "http://localhost:4318/"]
)
def test_the_endpoint_is_a_base_url(endpoint: str) -> None:
    destination = otlp_destination(
        endpoint=endpoint, headers="x-key=a%20b, y=z==", logfire_token=None
    )

    assert destination.traces_url == "http://localhost:4318/v1/traces"
    assert destination.headers == {"x-key": "a b", "y": "z=="}


@pytest.mark.parametrize("region", ["us", "eu"])
def test_a_logfire_token_names_its_region(region: str) -> None:
    token = _logfire_token(region, "x")

    destination = otlp_destination(endpoint=None, headers=None, logfire_token=token)

    assert destination.traces_url == f"https://logfire-{region}.pydantic.dev/v1/traces"
    assert destination.headers == {"Authorization": token}


def test_a_token_read_from_a_file_loses_its_newline() -> None:
    token = _logfire_token("eu")

    destination = otlp_destination(
        endpoint=None, headers=None, logfire_token=f"{token}\n"
    )

    assert destination.headers == {"Authorization": token}


def test_a_named_collector_wins_and_never_sees_the_logfire_token() -> None:
    token = _logfire_token("eu")

    destination = otlp_destination(
        endpoint="http://collector:4318",
        headers=None,
        logfire_token=token,
    )

    assert destination.traces_url == "http://collector:4318/v1/traces"
    assert destination.headers == {}


@pytest.mark.parametrize(
    ("endpoint", "headers", "logfire_token"),
    [
        (None, None, None),
        (None, None, _logfire_token("mars", "planted")),
        ("collector:4318", None, None),
        ("http://user:planted@collector:4318", None, None),
        ("http://collector:4318?key=planted", None, None),
        ("http://collector:4318", "planted", None),
        ("http://collector:4318", "Authorization: Bearer planted=", None),
        ("http://collector:4318", "x-key=planted%0A", None),
        (None, None, _logfire_token("eu", "planted") + "\ninjected"),
        (None, "x-key=planted", _logfire_token("eu", "planted")),
    ],
)
def test_an_unusable_destination_is_refused_without_repeating_it(
    endpoint: str | None, headers: str | None, logfire_token: str | None
) -> None:
    with pytest.raises(ValueError) as refused:
        otlp_destination(
            endpoint=endpoint, headers=headers, logfire_token=logfire_token
        )

    assert "planted" not in str(refused.value)


def test_a_destination_does_not_print_its_headers() -> None:
    token = _logfire_token("eu", "planted")

    destination = otlp_destination(endpoint=None, headers=None, logfire_token=token)

    assert "planted" not in repr(destination)
