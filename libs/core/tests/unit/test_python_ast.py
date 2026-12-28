import hashlib

import pytest

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.code.python_ast import (
    DEFAULT_PYTHON_CODE,
    DEFAULT_PYTHON_CODE_SHA256,
    DEFAULT_PYTHON_PORTS,
    MAX_ANNOTATION_DEPTH,
    MAX_AST_NODES,
    MAX_DIAGNOSTICS,
    MAX_PYTHON_SOURCE_BYTES,
    analyze_python_source,
    rename_python_port,
    splice_python_input,
    supported_python_artifact_types,
)
from grafy_core.contracts.files import BUILTIN_FILE_FORMATS
from grafy_core.nodes import PortShape


@pytest.mark.parametrize(
    ("annotation", "identifier"),
    [
        ("str", "scalar.text"),
        ("int", "scalar.integer"),
        ("float", "scalar.number"),
        ("bool", "scalar.boolean"),
        ("dict", "json.data"),
        ("dict[str, Any]", "json.data"),
        ("dict[str, object]", "json.data"),
        ("JsonData", "json.data"),
        ("JsonObject", "json.data"),
        *(
            (annotation, "table.data")
            for annotation in (
                "Table",
                "DataFrame",
                "pl.DataFrame",
                "pd.DataFrame",
                "pandas.DataFrame",
                "polars.DataFrame",
            )
        ),
        ("MarkdownValue", "text.markdown"),
        ("Markdown", "text.markdown"),
        ("HtmlPage", "html.page"),
        *(
            (annotation, "image.raster")
            for annotation in ("Image", "Image.Image", "PIL.Image.Image", "RasterImage")
        ),
        ("GeoFeatureCollection", "geo.feature_collection"),
        ('Annotated[Path, "file.csv"]', "file.csv"),
        ('typing.Annotated[pathlib.Path, "file.csv@1"]', "file.csv"),
        ('Annotated[Path, "file.blob"]', "file.blob"),
        ("BlobFile", "file.blob"),
        ("CsvFile", "file.csv"),
        ("TextFile", "file.txt"),
        ("JsonFile", "file.json"),
        ("ExcelFile", "file.xlsx"),
        ("PdfFile", "file.pdf"),
        ("GeoJsonFile", "file.geojson"),
        ("GeoPackageFile", "file.gpkg"),
        ("TiffFile", "file.tiff"),
        ("PngFile", "file.png"),
        ("JpegFile", "file.jpeg"),
        ("WebpFile", "file.webp"),
        ("BmpFile", "file.bmp"),
    ],
)
def test_supported_annotations(annotation: str, identifier: str) -> None:
    code = f"def run(data: {annotation}) -> {annotation}: return data"

    result = analyze_python_source(code)

    assert result.valid and result.manifest
    assert result.return_mode == "single"
    assert result.manifest.inputs[0].artifact_type == ArtifactTypeKey(identifier, 1)
    assert result.manifest.outputs[0].artifact_type == ArtifactTypeKey(identifier, 1)
    assert result.manifest.outputs[0].name == "result"


def test_namedtuple_and_import_aliases_are_read_without_execution() -> None:
    code = """from typing import NamedTuple as Pair, Annotated as A, Optional as O
from pathlib import Path as P
import polars as frame
from pandas import DataFrame as DF
raise RuntimeError("never run")
class Outputs(Pair):
    pages: list[DF]
    info: dict[str, object] | None

def run(csv: A[P, 'file.csv'], data: O[frame.DataFrame], *, n: int = fail()) -> Outputs:
    return Outputs([], None)
"""

    result = analyze_python_source(code)

    assert result.valid and result.manifest
    assert result.return_mode == "namedtuple"
    assert result.return_type_name == "Outputs"
    assert [
        (p.name, p.artifact_type.id, p.required) for p in result.manifest.inputs
    ] == [
        ("csv", "file.csv", True),
        ("data", "table.data", False),
        ("n", "scalar.integer", False),
    ]
    assert [(p.name, p.shape, p.required) for p in result.manifest.outputs] == [
        ("pages", PortShape.MANY, True),
        ("info", PortShape.ONE, False),
    ]


