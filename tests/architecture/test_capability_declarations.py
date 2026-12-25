"""Every capability a service layer asks for must be declared by the route above it.

Effective permission is role ∩ PAT scope ∩ capability, and it is only computable where the
credential is still whole. `workspace_actor` hands a route either an `ActorContext`
(browser session, where the role *is* the permission) or a `WorkspacePatPrincipal` whose
`capabilities` are the token's granted scopes, and `require_workspace_capability`
intersects the two
(`apps/api/src/grafy_api/shared/auth_dependencies.py`). Below the route the token
disappears: `authorize_workspace` rebuilds a `WorkspaceAccess` from the stored membership
alone (`libs/core/src/grafy_core/application/identity/authorization.py`), so a service-layer
`access.require(capability)` re-checks the role against the role and never consults a
scope. A service capability is therefore a promise the route must keep, not an enforcement
point: ask for less at the route than the service asks for and the narrower check wins.

That is the W11 defect, and it is structural rather than local, so it is checked here
instead of in review. `POST /checkpoints/{revision}/restore` asked EDIT_PROJECT at the
route and CHECKPOINT_PROJECT in the service, and a token scoped
`[view_project, edit_project]` restored a checkpoint, wrote a revision and reset the room
epoch.

What the model covers, and what it admits it cannot see:

* A service requirement is a `WorkspaceCapability` member named at a call that performs a
  check (`authorize`, `_authorize`, `authorize_workspace`, `require`, `grants`) inside a
  method of an application service under `libs/core/src/grafy_core/application`
  or in a reachable API feature function. A feature can enforce a role itself
  without calling a Core service.
* Routes are read from the app factory, bootstrap registration, health probes, every module
  under the legacy `grafy_api/v1/routes`, and under `grafy_api/features` every
  `router.py`, every module of a `router`, `routers` or `routes` package, and any module
  whose router one of those includes. A route is a function under a
  `@<router>.<method>(...)` decorator or an endpoint passed to `add_api_route` /
  `add_api_websocket_route`. A scan that finds nothing is a failure, not a pass: a
  legacy root with no route, a feature router module with neither a route nor an
  `include_router`, and a route defined in any API module outside the scanned set are
  each reported.
* A route declares what its parameters (annotations and `= Depends(...)` defaults), its
  decorator's `dependencies=`, its `APIRouter(dependencies=...)`, and the
  `include_router(..., dependencies=...)` calls above that router declare. Names are
  resolved through module-level aliases (`X = Annotated[...]`, `type X = ...`) and
  imports, relative ones included, and through the parameters of dependency functions
  the route names. A router included along several paths declares only what every path
  declares.
* The route body is followed into the API code it calls: module functions, imported
  ones, handler classes injected as parameters or built inline or locally, and their `self`
  attributes, binding service arguments to unannotated parameters on the way. A call on
  a value typed as an application service class is a service call. Only the route dependencies
  can establish the PAT scope. A handler can only recheck a role.
* Only routes that can carry a token are constrained. A route with a
  `require_workspace_capability` dependency admits a PAT and must declare what its
  services ask; a route that resolves its actor through `browser_actor` or
  `websocket_browser_actor` has no scope to intersect, so the role check already is the
  effective permission and demanding a second declaration would be noise.
* The same traversal follows service facades into constructed collaborators and
  application helpers. It cannot see inherited methods, arbitrary factory results or
  service calls inside the
  Project room's frame handlers (`features/collaboration/commands.py`), which dispatch on
  frame type from a session the room opened as a browser. All are named here so nobody
  reads the green suite as proof about them.
"""

import ast
import copy
import re
import textwrap
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
API_SOURCE_ROOT = REPO_ROOT / "apps/api/src"
APPLICATION_ROOT = REPO_ROOT / "libs/core/src/grafy_core/application"
# Relative to the API source root, so the regression tests below can build both in a
# temporary tree.
LEGACY_ROUTES = Path("grafy_api/v1/routes")
FEATURES = Path("grafy_api/features")
ROUTER_PACKAGES = frozenset({"router", "routers", "routes"})
APPLICATION_MODULES = (
    "grafy_api.main",
    "grafy_api.bootstrap.routers",
    "grafy_api.features.health",
)

CAPABILITY_LITERAL = re.compile(r"WorkspaceCapability\.([A-Z][A-Z_]*)\b")
CHECK_CALLS = frozenset(
    {"authorize", "_authorize", "authorize_workspace", "require", "grants"}
)
# Checks that bind a capability to a workspace named in a tuple of requirements, so no
# single-workspace route declaration can satisfy them. `copy_project` asks for
# `view_project` on `CopyExactHeadRequest.source_workspace_id`
# (`grafy_api/features/projects/schemas.py`) and `create_project` on the path Workspace, and
# `require_workspace_capability` only ever binds the path `workspace_id`.
MULTI_WORKSPACE_CHECKS = frozenset({"_authorize_pair", "authorize_pair"})
KNOWN_MULTI_WORKSPACE_SITES = frozenset({"ProjectRooms.copy"})
ROUTE_DECORATORS = frozenset(
    {"get", "post", "put", "delete", "patch", "websocket", "api_route"}
)
ROUTE_REGISTRATIONS = frozenset({"add_api_route", "add_api_websocket_route"})
CAPABILITY_DEPENDENCY = "require_workspace_capability"
BROWSER_ACTOR_DEPENDENCIES = frozenset({"browser_actor", "websocket_browser_actor"})
# Every route with one of these names must resolve. A new handler or dependency
# shape must not silently break the link to the underlying authorization.
ANCHOR_EDGES = {
    "archive_project": {"ProjectService.archive"},
    "create_project_folder": {"ProjectService.create_folder"},
    "star_project": {"ProjectService.set_starred"},
    "change_member_role": {"IdentityService.change_member_role"},
    "create_workspace_invitation": {"IdentityService.create_workspace_invitation"},
    "revoke_personal_access_token": {"IdentityService.revoke_personal_access_token"},
    "list_review_decisions": {"CollaborationService.get_head"},
    "submit_review_decisions": {
        "CollaborationService.get_head",
        "CollaborationService.submit_review_decisions",
    },
    "propose_review_decisions": {
        "CollaborationService.get_head",
        "CollaborationService.submit_commands",
    },
    "handback_review_decision": {
        "CollaborationService.get_head",
        "CollaborationService.submit_commands",
    },
    "render_canvas": {"CollaborationService.get_head"},
    "render_view": {"CollaborationService.get_head"},
    "render_pane": {"CollaborationService.get_head"},
    "checkpoint_project": {"CollaborationService.checkpoint"},
    "create_project": {"CollaborationService.create_project"},
    "restore_project_checkpoint": {"CollaborationService.restore_checkpoint"},
    "join_project_room": {"CollaborationService.get_head"},
}
ANCHOR_FEATURE_CHECKS = {
    "set_agent_key": {"EDIT_PROJECT"},
    "clear_agent_key": {"EDIT_PROJECT"},
    "send_agent_turn": {"START_RUN"},
    "cancel_agent_turn": {"START_RUN"},
    "get_active_agent_turn": {"VIEW_PROJECT"},
    "source_info": {"VIEW_ARTIFACTS"},
    "source_view": {"VIEW_ARTIFACTS"},
    "source_region": {"VIEW_ARTIFACTS"},
    "inspect_tiff_regions": {"VIEW_ARTIFACTS"},
    "patch_tiff_regions": {"EDIT_PROJECT", "VIEW_ARTIFACTS"},
    "diff_tiff_regions": {"VIEW_ARTIFACTS"},
    "patch_geo_features": {"EDIT_PROJECT", "VIEW_ARTIFACTS"},
    "patch_table": {"EDIT_PROJECT", "VIEW_ARTIFACTS"},
    "diff_table": {"VIEW_ARTIFACTS"},
    "set_pack_subscription": {"MANAGE_PACKS"},
}
MAX_ALIAS_DEPTH = 12

