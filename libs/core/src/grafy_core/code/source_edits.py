"""Small span edits. AST offsets count UTF-8 bytes, tokenizer columns count characters."""

import ast
import io
import re
import tokenize
from collections import Counter
from collections.abc import Iterator, Sequence
from itertools import accumulate
from typing import override

from grafy_core.code.annotations import import_aliases, qualified


class _Source:
    def __init__(self, source: str):
        self.text = source
        self.module = ast.parse(source)
        self.run = next(
            s
            for s in self.module.body
            if isinstance(s, ast.FunctionDef) and s.name == "run"
        )
        self.lines = io.StringIO(source, newline="").readlines()
        self.newline = self.lines[0][len(self.lines[0].rstrip("\r\n")) :] or "\n"
        self.starts = list(accumulate(map(len, self.lines), initial=0))
        self.edits: list[tuple[int, int, str]] = []

    def tokens(self) -> Iterator[tokenize.TokenInfo]:
        return tokenize.generate_tokens(io.StringIO(self.text, newline=None).readline)

    def offset(self, line: int, column: int) -> int:
        return self.starts[line - 1] + len(
            self.lines[line - 1].encode()[:column].decode()
        )

    def start(self, node: ast.expr | ast.arg | ast.keyword | ast.stmt) -> int:
        return self.offset(node.lineno, node.col_offset)

    def end(self, node: ast.expr | ast.arg | ast.stmt) -> int:
        assert node.end_lineno and node.end_col_offset is not None
        return self.offset(node.end_lineno, node.end_col_offset)

    def replace(self, start: int, old: str, new: str) -> None:
        if not self.text.startswith(old, start):
            raise ValueError(
                "The spelling of this identifier cannot be changed safely."
            )
        self.edits.append((start, start + len(old), new))

    def render(self) -> str:
        fragments: list[str] = []
        cursor = 0
        for start, end, value in sorted(self.edits):
            fragments.extend((self.text[cursor:start], value))
            cursor = end
        fragments.append(self.text[cursor:])
        return "".join(fragments)


def _use_imports(src: _Source, annotation: str, imports: tuple[str, ...]) -> str:
    aliases = import_aliases(src.module)
    by_target = {target: name for name, target in aliases.items()}
    missing: list[str] = []
    for line in imports:
        ((name, target),) = import_aliases(ast.parse(line)).items()
        if aliases.get(name) == target:
            continue
        if target in by_target:
            annotation = re.sub(rf"\b{name}\b", by_target[target], annotation, count=1)
        elif name in aliases:
            raise ValueError("An existing import already uses this name.")
        else:
            missing.append(line)
    if not missing:
        return annotation
    # Decorator expression positions can start several lines after the @.
    # Start before the first token, preserving any shebang, coding cookie and comments.
    first = src.module.body[0]
    line = next(
        token.start[0] - 1
        for token in src.tokens()
        if token.type not in {tokenize.COMMENT, tokenize.NL}
    )
    for stmt in src.module.body:
        if isinstance(stmt, (ast.Import, ast.ImportFrom)) or (
            stmt is first and ast.get_docstring(src.module) is not None
        ):
            line = stmt.end_lineno or stmt.lineno
        else:
            break
    newline = src.newline
    spacing = (
        newline
        if line < len(src.lines) and not src.lines[line].strip()
        else newline * 2
    )
    src.replace(src.starts[line], "", newline.join(missing) + spacing)
    return annotation


def _signature_tokens(src: _Source) -> Iterator[tokenize.TokenInfo]:
    tokens = src.tokens()
    for token in tokens:
        if token.start[0] == src.run.lineno and token.string == "def":
            break
    depth = 0
    for token in tokens:
        if token.string in {"(", "[", "{"}:
            depth += 1
        elif token.string in {")", "]", "}"}:
            depth -= 1
            if depth == 0 and token.string == ")":
                yield token
                return
        if depth >= 1 and token.type not in {tokenize.COMMENT, tokenize.NL}:
            yield token


