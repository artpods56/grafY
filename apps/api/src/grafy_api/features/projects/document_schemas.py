"""Request and response models used only by Project HTTP transport."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from grafy_core.domain.collaboration import (
    PROJECT_EXPORT_FORMAT,
    PROJECT_EXPORT_FORMAT_VERSION,
    CommandReceiptOutcome,
    ProjectCommand,
    ProjectCommandReceipt,
)
from grafy_core.domain.projects import (
    ProjectCheckpoint,
)
from grafy_core.kernel.project import ProjectDocument
from pydantic import Field, field_validator, model_validator

from grafy_api.features.projects.contracts import ProjectApiModel, ProjectHeadResponse
from grafy_api.features.projects.schemas import ProjectResponse


class SubmitProjectCommandRequest(ProjectApiModel):
    command_id: UUID
    room_epoch: UUID
    observed_sequence: int = Field(ge=0)
    commands: tuple[ProjectCommand, ...] = Field(min_length=1)


class ProjectCommandReceiptResponse(ProjectApiModel):
    command_id: UUID
    outcome: CommandReceiptOutcome
    accepted_sequence: int
    room_epoch: UUID
    deduplicated: bool

    @classmethod
    def from_receipt(
        cls,
        receipt: ProjectCommandReceipt,
    ) -> "ProjectCommandReceiptResponse":
        return cls(
            command_id=receipt.command_id,
            outcome=receipt.outcome,
            accepted_sequence=receipt.accepted_sequence,
            room_epoch=receipt.room_epoch,
            deduplicated=receipt.outcome is CommandReceiptOutcome.IDEMPOTENT_REPLAY,
        )


class SubmitProjectCommandResponse(ProjectApiModel):
    head: ProjectHeadResponse
    receipt: ProjectCommandReceiptResponse


class CheckpointProjectRequest(ProjectApiModel):
    expected_room_epoch: UUID
    expected_sequence: int = Field(ge=0)


class CheckpointProjectResponse(ProjectApiModel):
    head: ProjectHeadResponse
    checkpoint_revision: int


class ProjectCheckpointSummaryResponse(ProjectApiModel):
    """One retained checkpoint without its document."""

    revision: int
    name: str
    created_at: datetime

    @classmethod
    def from_checkpoint(
        cls,
        checkpoint: ProjectCheckpoint,
    ) -> "ProjectCheckpointSummaryResponse":
        return cls(
            revision=checkpoint.revision,
            name=checkpoint.name,
            created_at=checkpoint.created_at,
        )


class ProjectCheckpointListResponse(ProjectApiModel):
    checkpoints: list[ProjectCheckpointSummaryResponse]

    @classmethod
    def from_checkpoints(
        cls, checkpoints: list[ProjectCheckpoint]
    ) -> "ProjectCheckpointListResponse":
        return cls(
            checkpoints=[
                ProjectCheckpointSummaryResponse.from_checkpoint(checkpoint)
                for checkpoint in checkpoints
            ]
        )


class ProjectCheckpointResponse(ProjectCheckpointSummaryResponse):
    """One retained checkpoint with the exact document it froze."""

    document: ProjectDocument

    @classmethod
    def from_checkpoint(  # type: ignore[override]
        cls,
        checkpoint: ProjectCheckpoint,
    ) -> "ProjectCheckpointResponse":
        return cls(
            revision=checkpoint.revision,
            name=checkpoint.name,
            created_at=checkpoint.created_at,
            document=checkpoint.document,
        )


class CopyExactHeadRequest(ProjectApiModel):
    source_workspace_id: UUID
    source_project_id: UUID
    project_id: UUID
    expected_room_epoch: UUID
    expected_sequence: int = Field(ge=0)
    command_id: UUID
    name: str | None = Field(default=None, min_length=1, max_length=160)

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip()
        return value


class ProjectExportResponse(ProjectApiModel):
    """Portable, versioned whole-Project JSON envelope."""

    format: Literal["grafy.project"] = PROJECT_EXPORT_FORMAT
    format_version: Literal[3] = PROJECT_EXPORT_FORMAT_VERSION
    name: str
    document: ProjectDocument


class ImportProjectRequest(ProjectApiModel):
    """Portable whole-Project JSON envelope with optional replay identifiers."""

    format: Literal["grafy.project"]
    format_version: Literal[3]
    name: str = Field(min_length=1, max_length=160)
    document: ProjectDocument
    project_id: UUID | None = None
    command_id: UUID | None = None

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def require_replay_pair(self) -> "ImportProjectRequest":
        """A replayable import needs the id a retry would find the receipt under."""

        if self.command_id is not None and self.project_id is None:
            raise ValueError(
                "command_id is only accepted together with an explicit project_id"
            )
        return self


ProjectImportWarningCode = Literal[
    "unknown_operator",
    "stripped_origins",
    "stripped_artifact_cards",
    "stripped_library_context_links",
    "stripped_card_context_links",
    "stripped_legacy_config_keys",
    "stripped_corrections",
    "credentials_required",
    "custom_agent_model",
]


class ProjectImportWarning(ProjectApiModel):
    """One non-fatal compatibility or portability note produced during import."""

    code: ProjectImportWarningCode
    message: str
    graph_id: str | None = None
    node_id: str | None = None
    operator_id: str | None = None
    operator_version: int | None = None
    agent_id: str | None = None


class ImportProjectResponse(ProjectApiModel):
    """The newly created Project plus any non-fatal import warnings."""

    project: ProjectResponse
    warnings: list[ProjectImportWarning] = Field(default_factory=list)
