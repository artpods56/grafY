"""Gateway nginx, Compose environment, and the production deploy script."""

from __future__ import annotations

import hashlib
import os
import stat
import subprocess
from pathlib import Path
from typing import cast

import pytest
import yaml

REPOSITORY = Path(__file__).resolve().parents[3]
SCRIPT = REPOSITORY / "scripts" / "deploy-production.sh"
NGINX = REPOSITORY / "infra" / "docker" / "gateway" / "nginx.conf"
TRACE_DESTINATION = (
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_EXPORTER_OTLP_HEADERS",
    "LOGFIRE_TOKEN",
)

_DOCKER = """\
#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "${DOCKER_LOG:?}"
if [[ "$1" == "build" ]]; then
	context="${@: -1}"
	printf '%s\\n' "$context" >> "${DOCKER_BUILD_CONTEXTS:?}"
	if [[ ! -d "$context" ]]; then
		printf 'missing build context: %s\\n' "$context" >&2
		exit 1
	fi
	if [[ "${DOCKER_BUILD_FAIL:-}" == "1" ]]; then
		exit 1
	fi
	exit 0
fi
if [[ "$1" == "tag" ]]; then
	exit 0
fi
if [[ "$1" == "image" && "$2" == "ls" ]]; then
	cat "${DOCKER_IMAGES:?}"
	exit 0
fi
if [[ "$1" == "rmi" ]]; then
	printf '%s\\n' "$2" >> "${DOCKER_RMI_LOG:?}"
	case "$2" in
		*in-use*) exit 1 ;;
	esac
	exit 0
fi
if [[ "$1" == "compose" ]]; then
	subcommand=""
	for argument in "$@"; do
		case "$argument" in
			config|pull|up|stop|exec|rm|port) subcommand="$argument" ;;
		esac
	done
	case "$subcommand" in
		config)
			printf '%s\\n' \\
				"${GRAFY_API_IMAGE:?}" \\
				"${GRAFY_WEB_IMAGE:?}" \\
				"${GRAFY_GATEWAY_IMAGE:?}" \\
				"${GRAFY_TILER_IMAGE:?}" \\
				> "${DOCKER_CONFIG_IMAGES:?}"
			;;
		port) printf '127.0.0.1:9\\n' ;;
		exec) printf 'PGDMP' ;;
		up)
			if [[ "${DOCKER_UP_FAIL:-}" == "1" ]]; then
				exit 1
			fi
			;;
		pull|stop|rm) ;;
		*)
			printf 'unexpected compose command: %s\\n' "$*" >&2
			exit 1
			;;
	esac
	exit 0
fi
printf 'unexpected docker command: %s\\n' "$*" >&2
exit 1
"""

_CURL = """\
#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "${CURL_LOG:?}"
output=""
previous=""
for argument in "$@"; do
	if [[ "$previous" == "--output" ]]; then
		output="$argument"
	fi
	previous="$argument"
done
case "$previous" in
	*raw.githubusercontent.com*)
		[[ -n "$output" ]]
		printf 'name: grafy\\nservices: {}\\n' > "$output"
		;;
	*/api/ready)
		if [[ "${CURL_READY_FAIL:-}" == "1" ]]; then
			exit 22
		fi
		;;
	*)
		printf 'unexpected curl url: %s\\n' "$previous" >&2
		exit 1
		;;
esac
"""


def _load(path: str) -> dict[str, object]:
    return cast(dict[str, object], yaml.safe_load((REPOSITORY / path).read_text()))


def _storage_location(text: str) -> str:
    marker = "location ^~ /storage/ {"
    start = text.index(marker)
    depth = 0
    for index, char in enumerate(text[start:], start):
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return text[start : index + 1]
    raise AssertionError("storage location block is not closed")


