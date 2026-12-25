from __future__ import annotations

import ast
import re
import sys
import tomllib
from graphlib import TopologicalSorter
from importlib.util import resolve_name
from pathlib import Path
from typing import cast

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_workbench.implementation_identity import import_closure

REPO_ROOT = next(
    p for p in Path(__file__).resolve().parents if (p / "uv.lock").is_file()
)

PUBLISHED_PLUGIN_FAMILIES = ("ai", "gis", "map_toponyms")
INSTALLED_PLUGIN_FAMILIES = PUBLISHED_PLUGIN_FAMILIES
WORKBENCH_FAMILIES = (
    "image",
    "value",
    "text",
    "schema",
    "extract",
    "table",
    "ocr",
    "eval",
)
SYSTEM_PLUGIN_FAMILIES = PUBLISHED_PLUGIN_FAMILIES
SYSTEM_PLUGIN_IMPORTS = tuple(
    f"grafy_plugin_{family}" for family in PUBLISHED_PLUGIN_FAMILIES
)
FORBIDDEN_CORE_IMPORTS = (
    "aiosqlite",
    "alembic",
    "asyncpg",
    "fastapi",
    "grafy_api",
    "grafy_persistence",
    *SYSTEM_PLUGIN_IMPORTS,
    "grafy_storage",
    "sqlalchemy",
)
FORBIDDEN_PERSISTENCE_IMPORTS = ("grafy_api", *SYSTEM_PLUGIN_IMPORTS)
LEGACY_NAMESPACE = "proto" + "type"


def _imported_modules(
    source: str,
    package: str,
    known: set[str] | None = None,
    *,
    top_level_only: bool = False,
) -> list[str]:
    modules: list[str] = []
    tree = ast.parse(source)
    for node in tree.body if top_level_only else ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if node.level:
                module = resolve_name("." * node.level + module, package)
            if known is None:
                modules.append(module)
            for alias in node.names:
                candidate = f"{module}.{alias.name}"
                # "from owner import contracts" imports the child, while
                # "from owner.contracts import Command" imports its parent module.
                modules.append(
                    candidate
                    if known is None or candidate in known or module == "grafy_api"
                    else module
                )
    return modules


@pytest.mark.parametrize(
    ("source", "package", "expected"),
    [
        (
            "import grafy_api.v1.routes as routes",
            "grafy_api.runs",
            "grafy_api.v1.routes",
        ),
        (
            "from grafy_api.v1 import routes",
            "grafy_api.runs",
            "grafy_api.v1.routes",
        ),
        ("from ..v1 import routes", "grafy_api.runs", "grafy_api.v1.routes"),
        ("from .. import v1", "grafy_api.runs", "grafy_api.v1"),
        (
            "from ...routes import artifacts",
            "grafy_api.v1.routes.catalog",
            "grafy_api.v1.routes.artifacts",
        ),
        (
            "from ..catalog import views",
            "grafy_api.v1.routes.catalog",
            "grafy_api.v1.routes.catalog.views",
        ),
        (
            "from . import views",
            "grafy_api.v1.routes.artifacts",
            "grafy_api.v1.routes.artifacts.views",
        ),
        ("from fastapi import Depends", "grafy_api.runs", "fastapi"),
    ],
)
def test_import_boundary_scan_resolves_python_import_forms(
    source: str, package: str, expected: str
) -> None:
    assert expected in _imported_modules(source, package)


def test_plugin_families_are_installed_from_the_workspace() -> None:
    root_document = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text())
    root_project = cast(dict[str, object], root_document["project"])
    root_dependencies = {
        _package_name(requirement)
        for requirement in cast(list[str], root_project["dependencies"])
    }
    assert not root_project.get("optional-dependencies")
    for family in INSTALLED_PLUGIN_FAMILIES:
        assert f"grafy_plugin_{family}" in root_dependencies

    workspace = cast(dict[str, object], root_document["tool"])["uv"]
    workspace = cast(dict[str, object], workspace)["workspace"]
    workspace = cast(dict[str, object], workspace)
    members = cast(list[str], workspace["members"])
    excluded = cast(list[str], workspace["exclude"])
    for family in PUBLISHED_PLUGIN_FAMILIES:
        project_path = f"plugins/{family}"
        assert project_path in members
        assert project_path not in excluded
        plugin_document = tomllib.loads(
            (REPO_ROOT / project_path / "pyproject.toml").read_text()
        )
        plugin_sources = cast(
            dict[str, object], cast(dict[str, object], plugin_document["tool"])["uv"]
        )["sources"]
        assert cast(dict[str, object], plugin_sources)["grafy-core"] == {
            "workspace": True
        }
        assert not (REPO_ROOT / project_path / "wheels").exists()
        plugin_text = (REPO_ROOT / project_path / "pyproject.toml").read_text()
        assert "wheels/" not in plugin_text
        assert "SOURCE_DATE_EPOCH" not in plugin_text


