"""Checks on the boundary between two pages, independent of the provider."""

import re
from dataclasses import dataclass
from typing import cast

from grafy_core.artifacts import JsonObject
from grafy_core.nodes import UserFacingNodeError
from grafy_workbench.extract.sequence_config import ExtractSequenceConfig


@dataclass(frozen=True)
class ContinuityIssue:
    code: str
    message: str


def _boundary(
    config: ExtractSequenceConfig,
    state: JsonObject,
    record: JsonObject | None,
    *,
    previous: bool,
) -> list[ContinuityIssue]:
    prefix = "previous_context" if previous else config.context_field
    position = "first" if previous else "last"
    open_field = config.open_id_field
    if state.get(open_field) is None:
        if previous:
            return []
        return [
            ContinuityIssue(
                "closed_context",
                f"{prefix}.{match.context_field} must be null when {open_field} is null.",
            )
            for match in config.match_fields
            if state.get(match.context_field) is not None
        ]
    if record is None:
        return [
            ContinuityIssue(
                "missing_record",
                f"{prefix}.{open_field} is set, but there is no {position} record.",
            )
        ]
    fields = [(open_field, config.id_field)]
    fields.extend((m.context_field, m.record_field) for m in config.match_fields)
    return [
        ContinuityIssue(
            "continuation_mismatch" if previous else "open_record_mismatch",
            f"{prefix}.{name} must match the {position} record's {field}.",
        )
        for name, field in fields
        if state.get(name) != record.get(field)
    ]


def id_pattern(config: ExtractSequenceConfig, filename: str) -> re.Pattern[str] | None:
    template = config.new_id_prefix_template
    if not template or not config.check_continuity:
        return None

    def substitute(match: re.Match[str]) -> str:
        value = filename if match[1] == "filename" else config.volume_number
        if value is None:
            raise UserFacingNodeError("Set the volume number to check record IDs.")
        return re.escape(str(value))

    pattern = re.sub(r"{(filename|volume)}", substitute, template)
    try:
        compiled = re.compile(pattern)
        if not compiled.groups:
            return re.compile(pattern + r"(\d+)")
        return compiled
    except re.error as exc:
        raise UserFacingNodeError(f"Invalid record ID pattern: {exc}") from exc


def check_continuity(
    config: ExtractSequenceConfig,
    data: JsonObject,
    previous: JsonObject | None,
    pattern: re.Pattern[str] | None,
) -> list[ContinuityIssue]:
    raw = data.get(config.records_field)
    if not isinstance(raw, list):
        return [
            ContinuityIssue(
                "invalid_records", f"Expected a list in {config.records_field}."
            )
        ]
    records: list[JsonObject] = []
    for index, item in enumerate(cast(list[object], raw)):
        if not isinstance(item, dict):
            return [
                ContinuityIssue(
                    "invalid_record",
                    f"Expected an object at {config.records_field}[{index}].",
                )
            ]
        records.append(cast(JsonObject, item))
    state = data.get(config.context_field)
    if not isinstance(state, dict):
        return [
            ContinuityIssue(
                "invalid_context", f"Expected an object in {config.context_field}."
            )
        ]
    issues = _boundary(
        config, previous or {}, records[0] if records else None, previous=True
    )
    issues.extend(
        _boundary(
            config,
            cast(JsonObject, state),
            records[-1] if records else None,
            previous=False,
        )
    )
    if pattern is None:
        return issues
    start = int(previous is not None and previous.get(config.open_id_field) is not None)
    for index in range(start, len(records)):
        value = records[index].get(config.id_field)
        match = pattern.fullmatch(value) if isinstance(value, str) else None
        field = f"{config.records_field}[{index}].{config.id_field}"
        expected = index - start + 1
        if not match:
            issues.append(
                ContinuityIssue(
                    "foreign_id",
                    f"{field} must use the current page ID prefix and ordinal {expected}.",
                )
            )
        elif match[pattern.groups] != str(expected):
            issues.append(
                ContinuityIssue(
                    "non_contiguous_ordinal", f"{field} must have ordinal {expected}."
                )
            )
    return issues
