"""Authoring values shared by the Python workflow and its HTTP boundary."""

from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.artifacts.conversion_types import MAX_ARTIFACT_CONVERSION_HOPS
from grafy_core.code.python_ast import MAX_PYTHON_SOURCE_BYTES, PythonDiagnostic
from grafy_core.domain.graph_documents import (
    GraphConversion,
    GraphIdentifier,
    OriginRole,
)
from grafy_core.nodes import DynamicPortManifest, PortShape

from grafy_api.shared.http_models import ArtifactTypeKeyResponse


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class PythonPortRenames(_Model):
    inputs: dict[str, str] = Field(default_factory=dict)
    outputs: dict[str, str] = Field(default_factory=dict)


class PythonPreviewRequest(_Model):
    code: str = Field(max_length=MAX_PYTHON_SOURCE_BYTES)
    renames: PythonPortRenames | None = None

    @field_validator("code")
    @classmethod
    def check_source_size(cls, code: str) -> str:
        if len(code.encode("utf-8")) > MAX_PYTHON_SOURCE_BYTES:
            raise ValueError(
                f"Python source exceeds {MAX_PYTHON_SOURCE_BYTES} UTF-8 bytes."
            )
        return code


class PythonMutation(_Model):
    observed_sequence: int | None = Field(default=None, ge=0)
    observed_room_epoch: UUID | None = None
    command_id: UUID | None = None


class PythonApplyRequest(PythonPreviewRequest, PythonMutation):
    pass


class _Connection(_Model):
    collection_mode: Literal["direct", "map"] = "direct"
    conversion_path: tuple[GraphConversion, ...] = Field(
        default=(), max_length=MAX_ARTIFACT_CONVERSION_HOPS
    )


class PythonAddInputEdge(_Connection):
    from_node: GraphIdentifier
    from_port: GraphIdentifier


class PythonAddInputOrigin(_Connection):
    value: ArtifactRef | ArtifactRefSequence
    role: OriginRole = "constant"
    source_card_ids: tuple[GraphIdentifier | None, ...] | None = None

    @model_validator(mode="after")
    def check_cards(self) -> Self:
        count = (
            len(self.value.item_refs)
            if isinstance(self.value, ArtifactRefSequence)
            else 1
        )
        if self.source_card_ids is not None and len(self.source_card_ids) != count:
            raise ValueError("Provide one source card id per artifact.")
        return self


class PythonAddInputRequest(PythonMutation):
    name_hint: str
    artifact_type: ArtifactTypeKeyResponse
    shape: PortShape = PortShape.ONE
    required: bool = True
    connect_from: PythonAddInputEdge | None = None
    origin: PythonAddInputOrigin | None = None

    @model_validator(mode="after")
    def one_source(self) -> Self:
        if self.connect_from and self.origin:
            raise ValueError("Choose either an edge or an origin for the new input.")
        return self


class PythonRenamePortRequest(PythonMutation):
    direction: Literal["input", "output"]
    old_name: str
    new_name: str


class PythonPortImpact(_Model):
    id: str
    direction: Literal["input", "output"]
    port: str
    new_port: str | None
    action: Literal["rewritten", "broken"]
    pane_id: str | None = None


class PythonPortDiff(_Model):
    added_inputs: tuple[str, ...] = ()
    removed_inputs: tuple[str, ...] = ()
    renamed_inputs: dict[str, str] = Field(default_factory=dict)
    added_outputs: tuple[str, ...] = ()
    removed_outputs: tuple[str, ...] = ()
    renamed_outputs: dict[str, str] = Field(default_factory=dict)
    affected_edges: list[PythonPortImpact] = Field(default_factory=list)
    affected_origins: list[PythonPortImpact] = Field(default_factory=list)
    affected_cards: list[PythonPortImpact] = Field(default_factory=list)
    affected_views: list[PythonPortImpact] = Field(default_factory=list)


class PythonPreview(_Model):
    valid: bool
    code_sha256: str
    ports: DynamicPortManifest | None
    diagnostics: tuple[PythonDiagnostic, ...]
    diff: PythonPortDiff
    sequence: int
    room_epoch: UUID
