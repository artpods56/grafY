"""Plan edits against one Project head and commit them at exactly that head."""

import asyncio
import logging
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from hashlib import sha256
from uuid import UUID, uuid4

from grafy_core.application.collaboration import CollaborationService
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.code.python_ast import (
    DEFAULT_PYTHON_CODE,
    DEFAULT_PYTHON_PORTS,
    analyze_python_source,
    rename_python_port,
    splice_python_input,
)
from grafy_core.contracts.files import BUILTIN_FILE_FORMATS
from grafy_core.domain.collaboration import (
    AddEdgeCommand,
    AddOriginCommand,
    CommandReceiptOutcome,
    ProjectCommand,
    ProjectCommandReceipt,
    ProjectHead,
    UpdateNodeConfigurationCommand,
    commands_as_applied,
)
from grafy_core.domain.errors import (
    CollaborationIdempotencyMismatchError,
    NotFoundError,
)
from grafy_core.domain.graph_documents import CanvasEdge, CanvasNode, CanvasOrigin
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.nodes import DynamicPortManifest
from grafy_core.nodes.dynamic_ports import read_dynamic_ports
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.collaboration import ArtifactCollaborationUnitOfWorkPort
from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.features.python_nodes.changes import plan_changes
from grafy_api.features.python_nodes.errors import InvalidPythonCode
from grafy_api.features.python_nodes.wiring import resolve_origin, validate_input
from grafy_api.features.python_nodes.contracts import (
    PythonAddInputRequest,
    PythonApplyRequest,
    PythonMutation,
    PythonPortDiff,
    PythonPortRenames,
    PythonPreview,
    PythonPreviewRequest,
    PythonRenamePortRequest,
)
from grafy_api.features.runs.contracts import RunAccess
from grafy_api.realtime.checkpointing import ProjectAutoCheckpointer
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.publish import publish_accepted_command, rederive_instances

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class PythonStep:
    head: ProjectHead
    node: CanvasNode
    code: str
    ports: DynamicPortManifest


@dataclass(frozen=True)
class AppliedCode:
    code: str
    code_sha256: str
    ports: DynamicPortManifest
    sequence: int
    room_epoch: UUID
    diff: PythonPortDiff
    input_name: str | None = None
    edge_id: str | None = None
    origin_id: str | None = None


@dataclass(frozen=True)
class SubmittedEdit:
    receipt: ProjectCommandReceipt
    node_id: str
    request_hash: bytes
    commands: tuple[ProjectCommand, ...]
    result: AppliedCode


def _request_hash(request: PythonMutation) -> bytes:
    # Ignore server-generated defaults, notably an omitted origin sequence_id.
    return sha256(request.model_dump_json(exclude_unset=True).encode()).digest()


