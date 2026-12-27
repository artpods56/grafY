from datetime import datetime
from typing import Self
from uuid import UUID

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.artifacts.conversion_types import MAX_ARTIFACT_CONVERSION_HOPS
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphConversion, GraphIdentifier
from grafy_core.domain.run_failures import FailureCode
from grafy_core.domain.runs import Run, RunStatus, RunStep, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import InstanceHistoryEntry, StoredResult
from grafy_core.kernel.state import InstanceState
from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from grafy_api.features.runs.contracts import InstanceStateSnapshot


class RunApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class RunTargetRequest(RunApiModel):
    node_id: GraphIdentifier
    call_path: tuple[GraphIdentifier, ...] = ()

    def to_target(self) -> RunTarget:
        return RunTarget(node_id=self.node_id, call_path=self.call_path)


class StartRunRequest(RunApiModel):
    """The steps to run, or one Graph, or with neither the whole canvas."""

    graph_id: GraphIdentifier | None = Field(
        default=None,
        description=(
            "The Graph the Run is started for. Without targets, every step of it runs."
        ),
    )
    targets: tuple[RunTargetRequest, ...] = Field(
        default=(),
        description=(
            "Steps by id, with the call path for one inside a call. Empty means "
            "every step of `graph_id`, or of the whole canvas."
        ),
    )


class RunStarterResponse(RunApiModel):
    """Who started a Run, named for anyone who may read the Run."""

    id: UUID
    display_name: str | None = Field(
        description=(
            "The starter's name while they are a member of the Workspace; null for "
            "a former member, whom a client calls one."
        )
    )


class RunResponse(RunApiModel):
    id: UUID
    workspace_id: UUID
    project_id: UUID
    scope_graph_id: str | None = Field(
        description="The Graph the Run was started for, if it was started for one."
    )
    targets: tuple[RunTargetRequest, ...]
    source_names: tuple[str, ...] | None = Field(
        default=None,
        description=(
            "Distinct source names captured when this Run started, including inputs "
            "of cached steps. Empty when none were named. Null for older Runs or "
            "without view_artifacts."
        ),
    )
    started_by_user_id: UUID | None
    started_by: RunStarterResponse | None = Field(
        description="Who started the Run; null when nobody is recorded."
    )
    status: RunStatus
    created_at: datetime
    finished_at: datetime | None
    error: str | None = Field(
        description="The failing steps' own messages, for logs and old clients."
    )
    error_code: FailureCode | None = Field(
        description=(
            "Why the Run did not succeed: the code of its first failed step in "
            "plan order. Null while running, after success or cancellation, and "
            "for Runs that failed before codes were recorded."
        )
    )
    error_detail: dict[str, object] | None = Field(
        description=(
            "The first failed step's detail, plus `failed_steps` (how many failed) "
            "and `step` (`node_id`, `call_path` of the first one)."
        )
    )

    @classmethod
    def from_run(
        cls,
        run: Run,
        *,
        include_sources: bool,
        started_by: RunStarterResponse | None = None,
    ) -> "RunResponse":
        return cls(
            id=run.id,
            workspace_id=run.workspace_id,
            project_id=run.project_id,
            scope_graph_id=run.scope_graph_id,
            source_names=run.source_names if include_sources else None,
            targets=tuple(
                RunTargetRequest(node_id=target.node_id, call_path=target.call_path)
                for target in run.targets
            ),
            started_by_user_id=run.started_by_user_id,
            started_by=started_by,
            status=run.status,
            created_at=run.created_at,
            finished_at=run.finished_at,
            error=run.error,
            error_code=run.error_code,
            error_detail=run.error_detail,
        )


class RunDetailResponse(RunResponse):
    steps: tuple[RunStep, ...]


class StartedRunResponse(RunResponse):
    skipped_node_ids: tuple[str, ...] = Field(
        description=(
            "Steps a Run of the whole canvas left out: they belong to a Graph and "
            "miss an input only a caller supplies, or read such a step there."
        )
    )

    @classmethod
    def from_started(
        cls, response: RunResponse, skipped_node_ids: tuple[str, ...]
    ) -> "StartedRunResponse":
        return cls(**dict(response), skipped_node_ids=skipped_node_ids)


class RunListResponse(RunApiModel):
    """The Runs of one Project newest first: active ones, one Graph's, or a page."""

    runs: list[RunResponse]


class InstanceKeyResponse(RunApiModel):
    project_id: UUID
    call_path: tuple[str, ...]
    node_id: str
    map_index: int | None = Field(default=None, ge=0)

    @classmethod
    def from_key(cls, key: InstanceKey) -> "InstanceKeyResponse":
        return cls(
            project_id=UUID(key.project_id),
            call_path=key.call_path,
            node_id=key.node_id,
            map_index=key.map_index,
        )


