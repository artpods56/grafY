"""Fuzzy place-name matching between reference tables and historical map OCR."""

from collections import Counter
from dataclasses import dataclass
from difflib import SequenceMatcher
from hashlib import sha256
import json
import math
import re
import unicodedata
from typing import Annotated, Literal, final, override

from pydantic import Field, StringConstraints

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui, when_any, when_field_truthy
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes import Node, NodeExecutionContext, TableReviewHints
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS

type ColumnId = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]

_HOMOGLYPHS = str.maketrans(
    {
        # Pre-1918 and dialect Cyrillic normalized for comparison.
        "ѣ": "е",
        "і": "и",
        "ї": "и",
        "ё": "е",
        "ѳ": "ф",
        "ѵ": "и",
        "ў": "у",
        "ъ": "",
        "ь": "",
        "й": "и",
        "ы": "и",
        # Latin homoglyphs emitted by Cyrillic OCR on cursive/engraved maps.
        "a": "а",
        "b": "в",
        "c": "с",
        "d": "д",
        "e": "е",
        "f": "ф",
        "g": "г",
        "h": "н",
        "i": "и",
        "j": "и",
        "k": "к",
        "l": "л",
        "m": "м",
        "n": "п",
        "o": "о",
        "p": "р",
        "r": "р",
        "s": "с",
        "t": "т",
        "u": "и",
        "v": "в",
        "w": "ш",
        "x": "х",
        "y": "у",
        "z": "з",
        # Digits frequently confused with Cyrillic glyphs.
        "0": "о",
        "1": "и",
        "3": "з",
        "4": "ч",
        "6": "б",
        "8": "в",
    }
)

_LEADING_TYPE_TOKEN = re.compile(
    r"^(?:г|м|с|д|дер|ус|сл|пос|т|кол|фольв|ф|сел|село|сельцо|местечко|деревня|слобода|город|хутор)\.?\s+",
    re.IGNORECASE,
)
_GLUED_PREFIXES = (
    "местечко",
    "местечно",
    "местеско",
    "месечко",
    "сиесмеко",
    "местек",
    "слобода",
    "деревня",
    "сельцо",
    "город",
    "село",
    "месм",
    "мес",
    "ссм",
    "дер",
    "се",
)
_NON_CYRILLIC = re.compile(r"[^а-я]+")
_SPLIT_TOKENS = re.compile(r"[\s,;:|/\\\-]+")
_SCOPE_SPLIT = re.compile(r"[\s,;|]+")


def normalize_place_tokens(text: str) -> list[str]:
    """Normalize a raw place label into Cyrillic-only tokens with homoglyphs folded."""
    cleaned = _LEADING_TYPE_TOKEN.sub("", unicodedata.normalize("NFC", text).strip())
    translated = cleaned.lower().translate(_HOMOGLYPHS)
    tokens: list[str] = []
    for raw_token in _SPLIT_TOKENS.split(translated):
        token = _NON_CYRILLIC.sub("", raw_token)
        if token:
            tokens.append(token)
    return tokens


def strip_glued_prefix(token: str) -> str:
    """Remove a settlement-type prefix glued onto the start of a place name."""
    for prefix in _GLUED_PREFIXES:
        if token.startswith(prefix) and len(token) - len(prefix) >= 4:
            return token[len(prefix) :]
    if len(token) >= 6 and token[0] in {"с", "м", "д", "г"}:
        return token[1:]
    return token


def _candidate_forms(text: str) -> list[str]:
    tokens = normalize_place_tokens(text)
    if not tokens:
        return []
    forms: list[str] = []
    joined = "".join(tokens)
    forms.append(joined)
    stripped_joined = strip_glued_prefix(joined)
    if stripped_joined != joined:
        forms.append(stripped_joined)
    for token in tokens:
        if len(token) >= 3 and token not in forms:
            forms.append(token)
        stripped = strip_glued_prefix(token)
        if len(stripped) >= 3 and stripped not in forms:
            forms.append(stripped)
    return forms


