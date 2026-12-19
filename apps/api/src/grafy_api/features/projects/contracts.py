"""Leaf Project contracts shared by HTTP and realtime transports."""

from datetime import datetime
from typing import ClassVar
from uuid import UUID

from grafy_core.domain.collaboration import ProjectHead
from grafy_core.kernel.project import ProjectDocument
from pydantic import BaseModel, ConfigDict


class ProjectApiModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(
        extra="forbid",
        allow_inf_nan=False,
    )


class ProjectHeadResponse(ProjectApiModel):
    """Collaboration metadata paired with the canonical Project document."""

    project_id: UUID
    room_epoch: UUID
    collaboration_sequence: int
    checkpoint_sequence: int
    checkpoint_revision: int
    name: str
    updated_at: datetime
    document: ProjectDocument

    @classmethod
    def from_head(cls, head: ProjectHead) -> "ProjectHeadResponse":
        return cls.model_validate(head, from_attributes=True)