@pytest.mark.parametrize(
    "annotation",
    [
        "list[int] | None",
        "None | Sequence[int]",
        "Optional[typing.List[int]]",
        "typing.Optional[collections.abc.Sequence[int]]",
        "Union[typing.Sequence[int], None]",
    ],
)
def test_optional_many_input(annotation: str) -> None:
    code = f"def run(xs: {annotation}) -> list[int]: return xs"

    result = analyze_python_source(code)

    assert result.manifest
    assert result.manifest.inputs[0].shape is PortShape.MANY
    assert not result.manifest.inputs[0].required
    assert result.manifest.outputs[0].shape is PortShape.MANY


@pytest.mark.parametrize(
    ("code", "reason"),
    [
        ("def run(", "syntax_error"),
        ("def run(x: str) -> str: break", "syntax_error"),
        ("def run(x: str) -> str: __debug__ = x", "syntax_error"),
        ("def run(__debug__: str) -> str: pass", "invalid_port_name"),
        (
            "class R(NamedTuple): __debug__: int\ndef run() -> R: pass",
            "invalid_port_name",
        ),
        ("pass", "missing_run"),
        (DEFAULT_PYTHON_CODE * 2, "duplicate_run"),
        ("async def run() -> int: pass", "async_run"),
        ("def run(*items: int) -> int: pass", "variadic_parameter"),
        ("def run(**items: int) -> int: pass", "variadic_parameter"),
        ("def run(n: int, /) -> int: pass", "positional_only"),
        ("def run(a) -> int: pass", "missing_annotation"),
        ("def run(a: int): pass", "missing_return"),
        ("def run(a: Path) -> int: pass", "unsupported_annotation"),
        ("def run() -> pathlib.Path: pass", "unsupported_annotation"),
        ("def run() -> None: pass", "unsupported_annotation"),
        ("def run() -> Optional[int]: pass", "optional_return"),
        ("def run(a: list[list[int]]) -> int: pass", "unsupported_annotation"),
        ("def run(a: int | str) -> int: pass", "unsupported_annotation"),
        ("def run(a: tuple[int]) -> int: pass", "unsupported_annotation"),
        (
            "def run(a: Annotated[Path,'file.unknown']) -> int: pass",
            "unsupported_annotation",
        ),
        ("def run(environment: int) -> int: pass", "invalid_port_name"),
        ("def run(a: int, a: str) -> int: pass", "invalid_port_name"),
        ("class R(NamedTuple): pass\ndef run() -> R: pass", "empty_outputs"),
        ("class R(NamedTuple): x = 1\ndef run() -> R: pass", "invalid_field"),
        (
            "class R(NamedTuple): x: int; x: str\ndef run() -> R: pass",
            "invalid_port_name",
        ),
        (
            "def run(" + ", ".join(f"x{i}: int" for i in range(257)) + ") -> int: pass",
            "too_many_ports",
        ),
    ],
)
def test_invalid_signatures_have_locations(code: str, reason: str) -> None:
    result = analyze_python_source(code)

    assert not result.valid and result.manifest is None
    assert result.diagnostics[0].code == reason
    assert result.diagnostics[0].line and result.diagnostics[0].column


def test_unavailable_type_is_located_in_characters() -> None:
    code = "def run(ł: GeoFeatureCollection) -> str: pass"

    result = analyze_python_source(
        code, available_artifact_types={ArtifactTypeKey("scalar.text", 1)}
    )

    (error,) = result.diagnostics
    assert error.code == "unavailable_type"
    assert (error.line, error.column, error.end_column) == (1, 12, 32)


def test_static_outputs_are_reserved() -> None:
    result = analyze_python_source(DEFAULT_PYTHON_CODE, static_output_names={"result"})

    assert result.diagnostics[0].code == "invalid_port_name"


def test_default_signature_and_formats() -> None:
    formats = {spec.key for spec in BUILTIN_FILE_FORMATS}

    supported = supported_python_artifact_types()

    assert {key for key in supported if key.id.startswith("file.")} == formats
    assert (
        DEFAULT_PYTHON_CODE_SHA256
        == hashlib.sha256(DEFAULT_PYTHON_CODE.encode()).hexdigest()
    )
    assert DEFAULT_PYTHON_PORTS.inputs[0].name == "text"


@pytest.mark.parametrize("key", supported_python_artifact_types())
def test_every_rendering_round_trips(key: ArtifactTypeKey) -> None:
    edit = splice_python_input(
        DEFAULT_PYTHON_CODE,
        name_hint="text",
        artifact_type=key,
        shape=PortShape.MANY,
        required=False,
    )

    assert not edit.diagnostics and edit.input_name == "text_2"
    assert " | None = None" in edit.source
    analysis = analyze_python_source(edit.source)
    assert analysis.manifest and analysis.manifest.inputs[-1].artifact_type == key