def test_relational_dependencies_are_owned_by_persistence() -> None:
    api_document = tomllib.loads((REPO_ROOT / "apps/api/pyproject.toml").read_text())
    core_document = tomllib.loads((REPO_ROOT / "libs/core/pyproject.toml").read_text())
    persistence_document = tomllib.loads(
        (REPO_ROOT / "libs/persistence/pyproject.toml").read_text()
    )

    api_project = cast(dict[str, object], api_document["project"])
    core_project = cast(dict[str, object], core_document["project"])
    persistence_project = cast(dict[str, object], persistence_document["project"])
    api_dependencies = cast(list[str], api_project["dependencies"])
    core_dependencies = cast(list[str], core_project["dependencies"])
    persistence_dependencies = cast(list[str], persistence_project["dependencies"])

    assert "grafy-persistence" in api_dependencies
    for dependencies in (api_dependencies, core_dependencies):
        assert not any(
            requirement.startswith(("aiosqlite", "alembic", "sqlalchemy"))
            for requirement in dependencies
        )
    for dependency in ("aiosqlite", "alembic", "sqlalchemy"):
        assert any(
            requirement.startswith(dependency)
            for requirement in persistence_dependencies
        )


def test_core_does_not_import_outer_layers_or_domain_adapters() -> None:
    """`grafy_core` is the inner layer: no HTTP host, adapter, relational stack or family.

    The whole package, not only `grafy_core.kernel`: the kernel guard below covers the
    Project kernel, and an import that reaches an outer layer from anywhere else in
    core makes the domain untestable on its own and turns a host dependency into a
    cycle. `grafy_persistence` and `grafy_storage` are the adapters core defines ports
    for, `grafy_api` is the host, and a `grafy_plugin_*` family is application code the
    host installs (ADR 0007), so core may not name any of them. `sqlalchemy`,
    `alembic`, `aiosqlite` and `asyncpg` belong to persistence for the same reason
    `test_relational_dependencies_are_owned_by_persistence` keeps them out of its
    dependencies.

    Two transport names are deliberately absent. `pydantic` is how the domain models
    are written. `httpx` supports egress pinning and shared provider HTTP clients
    for in-process families (ADR 0017). The kernel guard keeps transport code out
    of the Project kernel.
    """

    core_root = REPO_ROOT / "libs/core/src/grafy_core"
    assert any(core_root.rglob("*.py"))
    offenders: list[str] = []

    for path in core_root.rglob("*.py"):
        package = ".".join(path.parent.relative_to(core_root.parents[1]).parts)
        for module in _imported_modules(path.read_text(), package):
            if any(
                module == forbidden or module.startswith(f"{forbidden}.")
                for forbidden in FORBIDDEN_CORE_IMPORTS
            ):
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


def test_persistence_does_not_import_api_or_plugins() -> None:
    """The relational adapter reads the domain and is read by the host, never the reverse.

    `grafy_persistence` may import `grafy_core` (it maps domain records to rows) and the
    SQLAlchemy stack it owns. An import of `grafy_api` would make a schema depend on the
    HTTP host that serves it, and an import of a `grafy_plugin_*` family would put a
    node family's models inside the storage layer that only stores their digests; either
    one ends in a cycle through the host that installs the family.
    """

    persistence_root = REPO_ROOT / "libs/persistence/src/grafy_persistence"
    assert any(persistence_root.rglob("*.py"))
    offenders: list[str] = []

    for path in persistence_root.rglob("*.py"):
        package = ".".join(path.parent.relative_to(persistence_root.parents[1]).parts)
        for module in _imported_modules(path.read_text(), package):
            if any(
                module == forbidden or module.startswith(f"{forbidden}.")
                for forbidden in FORBIDDEN_PERSISTENCE_IMPORTS
            ):
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


FORBIDDEN_SHARED_IMPORTS = (
    "grafy_api",
    "grafy_client",
    "grafy_core",
    "grafy_mcp",
    "grafy_persistence",
    "grafy_storage",
    "grafy_workbench",
    *SYSTEM_PLUGIN_IMPORTS,
)


def test_shared_configuration_is_a_leaf_package() -> None:
    """`grafy_shared` imports nothing from this workspace (ADR 0011).

    The point of the shared config package is that any layer, including `grafy_core`
    and `libs/storage`, can import its own configuration. One workspace import in the
    other direction makes that a cycle and the package stops being a leaf.
    """

    shared_root = REPO_ROOT / "libs/shared/src/grafy_shared"
    offenders: list[str] = []

    for path in shared_root.rglob("*.py"):
        package = ".".join(path.parent.relative_to(shared_root.parent).parts)
        for module in _imported_modules(path.read_text(), package):
            if any(
                module == forbidden or module.startswith(f"{forbidden}.")
                for forbidden in FORBIDDEN_SHARED_IMPORTS
            ):
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


def test_configuration_does_not_build_the_runtime_it_configures() -> None:
    """The composed `Settings` imports no application module at all (ADR 0011).

    `settings.py` used to construct `NetworkPolicy` and `PluginEgressBrokerPolicy`, so
    configuration imported the thing it configures and the runtime could not read its
    own section without a cycle. Every policy object is now built by the application
    from a plain section, which is what keeps configuration a leaf.
    """

    api_source_root = REPO_ROOT / "apps/api/src"
    path = api_source_root / "grafy_api/shared/settings.py"
    package = ".".join(path.parent.relative_to(api_source_root).parts)
    offenders = [
        module
        for module in _imported_modules(path.read_text(), package)
        if module == "grafy_api" or module.startswith("grafy_api.")
    ]

    assert offenders == []