def insert_parameter(
    source: str, base: str, annotation: str, imports: tuple[str, ...], *, required: bool
) -> tuple[str, str]:
    src = _Source(source)
    if required:
        for node in ast.walk(src.module):
            if (
                isinstance(node, ast.Name)
                and node.id == src.run.name
                and isinstance(node.ctx, ast.Load)
            ):
                raise ValueError(
                    "Update recursive or indirect references to run manually when adding a required input."
                )
    # Include nested closures, where a new local can hide a module or builtin name.
    existing = _parameters(src.run)
    for stmt in src.run.body:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Name):
                existing.add(node.id)
            existing.update(_bindings(node))
    name = base
    index = 2
    while name in existing:
        name = f"{base}_{index}"
        index += 1
    annotation = _use_imports(src, annotation, imports)
    parameter = f"{name}: {annotation}"
    args = src.run.args
    tokens = list(_signature_tokens(src))
    if len(tokens) < 2 or tokens[-1].string != ")":
        raise ValueError("Cannot locate the run signature.")
    close = tokens[-1]
    params = [*args.args, *args.kwonlyargs]
    before = None
    if required and args.defaults:
        before = args.args[-len(args.defaults)]
    elif required and args.kwonlyargs:
        for param, default in zip(args.kwonlyargs, args.kw_defaults, strict=True):
            if default is not None:
                before = param
                break
    newline = src.newline
    if before is not None:
        position = src.start(before)
        indent = source[src.starts[before.lineno - 1] : position]
        separator = " " if indent.strip() else newline + indent
        src.replace(position, "", parameter + "," + separator)
    else:
        line, column = close.start
        position = src.starts[line - 1] + column
        multiline = line > src.run.lineno and not src.lines[line - 1][:column].strip()
        trailing = tokens[-2].string == ","
        if multiline:
            indent = src.lines[line - 1][:column] + "    "
            if params:
                last = params[-1]
                prefix = source[src.starts[last.lineno - 1] : src.start(last)]
                if not prefix.strip():
                    indent = prefix
                if not trailing:
                    last_line, last_column = tokens[-2].end
                    src.replace(src.starts[last_line - 1] + last_column, "", ",")
            src.replace(src.starts[line - 1], "", indent + parameter + "," + newline)
        else:
            separator = "" if not params else " " if trailing else ", "
            src.replace(position, "", separator + parameter)
    return src.render(), name


type _Scope = ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef | ast.Lambda
type _Comprehension = ast.ListComp | ast.SetComp | ast.DictComp | ast.GeneratorExp


def _local_nodes(body: Sequence[ast.AST]) -> Iterator[ast.AST]:
    pending = list(body)
    while pending:
        node = pending.pop()
        yield node
        if not isinstance(node, (_ScopeTypes, _ComprehensionTypes)):
            pending.extend(ast.iter_child_nodes(node))


_ScopeTypes = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)
_ComprehensionTypes = (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)


def _bindings(node: ast.AST) -> tuple[str, ...]:
    if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
        return (node.id,)
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return (node.name,)
    if isinstance(node, ast.alias):
        return (node.asname or node.name.split(".")[0],)
    if isinstance(node, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar)) and node.name:
        return (node.name,)
    if isinstance(node, ast.MatchMapping) and node.rest:
        return (node.rest,)
    if isinstance(node, (ast.Global, ast.Nonlocal)):
        return tuple(node.names)
    return ()


def _parameters(scope: _Scope) -> set[str]:
    if isinstance(scope, ast.ClassDef):
        return set()
    args = scope.args
    return {
        arg.arg
        for arg in (
            *args.posonlyargs,
            *args.args,
            *args.kwonlyargs,
            args.vararg,
            args.kwarg,
        )
        if arg is not None
    }


def _rename_keywords(src: _Source, call: ast.Call, old: str, new: str) -> None:
    for arg in call.keywords:
        if arg.arg is None or arg.arg == new:
            raise ValueError(
                "Cannot safely rename a call with unpacked or conflicting keywords."
            )
        if arg.arg == old:
            src.replace(src.start(arg), old, new)


def _rewrite_calls(
    src: _Source, definition: ast.FunctionDef | ast.ClassDef, old: str, new: str
) -> set[ast.Call]:
    """Only direct calls have a known keyword binding. Reject aliases and rebinding."""
    name = definition.name
    calls: set[ast.Call] = set()
    allowed: set[ast.expr] = set()
    if isinstance(definition, ast.ClassDef) and src.run.returns:
        allowed.add(src.run.returns)
    for node in ast.walk(src.module):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == name
        ):
            _rename_keywords(src, node, old, new)
            calls.add(node)
            allowed.add(node.func)
        if isinstance(node, ast.NamedExpr) and (
            isinstance(definition, ast.ClassDef) or node.target.id in {old, new}
        ):
            raise ValueError("Cannot prove bindings across assignment expressions.")
        if isinstance(
            node, (ast.TypeVar, ast.TypeVarTuple, ast.ParamSpec)
        ) and node.name in {name, old, new}:
            raise ValueError("Rename conflicting type parameters manually.")
        if isinstance(node, ast.alias) and node.name == "*":
            raise ValueError("Cannot prove bindings across wildcard imports.")
        if isinstance(node, ast.Name) and node.id in {
            "locals",
            "globals",
            "vars",
            "eval",
            "exec",
        }:
            raise ValueError(
                "Cannot rename ports when code inspects names dynamically."
            )
        if node is definition:
            continue
        if name in _bindings(node) or isinstance(node, ast.arg) and node.arg == name:
            raise ValueError(f"{name} is shadowed or reassigned.")
        if isinstance(node, ast.Name) and node.id == name and node not in allowed:
            raise ValueError(f"Only direct calls to {name} can be renamed safely.")
    return calls


