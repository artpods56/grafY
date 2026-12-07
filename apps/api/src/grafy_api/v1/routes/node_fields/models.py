from typing import TYPE_CHECKING, ClassVar

from pydantic import BaseModel, ConfigDict

from grafy_core.field_options import FieldOptionsStatus

if TYPE_CHECKING:
    from grafy_core.field_options import FieldOptionsResult


class NodeFieldApiModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid")


class NodeFieldOptionResponse(NodeFieldApiModel):
    value: str
    label: str | None = None


class NodeFieldOptionsResponse(NodeFieldApiModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

    status: FieldOptionsStatus
    options: list[NodeFieldOptionResponse]
    total_count: int
    truncated: bool
    message: str | None = None
    curated: bool = False

    @classmethod
    def from_result(cls, result: "FieldOptionsResult") -> "NodeFieldOptionsResponse":
        return cls(
            status=result.status,
            options=[
                NodeFieldOptionResponse(value=option.value, label=option.label)
                for option in result.options
            ],
            total_count=result.total_count,
            truncated=result.truncated,
            message=result.message,
            curated=result.curated,
        )