def test_splice_preserves_import_order_defaults_and_comments() -> None:
    code = '''"""Hello"""
from __future__ import annotations
from typing import Annotated, Optional

def run(
    text: str,  # keep
    scale: int = 2,
) -> str:
    return text * scale
'''

    edit = splice_python_input(
        code,
        name_hint="3 files",
        artifact_type=ArtifactTypeKey("file.csv", 1),
        shape=PortShape.ONE,
    )

    assert edit.input_name == "input_3_files"
    assert edit.source.count("from typing import") == 1
    assert edit.source.index("from pathlib import Path") > edit.source.index(
        "from typing import"
    )
    assert edit.source.endswith(
        '    text: str,  # keep\n    input_3_files: Annotated[Path, "file.csv"],\n    scale: int = 2,\n) -> str:\n    return text * scale\n'
    )


@pytest.mark.parametrize(
    ("source", "key"),
    [
        ("pass", "scalar.text"),
        ("def run(", "table.data"),
        (DEFAULT_PYTHON_CODE, "file.unknown"),
    ],
)
def test_bad_splice_is_unchanged(source: str, key: str) -> None:
    edit = splice_python_input(
        source,
        name_hint="x",
        artifact_type=ArtifactTypeKey(key, 1),
        shape=PortShape.ONE,
    )

    assert edit.source == source and edit.input_name is None and edit.diagnostics


def test_input_rename_respects_bindings_and_unicode_offsets() -> None:
    code = """def run(x: str) -> str:
    def shadow(x): return x
    def capture(): return x
    values = [x for x in x]
    other = lambda x: x
    return 'ł x' + obj.x + call(x=x) + x
"""

    edit = rename_python_port(code, direction="input", old_name="x", new_name="text")

    assert not edit.diagnostics
    assert (
        edit.source
        == """def run(text: str) -> str:
    def shadow(x): return x
    def capture(): return text
    values = [x for x in text]
    other = lambda x: x
    return 'ł x' + obj.x + call(x=text) + text
"""
    )


def test_input_rename_updates_only_the_source_of_a_lineage_declaration() -> None:
    code = """def helper(lineage):
    lineage.identity(output="result", source="rows")

def run(rows: Table) -> Table:
    lineage.by_key(output="result", source="rows", on="rows", role="rows")
    return rows
"""

    edit = rename_python_port(code, direction="input", old_name="rows", new_name="spis")

    assert not edit.diagnostics
    assert (
        'lineage.by_key(output="result", source="spis", on="rows", role="rows")'
        in edit.source
    )
    assert 'lineage.identity(output="result", source="rows")' in edit.source


def test_output_rename_updates_the_lineage_target_and_keeps_column_names() -> None:
    code = """class Tables(NamedTuple):
    points: Table

def run(rows: Table) -> Tables:
    lineage.explicit(output='points', source='rows', pairs=[(0, 0)])
    return Tables(points=rows)
"""

    edit = rename_python_port(
        code, direction="output", old_name="points", new_name="features"
    )

    assert not edit.diagnostics
    assert (
        "lineage.explicit(output='features', source='rows', pairs=[(0, 0)])"
        in edit.source
    )
    assert "return Tables(features=rows)" in edit.source


def test_output_rename_changes_only_known_constructors_and_instances() -> None:
    code = """class Out(typing.NamedTuple):
    text: str
def run(text: str) -> Out:
    result = Out(text=text)
    print(result.text, other.name, other(text=text))
    return Out(text=result.text)
"""

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="label"
    )

    assert not edit.diagnostics
    assert "    label: str" in edit.source
    assert "print(result.label, other.name, other(text=text))" in edit.source
    assert "return Out(label=result.label)" in edit.source


@pytest.mark.parametrize(
    "new_name", ["def", "text", "environment", "__debug__", "bad name", "config.value"]
)
def test_invalid_rename_leaves_source_untouched(new_name: str) -> None:
    edit = rename_python_port(
        DEFAULT_PYTHON_CODE, direction="input", old_name="text", new_name=new_name
    )

    assert edit.source == DEFAULT_PYTHON_CODE and edit.diagnostics