class _RenameInput(ast.NodeVisitor):
    def __init__(self, src: _Source, old: str, new: str):
        self.src, self.old, self.new = src, old, new
        # A class namespace is visible in the class body, but is skipped by closures.
        self.hidden: set[str] = set()
        self.closure: set[str] = set()
        self.in_class = False

    def body(self, scope: _Scope) -> None:
        statements = [scope.body] if isinstance(scope, ast.Lambda) else scope.body
        bound = _parameters(scope)
        for node in _local_nodes(statements):
            names = _bindings(node)
            if isinstance(node, ast.Nonlocal) and {self.old, self.new}.intersection(
                names
            ):
                raise ValueError("Rename nonlocal declarations manually.")
            if (
                scope is self.src.run
                and not isinstance(node, ast.Name)
                and self.old in names
            ):
                raise ValueError("Rename this local binding manually.")
            bound.update(names)
        previous = self.hidden, self.closure, self.in_class
        if scope is self.src.run:
            if self.new in bound:
                raise ValueError("The new parameter is already bound in run.")
        else:
            self.hidden = self.closure | bound
            if isinstance(scope, ast.ClassDef):
                self.in_class = True
            else:
                self.closure = self.hidden
        for stmt in statements:
            self.visit(stmt)
        self.hidden, self.closure, self.in_class = previous

    @override
    def generic_visit(self, node: ast.AST) -> None:
        if isinstance(node, _ScopeTypes):
            if not isinstance(node, ast.Lambda):
                for decorator in node.decorator_list:
                    self.visit(decorator)
            if isinstance(node, ast.ClassDef):
                for base in node.bases:
                    self.visit(base)
                for option in node.keywords:
                    self.visit(option)
            else:
                self.visit(node.args)
                if not isinstance(node, ast.Lambda) and node.returns:
                    self.visit(node.returns)
            self.body(node)
        elif isinstance(node, _ComprehensionTypes):
            self.comprehension(node)
        else:
            super().generic_visit(node)

    def comprehension(self, node: _Comprehension) -> None:
        # Only the outermost iterable is evaluated in the enclosing scope.
        first = node.generators[0]
        self.visit(first.iter)
        previous = self.hidden, self.closure
        bound = {
            n.id
            for gen in node.generators
            for n in ast.walk(gen.target)
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)
        }
        self.hidden = self.closure = self.closure | bound
        for gen in node.generators:
            if gen is not first:
                self.visit(gen.iter)
            self.visit(gen.target)
            for condition in gen.ifs:
                self.visit(condition)
        if isinstance(node, ast.DictComp):
            self.visit(node.key)
            self.visit(node.value)
        else:
            self.visit(node.elt)
        self.hidden, self.closure = previous

    def visit_Name(self, node: ast.Name) -> None:
        if node.id in self.hidden:
            return
        if node.id == self.new or node.id == self.old and self.new in self.hidden:
            raise ValueError("The new parameter would capture another name in run.")
        if node.id == self.old:
            if (
                self.in_class
                and self.new.startswith("__")
                and not self.new.endswith("__")
            ):
                raise ValueError(
                    "Python would mangle the new parameter name inside a class."
                )
            self.src.replace(self.src.start(node), self.old, self.new)