FunctionNode = ast.AsyncFunctionDef | ast.FunctionDef


@dataclass(eq=False)
class Module:
    name: str
    path: Path
    tree: ast.Module
    is_package: bool
    imports: dict[str, tuple[str, str | None]] = field(
        default_factory=dict[str, tuple[str, str | None]]
    )
    values: dict[str, ast.expr] = field(default_factory=dict[str, ast.expr])
    functions: dict[str, FunctionNode] = field(default_factory=dict[str, FunctionNode])
    classes: dict[str, ast.ClassDef] = field(default_factory=dict[str, ast.ClassDef])

    @property
    def package(self) -> str:
        return self.name if self.is_package else self.name.rpartition(".")[0]


@dataclass(frozen=True)
class Symbol:
    """A module-level definition: a value, function, class, or a module itself."""

    kind: str
    module: Module
    name: str
    node: ast.AST | None = None


# A parameter or attribute type the reach walk cares about: the name of an application
# service class, or the API class of a handler whose methods are followed.
Type = str | Symbol


@dataclass
class Expansion:
    expr: ast.expr
    functions: dict[int, Symbol]
    classes: dict[int, Symbol]


@dataclass
class Admission:
    """What a route's dependencies say about the credential that reaches it."""

    capabilities: set[str] = field(default_factory=set[str])
    admits_token: bool = False
    browser_only: bool = False


@dataclass(frozen=True)
class Route:
    module: Module
    function: FunctionNode
    registration: Module
    router: ast.expr
    dependencies: ast.expr | None

    @property
    def label(self) -> str:
        return f"{self.module.name}::{self.function.name}"


@dataclass
class Report:
    mismatches: list[str] = field(default_factory=list[str])
    unclassified: list[str] = field(default_factory=list[str])
    blind_spots: list[str] = field(default_factory=list[str])
    edges: dict[str, list[set[str]]] = field(default_factory=dict[str, list[set[str]]])
    feature_checks: dict[str, list[set[str]]] = field(
        default_factory=dict[str, list[set[str]]]
    )


def _top_level(statements: Iterable[ast.stmt]) -> Iterator[ast.stmt]:
    """Module statements, including those under `if TYPE_CHECKING:` and `try:`."""

    for statement in statements:
        if isinstance(statement, ast.If):
            yield from _top_level(statement.body)
            yield from _top_level(statement.orelse)
        elif isinstance(statement, ast.Try):
            for block in (statement.body, statement.orelse, statement.finalbody):
                yield from _top_level(block)
            for handler in statement.handlers:
                yield from _top_level(handler.body)
        else:
            yield statement


def _absolute_import(module_name: str, is_package: bool, node: ast.ImportFrom) -> str:
    if node.level == 0:
        return node.module or ""
    package = module_name if is_package else module_name.rpartition(".")[0]
    parts = package.split(".")
    if node.level > 1:
        parts = parts[: -(node.level - 1)]
    if node.module:
        parts.append(node.module)
    return ".".join(parts)


def _parse_module(name: str, path: Path, is_package: bool) -> Module:
    module = Module(name, path, ast.parse(path.read_text()), is_package)
    for statement in _top_level(module.tree.body):
        if isinstance(statement, ast.Import):
            for alias in statement.names:
                if alias.asname:
                    module.imports[alias.asname] = (alias.name, None)
                else:
                    head = alias.name.split(".")[0]
                    module.imports[head] = (head, None)
        elif isinstance(statement, ast.ImportFrom):
            base = _absolute_import(name, is_package, statement)
            for alias in statement.names:
                if alias.name != "*":
                    module.imports[alias.asname or alias.name] = (base, alias.name)
        elif isinstance(statement, ast.Assign):
            for target in statement.targets:
                if isinstance(target, ast.Name):
                    module.values[target.id] = statement.value
        elif isinstance(statement, ast.AnnAssign):
            if isinstance(statement.target, ast.Name) and statement.value is not None:
                module.values[statement.target.id] = statement.value
        elif isinstance(statement, ast.TypeAlias):
            module.values[statement.name.id] = statement.value
        elif isinstance(statement, (ast.AsyncFunctionDef, ast.FunctionDef)):
            module.functions[statement.name] = statement
        elif isinstance(statement, ast.ClassDef):
            module.classes[statement.name] = statement
    return module


def _modules(root: Path, prefix: str = "") -> dict[str, Module]:
    modules: dict[str, Module] = {}
    for path in sorted(root.rglob("*.py")):
        parts = path.relative_to(root).with_suffix("").parts
        is_package = parts[-1] == "__init__"
        if is_package:
            parts = parts[:-1]
        name = prefix + ".".join(parts)
        modules[name] = _parse_module(name, path, is_package)
    return modules


def _parameters(function: FunctionNode) -> list[ast.arg]:
    return [*function.args.posonlyargs, *function.args.args, *function.args.kwonlyargs]


def _parameter_expressions(function: FunctionNode) -> list[ast.expr]:
    """Annotations and defaults: FastAPI reads dependencies from either."""

    expressions = [
        argument.annotation
        for argument in _parameters(function)
        if argument.annotation is not None
    ]
    expressions.extend(
        default
        for default in function.args.defaults
        if not isinstance(default, ast.Constant)
    )
    expressions.extend(
        default
        for default in function.args.kw_defaults
        if default is not None and not isinstance(default, ast.Constant)
    )
    return expressions


def _methods(module_class: ast.ClassDef) -> dict[str, FunctionNode]:
    return {
        node.name: node
        for node in module_class.body
        if isinstance(node, (ast.AsyncFunctionDef, ast.FunctionDef))
    }


def _callee_name(node: ast.Call) -> str | None:
    callee = node.func
    if isinstance(callee, ast.Attribute):
        return callee.attr
    if isinstance(callee, ast.Name):
        return callee.id
    return None


def _keyword(call: ast.Call, name: str) -> ast.expr | None:
    for keyword in call.keywords:
        if keyword.arg == name:
            return keyword.value
    return None


def _dependency_calls(node: ast.expr) -> Iterator[ast.Call]:
    """Only FastAPI dependency positions count, never unrelated field metadata."""
    if isinstance(node, ast.Call):
        yield node
    elif isinstance(node, (ast.List, ast.Tuple)):
        for item in node.elts:
            yield from _dependency_calls(item)
    elif isinstance(node, ast.Subscript) and _head_name(node.value) == "Annotated":
        if isinstance(node.slice, ast.Tuple):
            for item in node.slice.elts:
                yield from _dependency_calls(item)


def _checked_capabilities(function: ast.AST) -> set[str]:
    """Capabilities named at a call that checks the caller for them."""

    capabilities: set[str] = set()
    for node in ast.walk(function):
        if isinstance(node, ast.Call) and _callee_name(node) in CHECK_CALLS:
            for argument in list(node.args) + [kw.value for kw in node.keywords]:
                capabilities.update(CAPABILITY_LITERAL.findall(ast.unparse(argument)))
    return capabilities


def _application_classes(application_root: Path) -> list[tuple[ast.ClassDef, Path]]:
    found: list[tuple[ast.ClassDef, Path]] = []
    for path in sorted(application_root.rglob("*.py")):
        for node in ast.parse(path.read_text()).body:
            if isinstance(node, ast.ClassDef):
                found.append((node, path))
    return found