def test_retained_python_sources_do_not_use_legacy_namespace() -> None:
    source_roots = (
        REPO_ROOT / "libs/core/src/grafy_core",
        REPO_ROOT / "libs/workbench/src/grafy_workbench",
        *(
            REPO_ROOT / "plugins" / family / "src" / f"grafy_plugin_{family}"
            for family in SYSTEM_PLUGIN_FAMILIES
        ),
        REPO_ROOT / "apps/api/src/grafy_api",
    )
    offenders: list[str] = []

    for source_root in source_roots:
        for path in source_root.rglob("*.py"):
            relative_path = path.relative_to(REPO_ROOT)
            if LEGACY_NAMESPACE in relative_path.as_posix().lower():
                offenders.append(str(relative_path))
                continue
            if LEGACY_NAMESPACE in path.read_text().lower():
                offenders.append(str(relative_path))

    assert offenders == []


def test_converged_operator_implementations_are_owned_by_the_application() -> None:
    for module in (
        "images.py",
        "prompts.py",
        "schemas.py",
        "sequences.py",
        "tables.py",
        "text.py",
    ):
        assert not (REPO_ROOT / "libs/core/src/grafy_core/operators" / module).exists()

    for family in WORKBENCH_FAMILIES:
        assert (REPO_ROOT / "libs/workbench/src/grafy_workbench" / family).is_dir()
        # A checkout can keep an old plugin directory for its untracked caches.
        assert not (REPO_ROOT / "plugins" / family / "pyproject.toml").exists()


def test_plugin_families_do_not_import_http_or_api_modules() -> None:
    offenders: list[str] = []
    for family in PUBLISHED_PLUGIN_FAMILIES:
        source_root = REPO_ROOT / "plugins" / family / "src"
        for path in source_root.rglob("*.py"):
            package = ".".join(path.parent.relative_to(source_root).parts)
            for module in _imported_modules(path.read_text(), package):
                if module == "grafy_api" or module.startswith("grafy_api."):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")
                if module == "fastapi" or module.startswith("fastapi."):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")
    assert offenders == []


FORBIDDEN_FAMILY_CONFIG_IMPORTS = ("grafy_shared",)


def test_system_plugin_implementations_do_not_import_shared_configuration() -> None:
    """A node family is configured by its host and never reads host configuration itself.

    `grafy_shared` is the operator's `GRAFY_*` surface, and only the composition root
    reads the composed `Settings` (ADR 0011, "Families share workspace dependencies":
    the composition root reads configuration and supplies the values runtime services
    need). A family that imported it would decide its own operator values instead of
    receiving them, which is the coupling ADR 0011 removed from `grafy_api/settings.py`,
    and it would act on values its host never passed it.

    The deleted version of this guard justified itself with the vendored wheels a Plugin
    sandbox resolved at runtime; those wheels are gone (ADR 0017), so the reason stated
    here is the one that still holds.
    """

    offenders: list[str] = []

    for family in SYSTEM_PLUGIN_FAMILIES:
        source_root = REPO_ROOT / "plugins" / family / "src"
        assert any((source_root / f"grafy_plugin_{family}").rglob("*.py"))
        for path in source_root.rglob("*.py"):
            package = ".".join(path.parent.relative_to(source_root).parts)
            for module in _imported_modules(path.read_text(), package):
                if any(
                    module == forbidden or module.startswith(f"{forbidden}.")
                    for forbidden in FORBIDDEN_FAMILY_CONFIG_IMPORTS
                ):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


def test_system_plugins_do_not_import_other_plugin_implementations() -> None:
    """One node family never reaches into another family's implementation (ADR 0017).

    The composition root installs each family into the `PluginRegistry` from one static
    tuple, and every family keeps its own package and its own third-party dependencies
    (ADR 0017). A `grafy_plugin_x` module importing `grafy_plugin_y` installs a
    dependency the host was never told about, drags y's dependency set into x's image,
    and lets a deployment that installs one family silently acquire another's behaviour.
    """

    offenders: list[str] = []
    for family in PUBLISHED_PLUGIN_FAMILIES:
        source_root = REPO_ROOT / "plugins" / family / "src"
        own_package = f"grafy_plugin_{family}"
        for path in source_root.rglob("*.py"):
            package = ".".join(path.parent.relative_to(source_root).parts)
            for module in _imported_modules(path.read_text(), package):
                imported_package = module.split(".", 1)[0]
                if (
                    imported_package.startswith("grafy_plugin_")
                    and imported_package != own_package
                ):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


AI_ROOT = REPO_ROOT / "plugins/ai/src/grafy_plugin_ai"
AI_PROVIDERS = tuple(
    sorted(path.parent.name for path in AI_ROOT.glob("*/declaration.py"))
)
# Import names whose distribution is called something else.
DISTRIBUTIONS = {"PIL": "pillow", "reducto": "reductoai"}


def test_ai_package_holds_the_four_provider_families() -> None:
    assert AI_PROVIDERS == ("litellm_ocr", "llm", "mistral", "reducto")


@pytest.mark.parametrize("provider", AI_PROVIDERS)
def test_ai_providers_do_not_import_each_other(provider: str) -> None:
    """Sharing one distribution does not make the provider families one family.

    An import between them would also pull the other provider's extra into this
    one's implementation identity (ADR 0020).
    """

    own_package = f"grafy_plugin_ai.{provider}"
    offenders: list[str] = []
    for path in (AI_ROOT / provider).rglob("*.py"):
        package = ".".join(path.parent.relative_to(AI_ROOT.parent).parts)
        for module in _imported_modules(path.read_text(), package):
            if _under(module, "grafy_plugin_ai") and not _under(module, own_package):
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