def _score_target_against_forms(target: str, forms: list[str]) -> float:
    best = 0.0
    target_len = len(target)
    for form in forms:
        form_len = len(form)
        if form_len < 3:
            continue
        ratio = SequenceMatcher(None, target, form).ratio()
        if form_len < target_len * 0.65:
            ratio *= 0.72
        if ratio > best:
            best = ratio

        # Check sliding windows inside longer glued OCR strings (e.g. prefix + name),
        # including a 1-char shorter tail when OCR truncated the final letter.
        if form_len > target_len and form_len <= target_len + 14:
            for start in range(form_len - target_len + 1):
                window = form[start : start + target_len]
                window_ratio = SequenceMatcher(None, target, window).ratio() * 0.96
                if window_ratio > best:
                    best = window_ratio
        if form_len >= 7:
            for drop in (1, 2):
                tail = form[drop:]
                if len(tail) >= 4:
                    tail_ratio = SequenceMatcher(None, target, tail).ratio() * 0.97
                    if tail_ratio > best:
                        best = tail_ratio
    return best


def score_place_name(reference_text: str, candidate_text: str) -> float:
    """Score similarity in [0, 1] between a reference place name and an OCR reading."""
    ref_tokens = normalize_place_tokens(reference_text)
    target = "".join(ref_tokens)
    if len(target) < 3:
        return 0.0

    forms = _candidate_forms(candidate_text)
    if not forms:
        return 0.0

    return _score_target_against_forms(target, forms)


def _parse_scope_values(value: TableValue) -> set[str]:
    if not isinstance(value, str):
        return set()
    return {part.strip().lower() for part in _SCOPE_SPLIT.split(value) if part.strip()}


def _resolve_column(table: Table, column_ref: str, label: str) -> TableColumn:
    for column in table.columns:
        if column.id == column_ref:
            return column
    title_matches = [column for column in table.columns if column.title == column_ref]
    if len(title_matches) == 1:
        return title_matches[0]
    if len(title_matches) > 1:
        raise UserFacingNodeError(
            f"{label} column title {column_ref!r} is ambiguous; use a column id"
        )
    raise UserFacingNodeError(f"{label} column {column_ref!r} does not exist")


class MatchPlacesConfig(NodeConfig):
    reference_column: ColumnId = Field(
        default="seat_name",
        title="Reference name column ID",
        json_schema_extra=field_ui(
            column_from_port="reference", column_types=("text",)
        ),
    )
    candidate_column: ColumnId = Field(
        default="name",
        title="Candidate OCR name column ID",
        json_schema_extra=field_ui(
            column_from_port="candidates", column_types=("text",)
        ),
    )
    reference_key_column: ColumnId | None = Field(
        default=None,
        title="Stable reference key",
        description="Unique key to keep across edits. When omitted the entire row determines the ID.",
        json_schema_extra=field_ui(column_from_port="reference"),
    )
    candidate_key_column: ColumnId | None = Field(
        default=None,
        title="Stable candidate key",
        description="Unique key to keep across edits. When omitted the entire row determines the ID.",
        json_schema_extra=field_ui(column_from_port="candidates"),
    )
    reference_scope_column: ColumnId | None = Field(
        default=None,
        title="Optional reference scope column ID (e.g. expected sheets)",
        json_schema_extra=field_ui(advanced=True, column_from_port="reference"),
    )
    candidate_scope_column: ColumnId | None = Field(
        default=None,
        title="Optional candidate scope column ID (e.g. source_tiff)",
        json_schema_extra=field_ui(advanced=True, column_from_port="candidates"),
    )
    scope_boost: float = Field(
        default=0.10,
        ge=0.0,
        le=0.5,
        title="Ranking boost when candidate falls in expected scope",
        json_schema_extra=field_ui(
            widget="slider",
            visible_when=when_any(
                when_field_truthy("reference_scope_column"),
                when_field_truthy("candidate_scope_column"),
            ),
        ),
    )
    min_score: float = Field(
        default=0.68,
        ge=0.0,
        le=1.0,
        title="Minimum score for a candidate match",
        json_schema_extra=field_ui(widget="slider"),
    )
    strong_score: float = Field(
        default=0.80,
        ge=0.0,
        le=1.0,
        title="Minimum score for a strong match",
        json_schema_extra=field_ui(widget="slider"),
    )
    candidate_limit: int = Field(
        default=10,
        ge=1,
        le=100,
        title="Candidates per record",
        description="Keep the highest ranked positive scores, including ties at the cutoff and results below the acceptance threshold.",
        json_schema_extra=field_ui(advanced=True),
    )
    candidate_prefix: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
    ] = Field(
        default="ocr_",
        title="Prefix for joined candidate columns",
        json_schema_extra=field_ui(advanced=True),
    )
    include_unmatched: bool = Field(
        default=True,
        title="Keep unmatched reference rows",
        json_schema_extra=field_ui(advanced=True),
    )
    sort_by: Literal["input", "score_desc"] = Field(
        default="input",
        title="Output row ordering",
        json_schema_extra=field_ui(
            advanced=True,
            enum_labels={"input": "Reference order", "score_desc": "Best match first"},
        ),
    )