def test_gateway_keeps_an_upstream_forwarded_proto() -> None:
    text = NGINX.read_text()
    storage = _storage_location(text)

    assert "map $http_x_forwarded_proto $grafy_forwarded_proto {" in text
    assert text.index("map $http_x_forwarded_proto") < text.index("\n    server {")
    assert text.count("proxy_set_header X-Forwarded-Proto $grafy_forwarded_proto;") == 3
    assert "proxy_set_header X-Forwarded-Proto $scheme;" not in text
    assert "include /etc/nginx/grafy-limits/http.conf;" in text
    assert "include /etc/nginx/grafy-limits/storage.conf;" in storage
    assert (
        "include /etc/nginx/grafy-limits/storage.conf;"
        in NGINX.with_name("minio-upload.conf").read_text()
    )
    assert "client_body_timeout 600s;" in storage
    assert "proxy_send_timeout 600s;" in storage
    assert "proxy_read_timeout 600s;" in storage
    assert "60s" not in storage
    assert "limit_except PUT {" in storage
    assert 'proxy_set_header Cookie "";' in storage
    assert 'proxy_set_header Authorization "";' in storage
    assert "access_log off;" in storage
    assert '"~^/storage(?<grafy_storage_rest>/workbench-artifacts/[^?]+\\?.+)$"' in text


def test_gateway_and_api_share_upload_limit() -> None:
    compose = _load("infra/docker/compose.yaml")
    services = cast(dict[str, dict[str, object]], compose["services"])

    for service in ("api", "gateway"):
        environment = cast(dict[str, object], services[service]["environment"])
        assert (
            environment["GRAFY_STAGED_UPLOAD_MAX_BYTES"]
            == "${GRAFY_STAGED_UPLOAD_MAX_BYTES:-67108864}"
        )

    test_compose = _load("infra/docker/compose.storage-gateway-test.yaml")
    test_services = cast(dict[str, dict[str, object]], test_compose["services"])
    test_gateway = test_services["gateway"]
    build = cast(dict[str, object], test_gateway["build"])
    test_env = cast(dict[str, object], test_gateway["environment"])
    assert build["dockerfile"] == "infra/docker/gateway.Dockerfile"
    assert (
        test_env["GRAFY_STAGED_UPLOAD_MAX_BYTES"]
        == "${GRAFY_STAGED_UPLOAD_MAX_BYTES:-67108864}"
    )