@pytest.mark.parametrize("provider", AI_PROVIDERS)
def test_ai_provider_imports_are_covered_by_its_own_extra(provider: str) -> None:
    """The extra is the provider's identity scope, so it has to be complete.

    The workspace installs every extra, so a missing one fails nowhere else.
    """

    project = tomllib.loads((REPO_ROOT / "plugins/ai/pyproject.toml").read_text())[
        "project"
    ]
    extras = cast(dict[str, list[str]], project["optional-dependencies"])
    declared = {
        _package_name(requirement)
        for requirement in (
            *cast(list[str], project["dependencies"]),
            *extras[provider.replace("_", "-")],
        )
    }

    imported: set[str] = set()
    for path in (AI_ROOT / provider).rglob("*.py"):
        package = ".".join(path.parent.relative_to(AI_ROOT.parent).parts)
        for module in _imported_modules(path.read_text(), package):
            top_level = module.partition(".")[0]
            if top_level not in sys.stdlib_module_names:
                imported.add(DISTRIBUTIONS.get(top_level, top_level))

    assert imported - {"grafy_plugin_ai"} <= declared


FORBIDDEN_PLUGIN_OUTER_LAYER_IMPORTS = (
    "grafy_api",
    "grafy_mcp",
    "grafy_persistence",
    "grafy_storage",
)


def test_system_plugins_depend_on_core_not_outer_layers() -> None:
    """A family imports inward, and only the composition root wires it outward.

    Restored from the guard 93063148 deleted. What kept it out was
    `grafy_plugin_gis.smoke`, which built an `InMemoryUnitOfWork` and a
    `LocalFileObjectStore` inside the family package; constructing an object
    store is composition-root work (ADR 0011), so that harness moved to
    `scripts/smoke_gis.py`, which the family's own suite has since replaced.
    Either way the guard has nothing left to excuse.
    `grafy_workbench` is not on the forbidden list because ADR 0017 makes a
    Plugin application code beside the builtin families: importing them is
    importing application code, not reaching out to a host.
    """

    offenders: list[str] = []

    for family in SYSTEM_PLUGIN_FAMILIES:
        source_root = REPO_ROOT / "plugins" / family / "src"
        for path in source_root.rglob("*.py"):
            package = ".".join(path.parent.relative_to(source_root).parts)
            for module in _imported_modules(path.read_text(), package):
                if any(
                    module == forbidden or module.startswith(f"{forbidden}.")
                    for forbidden in FORBIDDEN_PLUGIN_OUTER_LAYER_IMPORTS
                ):
                    offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


def test_run_runtime_does_not_import_http_or_route_modules(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _under(source, "grafy_api.features.runs")
        and not _transport(source)
        and _under(target, "grafy_api.plugins", "fastapi", "starlette")
    ]


def test_application_owners_do_not_depend_on_route_modules(api_edges: Edges) -> None:
    # Bootstrap collects routers but its service factories must not depend on them.
    offenders: Edges = []
    for source, target in api_edges:
        if _under(
            source, "grafy_api.main", "grafy_api.bootstrap.routers"
        ) or _transport(source):
            continue
        if _transport(target):
            offenders.append((source, target))
        if _under(target, "grafy_api.shared.app_state") and not _under(
            source,
            "grafy_api.shared",
            "grafy_api.bootstrap",
            "grafy_api.adapters.mcp",
        ):
            offenders.append((source, target))
    assert offenders == []


def test_run_runtime_has_no_release_or_sandbox_dependency(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _under(target, "grafy_api.plugins", "grafy_api.execution.releases")
        or target.startswith("grafy_core.runtime.plugin_")
    ]


KERNEL_FORBIDDEN_IMPORTS = (
    "grafy_api",
    "grafy_client",
    "grafy_mcp",
    "grafy_persistence",
    "grafy_storage",
    "grafy_workbench",
    "grafy_core.agents",
    "grafy_core.application",
    "grafy_core.runtime",
    "fastapi",
    "starlette",
    "sqlalchemy",
    "httpx",
    *SYSTEM_PLUGIN_IMPORTS,
)


def test_project_kernel_imports_no_adapter_http_or_family_code() -> None:
    """The Project kernel is pure core (ADR 0020, issue #194).

    Fingerprints, the result store port and the scheduler must be testable with no
    HTTP, persistence adapter, storage or node family around them. Hosts depend on
    the kernel; the kernel never reaches back out to a host.
    """

    kernel_root = REPO_ROOT / "libs/core/src/grafy_core/kernel"
    assert any(kernel_root.glob("*.py"))
    offenders: list[str] = []

    for path in kernel_root.rglob("*.py"):
        package = ".".join(path.parent.relative_to(kernel_root.parents[1]).parts)
        for module in _imported_modules(path.read_text(), package):
            if any(
                module == forbidden or module.startswith(f"{forbidden}.")
                for forbidden in KERNEL_FORBIDDEN_IMPORTS
            ):
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")

    assert offenders == []


def test_crypto_protocols_depend_only_on_the_standard_library() -> None:
    crypto_root = REPO_ROOT / "libs/crypto/src/grafy_crypto"
    offenders: list[str] = []
    for path in crypto_root.rglob("*.py"):
        package = ".".join(path.parent.relative_to(crypto_root.parent).parts)
        for module in _imported_modules(path.read_text(), package):
            top_level = module.split(".")[0]
            if top_level not in sys.stdlib_module_names and top_level != "grafy_crypto":
                offenders.append(f"{path.relative_to(REPO_ROOT)}: {module}")
    assert offenders == []
    project = tomllib.loads((REPO_ROOT / "libs/crypto/pyproject.toml").read_text())
    assert project["project"]["dependencies"] == []