class MatchPlacesInput(NodeInput):
    reference: Table = Field(title="Reference place table")
    candidates: Table = Field(title="OCR candidate place table")


class MatchPlacesOutput(NodeOutput):
    matched: Annotated[
        Table,
        TableReviewHints(
            key_column="reference_id",
            candidate_port="alternatives",
            candidate_key_column="reference_id",
            candidate_id_column="candidate_id",
            ignored_item_columns=("match_id", "shared_match_count"),
            ignored_candidate_columns=("match_id", "shared_match_count"),
        ),
    ] = Field(title="Matched places table")
    alternatives: Table = Field(title="Match candidates")


@dataclass(frozen=True, slots=True)
class _Hit:
    rank_score: float
    score: float
    in_scope: bool
    index: int


def _row_ids(table: Table, key_column: str | None, label: str) -> list[str]:
    """Keep identities across reordering. Identical duplicate rows get distinct keys."""
    if key_column is not None:
        column = _resolve_column(table, key_column, label)
        keys: dict[str, int] = {}
        for number, row in enumerate(table.rows, start=1):
            value = row[column.id]
            if (
                isinstance(value, bool)
                or not isinstance(value, str | int | float)
                or (isinstance(value, float) and not math.isfinite(value))
                or not str(value).strip()
            ):
                raise UserFacingNodeError(
                    f"{label} key {column.id!r} must contain non-empty text or numbers (row {number})"
                )
            key = (
                str(int(value))
                if isinstance(value, float) and value.is_integer()
                else str(value)
            )
            if key in keys:
                raise UserFacingNodeError(
                    f"{label} key {column.id!r} must be unique (rows {keys[key]} and {number})"
                )
            keys[key] = number
        return list(keys)
    counts: Counter[str] = Counter()
    ids: list[str] = []
    for row in table.rows:
        data = json.dumps(row, sort_keys=True, separators=(",", ":"))
        digest = sha256(data.encode()).hexdigest()[:32]
        counts[digest] += 1
        ids.append(f"{digest}-{counts[digest]}")
    return ids


def _status(score: float, config: MatchPlacesConfig) -> str:
    if score >= config.strong_score:
        return "matched"
    if score >= config.min_score:
        return "candidate"
    return "unmatched"


def _record_matches(
    context: NodeExecutionContext,
    port: str,
    references: list[tuple[int, int]],
    candidates: list[tuple[int, int]],
) -> None:
    mappings = [
        PortExplicitLineage(
            input_port="reference",
            item_kind="row",
            role="reference",
            pairs=tuple(references),
        )
    ]
    if candidates:
        mappings.append(
            PortExplicitLineage(
                input_port="candidates",
                item_kind="row",
                role="candidate",
                pairs=tuple(candidates),
            )
        )
    context.record_lineage(port, output_kind="row", mappings=mappings)


_GEO_PASSTHROUGH_COLUMNS = frozenset(
    {"geometry_wkt", "point_wkt", "longitude", "latitude"}
)
_STATUS_ORDER = {"matched": 0, "candidate": 1, "unmatched": 2}