class InstanceStateResponse(RunApiModel):
    key: InstanceKeyResponse
    state: InstanceState
    fingerprint: str
    last_result_fingerprint: str | None
    error: str | None
    error_code: FailureCode | None = Field(
        description=(
            "Why a failed instance failed. Null unless the state is failed, and for "
            "a failure recorded before codes were."
        )
    )
    error_detail: dict[str, object] | None

    @classmethod
    def from_snapshot(cls, snapshot: InstanceStateSnapshot) -> "InstanceStateResponse":
        return cls(
            key=InstanceKeyResponse.from_key(snapshot.key),
            state=snapshot.state,
            fingerprint=snapshot.fingerprint,
            last_result_fingerprint=snapshot.last_result_fingerprint,
            error=snapshot.error,
            error_code=snapshot.error_code,
            error_detail=snapshot.error_detail,
        )


class InstanceStateListResponse(RunApiModel):
    """Every instance on the canvas and inside its calls, with its derived state."""

    instances: list[InstanceStateResponse]


class InstanceResultsRequest(RunApiModel):
    node_ids: list[GraphIdentifier] = Field(min_length=1, max_length=100)


class InstanceResultResponse(RunApiModel):
    instance: InstanceStateResponse
    result_fingerprint: str | None
    outputs: dict[str, ArtifactOutputValue] | None
    created_at: datetime | None

    @classmethod
    def from_result(
        cls,
        snapshot: InstanceStateSnapshot,
        result: StoredResult | None,
    ) -> "InstanceResultResponse":
        return cls(
            instance=InstanceStateResponse.from_snapshot(snapshot),
            result_fingerprint=None if result is None else result.fingerprint,
            outputs=None if result is None else dict(result.outputs),
            created_at=None if result is None else result.created_at,
        )


class InstanceHistoryEntryResponse(RunApiModel):
    """One output an instance had, what produced it, and whether it shows now."""

    id: UUID
    fingerprint: str
    recorded_at: datetime
    run_id: UUID | None = Field(
        description=(
            "The Run whose demand computed this output; null when none was known."
        )
    )
    started_by: RunStarterResponse | None = Field(
        description="Who started that Run; null when nobody is recorded."
    )
    settings: dict[str, object] | None = Field(
        description=(
            "The step's operator and public config, and each connected engine's "
            "under `engines`; never a secret. Null when none was recorded."
        )
    )
    outputs: dict[str, ArtifactOutputValue] | None = Field(
        description="The output, by port; null only if its result is gone."
    )
    current: bool = Field(
        description=(
            "Whether this is the output `instance-result` shows for the instance now."
        )
    )

    @classmethod
    def from_entry(
        cls,
        entry: InstanceHistoryEntry,
        result: StoredResult | None,
        *,
        started_by: RunStarterResponse | None,
        current_fingerprint: str | None,
    ) -> "InstanceHistoryEntryResponse":
        return cls(
            id=entry.id,
            fingerprint=entry.fingerprint,
            recorded_at=entry.recorded_at,
            run_id=entry.run_id,
            started_by=started_by,
            settings=None if entry.settings is None else dict(entry.settings),
            outputs=None if result is None else dict(result.outputs),
            current=entry.fingerprint == current_fingerprint,
        )


class InstanceHistoryResponse(RunApiModel):
    entries: list[InstanceHistoryEntryResponse] = Field(
        description="Newest first, at most 20."
    )


class InlineToolArgument(RunApiModel):
    """A registered inline JSON artifact, limited to 1 MiB of canonical UTF-8."""

    artifact_type: str
    schema_version: int = 1
    payload: dict[str, JsonValue]


class CallNodeToolArgument(RunApiModel):
    """One tool input. Supply exactly one of value or inline."""

    to_port: GraphIdentifier
    to_plug: GraphIdentifier | None = None
    value: ArtifactRef | ArtifactRefSequence | None = None
    inline: InlineToolArgument | None = None
    conversion_path: tuple[GraphConversion, ...] = Field(
        default=(),
        max_length=MAX_ARTIFACT_CONVERSION_HOPS,
    )

    @model_validator(mode="after")
    def validate_argument(self) -> Self:
        if (self.value is None) == (self.inline is None):
            raise ValueError("Provide exactly one of value or inline")
        return self


class CallGraphToolRequest(RunApiModel):
    """Arguments keyed by the names of the Graph's exposed inputs."""

    arguments: tuple[CallNodeToolArgument, ...] = ()
    outputs: tuple[GraphIdentifier, ...] = Field(
        default=(),
        description=(
            "Exposed artifact outputs to compute. Empty means every one of them. "
            "Only the steps these outputs depend on run."
        ),
    )


class CallNodeToolRequest(RunApiModel):
    """Arguments and scalar config for one node, computed without a Run."""

    call_path: tuple[GraphIdentifier, ...] = ()
    arguments: tuple[CallNodeToolArgument, ...] = ()
    outputs: tuple[GraphIdentifier, ...] = Field(
        default=(),
        description=(
            "Outputs to return. Empty means every one of them. On a call node, "
            "only the steps these outputs depend on run."
        ),
    )
    config_overrides: dict[str, JsonValue] = Field(
        default_factory=dict,
        description=(
            "Scalar config fields the node publishes as config inputs. Secret "
            "dependencies, egress origins, shape fields and hidden settings are "
            "rejected."
        ),
    )


class CallNodeToolResponse(RunApiModel):
    """Graph calls include stored output fingerprints and a stable call fingerprint."""

    fingerprint: str
    outputs: dict[str, ArtifactOutputValue]
    output_fingerprints: dict[str, str] | None = None
