"""Analyze and edit a Python signature without loading or running the module."""

import ast
import hashlib
import io
import keyword
import unicodedata
from collections.abc import Set
from dataclasses import dataclass
from typing import Literal

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.code.annotations import (
    PythonTypeRendering as PythonTypeRendering,
    import_aliases,
    port_type,
    qualified,
    supported_python_artifact_types as supported_python_artifact_types,
)
from grafy_core.code.source_edits import insert_parameter, rename_references
from grafy_core.nodes.dynamic_ports import (
    MAX_DYNAMIC_PORTS_PER_DIRECTION,
    DynamicPortDeclaration,
    DynamicPortManifest,
)
from grafy_core.nodes.ports import PortShape

MAX_PYTHON_SOURCE_BYTES = 256 * 1024
MAX_AST_NODES = 20_000
MAX_ANNOTATION_DEPTH = 64
MAX_DIAGNOSTICS = 50
_RESERVED_NAMES = {"environment", "__debug__"}

DEFAULT_PYTHON_CODE = "def run(text: str) -> str:\n    return text\n"


def hash_python_source(code: str) -> str:
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


DEFAULT_PYTHON_CODE_SHA256 = hash_python_source(DEFAULT_PYTHON_CODE)


@dataclass(frozen=True, slots=True)
class PythonDiagnostic:
    """One-based character positions, with an exclusive end."""

    code: str
    message: str
    line: int | None = None
    column: int | None = None
    end_line: int | None = None
    end_column: int | None = None


@dataclass(frozen=True, slots=True)
class PythonParameter:
    annotation_hint: str
    has_default: bool


@dataclass(frozen=True, slots=True)
class PythonAnalysisResult:
    valid: bool
    code_sha256: str
    manifest: DynamicPortManifest | None
    diagnostics: tuple[PythonDiagnostic, ...]
    return_mode: Literal["single", "namedtuple"] | None = None
    return_type_name: str | None = None
    parameters: tuple[PythonParameter, ...] = ()


class _Analyzer:
    def __init__(
        self, source: str, module: ast.Module, available: Set[ArtifactTypeKey] | None
    ):
        self.lines = [line.encode() for line in io.StringIO(source, newline="")]
        self.aliases = import_aliases(module)
        self.available = available
        self.errors: list[PythonDiagnostic] = []
        self.parameters: list[PythonParameter] = []

    def error(
        self, node: ast.expr | ast.stmt | ast.arg, code: str, message: str
    ) -> None:
        if len(self.errors) >= MAX_DIAGNOSTICS:
            return
        end = node.end_lineno or node.lineno
        self.errors.append(
            PythonDiagnostic(
                code,
                message,
                node.lineno,
                len(self.lines[node.lineno - 1][: node.col_offset].decode()) + 1,
                end,
                len(self.lines[end - 1][: node.end_col_offset].decode()) + 1,
            )
        )

    def declare(
        self,
        ports: list[DynamicPortDeclaration],
        reserved: set[str],
        node: ast.arg | ast.expr,
        name: str,
        annotation: ast.expr | None,
        *,
        default: bool = False,
        single: bool = False,
    ) -> None:
        if len(ports) >= MAX_DYNAMIC_PORTS_PER_DIRECTION:
            self.error(
                node, "too_many_ports", "At most 256 ports per direction are allowed."
            )
            return
        if name in reserved or name in _RESERVED_NAMES or len(name) > 255:
            self.error(
                node, "invalid_port_name", "Duplicate, reserved, or overlong port name."
            )
            return
        reserved.add(name)
        if annotation is None:
            self.error(
                node, "missing_annotation", "Every parameter needs a type annotation."
            )
            return
        try:
            key, shape, required, hint = port_type(annotation, self.aliases)
        except (ValueError, RecursionError) as exc:
            self.error(annotation, "unsupported_annotation", str(exc))
            return
        if single and not required:
            self.error(
                annotation, "optional_return", "A single result cannot be optional."
            )
            return
        if self.available is not None and key not in self.available:
            self.error(
                annotation,
                "unavailable_type",
                f"{key.id}@{key.schema_version} is unavailable in this deployment.",
            )
            return
        if isinstance(node, ast.arg):
            self.parameters.append(PythonParameter(hint, default))
        ports.append(
            DynamicPortDeclaration(
                name=name,
                artifact_type=key,
                shape=shape,
                required=required and not default,
            )
        )

    def inputs(
        self, run: ast.FunctionDef, reserved: set[str]
    ) -> tuple[DynamicPortDeclaration, ...]:
        args = run.args
        ports: list[DynamicPortDeclaration] = []
        for arg in (args.vararg, args.kwarg):
            if arg:
                self.error(
                    arg, "variadic_parameter", "run cannot accept *args or **kwargs."
                )
        if args.posonlyargs:
            self.error(
                args.posonlyargs[0],
                "positional_only",
                "run parameters must accept keywords. Remove '/'.",
            )
        for index, param in enumerate(args.args):
            self.declare(
                ports,
                reserved,
                param,
                param.arg,
                param.annotation,
                default=index >= len(args.args) - len(args.defaults),
            )
        for param, value in zip(args.kwonlyargs, args.kw_defaults, strict=True):
            self.declare(
                ports,
                reserved,
                param,
                param.arg,
                param.annotation,
                default=value is not None,
            )
        return tuple(ports)

    def outputs(
        self, run: ast.FunctionDef, module: ast.Module, reserved: set[str]
    ) -> tuple[tuple[DynamicPortDeclaration, ...], str | None]:
        result = run.returns
        ports: list[DynamicPortDeclaration] = []
        if result is None:
            self.error(run, "missing_return", "Annotate the return type of run.")
            return (), None
        if isinstance(result, ast.Name):
            for cls in module.body:
                if not isinstance(cls, ast.ClassDef) or cls.name != result.id:
                    continue
                if not any(
                    qualified(base, self.aliases) in {"typing.NamedTuple", "NamedTuple"}
                    for base in cls.bases
                ):
                    continue
                for stmt in cls.body:
                    if isinstance(stmt, ast.AnnAssign) and isinstance(
                        stmt.target, ast.Name
                    ):
                        if stmt.target.id == "__debug__":
                            self.error(
                                stmt.target,
                                "invalid_port_name",
                                "Reserved Python name.",
                            )
                        elif stmt.target.id.startswith("_"):
                            self.error(
                                stmt.target,
                                "invalid_field",
                                "NamedTuple fields cannot start with '_'.",
                            )
                        else:
                            self.declare(
                                ports,
                                reserved,
                                stmt.target,
                                stmt.target.id,
                                stmt.annotation,
                            )
                    elif isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
                        self.error(
                            stmt,
                            "invalid_field",
                            "Each NamedTuple field needs a name and a type annotation.",
                        )
                if not ports and not self.errors:
                    self.error(
                        cls,
                        "empty_outputs",
                        "The return NamedTuple needs at least one annotated field.",
                    )
                return tuple(ports), cls.name
        self.declare(ports, reserved, result, "result", result, single=True)
        return tuple(ports), None


