from typing import Self
from uuid import UUID

from grafy_core.nodes import DynamicPortManifest

from grafy_api.features.python_nodes.contracts import PythonPortDiff
from grafy_api.features.python_nodes.service import AppliedCode
from grafy_api.shared.http_models import ApiResponse


class PythonApplyResponse(ApiResponse):
    code: str
    code_sha256: str
    ports: DynamicPortManifest
    sequence: int
    room_epoch: UUID
    diff: PythonPortDiff


class PythonAddInputResponse(PythonApplyResponse):
    input_name: str
    edge_id: str | None
    origin_id: str | None


class PythonRenamePortResponse(PythonApplyResponse):
    rewritten_edges: tuple[str, ...]
    rewritten_origins: tuple[str, ...]
    rewritten_cards: tuple[str, ...]
    rewritten_views: tuple[str, ...]

    @classmethod
    def from_edit(cls, edit: AppliedCode) -> Self:
        diff = edit.diff
        return cls(
            code=edit.code,
            code_sha256=edit.code_sha256,
            ports=edit.ports,
            sequence=edit.sequence,
            room_epoch=edit.room_epoch,
            diff=diff,
            rewritten_edges=tuple(
                dict.fromkeys(item.id for item in diff.affected_edges)
            ),
            rewritten_origins=tuple(item.id for item in diff.affected_origins),
            rewritten_cards=tuple(item.id for item in diff.affected_cards),
            rewritten_views=tuple(
                dict.fromkeys(item.id for item in diff.affected_views)
            ),
        )