def _service_requirements(application_root: Path) -> dict[str, set[str]]:
    """`Class.method` to the capabilities that method asks the caller to hold."""

    index = SourceIndex(application_root, set(), prefix="grafy_core.application.")
    requirements: dict[str, set[str]] = {}
    for module in index.modules.values():
        for name, cls in module.classes.items():
            owner = Symbol("class", module, name, cls)
            attributes = frozenset(index.attribute_types(owner).items())
            for method in _methods(cls).values():
                entry = _Visit(module, method, owner, frozenset(), attributes)
                checks = _Reach(index, entry).checks
                if checks:
                    requirements[f"{name}.{method.name}"] = checks
    return requirements


def _multi_workspace_sites(application_root: Path) -> set[str]:
    """Service methods that authorize a capability against a workspace they choose."""

    sites: set[str] = set()
    for module_class, _ in _application_classes(application_root):
        for method in _methods(module_class).values():
            for node in ast.walk(method):
                if (
                    isinstance(node, ast.Call)
                    and _callee_name(node) in MULTI_WORKSPACE_CHECKS
                    and CAPABILITY_LITERAL.findall(ast.unparse(node))
                ):
                    sites.add(f"{module_class.name}.{method.name}")
    return sites


def _is_none(node: ast.expr) -> bool:
    return isinstance(node, ast.Constant) and node.value is None


def _head_name(node: ast.expr) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def _base_type(node: ast.expr) -> ast.expr:
    """`Annotated[T, ...]`, `T | None` and `Optional[T]` to `T`."""

    while True:
        if isinstance(node, ast.Subscript) and _head_name(node.value) == "Annotated":
            node = (
                node.slice.elts[0] if isinstance(node.slice, ast.Tuple) else node.slice
            )
        elif isinstance(node, ast.Subscript) and _head_name(node.value) == "Optional":
            node = node.slice
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
            node = node.right if _is_none(node.left) else node.left
        else:
            return node


class SourceIndex:
    """The API source as modules, with imports and module-level aliases resolvable."""

    def __init__(
        self, api_root: Path, service_classes: set[str], *, prefix: str = ""
    ) -> None:
        self.api_root = api_root
        self.modules = _modules(api_root, prefix)
        self.application = bool(prefix)
        self.service_classes = service_classes
        self._attribute_types: dict[int, dict[str, Type]] = {}

    def lookup(self, module: Module, name: str, depth: int = 0) -> Symbol | None:
        if depth > MAX_ALIAS_DEPTH:
            return None
        if name in module.values:
            return Symbol("value", module, name, module.values[name])
        if name in module.functions:
            return Symbol("function", module, name, module.functions[name])
        if name in module.classes:
            return Symbol("class", module, name, module.classes[name])
        if name not in module.imports:
            return None
        target, attribute = module.imports[name]
        if attribute is None:
            return self._module_symbol(target)
        source = self.modules.get(target)
        if source is not None:
            found = self.lookup(source, attribute, depth + 1)
            if found is not None:
                return found
        return self._module_symbol(f"{target}.{attribute}")

    def _module_symbol(self, name: str) -> Symbol | None:
        module = self.modules.get(name)
        return Symbol("module", module, name) if module is not None else None

    def resolve(self, module: Module, node: ast.expr) -> Symbol | None:
        if isinstance(node, ast.Name):
            return self.lookup(module, node.id)
        if isinstance(node, ast.Attribute):
            owner = self.resolve(module, node.value)
            if owner is not None and owner.kind == "module":
                return self.lookup(owner.module, node.attr)
        return None

    def expand(self, module: Module, node: ast.expr, depth: int = 0) -> Expansion:
        """`node` with every module-level alias it names replaced by its value."""

        index = self
        functions: dict[int, Symbol] = {}
        classes: dict[int, Symbol] = {}

        class Expander(ast.NodeTransformer):
            def _replace(self, current: ast.Name | ast.Attribute) -> ast.AST:
                symbol = index.resolve(module, current)
                if symbol is None:
                    return self.generic_visit(current)
                if symbol.kind == "value" and isinstance(symbol.node, ast.expr):
                    if depth >= MAX_ALIAS_DEPTH:
                        return current
                    inner = index.expand(symbol.module, symbol.node, depth + 1)
                    functions.update(inner.functions)
                    classes.update(inner.classes)
                    return inner.expr
                if symbol.kind not in {"function", "class"}:
                    return current
                replacement = ast.Name(id=symbol.name, ctx=ast.Load())
                if symbol.kind == "function":
                    functions[id(replacement)] = symbol
                else:
                    classes[id(replacement)] = symbol
                return replacement

            def visit_Name(self, node: ast.Name) -> ast.AST:
                return self._replace(node)

            def visit_Attribute(self, node: ast.Attribute) -> ast.AST:
                return self._replace(node)

        source = node
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            try:
                source = ast.parse(node.value, mode="eval").body
            except SyntaxError:
                source = node
        expanded = Expander().visit(copy.deepcopy(source))
        assert isinstance(expanded, ast.expr)
        return Expansion(expanded, functions, classes)

    def type_of(self, module: Module, annotation: ast.expr) -> Type | None:
        expansion = self.expand(module, annotation)
        base = _base_type(expansion.expr)
        if id(base) in expansion.classes:
            return expansion.classes[id(base)]
        name = _head_name(base)
        if name in self.service_classes:
            return name
        return None

    def admit(
        self,
        module: Module,
        node: ast.expr,
        admission: Admission,
        seen: set[int] | None = None,
    ) -> None:
        """Fold what a dependency expression declares into `admission`."""

        seen = set() if seen is None else seen
        expansion = self.expand(module, node)
        for call in _dependency_calls(expansion.expr):
            name = _callee_name(call)
            if name in {
                CAPABILITY_DEPENDENCY,
                "require_workspace_capability_dependency",
            }:
                admission.admits_token = True
                argument = call.args[0] if call.args else _keyword(call, "capability")
                if (
                    isinstance(argument, ast.Attribute)
                    and _head_name(argument.value) == "WorkspaceCapability"
                ):
                    admission.capabilities.add(argument.attr)
                continue
            if name not in {"Depends", "Security"}:
                continue
            dependency = call.args[0] if call.args else _keyword(call, "dependency")
            symbol = expansion.functions.get(id(dependency))
            if symbol is None:
                continue
            if symbol.name in BROWSER_ACTOR_DEPENDENCIES:
                admission.browser_only = True
            if id(symbol.node) in seen or not isinstance(
                symbol.node, (ast.AsyncFunctionDef, ast.FunctionDef)
            ):
                continue
            seen.add(id(symbol.node))
            for expression in _parameter_expressions(symbol.node):
                self.admit(symbol.module, expression, admission, seen)

    def attribute_types(self, owner: Symbol) -> dict[str, Type]:
        """`self.<name>` types a handler class gets from annotations and `__init__`."""

        assert isinstance(owner.node, ast.ClassDef)
        cached = self._attribute_types.get(id(owner.node))
        if cached is not None:
            return cached
        types: dict[str, Type] = {}
        for statement in owner.node.body:
            if isinstance(statement, ast.AnnAssign) and isinstance(
                statement.target, ast.Name
            ):
                found = self.type_of(owner.module, statement.annotation)
                if found is not None:
                    types[statement.target.id] = found
        initializer = _methods(owner.node).get("__init__")
        if initializer is not None:
            parameters = self.parameter_types(owner.module, initializer)
            types.update(_self_assignments(initializer, parameters, self, owner.module))
        self._attribute_types[id(owner.node)] = types
        return types

    def parameter_types(
        self, module: Module, function: FunctionNode
    ) -> dict[str, Type]:
        types: dict[str, Type] = {}
        for argument in _parameters(function):
            if argument.annotation is None:
                continue
            found = self.type_of(module, argument.annotation)
            if found is not None:
                types[argument.arg] = found
        return types