def test_single_return_name_is_fixed() -> None:
    edit = rename_python_port(
        DEFAULT_PYTHON_CODE, direction="output", old_name="result", new_name="answer"
    )

    assert edit.source == DEFAULT_PYTHON_CODE
    assert "NamedTuple" in edit.diagnostics[0].message


def test_splice_reuses_aliases_and_preserves_a_parenthesized_default() -> None:
    code = """from typing import Annotated as A
from pathlib import Path as FilePath

def run(
    n: int = (2)  # two copies
) -> int: return n
"""

    edit = splice_python_input(
        code,
        name_hint="class",
        artifact_type=ArtifactTypeKey("file.csv", 1),
        shape=PortShape.ONE,
        required=False,
    )

    assert not edit.diagnostics
    assert edit.source.count("import") == 2
    assert (
        'n: int = (2),  # two copies\n    input_class: A[FilePath, "file.csv"] | None = None,'
        in edit.source
    )


def test_input_rename_refuses_to_capture_a_free_variable() -> None:
    code = "def run(text: str) -> str: return text + prefix"

    result = rename_python_port(
        code, direction="input", old_name="text", new_name="prefix"
    )

    assert result.source == code
    assert result.diagnostics[0].code == "unsafe_rename"


def test_source_limit_counts_utf8_bytes() -> None:
    prefix = DEFAULT_PYTHON_CODE + "# ł"
    code = prefix.ljust(MAX_PYTHON_SOURCE_BYTES - 1)

    at_limit = analyze_python_source(code)
    over_limit = analyze_python_source(code + " ")

    assert at_limit.valid
    assert over_limit.diagnostics[0].code == "source_too_large"


def test_ast_node_limit_counts_the_whole_module() -> None:
    code = "pass\n" * MAX_AST_NODES + DEFAULT_PYTHON_CODE

    result = analyze_python_source(code)

    assert result.diagnostics[0].code == "too_many_nodes"


@pytest.mark.parametrize("depth", [MAX_ANNOTATION_DEPTH, 1000])
@pytest.mark.parametrize(
    "template",
    [
        "def run(x: {name}) -> str: pass",
        "def run() -> {name}: pass",
        "class R({name}): x: str\ndef run() -> R: pass",
    ],
)
def test_deep_qualified_names_have_a_bounded_diagnostic(
    template: str, depth: int
) -> None:
    code = template.format(name="a" + ".b" * depth)

    result = analyze_python_source(code)

    assert not result.valid
    assert result.diagnostics[0].code == "annotation_too_deep"


def test_diagnostics_are_capped() -> None:
    params = ", ".join(f"x{i}" for i in range(100))

    result = analyze_python_source(f"def run({params}): pass")

    assert len(result.diagnostics) == MAX_DIAGNOSTICS
    assert all(error.code == "missing_annotation" for error in result.diagnostics)


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_diagnostic_offsets_use_python_lines_and_character_columns(
    newline: str,
) -> None:
    code = newline.join(["# a\u2028b", "def run(ł: Unknown) -> str: pass"])

    result = analyze_python_source(code)

    (error,) = result.diagnostics
    assert (error.line, error.column, error.end_line, error.end_column) == (
        2,
        12,
        2,
        19,
    )


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_splice_preserves_newlines_in_imports_and_parameters(newline: str) -> None:
    code = newline.join(
        ["# a\u2028b", "def run(", "    ł: str = 'a',", ") -> str: return ł"]
    )

    edit = splice_python_input(
        code,
        name_hint="table",
        artifact_type=ArtifactTypeKey("table.data", 1),
        shape=PortShape.ONE,
    )

    assert not edit.diagnostics
    assert edit.source == newline.join(
        [
            "# a\u2028b",
            "import polars as pl",
            "",
            "def run(",
            "    table: pl.DataFrame,",
            "    ł: str = 'a',",
            ") -> str: return ł",
        ]
    )


@pytest.mark.parametrize("newline", ["\n", "\r\n", "\r"])
def test_rename_preserves_newlines_and_unicode(newline: str) -> None:
    code = newline.join(["# a\u2028b", "def run(ł: str) -> str:", "    return 'é' + ł"])

    edit = rename_python_port(code, direction="input", old_name="ł", new_name="text")

    assert not edit.diagnostics
    assert edit.source == code.replace("ł", "text")