def _known_instances(module: ast.Module, constructors: set[ast.Call]) -> set[ast.expr]:
    """Prove simple single-assignment instances within the same lexical scope."""
    known: set[ast.expr] = set(constructors)
    for scope in ast.walk(module):
        if not isinstance(scope, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        nodes = list(_local_nodes(scope.body))
        counts = Counter(name for n in nodes for name in _bindings(n))
        if not isinstance(scope, ast.Module):
            counts.update(_parameters(scope))
        instances: set[str] = set()
        for stmt in scope.body:
            if (
                not isinstance(stmt, (ast.Assign, ast.AnnAssign))
                or stmt.value not in constructors
            ):
                continue
            targets = stmt.targets if isinstance(stmt, ast.Assign) else [stmt.target]
            for target in targets:
                if isinstance(target, ast.Name) and counts[target.id] == 1:
                    instances.add(target.id)
        known.update(n for n in nodes if isinstance(n, ast.Name) and n.id in instances)
    return known


def _rename_output(src: _Source, cls: str, old: str, new: str) -> None:
    definition = next(
        s for s in src.module.body if isinstance(s, ast.ClassDef) and s.name == cls
    )
    for stmt in definition.body:
        if (
            isinstance(stmt, ast.AnnAssign)
            and isinstance(stmt.target, ast.Name)
            and stmt.target.id == old
        ):
            src.replace(src.start(stmt.target), old, new)
        elif (
            isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef))
            and stmt.name == new
        ):
            raise ValueError("The new field conflicts with a NamedTuple method.")
    constructors = _rewrite_calls(src, definition, old, new)
    known = _known_instances(src.module, constructors)
    aliases = import_aliases(src.module)
    replace_aliases: set[str] = set()
    copy_modules: set[str] = set()
    for node in ast.walk(src.module):
        if isinstance(node, ast.ImportFrom) and node.module == "copy":
            for alias in node.names:
                if alias.name == "*":
                    raise ValueError(
                        "Rename NamedTuple fields passed to replace manually."
                    )
                if alias.name == "replace":
                    replace_aliases.add(alias.asname or alias.name)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "copy":
                    copy_modules.add(alias.asname or alias.name)
    replacements: set[ast.Attribute] = set()
    for node in ast.walk(src.module):
        if isinstance(node, ast.Name) and node.id in {
            "getattr",
            "setattr",
            "delattr",
            "hasattr",
        }:
            raise ValueError("Cannot rename fields accessed dynamically.")
        if isinstance(node, ast.Call) and (
            qualified(node.func, aliases) in {"copy.replace", "replace"}
            or (isinstance(node.func, ast.Name) and node.func.id in replace_aliases)
            or (
                isinstance(node.func, ast.Attribute)
                and node.func.attr == "replace"
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id in copy_modules
            )
        ):
            raise ValueError("Rename NamedTuple fields passed to replace manually.")
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "_replace"
        ):
            if node.func.value not in known:
                raise ValueError(
                    "Cannot determine which NamedTuple owns this _replace call."
                )
            _rename_keywords(src, node, old, new)
            replacements.add(node.func)
        if isinstance(node, ast.Attribute):
            if node.attr == "_asdict":
                raise ValueError(
                    "Rename NamedTuple keys read through _asdict manually."
                )
            if node.attr == "_replace" and node not in replacements:
                raise ValueError("Only direct _replace calls can be renamed safely.")
            if node.attr == old:
                if node.value not in known or not isinstance(node.ctx, ast.Load):
                    raise ValueError(
                        f"Cannot prove that .{old} belongs to {cls}. Rename it manually."
                    )
                src.replace(src.end(node) - len(old), old, new)


def _rename_lineage_port(src: _Source, keyword: str, old: str, new: str) -> None:
    """Rewrite literal ports in calls to the runtime's lineage object only."""
    if any("lineage" in _bindings(n) for n in _local_nodes(src.module.body)):
        return
    for scope in src.module.body:
        if not isinstance(scope, ast.FunctionDef):
            continue
        if "lineage" in _parameters(scope) or any(
            "lineage" in _bindings(n) for n in _local_nodes(scope.body)
        ):
            continue
        for node in _local_nodes(scope.body):
            if not isinstance(node, ast.Call) or not isinstance(
                node.func, ast.Attribute
            ):
                continue
            owner = node.func.value
            if not isinstance(owner, ast.Name) or owner.id != "lineage":
                continue
            if node.func.attr not in {"identity", "explicit", "by_key"}:
                continue
            for arg in node.keywords:
                if arg.arg != keyword or not isinstance(arg.value, ast.Constant):
                    continue
                if arg.value.value != old:
                    continue
                start = src.start(arg.value)
                spelling = src.text[start : src.end(arg.value)]
                if spelling not in {f"'{old}'", f'"{old}"'}:
                    raise ValueError(
                        "Use a plain string literal for the lineage port before renaming."
                    )
                src.replace(start + 1, old, new)


def rename_references(source: str, old: str, new: str, cls: str | None) -> str:
    src = _Source(source)
    _rename_lineage_port(src, "output" if cls else "source", old, new)
    if cls:
        _rename_output(src, cls, old, new)
    else:
        _rewrite_calls(src, src.run, old, new)
        parameter = next(
            arg
            for arg in [*src.run.args.args, *src.run.args.kwonlyargs]
            if arg.arg == old
        )
        src.replace(src.start(parameter), old, new)
        _RenameInput(src, old, new).body(src.run)
    return src.render()