def _self_assignments(
    initializer: FunctionNode,
    parameters: dict[str, Type],
    index: SourceIndex,
    module: Module,
) -> dict[str, Type]:
    types: dict[str, Type] = {}
    for node in ast.walk(initializer):
        if not isinstance(node, (ast.Assign, ast.AnnAssign)):
            continue
        found: Type | None = None
        # A facade can construct a handler directly on self, e.g.
        # self._submit = SubmitDecisions(reader, writer).
        if isinstance(node.value, ast.Call):
            owner = index.resolve(module, node.value.func)
            if owner is not None and owner.kind == "class":
                found = owner
        if found is None and isinstance(node, ast.AnnAssign):
            found = index.type_of(module, node.annotation)
        if found is None and isinstance(node.value, ast.Name):
            found = parameters.get(node.value.id)
        if found is None:
            continue
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        for target in targets:
            if _is_self_attribute(target):
                assert isinstance(target, ast.Attribute)
                types[target.attr] = found
    return types


def _is_self_attribute(node: ast.expr) -> bool:
    return (
        isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "self"
    )


@dataclass(frozen=True)
class _Visit:
    module: Module
    function: FunctionNode
    owner: Symbol | None
    bound: frozenset[tuple[str, Type]]
    attributes: frozenset[tuple[str, Type]]


def _bind(
    call: ast.Call,
    function: FunctionNode,
    skip_self: bool,
    type_of: dict[str, Type],
    attributes: dict[str, Type],
) -> frozenset[tuple[str, Type]]:
    """Callee parameters that receive a value whose type the caller knows."""

    def known(argument: ast.expr) -> Type | None:
        if isinstance(argument, ast.Name):
            return type_of.get(argument.id)
        if _is_self_attribute(argument):
            assert isinstance(argument, ast.Attribute)
            return attributes.get(argument.attr)
        return None

    positional = [*function.args.posonlyargs, *function.args.args]
    if skip_self:
        positional = positional[1:]
    bound: dict[str, Type] = {}
    for parameter, argument in zip(positional, call.args, strict=False):
        found = known(argument)
        if found is not None:
            bound[parameter.arg] = found
    names = {parameter.arg for parameter in _parameters(function)}
    for keyword in call.keywords:
        if keyword.arg in names:
            found = known(keyword.value)
            if found is not None:
                bound[keyword.arg] = found
    return frozenset(bound.items())


def _class_method(owner: Symbol, name: str) -> FunctionNode | None:
    assert isinstance(owner.node, ast.ClassDef)
    return _methods(owner.node).get(name)


class _Reach:
    """Core calls and feature role checks reachable from a route."""

    def __init__(self, index: SourceIndex, entry: _Visit) -> None:
        self.index = index
        self.calls: set[str] = set()
        self.checks: set[str] = set()
        self._pending = [entry]
        self._visited: set[
            tuple[int, frozenset[tuple[str, Type]], frozenset[tuple[str, Type]]]
        ] = set()
        while self._pending:
            self._visit(self._pending.pop())

    def _visit(self, visit: _Visit) -> None:
        key = (id(visit.function), visit.bound, visit.attributes)
        if key in self._visited:
            return
        self._visited.add(key)
        if self.index.application or _is_under(
            visit.module, self.index.api_root / FEATURES
        ):
            # A role check imposes a requirement. Only a route dependency
            # can establish the corresponding token scope.
            self.checks.update(_checked_capabilities(visit.function))
        local = self.index.parameter_types(visit.module, visit.function)
        local |= dict(visit.bound)
        attributes = dict(visit.attributes)
        instances: dict[str, list[tuple[Symbol, ast.Call]]] = {}
        for statement in ast.walk(visit.function):
            if not isinstance(statement, (ast.Assign, ast.AnnAssign)):
                continue
            construction = statement.value
            if not isinstance(construction, ast.Call):
                continue
            owner = self.index.resolve(visit.module, construction.func)
            if owner is None or owner.kind != "class":
                continue
            targets = (
                statement.targets
                if isinstance(statement, ast.Assign)
                else [statement.target]
            )
            for target in targets:
                if isinstance(target, ast.Name):
                    instances.setdefault(target.id, []).append((owner, construction))
        for node in ast.walk(visit.function):
            if isinstance(node, ast.Call):
                self._call(visit, node, local, attributes, instances)

    def _call(
        self,
        visit: _Visit,
        call: ast.Call,
        local: dict[str, Type],
        attributes: dict[str, Type],
        instances: dict[str, list[tuple[Symbol, ast.Call]]],
    ) -> None:
        callee = call.func
        if isinstance(callee, ast.Attribute):
            receiver = callee.value
            receiver_type: Type | None = None
            if isinstance(receiver, ast.Name) and receiver.id != "self":
                for owner, construction in instances.get(receiver.id, []):
                    built_attributes = self._built_attributes(
                        owner, construction, local, attributes
                    )
                    self._method(
                        owner, callee.attr, call, built_attributes, local, attributes
                    )
                receiver_type = local.get(receiver.id)
            elif _is_self_attribute(receiver):
                assert isinstance(receiver, ast.Attribute)
                receiver_type = attributes.get(receiver.attr)
            elif isinstance(receiver, ast.Name) and receiver.id == "self":
                if visit.owner is not None:
                    self._method(
                        visit.owner, callee.attr, call, attributes, local, attributes
                    )
                return
            elif isinstance(receiver, ast.Call):
                built = self.index.resolve(visit.module, receiver.func)
                if built is not None and built.kind == "class":
                    built_attributes = self._built_attributes(
                        built, receiver, local, attributes
                    )
                    self._method(
                        built, callee.attr, call, built_attributes, local, attributes
                    )
                    return
            if isinstance(receiver_type, str):
                self.calls.add(f"{receiver_type}.{callee.attr}")
                return
            if isinstance(receiver_type, Symbol):
                owner_attributes = self.index.attribute_types(receiver_type)
                self._method(
                    receiver_type,
                    callee.attr,
                    call,
                    owner_attributes,
                    local,
                    attributes,
                )
                return
        target = self.index.resolve(visit.module, callee)
        if target is None or target.kind != "function":
            return
        assert isinstance(target.node, (ast.AsyncFunctionDef, ast.FunctionDef))
        bound = _bind(call, target.node, False, local, attributes)
        self._pending.append(
            _Visit(target.module, target.node, None, bound, frozenset())
        )

    def _built_attributes(
        self,
        built: Symbol,
        construction: ast.Call,
        local: dict[str, Type],
        attributes: dict[str, Type],
    ) -> dict[str, Type]:
        """A handler built inline also learns its attributes from the constructor call."""

        types = dict(self.index.attribute_types(built))
        initializer = _class_method(built, "__init__")
        if initializer is None:
            return types
        given = dict(_bind(construction, initializer, True, local, attributes))
        parameters = self.index.parameter_types(built.module, initializer) | given
        return types | _self_assignments(
            initializer, parameters, self.index, built.module
        )

    def _method(
        self,
        owner: Symbol,
        name: str,
        call: ast.Call,
        owner_attributes: dict[str, Type],
        local: dict[str, Type],
        attributes: dict[str, Type],
    ) -> None:
        method = _class_method(owner, name)
        if method is None:
            return
        bound = _bind(call, method, True, local, attributes)
        self._pending.append(
            _Visit(
                owner.module, method, owner, bound, frozenset(owner_attributes.items())
            )
        )