@pytest.mark.parametrize(
    "prefix", ["", '"doc"\nfrom __future__ import annotations\nimport os\n']
)
@pytest.mark.parametrize("decorator", ["@dec(\n    1,\n)", "@(\n    dec(1)\n)"])
def test_imports_precede_entire_multiline_decorator(
    prefix: str, decorator: str
) -> None:
    code = prefix + decorator + "\n" + DEFAULT_PYTHON_CODE

    edit = splice_python_input(
        code,
        name_hint="table",
        artifact_type=ArtifactTypeKey("table.data", 1),
        shape=PortShape.ONE,
    )

    assert not edit.diagnostics
    assert edit.source.startswith(
        prefix + "import polars as pl\n\n" + decorator + "\ndef run("
    )


def test_splice_avoids_free_names_in_run_and_its_closures() -> None:
    code = """value = "outside"
value_3 = "also outside"
def run(value_2: str) -> str:
    def nested(): return value_3
    return value + value_2 + nested()
"""

    edit = splice_python_input(
        code,
        name_hint="value",
        artifact_type=ArtifactTypeKey("scalar.text", 1),
        shape=PortShape.ONE,
    )

    assert edit.input_name == "value_4"
    assert edit.source == code.replace("value_2: str", "value_2: str, value_4: str")


def test_input_rename_rewrites_recursive_keywords_even_with_shadowed_arguments() -> (
    None
):
    code = """def run(x: str) -> str:
    def nested(x): return run(x=x)
    return run(x=x[1:]) if x else nested(x)
"""

    edit = rename_python_port(code, direction="input", old_name="x", new_name="text")

    assert not edit.diagnostics
    assert (
        edit.source
        == """def run(text: str) -> str:
    def nested(x): return run(text=x)
    return run(text=text[1:]) if text else nested(text)
"""
    )


@pytest.mark.parametrize("binding", ["x: str", "x = 'class'", "x: str = 'class'"])
def test_class_bindings_do_not_hide_outer_parameter_from_methods(binding: str) -> None:
    code = f"""def run(x: str) -> str:
    class C:
        {binding}
        def read(self): return x
        def shadow(self, x): return x
        read_lambda = lambda: x
        read_comp = [x for _ in range(1)]
    return C().read()
"""

    edit = rename_python_port(code, direction="input", old_name="x", new_name="text")

    assert not edit.diagnostics
    assert (
        edit.source
        == f"""def run(text: str) -> str:
    class C:
        {binding}
        def read(self): return text
        def shadow(self, x): return x
        read_lambda = lambda: text
        read_comp = [text for _ in range(1)]
    return C().read()
"""
    )


def test_nested_function_defaults_and_outermost_comprehension_iterable_use_outer_binding() -> (
    None
):
    code = """def run(x: str) -> str:
    def f(x=x): return x
    g = lambda x=x: x
    return ''.join(x for y in x for x in y)
"""

    edit = rename_python_port(code, direction="input", old_name="x", new_name="text")

    assert not edit.diagnostics
    assert (
        edit.source
        == """def run(text: str) -> str:
    def f(x=text): return x
    g = lambda x=text: x
    return ''.join(x for y in text for x in y)
"""
    )


@pytest.mark.parametrize(
    "body",
    [
        "alias = run; return alias(x=x)",
        "return callback(run)",
        "return [x for v in x if (text := v)]",
        "return run(**{'x': x})",
        "return locals()['x']",
        "return eval('x')",
        "exec('print(x)')",
        "text = 'bound'; return x",
        "return (lambda text: x)(1)",
        "return [x for text in x]",
        "run = other; return run(x=x)",
    ],
)
def test_input_rename_refuses_uncertain_bindings(body: str) -> None:
    code = f"def run(x: str) -> str: {body}"

    edit = rename_python_port(code, direction="input", old_name="x", new_name="text")

    assert edit.source == code
    assert edit.diagnostics[0].code == "unsafe_rename"


def test_output_rename_rewrites_replace_on_proven_instances() -> None:
    code = """class Out(NamedTuple):
    text: str
def run(x: str) -> Out:
    result = Out(text=x)
    return result._replace(text=Out(text=x).text)
"""

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="label"
    )

    assert not edit.diagnostics
    assert edit.source == code.replace("text", "label")


