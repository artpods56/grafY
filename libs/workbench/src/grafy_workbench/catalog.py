"""App-owned builtin operators and their supported versions."""

from collections.abc import Iterable

from grafy_core.plugins import (
    Plugin,
    PluginRegistry,
)

from grafy_workbench.code.plugin import CODE
from grafy_workbench.eval.plugin import EVAL
from grafy_workbench.extract.plugin import EXTRACT
from grafy_workbench.file.plugin import FILES
from grafy_workbench.image.plugin import IMAGES
from grafy_workbench.ocr.plugin import OCR
from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.sequence.plugin import SEQUENCES
from grafy_workbench.table.plugin import TABLES
from grafy_workbench.text.plugin import TEXT
from grafy_workbench.value.plugin import VALUE


BUILTIN_FAMILIES: tuple[Plugin, ...] = (
    IMAGES,
    SEQUENCES,
    VALUE,
    TEXT,
    SCHEMAS,
    EXTRACT,
    TABLES,
    FILES,
    OCR,
    EVAL,
    CODE,
)


def build_builtin_registry(
    families: Iterable[Plugin] = BUILTIN_FAMILIES,
) -> PluginRegistry:
    registry = PluginRegistry()
    for plugin in families:
        registry.install(plugin)
    registry.freeze()
    return registry