def _is_route_decorator(decorator: ast.expr) -> bool:
    return (
        isinstance(decorator, ast.Call)
        and isinstance(decorator.func, ast.Attribute)
        and decorator.func.attr in ROUTE_DECORATORS
    )


def _registered_routes(index: SourceIndex, module: Module) -> list[Route]:
    """Routes a module registers: decorated functions and `add_api_route` endpoints."""

    routes: list[Route] = []
    for function in module.functions.values():
        for decorator in function.decorator_list:
            if _is_route_decorator(decorator):
                assert isinstance(decorator, ast.Call)
                assert isinstance(decorator.func, ast.Attribute)
                routes.append(
                    Route(
                        module,
                        function,
                        module,
                        decorator.func.value,
                        _keyword(decorator, "dependencies"),
                    )
                )
    for node in ast.walk(module.tree):
        if not (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr in ROUTE_REGISTRATIONS
        ):
            continue
        endpoint = node.args[1] if len(node.args) > 1 else _keyword(node, "endpoint")
        target = index.resolve(module, endpoint) if endpoint is not None else None
        if target is None or not isinstance(
            target.node, (ast.AsyncFunctionDef, ast.FunctionDef)
        ):
            continue
        routes.append(
            Route(
                target.module,
                target.node,
                module,
                node.func.value,
                _keyword(node, "dependencies"),
            )
        )
    return routes


def _includes(module: Module) -> list[ast.Call]:
    return [
        node
        for node in ast.walk(module.tree)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "include_router"
        and node.args
    ]


RouterKey = tuple[str, str]
Dependencies = list[tuple[Module, ast.expr]]


class Routers:
    """Router-level dependencies, through `APIRouter(...)` and `include_router(...)`."""

    def __init__(self, index: SourceIndex) -> None:
        self.index = index
        self.routers: dict[RouterKey, Symbol] = {}
        self.parents: dict[RouterKey, list[tuple[RouterKey | None, Dependencies]]] = {}
        self.mounting: set[RouterKey] = set()
        for module in index.modules.values():
            for call in _includes(module):
                child = self.router(module, call.args[0])
                if child is None:
                    continue
                assert isinstance(call.func, ast.Attribute)
                parent = self.router(module, call.func.value)
                if parent is not None:
                    self.mounting.add(parent)
                dependencies = _keyword(call, "dependencies")
                own: Dependencies = (
                    [(module, dependencies)] if dependencies is not None else []
                )
                self.parents.setdefault(child, []).append((parent, own))

    def router(self, module: Module, node: ast.expr) -> RouterKey | None:
        symbol = self.index.resolve(module, node)
        if symbol is None or symbol.kind != "value":
            return None
        key = (symbol.module.name, symbol.name)
        self.routers[key] = symbol
        return key

    def included_modules(self, module: Module) -> set[str]:
        found: set[str] = set()
        for call in _includes(module):
            child = self.router(module, call.args[0])
            if child is not None:
                found.add(child[0])
        return found

    def paths(self, key: RouterKey, seen: frozenset[RouterKey]) -> list[Dependencies]:
        """Each way a router is mounted, as the dependencies that way stacks up."""

        own: Dependencies = []
        symbol = self.routers.get(key)
        if symbol is not None and isinstance(symbol.node, ast.Call):
            dependencies = _keyword(symbol.node, "dependencies")
            if dependencies is not None:
                own.append((symbol.module, dependencies))
        mounts = [
            (parent, include)
            for parent, include in self.parents.get(key, [])
            if parent not in seen
        ]
        if not mounts:
            return [own]
        found: list[Dependencies] = []
        for parent, include in mounts:
            above: list[Dependencies] = (
                [[]] if parent is None else self.paths(parent, seen | {key})
            )
            found.extend(own + include + path for path in above)
        return found


def _admission(index: SourceIndex, routers: Routers, route: Route) -> Admission:
    base = Admission()
    for expression in _parameter_expressions(route.function):
        index.admit(route.module, expression, base)
    if route.dependencies is not None:
        index.admit(route.registration, route.dependencies, base)
    key = routers.router(route.registration, route.router)
    paths: list[Dependencies] = (
        routers.paths(key, frozenset()) if key is not None else [[]]
    )
    admissions: list[Admission] = []
    for path in paths:
        admission = Admission(
            set(base.capabilities), base.admits_token, base.browser_only
        )
        for module, expression in path:
            index.admit(module, expression, admission)
        admissions.append(admission)
    common = set(admissions[0].capabilities)
    for admission in admissions[1:]:
        common &= admission.capabilities
    return Admission(
        common,
        any(admission.admits_token for admission in admissions),
        all(admission.browser_only for admission in admissions),
    )


def _is_under(module: Module, root: Path) -> bool:
    return module.path.is_relative_to(root)


def _is_feature_router(module: Module, features: Path) -> bool:
    if not _is_under(module, features):
        return False
    relative = module.path.relative_to(features)
    return module.path.name == "router.py" or bool(
        ROUTER_PACKAGES & set(relative.parent.parts)
    )


def _is_named_router(module: Module) -> bool:
    """`router.py`, or the `__init__` of a `router` package: the slice's entry point."""

    if module.path.name == "router.py":
        return True
    return module.is_package and module.name.rpartition(".")[2] == "router"


def _defined_routers(module: Module) -> list[str]:
    return [
        name
        for name, value in module.values.items()
        if isinstance(value, ast.Call) and _head_name(value.func) == "APIRouter"
    ]


def _scan(index: SourceIndex, routers: Routers, report: Report) -> list[Route]:
    """Every route the guard reads, with each way the scan could be empty reported."""

    legacy = index.api_root / LEGACY_ROUTES
    features = index.api_root / FEATURES
    legacy_modules = [m for m in index.modules.values() if _is_under(m, legacy)]
    feature_routers = [
        m for m in index.modules.values() if _is_feature_router(m, features)
    ]
    scanned: dict[str, Module] = {m.name: m for m in legacy_modules + feature_routers}
    for name in APPLICATION_MODULES:
        if name in index.modules:
            scanned[name] = index.modules[name]
    frontier = list(feature_routers)
    while frontier:
        for name in routers.included_modules(frontier.pop()):
            included = index.modules.get(name)
            if included is not None and name not in scanned:
                scanned[name] = included
                frontier.append(included)

    routes: list[Route] = []
    for module in scanned.values():
        routes.extend(_registered_routes(index, module))

    if legacy.exists() and not any(_is_under(r.registration, legacy) for r in routes):
        report.blind_spots.append(
            f"{LEGACY_ROUTES} exists but no route was read from it; the route pattern "
            "has stopped matching how its routes are declared"
        )
    for module in feature_routers:
        if not _is_named_router(module):
            continue
        if not _registered_routes(index, module) and not _includes(module):
            report.blind_spots.append(
                f"{module.name} is a feature router module but neither registers a "
                "route this file recognises nor includes a router"
            )
    serving = {routers.router(route.registration, route.router) for route in routes}
    for module in scanned.values():
        for name in _defined_routers(module):
            if (module.name, name) not in serving | routers.mounting:
                report.blind_spots.append(
                    f"{module.name}.{name} is an APIRouter with no route this file "
                    "recognises and no router included into it"
                )
    for module in index.modules.values():
        if module.name not in scanned and _registered_routes(index, module):
            report.blind_spots.append(
                f"{module.name} defines routes outside {LEGACY_ROUTES}, "
                f"{', '.join(APPLICATION_MODULES)} and the feature router modules, so no "
                "capability declaration there is checked; move them into a router "
                "module or include its router from one"
            )
    if not routes:
        report.blind_spots.append("no route was read at all")
    return routes