@MAP_TOPONYMS.node(
    operator_id="table.match_places",
    version=1,
    title="Match place names (fuzzy Cyrillic)",
)
@final
class MatchPlacesNode(Node[MatchPlacesConfig, MatchPlacesInput, MatchPlacesOutput]):
    """Join a reference place table to noisy historical-map OCR readings."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: MatchPlacesConfig,
        inputs: MatchPlacesInput,
        /,
    ) -> MatchPlacesOutput:
        reference = inputs.reference
        candidates = inputs.candidates

        ref_col = _resolve_column(reference, config.reference_column, "Reference")
        cand_col = _resolve_column(candidates, config.candidate_column, "Candidate")
        ref_scope_col = (
            _resolve_column(reference, config.reference_scope_column, "Reference scope")
            if config.reference_scope_column is not None
            else None
        )
        cand_scope_col = (
            _resolve_column(
                candidates, config.candidate_scope_column, "Candidate scope"
            )
            if config.candidate_scope_column is not None
            else None
        )
        use_scope = ref_scope_col is not None and cand_scope_col is not None

        # Precompute normalized forms for all candidate rows once.
        prepared_candidates: list[tuple[list[str], set[str], int]] = []
        for cand_idx, cand_row in enumerate(candidates.rows):
            raw_name = cand_row[cand_col.id]
            if not isinstance(raw_name, str) or not raw_name.strip():
                continue
            forms = _candidate_forms(raw_name)
            if not forms:
                continue
            cand_scopes: set[str] = (
                _parse_scope_values(cand_row[cand_scope_col.id])
                if use_scope and cand_scope_col is not None
                else set()
            )
            prepared_candidates.append((forms, cand_scopes, cand_idx))

        # Build output column schema without collisions, preferring readable titles
        # when imported CSV columns carry positional ids like "col_1".
        review_columns = [
            TableColumn(
                id="reference_id",
                identity_hint="natural_key"
                if config.reference_key_column
                else "content_hash",
                title="Reference ID",
                value_type=TableValueType.TEXT,
            ),
            TableColumn(
                id="candidate_id",
                identity_hint="natural_key"
                if config.candidate_key_column
                else "content_hash",
                title="Candidate ID",
                value_type=TableValueType.TEXT,
            ),
            TableColumn(
                id="candidate_rank", title="Rank", value_type=TableValueType.INTEGER
            ),
            TableColumn(
                id="rank_score",
                title="Score with sheet bonus",
                value_type=TableValueType.NUMBER,
            ),
            TableColumn(
                id="match_margin",
                title="Lead over second place",
                value_type=TableValueType.NUMBER,
            ),
            TableColumn(
                id="shared_match_count",
                identity_hint="run_metadata",
                title="Records suggesting this candidate",
                value_type=TableValueType.INTEGER,
            ),
        ]
        used_ids: set[str] = {
            *(col.id for col in review_columns),
            "match_id",
            "match_status",
            "match_score",
            "in_expected_scope",
        }
        lead_columns: list[TableColumn] = [
            TableColumn(
                id="match_id",
                identity_hint="ordinal",
                title="Match ID",
                value_type=TableValueType.INTEGER,
            ),
            TableColumn(
                id="match_status",
                title="Status",
                value_type=TableValueType.TEXT,
            ),
            TableColumn(
                id="match_score",
                title="Score",
                value_type=TableValueType.NUMBER,
            ),
        ]
        in_scope_column = TableColumn(
            id="in_expected_scope",
            title="In expected sheet",
            value_type=TableValueType.BOOLEAN,
        )

        ref_col_map: list[tuple[str, str]] = []
        ref_dst_by_src: dict[str, str] = {}
        extra_columns: list[TableColumn] = []
        for col in reference.columns:
            base_name = (
                col.title
                if col.id.startswith(("col_", "column_")) and col.title
                else col.id
            )
            out_id = base_name if base_name not in used_ids else f"ref_{base_name}"
            while out_id in used_ids:
                out_id = f"{out_id}_ref"
            used_ids.add(out_id)
            ref_col_map.append((col.id, out_id))
            ref_dst_by_src[col.id] = out_id
            extra_columns.append(col.model_copy(update={"id": out_id}))

        cand_col_map: list[tuple[str, str]] = []
        cand_dst_by_src: dict[str, str] = {}
        for col in candidates.columns:
            base_name = (
                col.title
                if col.id.startswith(("col_", "column_")) and col.title
                else col.id
            )
            if base_name in _GEO_PASSTHROUGH_COLUMNS and base_name not in used_ids:
                out_id = base_name
            else:
                out_id = f"{config.candidate_prefix}{base_name}"
                while out_id in used_ids:
                    out_id = f"{out_id}_cand"
            used_ids.add(out_id)
            cand_col_map.append((col.id, out_id))
            cand_dst_by_src[col.id] = out_id
            extra_columns.append(col.model_copy(update={"id": out_id}))

        columns_by_id = {col.id: col for col in extra_columns}
        columns_by_id[in_scope_column.id] = in_scope_column
        hoist_ids = [ref_dst_by_src[ref_col.id], cand_dst_by_src[cand_col.id]]
        if cand_scope_col is not None:
            hoist_ids.append(cand_dst_by_src[cand_scope_col.id])
        hoist_ids.append(in_scope_column.id)

        seen_col_ids: set[str] = {col.id for col in lead_columns}
        out_columns: list[TableColumn] = list(lead_columns)
        for col_id in hoist_ids:
            if col_id not in seen_col_ids:
                out_columns.append(columns_by_id[col_id])
                seen_col_ids.add(col_id)
        for col in extra_columns:
            if col.id not in seen_col_ids:
                out_columns.append(col)
                seen_col_ids.add(col.id)

        out_columns.extend(review_columns)
        reference_ids = _row_ids(reference, config.reference_key_column, "Reference")
        candidate_ids = _row_ids(candidates, config.candidate_key_column, "Candidate")
        pending_matches: list[tuple[int, str, float, list[_Hit], float | None]] = []
        suggested: Counter[int] = Counter()
        for idx, ref_row in enumerate(reference.rows):
            raw_ref = ref_row[ref_col.id]
            ref_text = raw_ref if isinstance(raw_ref, str) else ""
            ref_scopes: set[str] = (
                _parse_scope_values(ref_row[ref_scope_col.id])
                if use_scope and ref_scope_col is not None
                else set()
            )

            hits: list[_Hit] = []
            target = "".join(normalize_place_tokens(ref_text))
            if len(target) >= 3:
                for cand_forms, cand_scopes, cand_idx in prepared_candidates:
                    score = _score_target_against_forms(target, cand_forms)
                    if score <= 0.0:
                        continue
                    in_scope = bool(ref_scopes & cand_scopes)
                    rank = score + (config.scope_boost if in_scope else 0.0)
                    hits.append(_Hit(rank, score, in_scope, cand_idx))

            # Stable sort preserves the original winner on an exact tie.
            hits.sort(key=lambda hit: (hit.rank_score, hit.score), reverse=True)
            best_score = hits[0].score if hits else 0.0
            status = _status(best_score, config) if hits else "unmatched"
            if status != "unmatched":
                suggested[hits[0].index] += 1
            margin = hits[0].rank_score - hits[1].rank_score if len(hits) > 1 else None
            end = config.candidate_limit
            while end < len(hits) and hits[end].rank_score == hits[end - 1].rank_score:
                end += 1
            pending_matches.append((idx, status, best_score, hits[:end], margin))

        if config.sort_by == "score_desc":
            pending_matches.sort(
                key=lambda item: (_STATUS_ORDER[item[1]], -item[2], item[0])
            )

        out_rows: list[dict[str, TableValue]] = []
        alternatives: list[dict[str, TableValue]] = []
        ref_pairs: list[tuple[int, int]] = []
        cand_pairs: list[tuple[int, int]] = []
        alt_refs: list[tuple[int, int]] = []
        alt_cands: list[tuple[int, int]] = []
        for ref_idx, status, best_score, ranked, margin in pending_matches:
            keep = status != "unmatched" or config.include_unmatched
            base: dict[str, TableValue] = {
                "match_id": len(out_rows) + 1 if keep else None,
                "reference_id": reference_ids[ref_idx],
                "match_margin": round(margin, 8) if margin is not None else None,
            }
            for src_id, dst_id in ref_col_map:
                base[dst_id] = reference.rows[ref_idx][src_id]
            first_alternative = len(alternatives)
            for position, hit in enumerate(ranked, start=1):
                candidate = candidates.rows[hit.index]
                row: dict[str, TableValue] = {
                    **base,
                    "candidate_id": candidate_ids[hit.index],
                    "candidate_rank": position,
                    "rank_score": round(hit.rank_score, 8),
                    "match_status": _status(hit.score, config),
                    "match_score": round(hit.score, 3),
                    "in_expected_scope": hit.in_scope,
                    "shared_match_count": suggested[hit.index],
                }
                for src_id, dst_id in cand_col_map:
                    row[dst_id] = candidate[src_id]
                alt_refs.append((len(alternatives), ref_idx))
                alt_cands.append((len(alternatives), hit.index))
                alternatives.append(row)
            if not keep:
                continue
            ref_pairs.append((len(out_rows), ref_idx))
            if status != "unmatched":
                cand_pairs.append((len(out_rows), ranked[0].index))
                out_rows.append(alternatives[first_alternative])
            else:
                base.update(
                    match_status=status,
                    match_score=round(best_score, 3),
                    in_expected_scope=False,
                )
                out_rows.append({col.id: base.get(col.id) for col in out_columns})

        _record_matches(context, "matched", ref_pairs, cand_pairs)
        _record_matches(context, "alternatives", alt_refs, alt_cands)
        return MatchPlacesOutput(
            matched=Table(columns=out_columns, rows=out_rows),
            alternatives=Table(columns=out_columns, rows=alternatives),
        )