@pytest.mark.parametrize(
    "use",
    [
        "    def read(self): return self.text",
        "Alias = Out",
        "class Child(Out): pass",
        "def f(other): return other.text",
        "def f(other): return getattr(other, 'text')",
        "def f(other): return other._replace(text='a')",
        "a = Out('a'); b = a; print(b.text)",
        "a = Out('a'); a = unknown(); print(a.text)",
        "a = Out('a'); replace = a._replace",
        "a = Out('a'); b = a._replace(**values)",
        "a = Out(**values)",
    ],
)
def test_output_rename_refuses_ambiguous_namedtuple_uses(use: str) -> None:
    code = f"""class Out(NamedTuple):
    text: str
{use}
def run(x: str) -> Out:
    return Out(text=x)
"""

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="label"
    )

    assert edit.source == code
    assert edit.diagnostics[0].code == "unsafe_rename"


def test_output_rename_rejects_debug() -> None:
    code = "class Out(NamedTuple): text: str\ndef run() -> Out: return Out('a')"

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="__debug__"
    )

    assert edit.source == code
    assert edit.diagnostics[0].code == "invalid_port_name"


def test_required_splice_refuses_to_break_recursive_calls() -> None:
    code = "def run(x: str) -> str: return run(x[1:]) if x else x"

    edit = splice_python_input(
        code,
        name_hint="extra",
        artifact_type=ArtifactTypeKey("scalar.text", 1),
        shape=PortShape.ONE,
    )

    assert edit.source == code
    assert edit.input_name is None
    assert edit.diagnostics[0].code == "splice_failed"
    assert "recursive" in edit.diagnostics[0].message


def test_required_splice_refuses_aliased_recursion() -> None:
    code = "def run(x: str) -> str:\n    recur = run\n    return recur(x[1:]) if x else x\n"

    edit = splice_python_input(
        code,
        name_hint="extra",
        artifact_type=ArtifactTypeKey("scalar.text", 1),
        shape=PortShape.ONE,
    )

    assert edit.source == code
    assert edit.input_name is None
    assert edit.diagnostics[0].code == "splice_failed"


def test_optional_splice_preserves_recursive_calls() -> None:
    code = "def run(x: str) -> str: return run(x[1:]) if x else x"

    edit = splice_python_input(
        code,
        name_hint="extra",
        artifact_type=ArtifactTypeKey("scalar.text", 1),
        shape=PortShape.ONE,
        required=False,
    )

    assert edit.input_name == "extra"
    assert edit.source == code.replace("x: str", "x: str, extra: str | None = None")


@pytest.mark.parametrize("reference", ["value = x", "def read(self): return x"])
def test_input_rename_refuses_class_name_mangling(reference: str) -> None:
    code = f"""def run(x: str) -> str:
    class C:
        {reference}
    return x
"""

    edit = rename_python_port(code, direction="input", old_name="x", new_name="__text")

    assert edit.source == code
    assert edit.diagnostics[0].code == "unsafe_rename"


@pytest.mark.parametrize(
    "use",
    [
        "result._asdict()['text']",
        "run('x')._asdict()['text']",
        "copy.replace(result, text='value')",
        "replace(Out(x), text='value')",
        "change(result, text='value')",
    ],
)
def test_output_rename_refuses_indirect_namedtuple_field_access(use: str) -> None:
    code = f"""import copy
from copy import replace, replace as change
from typing import NamedTuple
class Out(NamedTuple):
    text: str
def run(x: str) -> Out:
    result = Out(text=x)
    if x != 'x':
        print({use})
    return result
"""

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="label"
    )

    assert edit.source == code
    assert edit.diagnostics[0].code == "unsafe_rename"


def test_output_rename_refuses_function_local_copy_replace_alias() -> None:
    code = """from typing import NamedTuple
class Out(NamedTuple):
    text: str
def run(x: str) -> Out:
    from copy import replace as change
    result = Out(text=x)
    return change(result, text="updated")
"""

    edit = rename_python_port(
        code, direction="output", old_name="text", new_name="label"
    )

    assert edit.source == code
    assert edit.diagnostics[0].code == "unsafe_rename"


def test_rename_optional_blob_sequence_preserves_explicit_type() -> None:
    code = 'def run(data: list[BlobFile] | None = None) -> list[Annotated[Path, "file.blob"]]: return data or []'

    edit = rename_python_port(
        code, direction="input", old_name="data", new_name="files"
    )
    analysis = analyze_python_source(edit.source)

    assert edit.source == code.replace("data", "files")
    assert analysis.manifest
    source = analysis.manifest.inputs[0]
    assert not source.required and source.shape == PortShape.MANY
    assert source.artifact_type == ArtifactTypeKey("file.blob", 1)
    assert analysis.manifest.outputs[0].artifact_type == source.artifact_type