def _analyse(api_root: Path, application_root: Path) -> Report:
    report = Report()
    requirements = _service_requirements(application_root)
    if not requirements:
        report.blind_spots.append("no service-layer authorization left to check")
    service_classes = {cls.name for cls, _ in _application_classes(application_root)}
    index = SourceIndex(api_root, service_classes)
    routers = Routers(index)

    for route in _scan(index, routers, report):
        reach = _Reach(
            index, _Visit(route.module, route.function, None, frozenset(), frozenset())
        )
        calls = reach.calls
        wanted = {call: requirements[call] for call in calls if requirements.get(call)}
        report.edges.setdefault(route.function.name, []).append(set(wanted))
        report.feature_checks.setdefault(route.function.name, []).append(reach.checks)
        if not wanted and not reach.checks:
            continue
        admission = _admission(index, routers, route)
        declared = admission.capabilities
        if not admission.admits_token and not admission.browser_only:
            report.unclassified.append(
                f"{route.label} reaches an authorizing service but declares no "
                f"{CAPABILITY_DEPENDENCY} and resolves no browser actor, so this file "
                "cannot tell whether a scoped token can reach it"
            )
            continue
        if not admission.admits_token:
            continue
        required = {capability for caps in wanted.values() for capability in caps}
        required.update(reach.checks)
        if not required <= declared:
            report.mismatches.append(
                f"{route.label} calls a service that authorizes "
                f"{sorted(required - declared)}, which the route does not require; it "
                f"declares {sorted(declared)} and a token scoped to exactly that would "
                "pass the route and be re-checked against the role alone"
            )
    return report


def _anchor_failures(
    observed: dict[str, list[set[str]]], anchors: dict[str, set[str]]
) -> list[str]:
    failures: list[str] = []
    for route_name, expected in anchors.items():
        resolved = observed.get(route_name, [])
        if not resolved:
            failures.append(f"no route named {route_name} was read")
        for edges in resolved:
            if not expected <= edges:
                failures.append(
                    f"{route_name} no longer resolves through {sorted(expected)}; the "
                    f"capability rule sees only {sorted(edges)} and has stopped "
                    "checking what it was written to check"
                )
    return failures


def test_service_authorizations_are_declared_by_the_routes_above_them() -> None:
    report = _analyse(API_SOURCE_ROOT, APPLICATION_ROOT)

    assert report.blind_spots == []
    assert report.unclassified == []
    assert report.mismatches == []
    assert _anchor_failures(report.edges, ANCHOR_EDGES) == []
    assert _anchor_failures(report.feature_checks, ANCHOR_FEATURE_CHECKS) == []


def test_multi_workspace_authorizations_stay_limited_to_the_reviewed_sites() -> None:
    """A capability checked against a workspace the route did not name cannot be covered.

    The copy route checks VIEW_PROJECT for the token's Workspace; its service also
    checks the source Workspace. A PAT is bound to one Workspace, while browser
    credentials are authorized against both Workspaces by the service. Any new
    multi-Workspace authorization requires a separate review.
    """

    assert _multi_workspace_sites(APPLICATION_ROOT) == KNOWN_MULTI_WORKSPACE_SITES


# Regression tests: the analysis run on small source trees, one shape each.

SERVICE = """
class ProjectService:
    async def restore(self, access, revision):
        access.require(WorkspaceCapability.CHECKPOINT_PROJECT)

    async def read(self, access):
        access.require(WorkspaceCapability.VIEW_PROJECT)
"""

DEPENDENCIES = """
from typing import Annotated
from fastapi import Depends
from grafy_core.application.projects import ProjectService

def project_service(): ...

ProjectDependency = Annotated[ProjectService, Depends(project_service)]
"""

AUTH = """
from typing import Annotated
from fastapi import Depends

async def browser_actor(request): ...

async def operator_actor(actor: Annotated[object, Depends(browser_actor)]): ...

def require_workspace_capability_dependency(capability):
    return Depends(capability)

def require_workspace_capability(capability):
    return Annotated[object, require_workspace_capability_dependency(capability)]
"""

LEGACY_ROUTE = """
from fastapi import APIRouter
from grafy_api.auth import require_workspace_capability
from grafy_api.deps import ProjectDependency

router = APIRouter()

@router.get("/legacy")
async def legacy_read(
    projects: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
):
    return await projects.read(access)
"""


def _tree(root: Path, files: dict[str, str]) -> tuple[Path, Path]:
    """Write an API tree and an application tree; return their roots."""

    api_root = root / "api"
    application_root = root / "application"
    sources = {
        "application/projects.py": SERVICE,
        "api/grafy_api/__init__.py": "",
        "api/grafy_api/auth.py": AUTH,
        "api/grafy_api/deps.py": DEPENDENCIES,
        "api/grafy_api/v1/routes/legacy.py": LEGACY_ROUTE,
        **files,
    }
    for relative, text in sources.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(text))
    return api_root, application_root


def _report(tmp_path: Path, files: dict[str, str]) -> Report:
    return _analyse(*_tree(tmp_path, files))


def test_the_minimal_tree_is_clean_and_reads_the_legacy_route(tmp_path: Path) -> None:
    report = _report(tmp_path, {})

    assert report.blind_spots == report.mismatches == report.unclassified == []
    assert report.edges["legacy_read"] == [{"ProjectService.read"}]


def test_a_legacy_route_declaring_less_than_its_service_is_reported(
    tmp_path: Path,
) -> None:
    narrower = LEGACY_ROUTE.replace(
        "projects.read(access)", "projects.restore(access, 1)"
    )

    report = _report(tmp_path, {"api/grafy_api/v1/routes/legacy.py": narrower})

    assert len(report.mismatches) == 1
    assert "legacy_read" in report.mismatches[0]
    assert "CHECKPOINT_PROJECT" in report.mismatches[0]


FEATURE_ALIASES = """
from typing import Annotated
from grafy_api.auth import require_workspace_capability_dependency as needs

CAPABILITY = WorkspaceCapability.{capability}
type Checkpoint = Annotated[object, needs(CAPABILITY)]
CheckpointAccess = Checkpoint
"""

FEATURE_ROUTER = """
from fastapi import APIRouter
from ...deps import ProjectDependency as Projects
from .dependencies import CheckpointAccess

router = APIRouter()

@router.post("/restore")
async def restore_checkpoint(projects: Projects, access: CheckpointAccess):
    return await projects.restore(access, 1)
"""


def test_feature_routes_resolve_annotated_aliases_across_modules(
    tmp_path: Path,
) -> None:
    def files(capability: str) -> dict[str, str]:
        return {
            "api/grafy_api/features/projects/dependencies.py": FEATURE_ALIASES.format(
                capability=capability
            ),
            "api/grafy_api/features/projects/router.py": FEATURE_ROUTER,
        }

    declared = _report(tmp_path / "declared", files("CHECKPOINT_PROJECT"))
    narrower = _report(tmp_path / "narrower", files("EDIT_PROJECT"))

    assert declared.blind_spots == declared.mismatches == declared.unclassified == []
    assert declared.edges["restore_checkpoint"] == [{"ProjectService.restore"}]
    assert [m.split(" ")[0] for m in narrower.mismatches] == [
        "grafy_api.features.projects.router::restore_checkpoint"
    ]