def test_only_composition_builds_or_patches_tracing() -> None:
    """Features record spans through the API; they never pick an exporter (ADR 0039)."""

    composed = (
        "apps/api/src/grafy_api/bootstrap/",
        "apps/api/src/grafy_api/adapters/",
        "apps/api/src/grafy_api/main.py",
        "libs/telemetry/",
        "libs/testkit/",
    )
    offenders: list[str] = []
    for root in ("apps/api/src", "libs", "plugins"):
        for path in (REPO_ROOT / root).rglob("*.py"):
            relative = path.relative_to(REPO_ROOT).as_posix()
            if relative.startswith(composed) or "/tests/" in relative:
                continue
            for module in _imported_modules(path.read_text(), ""):
                if module.startswith("opentelemetry") and not module.startswith(
                    "opentelemetry.trace"
                ):
                    offenders.append(f"{relative}: {module}")

    assert offenders == []


def test_core_and_configuration_do_not_know_about_tracing() -> None:
    offenders = [
        path.relative_to(REPO_ROOT).as_posix()
        for library in ("core", "shared", "persistence", "storage")
        for path in (REPO_ROOT / "libs" / library / "src").rglob("*.py")
        if "opentelemetry" in path.read_text()
    ]

    assert offenders == []


def test_no_module_registers_a_global_tracer_provider() -> None:
    offenders = [
        path.relative_to(REPO_ROOT).as_posix()
        for root in ("apps/api/src", "apps/tiler/src", "libs", "plugins")
        for path in (REPO_ROOT / root).rglob("*.py")
        if "set_tracer_provider(" in path.read_text()
    ]

    assert offenders == []


MCP_ADAPTER_FORBIDDEN_IMPORTS = (
    "grafy_core.ports",
    "grafy_workbench",
    "grafy_core.application",
    "grafy_persistence",
    "grafy_storage",
    *SYSTEM_PLUGIN_IMPORTS,
)


def test_mcp_uses_rest_only(
    api_edges: Edges, workspace_modules: dict[str, Path]
) -> None:
    """MCP tools call the REST routes in process; they never call a service (ADR 0023).

    The route is where role ∩ PAT scope ∩ capability is computed, where a Project is
    read under the token's Workspace, and where an accepted batch is published to the
    room and re-derives instance state. A tool that imported a service or a route
    module could skip any of those. The adapter may use the client SDK, the auth
    service that admits a bearer token, and the app state that holds it.
    """

    mcp_edges = [
        (source, target)
        for source, target in api_edges
        if _under(source, "grafy_api.adapters.mcp")
    ]
    assert any(_under(target, "grafy_client") for _, target in mcp_edges)
    # Only the admission gate may read the session cookie name and resolve
    # identity. Importing the whole state module would expose all app services.
    gate = "grafy_api.adapters.mcp.http"
    admission: dict[str, set[str]] = {
        "grafy_api.shared.app_state": {"get_identity"},
        "grafy_api.features.auth.contracts": {"SESSION_COOKIE"},
        "grafy_api.shared.failures": {"http_error_code", "http_error_title"},
        "grafy_api.shared.http_errors": {"problem_response"},
    }
    for node in ast.walk(ast.parse(workspace_modules[gate].read_text())):
        if isinstance(node, ast.Import):
            assert all(alias.name not in admission for alias in node.names)
        if isinstance(node, ast.ImportFrom):
            package = gate.rpartition(".")[0]
            module = resolve_name("." * node.level + (node.module or ""), package)
            if module in admission:
                assert {alias.name for alias in node.names} == admission[module]
            assert not any(
                f"{module}.{alias.name}" in admission for alias in node.names
            )
    offenders: Edges = []
    for source, target in mcp_edges:
        if _under(target, *MCP_ADAPTER_FORBIDDEN_IMPORTS):
            offenders.append((source, target))
        if not _under(target, "grafy_api") or _under(target, "grafy_api.adapters.mcp"):
            continue
        if source == gate and target in admission:
            continue
        offenders.append((source, target))
    assert offenders == []


type Edges = list[tuple[str, str]]
FEATURES = "grafy_api.features"
TRANSPORT = {"router", "schemas", "dependencies", "http", "http_errors"}
PUBLIC = {"contracts", "events", "errors"}


def _under(module: str, *prefixes: str) -> bool:
    return any(
        module == prefix or module.startswith(prefix + ".") for prefix in prefixes
    )


def _feature(module: str) -> str | None:
    if module.startswith(FEATURES + "."):
        return module.split(".")[2]
    return None


def _transport(module: str) -> bool:
    if module in {
        "grafy_api.features.health",
        "grafy_api.features.runs.calls",
        "grafy_api.features.runs.instances",
        "grafy_api.features.projects.folders",
        "grafy_api.features.projects.checkpoints",
        "grafy_api.features.projects.transfer",
        "grafy_api.features.projects.output_checks",
    }:
        return True
    return _feature(module) is not None and (
        module.rsplit(".", 1)[-1] in TRANSPORT or module.endswith("_schemas")
    )


def _public(module: str) -> bool:
    parts = module.split(".")
    if _feature(module) is None:
        return False
    if len(parts) == 4:
        return parts[3] in PUBLIC
    return len(parts) == 5 and not parts[3].startswith("_") and parts[4] == "contracts"