def _check_limits(module: ast.Module) -> PythonDiagnostic | None:
    # Count iteratively before compilation or any recursive annotation handling.
    for count, _ in enumerate(ast.walk(module), 1):
        if count > MAX_AST_NODES:
            return PythonDiagnostic(
                "too_many_nodes", "Python source exceeds 20,000 AST nodes."
            )

    pending: list[tuple[ast.AST, int]] = [(module, 0)]
    while pending:
        node, depth = pending.pop()
        if depth > MAX_ANNOTATION_DEPTH:
            return PythonDiagnostic(
                "annotation_too_deep",
                "Annotations and qualified names may be at most 64 levels deep.",
            )
        annotation = None
        if isinstance(node, (ast.arg, ast.AnnAssign)):
            annotation = node.annotation
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            annotation = node.returns
        for child in ast.iter_child_nodes(node):
            nested = depth or child is annotation or isinstance(child, ast.Attribute)
            child_depth = depth + 1 if nested and isinstance(child, ast.expr) else depth
            pending.append((child, child_depth))
    return None


def analyze_python_source(
    source: str,
    *,
    static_input_names: Set[str] = frozenset({"environment"}),
    static_output_names: Set[str] = frozenset(),
    available_artifact_types: Set[ArtifactTypeKey] | None = None,
) -> PythonAnalysisResult:
    digest = hash_python_source(source)
    if len(source.encode()) > MAX_PYTHON_SOURCE_BYTES:
        error = PythonDiagnostic(
            "source_too_large", "Python source exceeds 256 KiB of UTF-8."
        )
        return PythonAnalysisResult(False, digest, None, (error,))
    try:
        module = ast.parse(source)
        limit = _check_limits(module)
        if limit:
            return PythonAnalysisResult(False, digest, None, (limit,))
        return _analyze_module(
            source,
            digest,
            module,
            static_input_names,
            static_output_names,
            available_artifact_types,
        )
    except SyntaxError as exc:
        error = PythonDiagnostic(
            "syntax_error",
            exc.msg,
            exc.lineno,
            exc.offset,
            exc.end_lineno,
            exc.end_offset,
        )
    except (RecursionError, ValueError):
        error = PythonDiagnostic(
            "syntax_error", "Invalid or excessively nested source."
        )
    return PythonAnalysisResult(False, digest, None, (error,))


def _analyze_module(
    source: str,
    digest: str,
    module: ast.Module,
    static_input_names: Set[str],
    static_output_names: Set[str],
    available_artifact_types: Set[ArtifactTypeKey] | None,
) -> PythonAnalysisResult:
    check = _Analyzer(source, module, available_artifact_types)
    runs = [
        stmt
        for stmt in module.body
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
        and stmt.name == "run"
    ]
    if not runs:
        check.errors.append(
            PythonDiagnostic("missing_run", "Define a top-level def run(...).", 1, 1)
        )
    elif len(runs) > 1:
        check.error(runs[1], "duplicate_run", "Define run only once.")
    elif isinstance(run := runs[0], ast.AsyncFunctionDef):
        check.error(run, "async_run", "Use def run instead of async def run.")
    else:
        inputs = check.inputs(run, set(static_input_names))
        outputs, class_name = check.outputs(run, module, set(static_output_names))
        if not check.errors:
            # ast.parse accepts some invalid programs, e.g. break outside a loop.
            compile(module, "<python>", "exec")
            return PythonAnalysisResult(
                True,
                digest,
                DynamicPortManifest(inputs=inputs, outputs=outputs),
                (),
                "namedtuple" if class_name else "single",
                class_name,
                tuple(check.parameters),
            )
    return PythonAnalysisResult(False, digest, None, tuple(check.errors))


