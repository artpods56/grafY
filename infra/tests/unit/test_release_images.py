from pathlib import Path
from typing import cast

import yaml

REPOSITORY = Path(__file__).resolve().parents[3]
PUBLISHED_SERVICES = {
    "migrate": "GRAFY_API_IMAGE",
    "api": "GRAFY_API_IMAGE",
    "web": "GRAFY_WEB_IMAGE",
    "gateway": "GRAFY_GATEWAY_IMAGE",
    "tiler": "GRAFY_TILER_IMAGE",
}


def _load(path: str) -> dict[str, object]:
    return cast(dict[str, object], yaml.safe_load((REPOSITORY / path).read_text()))


def test_every_built_service_names_an_overridable_image() -> None:
    services = cast(
        dict[str, dict[str, object]], _load("infra/docker/compose.yaml")["services"]
    )

    for name, variable in PUBLISHED_SERVICES.items():
        image = cast(str, services[name]["image"])
        assert image.startswith("${" + variable + ":-grafy-"), name
        assert image.endswith(":local}"), name
        assert "build" in services[name], f"{name} must stay buildable locally"


def test_postgres_override_does_not_add_unbuildable_services() -> None:
    base_services = cast(
        dict[str, object], _load("infra/docker/compose.yaml")["services"]
    )
    override_services = cast(
        dict[str, dict[str, object]],
        _load("infra/docker/compose.postgres.yaml")["services"],
    )

    for name, service in override_services.items():
        if name not in base_services:
            assert "image" in service or "build" in service, name


def test_release_images_are_built_from_one_revision_and_published_only_from_green_main() -> (
    None
):
    script = (REPOSITORY / "scripts/deploy-production.sh").read_text()
    assert (
        'git -C "$build_repo_dir" archive "$revision" | tar -x -C "$build_dir"'
        in script
    )
    builds = script.split("docker build ")[1:]
    for service in ("gateway", "api", "tiler", "web"):
        (build,) = (
            command.split('"$build_dir"', 1)[0]
            for command in builds
            if f'/infra/docker/{service}.Dockerfile"'
            in command.split('"$build_dir"', 1)[0]
        )
        assert f'--tag "grafy-{service}:${{revision}}"' in build
        if service == "api":
            assert "--target api-release" in build
            assert '--build-arg "GRAFY_BUILD_DIGEST=${GRAFY_BUILD_DIGEST}"' in build
        if service == "tiler":
            assert "--target tiler" in build

    # A restored publishing job must still depend on every other check.
    path = ".github/workflows/ci.yml"
    if not (REPOSITORY / path).exists():
        return
    workflow = _load(path)
    jobs = cast(dict[str, dict[str, object]], workflow["jobs"])
    publish = jobs["publish-images"]

    assert publish["if"] == (
        "github.event_name == 'push' && github.ref == 'refs/heads/main'"
    )
    assert set(cast(list[str], publish["needs"])) == set(jobs) - {"publish-images"}
    assert cast(dict[str, str], publish["permissions"])["packages"] == "write"
    matrix = cast(
        list[dict[str, str]],
        cast(dict[str, dict[str, object]], publish["strategy"])["matrix"]["include"],  # type: ignore[index]
    )
    assert {entry["image"] for entry in matrix} == {
        "grafy-api",
        "grafy-web",
        "grafy-gateway",
        "grafy-tiler",
    }
    assert next(e for e in matrix if e["image"] == "grafy-api")["target"] == (
        "api-release"
    )
    assert next(e for e in matrix if e["image"] == "grafy-tiler")["target"] == "tiler"