@pytest.fixture(scope="module")
def workspace_modules() -> dict[str, Path]:
    modules: dict[str, Path] = {}
    roots = [
        REPO_ROOT / "apps/api/src",
        *REPO_ROOT.glob("libs/*/src"),
        *REPO_ROOT.glob("plugins/*/src"),
    ]
    for root in roots:
        for path in sorted(root.rglob("*.py")):
            name = ".".join(path.relative_to(root).with_suffix("").parts)
            modules[name.removesuffix(".__init__")] = path
    assert "grafy_api.main" in modules
    assert "grafy_core" in modules
    return modules


@pytest.fixture(scope="module")
def workspace_edges(workspace_modules: dict[str, Path]) -> Edges:
    # Namespace packages have no __init__.py, but a from-import can still
    # refer to the package itself, e.g. "from ..features import runs".
    known = set(workspace_modules)
    for module in workspace_modules:
        while "." in module:
            module = module.rpartition(".")[0]
            known.add(module)
    edges: Edges = []
    for module, path in workspace_modules.items():
        package = module if path.name == "__init__.py" else module.rpartition(".")[0]
        for target in sorted(set(_imported_modules(path.read_text(), package, known))):
            edges.append((module, target))
    return edges


@pytest.fixture(scope="module")
def api_edges(workspace_edges: Edges) -> Edges:
    return [
        (source, target)
        for source, target in workspace_edges
        if _under(source, "grafy_api")
    ]


def test_imports_resolve_to_modules_without_symbols_or_intermediate_packages() -> None:
    owner = "grafy_api.features.projects"
    known = {owner, owner + ".contracts", owner + ".service"}
    assert _imported_modules(
        "from ..projects import contracts as types, service\n"
        "def f():\n    from ..projects.contracts import Head as H\n",
        "grafy_api.features.reviews",
        known,
    ) == [owner + ".contracts", owner + ".service", owner + ".contracts"]


def test_features_do_not_import_foreign_implementations(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _feature(source)
        and _feature(target)
        and _feature(source) != _feature(target)
        and not _public(target)
    ]


def test_private_engines_have_one_owner(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _feature(target)
        and "_engine" in target.split(".")
        and _feature(source) != _feature(target)
    ]


def test_contracts_are_leaves(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _public(source)
        or _under(source, "grafy_api.ports", "grafy_api.realtime.contracts")
        if _under(target, "fastapi", "starlette")
        or (
            _under(target, "grafy_api")
            and not _public(target)
            and not _under(
                target,
                "grafy_api.ports",
                "grafy_api.shared.failures",
                "grafy_api.shared.http_models",
            )
        )
    ]


def test_workflows_are_transport_free(api_edges: Edges) -> None:
    forbidden = (
        "fastapi",
        "starlette",
        "grafy_api.shared.app_state",
        "grafy_api.shared.auth_dependencies",
        "grafy_api.shared.http_errors",
        "grafy_api.shared.project_scope",
    )
    assert not [
        (source, target)
        for source, target in api_edges
        if _feature(source) and not _transport(source)
        if _under(target, *forbidden) or _transport(target)
    ]


def test_only_bootstrap_constructs_adapters(api_edges: Edges) -> None:
    offenders: Edges = []
    for source, target in api_edges:
        if _under(source, "grafy_api.bootstrap"):
            continue
        if _under(target, "grafy_persistence", "grafy_storage", "sqlalchemy"):
            offenders.append((source, target))
        if _under(target, "grafy_api.adapters") and not _under(
            source, "grafy_api.adapters"
        ):
            offenders.append((source, target))
        if _under(
            source,
            FEATURES,
            "grafy_api.shared",
            "grafy_api.ports",
            "grafy_api.realtime",
            "grafy_api.adapters",
        ) and _under(target, "grafy_api.bootstrap"):
            offenders.append((source, target))
    assert offenders == []


def test_http_errors_imports_no_feature_implementations(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _under(source, "grafy_api.shared.http_errors")
        and _feature(target)
        and not _public(target)
    ]


def test_shared_and_adapters_do_not_depend_on_feature_implementations(
    api_edges: Edges,
) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _under(source, "grafy_api.shared", "grafy_api.adapters")
        and _feature(target)
        and not _public(target)
    ]


def test_realtime_depends_only_on_feature_contracts(api_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in api_edges
        if _under(source, "grafy_api.realtime")
        and _feature(target)
        and not _public(target)
    ]


def test_feature_import_graph_is_acyclic(api_edges: Edges) -> None:
    graph = TopologicalSorter[str]()
    modules = TopologicalSorter[str]()
    for source, target in api_edges:
        owner = _feature(source)
        other = _feature(target)
        if owner and other:
            modules.add(source, target)
            if owner != other:
                graph.add(owner, other)
    graph.prepare()
    modules.prepare()


def test_feature_depth(workspace_modules: dict[str, Path]) -> None:
    root = REPO_ROOT / "apps/api/src/grafy_api/features"
    assert not [
        module
        for module, path in workspace_modules.items()
        if _feature(module) and len(path.relative_to(root).parts) > 3
    ]


def test_no_production_testkit_imports(workspace_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in workspace_edges
        if not _under(source, "grafy_testkit") and _under(target, "grafy_testkit")
    ]