class PythonNodes:
    def __init__(
        self,
        collaboration: CollaborationService,
        registry: PluginRegistry,
        hub: ProjectRoomHub,
        runs: RunAccess,
        checkpointer: ProjectAutoCheckpointer,
        uow_factory: Callable[[], IdentityUnitOfWorkPort],
        recent: deque[SubmittedEdit],
    ):
        self._collaboration = collaboration
        self._resolver = RegistryPortResolver(registry)
        self._recent = recent
        self._available = frozenset(
            spec.key
            for spec in (*BUILTIN_FILE_FORMATS, *registry.artifact_types)
            if spec.key.id != "file.blob"
        )
        self._hub = hub
        self._runs = runs
        self._checkpointer = checkpointer
        self._uow_factory = uow_factory

    async def load(
        self, access: WorkspaceAccess, project_id: UUID, node_id: str
    ) -> PythonStep:
        head = await self._collaboration.get_head(
            actor=access.actor, workspace_id=access.workspace_id, project_id=project_id
        )
        for node in head.document.nodes:
            if (
                node.id == node_id
                and node.kind == "builtin"
                and node.operator_id == "python.execute"
                and node.operator_version == 1
            ):
                config = node.config_dict()
                code = config.get("code", DEFAULT_PYTHON_CODE)
                ports = (
                    read_dynamic_ports(config["ports"], {"environment"}, set())
                    if "ports" in config
                    else DEFAULT_PYTHON_PORTS
                )
                return PythonStep(
                    head, node, code if isinstance(code, str) else "", ports
                )
        raise NotFoundError("Python node", node_id)

    def _plan(
        self, step: PythonStep, code: str, renames: PythonPortRenames | None
    ) -> tuple[PythonPreview, tuple[ProjectCommand, ...]]:
        analysis = analyze_python_source(code, available_artifact_types=self._available)
        diff = PythonPortDiff()
        commands: tuple[ProjectCommand, ...] = ()
        diagnostics = analysis.diagnostics
        if analysis.manifest:
            diff, commands, diagnostics = plan_changes(
                step.head.document,
                step.node.id,
                step.ports,
                analysis.manifest,
                renames or PythonPortRenames(),
                self._resolver,
            )
        return PythonPreview(
            valid=not diagnostics,
            code_sha256=analysis.code_sha256,
            ports=analysis.manifest,
            diagnostics=diagnostics,
            diff=diff,
            sequence=step.head.collaboration_sequence,
            room_epoch=step.head.room_epoch,
        ), commands

    async def preview(
        self, step: PythonStep, request: PythonPreviewRequest
    ) -> PythonPreview:
        preview, _ = await asyncio.to_thread(
            self._plan, step, request.code, request.renames
        )
        return preview

    async def _replay(
        self, access: WorkspaceAccess, step: PythonStep, request: PythonMutation
    ) -> AppliedCode | None:
        if request.command_id is None:
            return None
        # The receipt signs the original batch, including pre-edit expected
        # values. Re-splicing the current source would produce a different batch.
        for edit in reversed(self._recent):
            receipt = edit.receipt
            if (receipt.workspace_id, receipt.project_id, receipt.command_id) != (
                access.workspace_id,
                step.head.project_id,
                request.command_id,
            ):
                continue
            if edit.node_id != step.node.id or edit.request_hash != _request_hash(
                request
            ):
                raise CollaborationIdempotencyMismatchError(
                    workspace_id=access.workspace_id,
                    graph_id=step.head.project_id,
                    command_id=request.command_id,
                )
            await self._collaboration.submit_commands(
                actor=access.actor,
                workspace_id=receipt.workspace_id,
                project_id=receipt.project_id,
                command_id=receipt.command_id,
                observed_sequence=receipt.accepted_sequence - 1,
                observed_room_epoch=receipt.room_epoch,
                commands=edit.commands,
                require_exact_sequence=True,
            )
            return edit.result
        return None

    async def apply(
        self, access: WorkspaceAccess, step: PythonStep, request: PythonApplyRequest
    ) -> AppliedCode:
        if replay := await self._replay(access, step, request):
            return replay
        return await self._commit(access, step, request, request.code, request.renames)

    async def rename(
        self,
        access: WorkspaceAccess,
        step: PythonStep,
        request: PythonRenamePortRequest,
    ) -> AppliedCode:
        if replay := await self._replay(access, step, request):
            return replay
        result = await asyncio.to_thread(
            rename_python_port,
            step.code,
            direction=request.direction,
            old_name=request.old_name,
            new_name=request.new_name,
        )
        if result.diagnostics:
            raise InvalidPythonCode(result.diagnostics)
        renames = PythonPortRenames()
        mapping = renames.inputs if request.direction == "input" else renames.outputs
        mapping[request.old_name] = request.new_name
        return await self._commit(access, step, request, result.source, renames)

    async def add_input(
        self, access: WorkspaceAccess, step: PythonStep, request: PythonAddInputRequest
    ) -> AppliedCode:
        if replay := await self._replay(access, step, request):
            return replay
        key = ArtifactTypeKey(
            request.artifact_type.id, request.artifact_type.schema_version
        )
        result = await asyncio.to_thread(
            splice_python_input,
            step.code,
            name_hint=request.name_hint,
            artifact_type=key,
            shape=request.shape,
            required=request.required,
        )
        if result.input_name is None:
            raise InvalidPythonCode(result.diagnostics)
        return await self._commit(
            access, step, request, result.source, None, input_name=result.input_name
        )

    async def _commit(
        self,
        access: WorkspaceAccess,
        step: PythonStep,
        request: PythonMutation,
        code: str,
        renames: PythonPortRenames | None,
        *,
        input_name: str | None = None,
    ) -> AppliedCode:
        preview, rewrites = await asyncio.to_thread(self._plan, step, code, renames)
        if preview.diagnostics or preview.ports is None:
            raise InvalidPythonCode(preview.diagnostics)
        config = step.node.config_dict()
        values = {
            "code": code,
            "code_sha256": preview.code_sha256,
            "ports": preview.ports.model_dump(mode="json"),
        }
        commands: list[ProjectCommand] = [
            UpdateNodeConfigurationCommand(
                node_id=step.node.id,
                field=field,
                value=value,
                expected_value=config.get(field),
            )
            for field, value in values.items()
        ]
        commands.extend(rewrites)
        command_id = request.command_id or uuid4()
        edge_id = origin_id = None
        if isinstance(request, PythonAddInputRequest) and input_name:
            feed: CanvasEdge | CanvasOrigin | None = None
            if edge := request.connect_from:
                edge_id = f"edge-{command_id}"
                feed = CanvasEdge(
                    id=edge_id,
                    from_node=edge.from_node,
                    from_port=edge.from_port,
                    to_node=step.node.id,
                    to_port=input_name,
                    collection_mode=edge.collection_mode,
                    conversion_path=edge.conversion_path,
                )
                commands.append(AddEdgeCommand(edge=feed))
            elif origin := request.origin:
                origin_id = f"origin-{command_id}"
                async with self._uow_factory() as uow:
                    if not isinstance(uow, ArtifactCollaborationUnitOfWorkPort):
                        raise TypeError(
                            "Placing an artifact requires an artifact repository"
                        )
                    value = await resolve_origin(uow.artifacts, step.head, origin)
                feed = CanvasOrigin(
                    id=origin_id,
                    to_node=step.node.id,
                    to_port=input_name,
                    value=value,
                    role=origin.role,
                    source_card_ids=origin.source_card_ids,
                    collection_mode=origin.collection_mode,
                    conversion_path=origin.conversion_path,
                )
                commands.append(AddOriginCommand(origin=feed))
            proposed_node = step.node.model_copy(
                update={"config": {**config, **values}}
            )
            await asyncio.to_thread(
                validate_input,
                step.head,
                proposed_node,
                input_name,
                feed,
                self._resolver,
            )
        workspace_id, project_id = step.head.workspace_id, step.head.project_id
        head, receipt = await self._collaboration.submit_commands(
            actor=access.actor,
            workspace_id=workspace_id,
            project_id=project_id,
            command_id=command_id,
            observed_sequence=request.observed_sequence
            if request.observed_sequence is not None
            else preview.sequence,
            observed_room_epoch=request.observed_room_epoch or preview.room_epoch,
            commands=tuple(commands),
            require_exact_sequence=True,
        )
        applied = AppliedCode(
            code,
            preview.code_sha256,
            preview.ports,
            receipt.accepted_sequence,
            receipt.room_epoch,
            preview.diff,
            input_name,
            edge_id,
            origin_id,
        )
        if request.command_id is not None:
            self._recent.append(
                SubmittedEdit(
                    receipt,
                    step.node.id,
                    _request_hash(request),
                    tuple(commands),
                    applied,
                )
            )
        if receipt.outcome is not CommandReceiptOutcome.IDEMPOTENT_REPLAY:
            self._checkpointer.note_head_advanced(head)
            try:
                await publish_accepted_command(
                    self._hub,
                    actor=access.actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    commands=commands_as_applied(tuple(commands), head.document),
                    receipt=receipt,
                    uow_factory=self._uow_factory,
                )
            except Exception:
                logger.exception(
                    "python_command_publish_failed project_id=%s", project_id
                )
            await rederive_instances(
                self._runs, workspace_id=workspace_id, project_id=project_id
            )
        return applied
