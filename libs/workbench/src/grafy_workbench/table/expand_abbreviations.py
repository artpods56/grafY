"""Expand dictionary entries once and count candidates in the original text."""

import re
from collections import Counter
from typing import final, override

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
from grafy_workbench.table.declaration import TABLES
from grafy_workbench.table.record_columns import (
    ColumnId,
    Row,
    extra_columns,
    require_columns,
)

_PATTERN = (
    r"\b(?:[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]{1,12}\.-[a-ząćęłńóśźż]{1,6}\."
    r"|[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]{1,12}-[a-ząćęłńóśźż]{1,6}"
    r"|(?:[A-ZĄĆĘŁŃÓŚŹŻ]\.\s*){2,}|[A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]{1,10}\.)"
)


class AbbreviationRule(BaseModel):
    model_config = ConfigDict(extra="forbid", title="Abbreviation")

    abbreviation: StrictStr = Field(
        min_length=1, title="Abbreviation", description="Exact text to match."
    )
    expansion: StrictStr = Field(
        default="",
        title="Expansion",
        description="Leave blank to flag the abbreviation as ambiguous.",
    )
    ambiguous: bool = Field(
        default=False,
        title="Ambiguous",
        description="Keep the original text and flag it for review even if an expansion is given.",
        json_schema_extra=field_ui(widget="switch"),
    )


class ExpandAbbreviationsConfig(NodeConfig):
    columns: list[ColumnId] = Field(min_length=1)
    raw_suffix: StrictStr = Field(
        default="_raw", json_schema_extra=field_ui(advanced=True)
    )
    dictionary_abbr_column: ColumnId = Field(
        default="abbreviation",
        json_schema_extra=field_ui(
            group="Dictionary", advanced=True, column_from_port="dictionary"
        ),
    )
    dictionary_expansion_column: ColumnId = Field(
        default="expansion",
        json_schema_extra=field_ui(
            group="Dictionary", advanced=True, column_from_port="dictionary"
        ),
    )
    dictionary_ambiguous_column: ColumnId | None = Field(
        default=None,
        json_schema_extra=field_ui(
            group="Dictionary", advanced=True, column_from_port="dictionary"
        ),
    )
    inline_rules: tuple[AbbreviationRule, ...] = Field(
        default=(),
        title="Inline rules",
        description="These rules take precedence over the connected dictionary.",
    )
    detect_pattern: StrictStr = Field(
        default=_PATTERN, json_schema_extra=field_ui(advanced=True)
    )
    ignore_tokens: list[StrictStr] = Field(
        json_schema_extra=field_ui(advanced=True),
        default_factory=lambda: list[str](
            "r. w. t. s. str. nr. Nr. ul. ok. im. św. m. l. p. zob. por. Por. Zob. inn. zw. itd. itp.".split()
        ),
    )


class ExpandAbbreviationsInput(NodeInput):
    table: Table = Field(title="Records")
    dictionary: Table | None = Field(default=None, title="Dictionary")


class ExpandAbbreviationsOutput(NodeOutput):
    table: Table = Field(title="Expanded records")
    abbreviations: Table = Field(title="Abbreviations")


def _rules(
    config: ExpandAbbreviationsConfig, dictionary: Table | None
) -> dict[str, str | None]:
    rules: dict[str, str | None] = {}
    if dictionary is not None:
        ambiguous = config.dictionary_ambiguous_column
        required = [config.dictionary_abbr_column, config.dictionary_expansion_column]
        if ambiguous:
            required.append(ambiguous)
        require_columns(dictionary, required)
        for row in dictionary.rows:
            token = row[config.dictionary_abbr_column]
            expansion = row[config.dictionary_expansion_column]
            if not isinstance(token, str) or not token.strip():
                raise UserFacingNodeError("Each abbreviation must be non-empty text.")
            flag = row[ambiguous] if ambiguous else None
            uncertain = str(flag).strip().lower() in {
                "true",
                "1",
                "yes",
                "ambiguous",
                "context-dependent",
                "context_dependent",
                "review",
            }
            if uncertain or not isinstance(expansion, str) or not expansion.strip():
                rules[token] = None
            elif token in rules and rules[token] != expansion:
                rules[token] = None
            else:
                rules[token] = expansion
    for rule in config.inline_rules:
        if not rule.abbreviation.strip():
            raise UserFacingNodeError("Inline abbreviations must be non-empty.")
        rules[rule.abbreviation] = (
            None if rule.ambiguous or not rule.expansion.strip() else rule.expansion
        )
    return rules