SPLIT_PARENT = """
from fastapi import APIRouter
from grafy_api.auth import require_workspace_capability_dependency
from .routes import checkpoints

router = APIRouter(
    dependencies=[require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT)]
)
router.include_router(
    checkpoints.router,
    dependencies=[
        require_workspace_capability_dependency(WorkspaceCapability.{include})
    ],
)
"""

SPLIT_CHILD = """
from fastapi import APIRouter
from grafy_api.deps import ProjectDependency

router = APIRouter()

@router.post("/restore")
async def restore_split(projects: ProjectDependency, access):
    return await projects.restore(access, 1)
"""


def test_split_routes_inherit_router_and_include_dependencies(tmp_path: Path) -> None:
    def files(include: str) -> dict[str, str]:
        return {
            "api/grafy_api/features/projects/router.py": SPLIT_PARENT.format(
                include=include
            ),
            "api/grafy_api/features/projects/routes/__init__.py": "",
            "api/grafy_api/features/projects/routes/checkpoints.py": SPLIT_CHILD,
        }

    declared = _report(tmp_path / "declared", files("CHECKPOINT_PROJECT"))
    narrower = _report(tmp_path / "narrower", files("EDIT_PROJECT"))

    assert declared.blind_spots == declared.mismatches == declared.unclassified == []
    assert declared.edges["restore_split"] == [{"ProjectService.restore"}]
    assert len(narrower.mismatches) == 1
    assert "['CHECKPOINT_PROJECT']" in narrower.mismatches[0]
    assert "'EDIT_PROJECT', 'VIEW_PROJECT'" in narrower.mismatches[0]


def test_a_router_mounted_twice_declares_only_what_both_mounts_declare(
    tmp_path: Path,
) -> None:
    second_mount = SPLIT_PARENT.format(include="CHECKPOINT_PROJECT") + (
        "\nbare = APIRouter()\nbare.include_router(checkpoints.router)\n"
    )

    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/router.py": second_mount,
            "api/grafy_api/features/projects/routes/__init__.py": "",
            "api/grafy_api/features/projects/routes/checkpoints.py": SPLIT_CHILD,
        },
    )

    assert len(report.mismatches) == 1
    assert "restore_split" in report.mismatches[0]


DECORATOR_DEPENDENCIES = """
from fastapi import APIRouter
from grafy_api.auth import require_workspace_capability_dependency
from grafy_api.deps import ProjectDependency

router = APIRouter()

@router.post(
    "/restore",
    dependencies=[
        require_workspace_capability_dependency(WorkspaceCapability.CHECKPOINT_PROJECT)
    ],
)
async def restore_decorated(projects: ProjectDependency, access):
    return await projects.restore(access, 1)
"""


def test_decorator_dependencies_count_as_declarations(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {"api/grafy_api/features/projects/router.py": DECORATOR_DEPENDENCIES},
    )

    assert report.blind_spots == report.mismatches == report.unclassified == []
    assert report.edges["restore_decorated"] == [{"ProjectService.restore"}]


HANDLER_ROUTER = """
from typing import Annotated
from fastapi import APIRouter, Depends
from grafy_api.auth import require_workspace_capability
from grafy_api.deps import ProjectDependency
from . import handler
from .handler import RestoreHandler, restore_with

router = APIRouter()
Edit = require_workspace_capability(WorkspaceCapability.EDIT_PROJECT)

@router.post("/function")
async def through_module_function(projects: ProjectDependency, access: Edit):
    return await handler.restore(projects, access)

@router.post("/imported")
async def through_imported_function(projects: ProjectDependency, access: Edit):
    return await restore_with(projects=projects, access=access)

@router.post("/injected")
async def through_injected_handler(
    restorer: Annotated[RestoreHandler, Depends(RestoreHandler)], access: Edit
):
    return await restorer.run(access)

@router.post("/built")
async def through_built_handler(projects: ProjectDependency, access: Edit):
    return await RestoreHandler(projects).run(access)

@router.post("/local")
async def through_local_handler(projects: ProjectDependency, access: Edit):
    restorer = RestoreHandler(projects)
    return await restorer.run(access)
"""

HANDLER = """
from grafy_api.deps import ProjectDependency

async def restore(service, access):
    return await _restore(service, access)

async def _restore(service, access):
    # This role check cannot repair a missing PAT scope at the route.
    access.require(WorkspaceCapability.CHECKPOINT_PROJECT)
    return await service.restore(access, 1)

async def restore_with(*, projects, access):
    return await restore(projects, access)

class RestoreHandler:
    def __init__(self, projects: ProjectDependency):
        self._projects = projects

    async def run(self, access):
        return await self._step(access)

    async def _step(self, access):
        return await self._projects.restore(access, 1)
"""


def test_routes_are_followed_through_handlers_into_the_core(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/__init__.py": "",
            "api/grafy_api/features/projects/router.py": HANDLER_ROUTER,
            "api/grafy_api/features/projects/handler.py": HANDLER,
        },
    )

    routes = [
        "through_module_function",
        "through_imported_function",
        "through_injected_handler",
        "through_built_handler",
        "through_local_handler",
    ]
    assert {name: report.edges[name] for name in routes} == {
        name: [{"ProjectService.restore"}] for name in routes
    }
    assert sorted(m.split(" ")[0].split("::")[1] for m in report.mismatches) == sorted(
        routes
    )


def test_local_constructor_binds_an_unannotated_service(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/router.py": HANDLER_ROUTER.replace(
                "restorer = RestoreHandler(projects)",
                "restorer: RestoreHandler = RestoreHandler(projects)",
            ),
            "api/grafy_api/features/projects/handler.py": HANDLER.replace(
                "projects: ProjectDependency", "projects"
            ),
        },
    )
    assert report.edges["through_local_handler"] == [{"ProjectService.restore"}]
    assert any("through_local_handler" in error for error in report.mismatches)