def test_lightweight_testkit_helpers_do_not_pull_in_api(workspace_edges: Edges) -> None:
    assert not [
        (source, target)
        for source, target in workspace_edges
        if _under(source, "grafy_testkit")
        and not _under(source, "grafy_testkit.api")
        and _under(target, "grafy_api", "grafy_testkit.api", "fastapi", "starlette")
    ]


def _package_name(requirement: str) -> str:
    """Map the workspace's PEP 508 distribution names to Python package names."""
    name = re.match(r"[a-zA-Z0-9._-]+", requirement.strip())
    assert name is not None, requirement
    return re.sub(r"[-_.]+", "_", name.group().lower())


def test_package_imports_are_declared(
    workspace_modules: dict[str, Path], workspace_edges: Edges
) -> None:
    """Root dependencies cannot substitute for a direct workspace dependency."""
    workspace = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text())["tool"]["uv"][
        "workspace"
    ]
    declarations: dict[str, set[str]] = {}
    for member in cast(list[str], workspace["members"]):
        project = tomllib.loads((REPO_ROOT / member / "pyproject.toml").read_text())[
            "project"
        ]
        package = _package_name(project["name"])
        declarations[package] = {_package_name(dep) for dep in project["dependencies"]}
    assert {module.partition(".")[0] for module in workspace_modules} == set(
        declarations
    )
    missing: set[tuple[str, str]] = set()
    for source, target in workspace_edges:
        owner = source.partition(".")[0]
        dependency = target.partition(".")[0]
        if (
            dependency.startswith("grafy_")
            and dependency != owner
            and dependency not in declarations[owner]
        ):
            missing.add((owner, dependency))
    assert not sorted(missing)


def test_family_implementation_identity_is_isolated(
    workspace_modules: dict[str, Path], workspace_edges: Edges
) -> None:
    """No family module can drag the registry or deployment identity into its own digest."""
    identity = "grafy_workbench.implementation_identity"
    assert identity in workspace_modules
    assert "grafy_core.kernel.implementation_identity" not in workspace_modules
    # Every intermediate helper in a family is itself checked, including the
    # package initializers.
    assert not [
        (source, target)
        for source, target in workspace_edges
        if (source.startswith("grafy_plugin_") or _under(source, "grafy_workbench"))
        and _under(target, identity, "grafy_workbench.catalog")
    ]


def test_family_package_initializers_are_empty() -> None:
    """Importing a family module runs its ancestors, so their code joins its digest.

    One import in a family `__init__.py` would put that module, and everything it
    reaches, into the implementation identity of every operator below it (ADR 0020).
    """
    workbench = REPO_ROOT / "libs/workbench/src/grafy_workbench"
    roots = (
        workbench,
        *(
            REPO_ROOT / "plugins" / family / "src" / f"grafy_plugin_{family}"
            for family in PUBLISHED_PLUGIN_FAMILIES
        ),
    )
    initializers = [path for root in roots for path in root.rglob("__init__.py")]

    offenders = [
        str(path.relative_to(REPO_ROOT))
        for path in initializers
        if path.read_bytes().strip()
    ]

    assert {root / "__init__.py" for root in roots} <= set(initializers)
    assert {workbench / family / "__init__.py" for family in WORKBENCH_FAMILIES} <= set(
        initializers
    )
    assert offenders == []


def test_operators_do_not_reach_a_family_manifest() -> None:
    """A manifest imports every operator, so reaching one ties a node to its siblings."""
    modules = {
        node.node_class.__module__ for node in build_application_registry().nodes
    }

    offenders = {
        module: manifests
        for module in modules
        if (
            manifests := sorted(
                name
                for name in import_closure(module)
                if name.rpartition(".")[2] == "plugin"
            )
        )
    }

    assert modules
    assert offenders == {}


def test_operators_do_not_reach_each_other() -> None:
    """A node's digest covers its whole import closure (ADR 0020).

    One operator module importing another, even through a helper, makes an edit to
    either invalidate the results of both. Code they share belongs in a module that
    registers no node.
    """
    modules = {
        node.node_class.__module__ for node in build_application_registry().nodes
    }

    offenders = {
        module: reached
        for module in modules
        if (reached := sorted((import_closure(module) & modules) - {module}))
    }

    assert modules
    assert offenders == {}


def test_plugins_do_not_import_the_workbench(workspace_edges: Edges) -> None:
    """A digest stops at the top-level package, so a Workbench helper goes untracked.

    Editing it would change a plugin node's output and leave its cached results in
    place. Arithmetic that both sides need lives in `grafy_core.contracts`.
    """
    plugin_edges = [
        (source, target)
        for source, target in workspace_edges
        if source.startswith("grafy_plugin_")
    ]

    offenders = [
        (source, target)
        for source, target in plugin_edges
        if _under(target, "grafy_workbench")
    ]

    assert plugin_edges
    assert offenders == []


@pytest.mark.parametrize("family", ["gis", "map_toponyms"])
def test_plugin_subpackages_do_not_import_each_other(
    family: str, workspace_modules: dict[str, Path], workspace_edges: Edges
) -> None:
    """Each subpackage is one use case. What two of them share lives at the package root."""
    root = f"grafy_plugin_{family}"
    subpackages = {
        module
        for module, path in workspace_modules.items()
        if path.name == "__init__.py" and module.rpartition(".")[0] == root
    }

    offenders = [
        (source, target)
        for source, target in workspace_edges
        for subpackage in subpackages
        if _under(source, subpackage) and _under(target, *(subpackages - {subpackage}))
    ]

    assert subpackages
    assert offenders == []