class _Inventory:
    def __init__(
        self, config: ExpandAbbreviationsConfig, dictionary: Table | None
    ) -> None:
        self.rules = _rules(config, dictionary)
        self.ignore = set(config.ignore_tokens)
        self.counts: Counter[str] = Counter()
        self.samples: dict[str, str] = {}
        self.sources: dict[str, list[int]] = {}
        tokens = sorted(self.rules, key=len, reverse=True)
        literals = "|".join(re.escape(token) for token in tokens)
        self.known = (
            re.compile(r"(?<!\w)(?:" + literals + r")(?!\w)") if tokens else None
        )
        try:
            self.detect = re.compile(config.detect_pattern)
        except re.error as exc:
            raise UserFacingNodeError(f"Invalid abbreviation pattern: {exc}") from exc

    def expand(
        self, index: int, value: TableValue, unresolved: dict[str, None]
    ) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise UserFacingNodeError("Only text columns can be expanded.")
        matches = list(self.detect.finditer(value))
        if self.known:
            matches = [*self.known.finditer(value), *matches]
            matches.sort(key=lambda m: m.start())
        parts: list[str] = []
        end = 0
        for match in matches:
            token = match[0].rstrip()
            if not token or match.start() < end:
                continue
            if token in self.ignore and token not in self.rules:
                continue
            parts.extend((value[end : match.start()], self.rules.get(token) or token))
            end = match.start() + len(token)
            self.counts[token] += 1
            sources = self.sources.setdefault(token, [])
            if not sources or sources[-1] != index:
                sources.append(index)
            self.samples.setdefault(token, value[max(0, match.start() - 50) : end + 50])
            if not self.rules.get(token):
                unresolved[token] = None
        parts.append(value[end:])
        return "".join(parts)

    def expand_row(
        self, index: int, source: Row, config: ExpandAbbreviationsConfig
    ) -> Row:
        row = source.copy()
        unresolved: dict[str, None] = {}
        for name in config.columns:
            if config.raw_suffix:
                row[name + config.raw_suffix] = row[name]
                row[name] = self.expand(index, row[name], unresolved)
            else:
                row[name + "_normalized"] = self.expand(index, row[name], unresolved)
        row["_unknown_abbreviations"] = list(unresolved)
        return row

    def table(self, context: NodeExecutionContext) -> Table:
        rows: list[Row] = []
        pairs: list[tuple[int, int]] = []
        for token in sorted(self.counts, key=lambda t: (-self.counts[t], t)):
            pairs.extend((len(rows), i) for i in self.sources[token])
            status = "unknown"
            if token in self.rules:
                status = "expanded" if self.rules[token] else "ambiguous"
            rows.append(
                dict(
                    abbreviation=token,
                    count=self.counts[token],
                    status=status,
                    expansion=self.rules.get(token),
                    sample_context=self.samples[token],
                )
            )
        columns = [
            TableColumn(
                id=name,
                title=name,
                value_type=TableValueType.INTEGER
                if name == "count"
                else TableValueType.TEXT,
            )
            for name in (
                "abbreviation",
                "count",
                "status",
                "expansion",
                "sample_context",
            )
        ]
        context.record_lineage(
            "abbreviations",
            output_kind="row",
            mappings=[
                PortExplicitLineage(
                    input_port="table", item_kind="row", pairs=tuple(pairs)
                )
            ],
        )
        return Table(columns=columns, rows=rows)


@TABLES.node(
    operator_id="table.expand_abbreviations",
    version=1,
    title="Expand abbreviations",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class ExpandAbbreviationsNode(
    Node[ExpandAbbreviationsConfig, ExpandAbbreviationsInput, ExpandAbbreviationsOutput]
):
    """Preserve original text, expand known abbreviations and list candidates for review."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: ExpandAbbreviationsConfig,
        inputs: ExpandAbbreviationsInput,
        /,
    ) -> ExpandAbbreviationsOutput:
        table = inputs.table
        require_columns(table, config.columns)
        suffix = config.raw_suffix or "_normalized"
        additions = [(name + suffix, TableValueType.TEXT) for name in config.columns]
        additions.append(("_unknown_abbreviations", TableValueType.JSON))
        columns = table.columns + extra_columns(table, additions)
        inventory = _Inventory(config, inputs.dictionary)
        rows = [
            inventory.expand_row(index, row, config)
            for index, row in enumerate(table.rows)
        ]
        context.record_lineage(
            "table",
            output_kind="row",
            mappings=[
                PortIdentityLineage(
                    input_port="table", item_kind="row", count=len(rows)
                )
            ],
        )
        return ExpandAbbreviationsOutput(
            table=Table(columns=columns, rows=rows),
            abbreviations=inventory.table(context),
        )
