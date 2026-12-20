"""Request and response models used only by Project HTTP transport."""

from datetime import datetime
from uuid import UUID

from grafy_core.domain.graph_documents import GraphIdentifier
from pydantic import Field, model_validator

from grafy_api.features.projects.contracts import ProjectApiModel


class OutputCheckAuthorResponse(ProjectApiModel):
    """Who checked an item, named for anyone who may read the mark."""

    id: UUID
    display_name: str | None = Field(
        description=(
            "Their name while they are a member of the Workspace; null for a former "
            "member, whom a client calls one."
        )
    )


class OutputCheckResponse(ProjectApiModel):
    """One item of one output that a person read and accepts."""

    item_key: str = Field(
        description=(
            "The source item id, `index:{n}` for a list without source ids, or "
            "`whole` for a single output."
        )
    )
    source_sequence_id: str | None = Field(
        description=(
            "The list an `index:` mark was made on. Show the mark only while the "
            "output's own `source_sequence_id` is this one."
        )
    )
    seen_artifact_id: UUID = Field(
        description="The reading that was checked; any other reading is new."
    )
    checked_by: OutputCheckAuthorResponse | None
    checked_at: datetime


class OutputCheckListResponse(ProjectApiModel):
    checks: list[OutputCheckResponse]


class OutputCheckWriteItem(ProjectApiModel):
    item_key: str = Field(min_length=1, max_length=80)
    source_sequence_id: str | None = Field(default=None, min_length=1, max_length=64)
    seen_artifact_id: UUID | None = Field(
        description="The reading that was checked; null removes the mark."
    )

    @model_validator(mode="after")
    def require_the_list_of_a_position(self) -> "OutputCheckWriteItem":
        """A position names an item only within one list, so it records that list."""

        if (
            self.item_key.startswith("index:")
            and self.seen_artifact_id is not None
            and self.source_sequence_id is None
        ):
            raise ValueError("an index: item needs the source_sequence_id of its list")
        return self


class PutOutputChecksRequest(ProjectApiModel):
    """Mark or unmark items of one output, all at once or not at all."""

    graph_id: GraphIdentifier
    node_id: GraphIdentifier
    port: GraphIdentifier
    items: list[OutputCheckWriteItem] = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def name_each_item_once(self) -> "PutOutputChecksRequest":
        keys = [item.item_key for item in self.items]
        if len(set(keys)) != len(keys):
            raise ValueError("each item_key may be named once")
        return self