def test_no_legacy_api_paths(
    workspace_modules: dict[str, Path], workspace_edges: Edges
) -> None:
    packages = {"adapters", "bootstrap", "features", "ports", "realtime", "shared"}
    entrypoints = {"main", "openapi", "register_stored_artifact"}
    api_root = REPO_ROOT / "apps/api/src/grafy_api"
    # Check paths as well as import targets so that an unused compatibility
    # shim or a stale import hidden inside a function is caught immediately.
    assert {path.stem for path in api_root.glob("*.py")} == entrypoints | {"__init__"}
    assert {
        path.relative_to(api_root).parts[0] for path in api_root.glob("*/**/*.py")
    } == packages
    assert "grafy_api.features.runs.router" in workspace_modules
    assert "grafy_api.features.agents.router" in workspace_modules
    assert "grafy_api.adapters.mcp.http" in workspace_modules
    assert not [
        (source, target)
        for source, target in workspace_edges
        if target.startswith("grafy_api.")
        and target.split(".")[1] not in packages | entrypoints
    ]


def test_core_application_packages_only_share_authorization(
    workspace_edges: Edges,
) -> None:
    base = "grafy_core.application."
    owners = {"collaboration", "identity", "projects"}
    graph = TopologicalSorter[str]()
    for source, target in workspace_edges:
        if not source.startswith(base) or not target.startswith(base):
            continue
        graph.add(source, target)
        origin = source.removeprefix(base).partition(".")[0]
        destination = target.removeprefix(base).partition(".")[0]
        if destination in owners and destination != origin:
            assert target == base + "identity.authorization", (source, target)
    graph.prepare()


def test_mcp_tool_groups_do_not_import_the_server_or_each_other(
    api_edges: Edges,
) -> None:
    mcp = "grafy_api.adapters.mcp"
    tools = mcp + ".tools"
    groups = {tools + ".canvas", tools + ".views"}
    for source, target in api_edges:
        if not _under(source, tools):
            continue
        assert not _under(target, mcp + ".server", mcp + ".http"), (source, target)
        for group in groups:
            if _under(source, group):
                assert not _under(target, *(groups - {group})), (source, target)
                if source != group:
                    assert target != group, (source, target)


def test_core_domain_modules_do_not_reach_application_or_adapters(
    workspace_edges: Edges,
) -> None:
    families = (
        "grafy_core.nodes",
        "grafy_core.providers",
        "grafy_core.spatial",
        "grafy_core.raster",
        "grafy_core.contracts",
        "grafy_core.artifacts",
    )
    graph = TopologicalSorter[str]()
    for source, target in workspace_edges:
        if not _under(source, *families):
            continue
        assert not _under(
            target,
            "grafy_core.application",
            "grafy_core.runtime.in_memory",
            "grafy_persistence",
            "grafy_api",
        ), (source, target)
        if _under(target, *families):
            graph.add(source, target)
    graph.prepare()


def test_mcp_server_registers_each_tool_group_once(
    workspace_modules: dict[str, Path],
) -> None:
    base = "grafy_api.adapters.mcp."
    tools = base + "tools."
    server = ast.parse(workspace_modules[base + "server"].read_text())
    registries = [
        node.value
        for node in server.body
        if isinstance(node, ast.AnnAssign)
        and isinstance(node.target, ast.Name)
        and node.target.id == "TOOL_MODULES"
    ]
    assert len(registries) == 1
    registry = registries[0]
    assert isinstance(registry, ast.Tuple)
    imports = {
        alias.asname or alias.name: alias.name
        for node in server.body
        if isinstance(node, ast.ImportFrom) and node.module == base + "tools"
        for alias in node.names
    }
    registered: list[str] = []
    for item in registry.elts:
        assert isinstance(item, ast.Name)
        registered.append(imports[item.id])

    owners: set[str] = set()
    registration_sites: list[str] = []
    for module, path in workspace_modules.items():
        if not module.startswith(base):
            continue
        group = module.removeprefix(tools)
        for node in ast.walk(ast.parse(path.read_text())):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "add_tool"
            ):
                registration_sites.append(module)
            if (
                isinstance(node, ast.Name)
                and isinstance(node.ctx, ast.Store)
                and node.id == "TOOLS"
            ):
                assert (
                    module.startswith(tools)
                    and "." not in group
                    and group not in owners
                ), module
                owners.add(group)
    assert registration_sites == [base + "server"]
    assert {"canvas", "views"} <= owners
    assert sorted(registered) == sorted(owners)


def test_api_and_persistence_import_graphs_have_no_cycles(
    workspace_edges: Edges,
) -> None:
    graph = TopologicalSorter[str]()
    for source, target in workspace_edges:
        if _under(source, "grafy_api", "grafy_persistence"):
            graph.add(source, target)
    graph.prepare()


def test_core_top_level_imports_have_no_cycles(
    workspace_modules: dict[str, Path],
) -> None:
    # Core also has deferred imports in functions and under TYPE_CHECKING.
    # Check direct module-level imports here and every edge in the new packages above.
    known = set(workspace_modules)
    graph = TopologicalSorter[str]()
    for source, path in workspace_modules.items():
        if not _under(source, "grafy_core"):
            continue
        package = source if path.name == "__init__.py" else source.rpartition(".")[0]
        for target in _imported_modules(
            path.read_text(), package, known, top_level_only=True
        ):
            if _under(target, "grafy_core"):
                graph.add(source, target)
    graph.prepare()