def _render_limits(
    directory: Path, limit: str | None
) -> subprocess.CompletedProcess[str]:
    script = NGINX.with_name("15-grafy-upload-limit.sh").read_text()
    env = {} if limit is None else {"GRAFY_STAGED_UPLOAD_MAX_BYTES": limit}
    return subprocess.run(
        ["/bin/sh"],
        input=script.replace("/etc/nginx/grafy-limits", "."),
        cwd=directory,
        env=env,
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize(
    ("limit", "expected"),
    [
        (None, 67108864),
        ("1048576", 1048576),
        ("001048576", 1048576),
        ("536870912", 536870912),
        ("2147483648", 2147483648),
    ],
)
def test_gateway_renders_upload_limits(
    tmp_path: Path, limit: str | None, expected: int
) -> None:
    result = _render_limits(tmp_path, limit)

    assert result.returncode == 0, result.stderr
    assert (
        tmp_path / "storage.conf"
    ).read_text() == f"client_max_body_size {expected};\n"
    assert (
        tmp_path / "http.conf"
    ).read_text() == f"client_max_body_size {expected + 1048576};\n"


@pytest.mark.parametrize(
    "limit",
    [
        "",
        "0",
        "-1",
        "1",
        "1048575",
        "abc",
        "64m; evil",
        "1048576\n",
        "2147483649",
        "9" * 100,
    ],
)
def test_gateway_rejects_invalid_limit_before_writing(
    tmp_path: Path, limit: str
) -> None:
    result = _render_limits(tmp_path, limit)

    assert result.returncode != 0
    assert "GRAFY_STAGED_UPLOAD_MAX_BYTES" in result.stderr
    assert not list(tmp_path.iterdir())


def test_python_execution_requires_a_site_override_for_socket_access() -> None:
    compose = _load("infra/docker/compose.yaml")
    services = cast(dict[str, dict[str, object]], compose["services"])
    api = cast(dict[str, object], services["api"]["environment"])

    assert (
        api["GRAFY_CODE_EXECUTION_ENABLED"] == "${GRAFY_CODE_EXECUTION_ENABLED:-false}"
    )
    assert (
        api["GRAFY_CODE_EXECUTION_DOCKER_BINARY"]
        == "${GRAFY_CODE_EXECUTION_DOCKER_BINARY:-docker}"
    )
    for name in ("ENVIRONMENTS", "STAGING_DIR", "STAGING_HOST_DIR"):
        assert api[f"GRAFY_CODE_EXECUTION_{name}"] is None
    assert "docker.sock" not in str(services)


def test_tracing_is_off_until_the_host_enables_it_for_both_services() -> None:
    compose = _load("infra/docker/compose.yaml")
    api = cast(dict[str, object], compose["x-api-environment"])
    services = cast(dict[str, dict[str, object]], compose["services"])
    tiler = cast(dict[str, object], services["tiler"]["environment"])

    assert api["GRAFY_OTEL_ENABLED"] == "${GRAFY_OTEL_ENABLED:-false}"
    assert tiler["TILER_OTEL_ENABLED"] == "${GRAFY_OTEL_ENABLED:-false}"
    for name in TRACE_DESTINATION:
        assert api[name] is None
        assert tiler[name] is None
    # One shared name would make both services look like the same one.
    assert "OTEL_SERVICE_NAME" not in tiler


def test_the_local_trace_viewer_is_pinned_and_only_listens_on_loopback() -> None:
    compose = _load("infra/docker/compose.observability.yaml")
    services = cast(dict[str, dict[str, object]], compose["services"])
    jaeger = services["jaeger"]

    assert "@sha256:" in cast(str, jaeger["image"])
    for port in cast(list[str], jaeger["ports"]):
        assert port.startswith("127.0.0.1:")


def test_oidc_stale_if_error_windows_are_forwarded_with_defaults() -> None:
    environment = cast(
        dict[str, object], _load("infra/docker/compose.yaml")["x-api-environment"]
    )

    assert environment["GRAFY_OIDC_DISCOVERY_STALE_IF_ERROR_SECONDS"] == (
        "${GRAFY_OIDC_DISCOVERY_STALE_IF_ERROR_SECONDS:-86400}"
    )
    assert environment["GRAFY_OIDC_JWKS_STALE_IF_ERROR_SECONDS"] == (
        "${GRAFY_OIDC_JWKS_STALE_IF_ERROR_SECONDS:-3600}"
    )


def test_deploy_guide_matches_the_gateway_and_the_script() -> None:
    guide = (REPOSITORY / "docs/how-to-deploy-production.md").read_text()
    script = SCRIPT.read_text()

    assert "X-Forwarded-Proto" in guide
    assert "Do not bind-mount a" in guide
    assert "600 seconds" in guide
    assert "--build" in guide
    assert "GRAFY_BUILD_REPO_DIR" in guide
    assert "api-release" in guide
    assert "dropdb" not in script
    assert "fresh-reset" not in script
    assert "volume rm" not in script


def test_deploy_script_rejects_anything_other_than_one_sha() -> None:
    missing = subprocess.run(
        ["bash", str(SCRIPT)],
        capture_output=True,
        text=True,
        check=False,
    )
    refused = subprocess.run(
        ["bash", str(SCRIPT), "--fresh-reset", "a" * 40],
        capture_output=True,
        text=True,
        check=False,
    )
    bad_sha = subprocess.run(
        ["bash", str(SCRIPT), "main"],
        capture_output=True,
        text=True,
        check=False,
    )

    assert missing.returncode == 2
    assert refused.returncode == 2
    assert bad_sha.returncode == 2
    assert "dropdb" not in refused.stdout
    assert "docker" not in refused.stderr.lower() or "Usage" in refused.stderr


def _write_executable(path: Path, source: str) -> None:
    path.write_text(source)
    path.chmod(0o755)


def _environment_file(directory: Path) -> Path:
    path = directory / "grafy.env"
    path.write_text(
        "\n".join(
            (
                "GRAFY_OIDC_ISSUER=https://issuer.example",
                "GRAFY_OIDC_CLIENT_ID=grafy",
                "GRAFY_OIDC_AUTH_WRAPPING_KEY=wrapping",
                "GRAFY_CREDENTIAL_ENCRYPTION_KEY=encryption",
                "GRAFY_COMMAND_HMAC_KEY=hmac",
                "GRAFY_TILER_SHARED_KEY=tiler",
                "GRAFY_POSTGRES_PASSWORD=abcdef0123456789",
                "",
            )
        )
    )
    path.chmod(0o600)
    return path


def _fake_tool_env(tmp: Path, images: str) -> dict[str, str]:
    bin_dir = tmp / "bin"
    bin_dir.mkdir()
    _write_executable(bin_dir / "docker", _DOCKER)
    _write_executable(bin_dir / "curl", _CURL)
    (tmp / "images").write_text(images)
    env = os.environ.copy()
    env.pop("GRAFY_BUILD_REPO_DIR", None)
    env.pop("DOCKER_BUILD_FAIL", None)
    env.pop("DOCKER_UP_FAIL", None)
    env.pop("CURL_READY_FAIL", None)
    env.update(
        {
            "PATH": os.pathsep.join((str(bin_dir), os.environ["PATH"])),
            "GRAFY_ENV_FILE": str(_environment_file(tmp)),
            "GRAFY_DEPLOY_STATE_DIR": str(tmp / "state"),
            "CURL_LOG": str(tmp / "curl.log"),
            "DOCKER_LOG": str(tmp / "docker.log"),
            "DOCKER_RMI_LOG": str(tmp / "rmi.log"),
            "DOCKER_BUILD_CONTEXTS": str(tmp / "contexts"),
            "DOCKER_CONFIG_IMAGES": str(tmp / "config-images"),
            "DOCKER_IMAGES": str(tmp / "images"),
        }
    )
    for name in ("curl.log", "docker.log", "rmi.log", "contexts"):
        (tmp / name).write_text("")
    return env


def _run_deploy(
    tmp: Path, args: list[str], env: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        cwd=tmp,
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )


def test_pull_mode_still_fetches_compose_and_prunes_old_grafy_images(
    tmp_path: Path,
) -> None:
    revision = "a" * 40
    previous = "b" * 40
    older = "c" * 40
    state = tmp_path / "state"
    state.mkdir()
    (state / "current-revision").write_text(previous + "\n")
    images = "\n".join(
        (
            f"ghcr.io/artpods56/grafy-api {revision} idcurrent",
            f"ghcr.io/artpods56/grafy-web {revision} idcurrentweb",
            f"ghcr.io/artpods56/grafy-api {previous} idprev",
            f"grafy-tiler {older} idold",
            "grafy-python-data-science local idpython",
            f"grafy-python-data-science {older} idoldpython",
            "postgres 17 idpg",
            "minio latest idminio",
            "mape2 1 idmape",
            "registry 2 idreg",
            "ghcr.io/artpods56/grafy-gateway <none> iddangling",
            "grafy-api in-use-tag idinuse",
            "",
        )
    )
    result = _run_deploy(tmp_path, [revision], _fake_tool_env(tmp_path, images))

    assert result.returncode == 0, result.stderr
    curl_log = (tmp_path / "curl.log").read_text()
    docker_log = (tmp_path / "docker.log").read_text()
    removed = (tmp_path / "rmi.log").read_text().splitlines()
    assert f"/{revision}/infra/docker/compose.yaml" in curl_log
    assert f"/{revision}/infra/docker/compose.postgres.yaml" in curl_log
    assert "/api/ready" in curl_log
    assert any(line.endswith(" pull") for line in docker_log.splitlines())
    assert not any(line.startswith("build ") for line in docker_log.splitlines())
    assert (tmp_path / "config-images").read_text().splitlines() == [
        f"ghcr.io/artpods56/grafy-api:{revision}",
        f"ghcr.io/artpods56/grafy-web:{revision}",
        f"ghcr.io/artpods56/grafy-gateway:{revision}",
        f"ghcr.io/artpods56/grafy-tiler:{revision}",
    ]
    assert f"grafy-tiler:{older}" in removed
    assert "grafy-python-data-science:local" not in removed
    assert f"grafy-python-data-science:{older}" in removed
    assert "iddangling" in removed
    assert "grafy-api:in-use-tag" in removed
    assert f"grafy-api:{revision}" not in removed
    assert f"ghcr.io/artpods56/grafy-api:{revision}" not in removed
    assert f"ghcr.io/artpods56/grafy-api:{previous}" not in removed
    assert "postgres:17" not in removed
    assert "minio:latest" not in removed
    assert "mape2:1" not in removed
    assert "registry:2" not in removed
    assert "Skipped in-use Grafy image: grafy-api:in-use-tag" in result.stderr
    assert (state / "current-revision").read_text() == revision + "\n"
    assert (state / "previous-revision").read_text() == previous + "\n"
    dumps = list(state.glob(f"*-{previous}.dump"))
    assert len(dumps) == 1
    assert stat.S_IMODE(dumps[0].stat().st_mode) == 0o600
    assert "Deployed " + revision in result.stdout


def _commit_checkout(repo: Path) -> str:
    docker_dir = repo / "infra" / "docker"
    docker_dir.mkdir(parents=True)
    (docker_dir / "compose.yaml").write_text("name: from-archive\nservices: {}\n")
    (docker_dir / "compose.postgres.yaml").write_text("services:\n  postgres: {}\n")
    for name in (
        "gateway.Dockerfile",
        "api.Dockerfile",
        "tiler.Dockerfile",
        "web.Dockerfile",
    ):
        (docker_dir / name).write_text("FROM scratch\n")
    git = [
        "git",
        "-C",
        str(repo),
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
    ]
    subprocess.run([*git, "init"], check=True, capture_output=True, text=True)
    subprocess.run([*git, "config", "user.email", "deploy@example.com"], check=True)
    subprocess.run([*git, "config", "user.name", "Deploy Test"], check=True)
    subprocess.run([*git, "add", "."], check=True)
    subprocess.run(
        [*git, "commit", "-m", "release"], check=True, capture_output=True, text=True
    )
    return subprocess.run(
        [*git, "rev-parse", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


@pytest.mark.parametrize("via", ["flag", "env"])
def test_build_mode_archives_the_sha_and_does_not_call_github(
    tmp_path: Path, via: str
) -> None:
    repo = tmp_path / "repo"
    revision = _commit_checkout(repo)
    archive = subprocess.run(
        ["git", "-C", str(repo), "archive", revision],
        check=True,
        capture_output=True,
    ).stdout
    digest = hashlib.sha256(archive).hexdigest()
    env = _fake_tool_env(tmp_path, "")
    if via == "flag":
        args = ["--build", str(repo), revision]
    else:
        env["GRAFY_BUILD_REPO_DIR"] = str(repo)
        args = [revision]

    result = _run_deploy(tmp_path, args, env)

    assert result.returncode == 0, result.stderr
    curl_log = (tmp_path / "curl.log").read_text()
    docker_log = (tmp_path / "docker.log").read_text()
    assert "raw.githubusercontent.com" not in curl_log
    assert "/api/ready" in curl_log
    assert not any(line.endswith(" pull") for line in docker_log.splitlines())
    assert f"--target api-release --build-arg GRAFY_BUILD_DIGEST={digest}" in docker_log
    assert "--target tiler" in docker_log
    assert f"--tag grafy-gateway:{revision}" in docker_log
    assert f"--tag grafy-web:{revision}" in docker_log
    assert (tmp_path / "config-images").read_text().splitlines() == [
        f"grafy-api:{revision}",
        f"grafy-web:{revision}",
        f"grafy-gateway:{revision}",
        f"grafy-tiler:{revision}",
    ]
    release = tmp_path / "state" / "releases" / revision
    assert (
        release / "compose.yaml"
    ).read_text() == "name: from-archive\nservices: {}\n"
    assert stat.S_IMODE((release / "compose.yaml").stat().st_mode) == 0o600
    contexts = (tmp_path / "contexts").read_text().splitlines()
    assert len(contexts) == 4
    assert len(set(contexts)) == 1
    assert not Path(contexts[0]).exists()


def test_a_failed_build_removes_its_archive_and_leaves_the_release(
    tmp_path: Path,
) -> None:
    repo = tmp_path / "repo"
    revision = _commit_checkout(repo)
    previous = "b" * 40
    state = tmp_path / "state"
    state.mkdir()
    (state / "current-revision").write_text(previous + "\n")
    env = _fake_tool_env(tmp_path, "")
    env["DOCKER_BUILD_FAIL"] = "1"

    result = _run_deploy(tmp_path, ["--build", str(repo), revision], env)

    assert result.returncode != 0
    contexts = (tmp_path / "contexts").read_text().splitlines()
    assert len(contexts) == 1
    assert not Path(contexts[0]).exists()
    assert (state / "current-revision").read_text() == previous + "\n"
    assert not (state / "previous-revision").exists()
    assert (tmp_path / "curl.log").read_text() == ""
    assert "raw.githubusercontent.com" not in (tmp_path / "docker.log").read_text()


@pytest.mark.parametrize("enabled", [True, False])
def test_local_runtime_build_tags_the_archived_image_unless_disabled(
    tmp_path: Path, enabled: bool
) -> None:
    repo = tmp_path / "repo"
    runtime = repo / "runtimes" / "python"
    runtime.mkdir(parents=True)
    (runtime / "Dockerfile").write_text("FROM scratch\n")
    revision = _commit_checkout(repo)
    env = _fake_tool_env(tmp_path, "")
    env.pop("GRAFY_BUILD_PYTHON_RUNTIME", None)
    if not enabled:
        env["GRAFY_BUILD_PYTHON_RUNTIME"] = "false"

    result = _run_deploy(tmp_path, ["--build", str(repo), revision], env)

    assert result.returncode == 0, result.stderr
    docker_lines = (tmp_path / "docker.log").read_text().splitlines()
    builds = [
        line
        for line in docker_lines
        if line.startswith("build ") and "grafy-python-" in line
    ]
    tags = [
        line
        for line in docker_lines
        if line
        == f"tag grafy-python-data-science:{revision} grafy-python-data-science:local"
    ]
    if enabled:
        (build,) = builds
        assert "--tag grafy-python-data-science:local" not in build
        assert f"--tag grafy-python-data-science:{revision}" in build
        assert build.endswith("/runtimes/python")
        assert len(tags) == 1
        up_index = max(i for i, line in enumerate(docker_lines) if " up " in line)
        tag_index = docker_lines.index(tags[0])
        assert tag_index > up_index
    else:
        assert not builds
        assert not tags


def test_failed_readiness_leaves_local_python_runtime_tag_untouched(
    tmp_path: Path,
) -> None:
    repo = tmp_path / "repo"
    runtime = repo / "runtimes" / "python"
    runtime.mkdir(parents=True)
    (runtime / "Dockerfile").write_text("FROM scratch\n")
    revision = _commit_checkout(repo)
    env = _fake_tool_env(tmp_path, "")
    env.pop("GRAFY_BUILD_PYTHON_RUNTIME", None)
    env["CURL_READY_FAIL"] = "1"

    result = _run_deploy(tmp_path, ["--build", str(repo), revision], env)

    assert result.returncode != 0
    docker_lines = (tmp_path / "docker.log").read_text().splitlines()
    assert any(
        line.startswith("build ")
        and f"--tag grafy-python-data-science:{revision}" in line
        for line in docker_lines
    )
    assert not any(line.startswith("tag ") for line in docker_lines)
    assert not any("grafy-python-data-science:local" in line for line in docker_lines)