def _default_ports() -> DynamicPortManifest:
    manifest = analyze_python_source(DEFAULT_PYTHON_CODE).manifest
    assert manifest is not None
    return manifest


DEFAULT_PYTHON_PORTS = _default_ports()


@dataclass(frozen=True, slots=True)
class PythonSpliceResult:
    source: str
    input_name: str | None
    diagnostics: tuple[PythonDiagnostic, ...] = ()


@dataclass(frozen=True, slots=True)
class PythonRenameResult:
    source: str
    diagnostics: tuple[PythonDiagnostic, ...] = ()


def splice_python_input(
    source: str,
    *,
    name_hint: str,
    artifact_type: ArtifactTypeKey,
    shape: PortShape,
    required: bool = True,
) -> PythonSpliceResult:
    analysis = analyze_python_source(source)
    if analysis.manifest is None:
        return PythonSpliceResult(source, None, analysis.diagnostics)
    rendering = supported_python_artifact_types().get(artifact_type)
    if rendering is None:
        return PythonSpliceResult(
            source,
            None,
            (
                PythonDiagnostic(
                    "unsupported_type", "This artifact type has no Python annotation."
                ),
            ),
        )
    normalized = unicodedata.normalize("NFKC", name_hint.strip())
    base = (
        "".join(ch if ("a" + ch).isidentifier() else "_" for ch in normalized)
        or "input"
    )
    if not base.isidentifier() or keyword.iskeyword(base) or base in _RESERVED_NAMES:
        base = "input_" + base
    base = base[:250]
    annotation = rendering.annotation
    if shape == PortShape.MANY:
        annotation = f"list[{annotation}]"
    if not required:
        annotation += " | None = None"
    try:
        edited, name = insert_parameter(
            source, base, annotation, rendering.imports, required=required
        )
    except (ValueError, RecursionError) as exc:
        return PythonSpliceResult(
            source, None, (PythonDiagnostic("splice_failed", str(exc)),)
        )
    verified = analyze_python_source(edited)
    expected = DynamicPortDeclaration(
        name=name, artifact_type=artifact_type, shape=shape, required=required
    )
    if (
        not verified.manifest
        or expected not in verified.manifest.inputs
        or tuple(p for p in verified.manifest.inputs if p != expected)
        != analysis.manifest.inputs
        or verified.manifest.outputs != analysis.manifest.outputs
    ):
        return PythonSpliceResult(
            source,
            None,
            verified.diagnostics
            or (
                PythonDiagnostic(
                    "splice_failed", "Cannot insert this annotation safely."
                ),
            ),
        )
    return PythonSpliceResult(edited, name)


def rename_python_port(
    source: str, *, direction: Literal["input", "output"], old_name: str, new_name: str
) -> PythonRenameResult:
    analysis = analyze_python_source(source)
    manifest = analysis.manifest
    if manifest is None:
        return PythonRenameResult(source, analysis.diagnostics)
    if direction == "output" and analysis.return_mode == "single":
        return PythonRenameResult(
            source,
            (
                PythonDiagnostic(
                    "single_result",
                    "A single return always exposes 'result'. Use a NamedTuple to name outputs.",
                ),
            ),
        )
    ports = manifest.inputs if direction == "input" else manifest.outputs
    names = {p.name for p in ports}
    if old_name not in names:
        return PythonRenameResult(
            source,
            (PythonDiagnostic("unknown_port", "No such port in this direction."),),
        )
    if (
        not new_name.isidentifier()
        or keyword.iskeyword(new_name)
        or new_name in names
        or new_name in _RESERVED_NAMES
    ):
        return PythonRenameResult(
            source,
            (
                PythonDiagnostic(
                    "invalid_port_name", "Use a unique, non-reserved Python identifier."
                ),
            ),
        )
    expected = tuple(
        p.model_copy(update={"name": new_name}) if p.name == old_name else p
        for p in ports
    )
    target = manifest.model_copy(update={direction + "s": expected})
    try:
        edited = rename_references(
            source,
            old_name,
            new_name,
            analysis.return_type_name if direction == "output" else None,
        )
    except (ValueError, RecursionError) as exc:
        return PythonRenameResult(
            source, (PythonDiagnostic("unsafe_rename", str(exc)),)
        )
    verified = analyze_python_source(edited)
    if verified.manifest != target:
        return PythonRenameResult(
            source,
            verified.diagnostics
            or (PythonDiagnostic("rename_failed", "Cannot rename this port safely."),),
        )
    return PythonRenameResult(edited)
