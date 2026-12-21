"""Settings for extraction from an ordered list of page images."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

from grafy_core.artifacts import NodeConfig
from grafy_core.nodes.config_ui import field_ui, when_field_truthy

_PROMPT = "Prompt and context"
_RETRIES = "Continuity and retries"
_CHECK = field_ui(
    advanced=True, group=_RETRIES, visible_when=when_field_truthy("check_continuity")
)


class ContinuityFieldMatch(BaseModel):
    model_config = ConfigDict(extra="forbid", title="Field match")

    context_field: StrictStr = Field(
        min_length=1,
        title="Context field",
        description="Field describing the open record in the page context.",
    )
    record_field: StrictStr = Field(
        min_length=1,
        title="Record field",
        description="Field that must match on the last record and its continuation.",
    )


class ExtractSequenceConfig(NodeConfig):
    instructions: StrictStr = Field(
        default="",
        description="System instructions for every page.",
        json_schema_extra=field_ui(widget="textarea"),
    )
    volume_number: int | None = Field(default=None, title="Volume number")
    explode_field: StrictStr = Field(
        default="",
        title="One row for each",
        description="Choose a list to create one row per item. Leave empty for one row per page.",
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="array",
            schema_field_none_label="Page",
        ),
    )
    repeat_fields: tuple[StrictStr, ...] = Field(
        default=(),
        title="Repeat on every row",
        description="Copy these page fields onto each item in the table.",
        json_schema_extra=field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="repeatable",
            visible_when=when_field_truthy("explode_field"),
        ),
    )
    flatten_records: bool = Field(
        default=True,
        title="Split records into columns",
        json_schema_extra=field_ui(widget="switch"),
    )
    page_prompt_template: StrictStr = Field(
        default="",
        title="Page prompt template",
        description=(
            "Leave empty for a standard prompt. Use {{ filename }}, {{ index }} (from 0), "
            "{{ volume }}, {{ context }}, {{ text }}, {{ prev_text }}, {{ next_text }} "
            "and {{ retry_error }}. Wrap optional content in {% if text %}…{% endif %}."
        ),
        json_schema_extra=field_ui(advanced=True, group=_PROMPT, widget="textarea"),
    )
    carry_context: bool = Field(
        default=True,
        title="Carry context to the next page",
        description="Include the previous page's context in the prompt. Continuity checks work either way.",
        json_schema_extra=field_ui(advanced=True, group=_PROMPT, widget="switch"),
    )
    context_field: StrictStr = Field(
        default="context",
        min_length=1,
        title="Context field",
        description="The top-level object to carry forward.",
        json_schema_extra=field_ui(advanced=True, group=_PROMPT),
    )
    include_next_page_text: bool = Field(
        default=True,
        title="Include next page text",
        json_schema_extra=field_ui(advanced=True, group=_PROMPT, widget="switch"),
    )
    include_prev_page_text: bool = Field(
        default=False,
        title="Include previous page text",
        json_schema_extra=field_ui(advanced=True, group=_PROMPT, widget="switch"),
    )
    check_continuity: bool = Field(
        default=False,
        title="Check record continuity",
        description="Verify that the first record continues any open record and that only the last record can remain open.",
        json_schema_extra=field_ui(advanced=True, group=_RETRIES, widget="switch"),
    )
    records_field: StrictStr = Field(
        default="records", min_length=1, json_schema_extra=_CHECK
    )
    id_field: StrictStr = Field(
        default="record_id",
        min_length=1,
        title="Record ID field",
        json_schema_extra=_CHECK,
    )
    open_id_field: StrictStr = Field(
        default="open_record_id",
        min_length=1,
        title="Open record ID field",
        json_schema_extra=_CHECK,
    )
    match_fields: tuple[ContinuityFieldMatch, ...] = Field(
        default=(),
        title="Fields to match",
        description="Check these fields in addition to the open record ID.",
        json_schema_extra=_CHECK,
    )
    new_id_prefix_template: StrictStr | None = Field(
        default=None,
        title="New record ID prefix",
        description="Match a prefix such as t{volume}:{filename}# followed by 1, 2, … or use a regex whose last group captures the ordinal.",
        json_schema_extra=_CHECK,
    )
    max_item_retries: int = Field(
        default=1, ge=0, le=5, title="Retries per page", json_schema_extra=_CHECK
    )
    on_error: Literal["fail", "stop"] = Field(
        default="fail",
        title="On page error",
        json_schema_extra=field_ui(
            advanced=True,
            group=_RETRIES,
            widget="segmented",
            enum_labels={"fail": "Fail step", "stop": "Keep completed pages"},
        ),
    )
    max_pages: int | None = Field(
        default=None,
        ge=1,
        title="Page limit",
        description="Process only the first pages for a trial run.",
        json_schema_extra=field_ui(advanced=True, group=_RETRIES),
    )

    @field_validator("explode_field", mode="before")
    @classmethod
    def _unset_list(cls, value: object) -> object:
        return "" if value is None else value