def test_facade_constructs_handlers_that_receive_a_core_service(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/router.py": """
                from fastapi import APIRouter, Depends
                from typing import Annotated
                from grafy_api.auth import require_workspace_capability
                from grafy_api.deps import ProjectDependency
                from .service import Facade

                router = APIRouter()

                @router.post("/restore")
                async def restore(
                    facade: Annotated[Facade, Depends(Facade)],
                    projects: ProjectDependency,
                    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
                ):
                    return await facade.restore(projects=projects, access=access)
            """,
            "api/grafy_api/features/projects/service.py": """
                from .handlers import Read, Restore

                class Facade:
                    def __init__(self):
                        self._read: object = Read()
                        self._restore = Restore()

                    async def restore(self, *, projects, access):
                        await self._read.run(projects, access)
                        return await self._restore.run(projects, access)
            """,
            "api/grafy_api/features/projects/handlers.py": """
                class Read:
                    async def run(self, projects, access):
                        return await projects.read(access)

                class Restore:
                    async def run(self, projects, access):
                        return await projects.restore(access, 1)
            """,
        },
    )
    assert report.edges["restore"] == [
        {"ProjectService.read", "ProjectService.restore"}
    ]
    assert len(report.mismatches) == 1
    assert "CHECKPOINT_PROJECT" in report.mismatches[0]


def test_feature_role_checks_require_pat_scope_even_without_core_calls(
    tmp_path: Path,
) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/agents/router.py": """
                from fastapi import APIRouter
                from grafy_api.auth import require_workspace_capability
                from .keys import change_key

                router = APIRouter()
                Read = require_workspace_capability(WorkspaceCapability.VIEW_PROJECT)
                Edit = require_workspace_capability(WorkspaceCapability.EDIT_PROJECT)

                @router.put("/key")
                async def set_key(access: Read):
                    await change_key(access)

                @router.delete("/key")
                async def clear_key(access: Edit):
                    await change_key(access)
            """,
            "api/grafy_api/features/agents/keys.py": """
                async def change_key(access):
                    access.require(WorkspaceCapability.EDIT_PROJECT)
            """,
        },
    )
    assert report.edges["set_key"] == [set()]
    assert report.feature_checks["set_key"] == [{"EDIT_PROJECT"}]
    assert report.feature_checks["clear_key"] == [{"EDIT_PROJECT"}]
    assert report.unclassified == []
    assert len(report.mismatches) == 1
    assert "set_key" in report.mismatches[0]
    assert "EDIT_PROJECT" in report.mismatches[0]


def test_unrelated_metadata_cannot_satisfy_a_pat_scope(tmp_path: Path) -> None:
    router = LEGACY_ROUTE.replace(
        "projects.read(access)", "projects.restore(access, 1)"
    )
    router = router.replace(
        "access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT)",
        "access: Annotated[require_workspace_capability(WorkspaceCapability.VIEW_PROJECT), "
        'Doc("WorkspaceCapability.CHECKPOINT_PROJECT")]',
    )
    report = _report(tmp_path, {"api/grafy_api/v1/routes/legacy.py": router})
    assert len(report.mismatches) == 1
    assert "CHECKPOINT_PROJECT" in report.mismatches[0]


def test_browser_actor_in_a_description_cannot_make_a_route_browser_only(
    tmp_path: Path,
) -> None:
    router = LEGACY_ROUTE.replace(
        "access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT)",
        'access: Annotated[object, Depends(workspace_actor), Doc("browser_actor")]',
    )
    report = _report(tmp_path, {"api/grafy_api/v1/routes/legacy.py": router})
    assert len(report.unclassified) == 1
    assert "legacy_read" in report.unclassified[0]


REGISTERED_ROUTER = """
from fastapi import APIRouter
from .endpoints import restore_endpoint

router = APIRouter()
router.add_api_route("/restore", restore_endpoint, methods=["POST"])
"""

REGISTERED_ENDPOINT = """
from grafy_api.auth import require_workspace_capability
from grafy_api.deps import ProjectDependency

async def restore_endpoint(
    projects: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
):
    return await projects.restore(access, 1)
"""


def test_add_api_route_endpoints_in_other_modules_are_read(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/router.py": REGISTERED_ROUTER,
            "api/grafy_api/features/projects/endpoints.py": REGISTERED_ENDPOINT,
        },
    )

    assert report.blind_spots == []
    assert [m.split(" ")[0] for m in report.mismatches] == [
        "grafy_api.features.projects.endpoints::restore_endpoint"
    ]


def test_bootstrap_main_and_health_registrations_are_all_scanned(
    tmp_path: Path,
) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/main.py": LEGACY_ROUTE.replace("legacy_read", "main_probe"),
            "api/grafy_api/bootstrap/routers.py": REGISTERED_ROUTER.replace(
                "from .endpoints", "from grafy_api.features.health"
            ),
            "api/grafy_api/features/health.py": REGISTERED_ENDPOINT + STRAY_ROUTE,
        },
    )
    assert report.blind_spots == []
    assert report.edges["main_probe"] == [{"ProjectService.read"}]
    assert report.edges["stray_route"] == [set()]
    assert [m.split(" ")[0] for m in report.mismatches] == [
        "grafy_api.features.health::restore_endpoint"
    ]


OPERATOR_ROUTER = """
from fastapi import APIRouter, Depends
from grafy_api.auth import operator_actor
from grafy_api.deps import ProjectDependency

router = APIRouter(dependencies=[Depends(operator_actor)])

@router.post("/restore")
async def operator_restore(projects: ProjectDependency, access):
    return await projects.restore(access, 1)
"""


def test_browser_actors_behind_dependency_functions_classify_the_route(
    tmp_path: Path,
) -> None:
    report = _report(
        tmp_path, {"api/grafy_api/features/admin/router.py": OPERATOR_ROUTER}
    )

    assert report.blind_spots == report.mismatches == report.unclassified == []
    assert report.edges["operator_restore"] == [{"ProjectService.restore"}]


def test_an_unclassified_feature_route_is_reported(tmp_path: Path) -> None:
    unclassified = OPERATOR_ROUTER.replace(
        "APIRouter(dependencies=[Depends(operator_actor)])", "APIRouter()"
    )

    report = _report(tmp_path, {"api/grafy_api/features/admin/router.py": unclassified})

    assert [u.split(" ")[0] for u in report.unclassified] == [
        "grafy_api.features.admin.router::operator_restore"
    ]


UNRECOGNISED_ROUTER = """
from fastapi import APIRouter

def build():
    router = APIRouter()

    @router.post("/restore")
    async def restore_inside_a_factory():
        ...

    return router
"""

STRAY_ROUTE = """
from fastapi import APIRouter

stray = APIRouter()

@stray.get("/stray")
async def stray_route():
    ...
"""


def test_empty_and_partial_scans_are_reported(tmp_path: Path) -> None:
    report = _report(
        tmp_path,
        {
            "api/grafy_api/v1/routes/legacy.py": "",
            "api/grafy_api/features/projects/router.py": UNRECOGNISED_ROUTER,
            "api/grafy_api/features/projects/handler.py": STRAY_ROUTE,
            "api/grafy_api/reviews/router.py": STRAY_ROUTE,
        },
    )

    assert [spot.split(" ")[0] for spot in report.blind_spots] == [
        str(LEGACY_ROUTES),
        "grafy_api.features.projects.router",
        "grafy_api.features.projects.handler",
        "grafy_api.reviews.router",
        "no",
    ]


def test_routes_included_from_a_feature_router_are_scanned(tmp_path: Path) -> None:
    including = (
        "from fastapi import APIRouter\n"
        "from .handler import stray\n"
        "router = APIRouter()\n"
        "router.include_router(stray)\n"
    )

    report = _report(
        tmp_path,
        {
            "api/grafy_api/features/projects/router.py": including,
            "api/grafy_api/features/projects/handler.py": STRAY_ROUTE,
        },
    )

    assert report.blind_spots == []
    assert report.edges["stray_route"] == [set()]


def test_an_anchor_that_stops_resolving_is_reported(tmp_path: Path) -> None:
    report = _report(tmp_path, {})

    assert (
        _anchor_failures(report.edges, {"legacy_read": {"ProjectService.read"}}) == []
    )
    assert (
        _anchor_failures(report.edges, {"legacy_read": {"ProjectService.restore"}})
        != []
    )
    assert _anchor_failures(report.edges, {"missing_route": set()}) == [
        "no route named missing_route was read"
    ]


def test_service_facade_follows_constructed_handlers_and_imported_checks(
    tmp_path: Path,
) -> None:
    report = _report(
        tmp_path,
        {
            "application/projects.py": """
            from grafy_core.application.queries import Queries

            class ProjectService:
                def __init__(self):
                    self._queries = Queries()

                async def read(self, access):
                    return await self._queries.load(access)
        """,
            "application/queries.py": """
            def check(access):
                access.require(WorkspaceCapability.EDIT_PROJECT)

            class Queries:
                async def load(self, access):
                    check(access)
        """,
        },
    )
    assert report.edges["legacy_read"] == [{"ProjectService.read"}]
    assert len(report.mismatches) == 1
    assert "EDIT_PROJECT" in report.mismatches[0]
