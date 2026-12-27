import asyncio
from collections.abc import Mapping, Sequence
from uuid import UUID

from grafy_client.errors import ExecutionTimeoutError
from grafy_client.models import (
    InstanceHistory,
    InstanceResult,
    InstanceState,
    Run,
    RunDetail,
    RunTarget,
    StartedRun,
    ToolCallArgument,
    ToolCallResult,
    array_items,
    object_fields,
)
from grafy_client.transport import HttpTransport


class RunClient:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def _path(self, workspace_id: UUID, project_id: UUID, suffix: str = "") -> str:
        return f"/v1/workspaces/{workspace_id}/projects/{project_id}{suffix}"

    async def start(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str | None = None,
        targets: Sequence[RunTarget] = (),
    ) -> StartedRun:
        """Ask for ``targets`` to become fresh.

        Without them it is every step of ``graph_id``, or of the whole canvas. There
        a step that only serves as a template is left out, and named in
        ``skipped_node_ids``.
        """
        payload = await self._transport.request_json(
            operation="start run",
            method="POST",
            path=self._path(workspace_id, project_id, "/runs"),
            json_payload={
                "graph_id": graph_id,
                "targets": [target.model_dump(mode="json") for target in targets],
            },
        )
        return StartedRun.model_validate(payload)

    async def get(
        self, workspace_id: UUID, project_id: UUID, run_id: UUID
    ) -> RunDetail:
        payload = await self._transport.request_json(
            operation=f"get run {run_id}",
            method="GET",
            path=self._path(workspace_id, project_id, f"/runs/{run_id}"),
        )
        return RunDetail.model_validate(payload)

    async def list(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        active: bool = False,
        graph_id: str | None = None,
        before: UUID | None = None,
    ) -> list[Run]:
        """The Project's Runs newest first, a page at a time.

        ``graph_id`` keeps the Runs started for one Graph; ``before`` is the last Run of the
        page already read, so the next page starts after it.
        """
        params: dict[str, str] = {}
        if active:
            params["active"] = "true"
        if graph_id is not None:
            params["graph_id"] = graph_id
        if before is not None:
            params["before"] = str(before)
        payload = await self._transport.request_json(
            operation="list runs",
            method="GET",
            path=self._path(workspace_id, project_id, "/runs"),
            params=params or None,
        )
        return [
            Run.model_validate(item)
            for item in array_items(object_fields(payload)["runs"])
        ]

    async def cancel(self, workspace_id: UUID, project_id: UUID, run_id: UUID) -> Run:
        payload = await self._transport.request_json(
            operation=f"cancel run {run_id}",
            method="POST",
            path=self._path(workspace_id, project_id, f"/runs/{run_id}/cancel"),
        )
        return Run.model_validate(payload)

    async def wait(
        self,
        workspace_id: UUID,
        project_id: UUID,
        run_id: UUID,
        *,
        timeout: float,
        poll_interval: float = 0.1,
    ) -> RunDetail:
        if timeout <= 0:
            raise ValueError("Run wait timeout must be positive")
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        run = await self.get(workspace_id, project_id, run_id)
        while not run.terminal:
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise ExecutionTimeoutError(
                    operation=f"wait for run {run_id}",
                    detail=f"Timed out after {timeout:g} seconds; status {run.status!r}",
                )
            await asyncio.sleep(min(poll_interval, remaining))
            run = await self.get(workspace_id, project_id, run_id)
        return run

    async def instances(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[InstanceState]:
        """The state of every step on the canvas and inside its calls."""
        payload = await self._transport.request_json(
            operation="list instance states",
            method="GET",
            path=self._path(workspace_id, project_id, "/instances"),
        )
        return [
            InstanceState.model_validate(item)
            for item in array_items(object_fields(payload)["instances"])
        ]

    async def call_node(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        node_id: str,
        arguments: Sequence[ToolCallArgument] = (),
        config_overrides: Mapping[str, object] | None = None,
        call_path: Sequence[str] = (),
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        """Compute one configured node on temporary arguments (ADR 0032).

        Needs ``view_project`` and ``start_run``; edits nothing, records no Run
        and leaves the node's instance pointer where it is. ``outputs`` names the
        output ports to return; empty means all of them.
        """
        payload = await self._transport.request_json(
            operation="call node",
            method="POST",
            path=self._path(workspace_id, project_id, f"/nodes/{node_id}/call"),
            json_payload={
                "call_path": list(call_path),
                "arguments": _call_arguments(arguments),
                "config_overrides": dict(config_overrides or {}),
                "outputs": list(outputs),
            },
        )
        return ToolCallResult.model_validate(payload)

    async def call_graph(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str,
        arguments: Sequence[ToolCallArgument] = (),
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        """Compute a Graph's open outputs from its open inputs, with no call node.

        ``outputs`` names the ones wanted; empty means every artifact output.
        Only the steps they depend on run.
        """
        payload = await self._transport.request_json(
            operation="call graph",
            method="POST",
            path=self._path(workspace_id, project_id, f"/graphs/{graph_id}/call"),
            json_payload={
                "arguments": _call_arguments(arguments),
                "outputs": list(outputs),
            },
        )
        return ToolCallResult.model_validate(payload)

    async def instance_result(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        node_id: str,
        call_path: Sequence[str] = (),
    ) -> InstanceResult:
        payload = await self._transport.request_json(
            operation="get instance result",
            method="GET",
            path=self._path(workspace_id, project_id, "/instance-result"),
            params={
                "node_id": node_id,
                "call_path": list(call_path),
            },
        )
        return InstanceResult.model_validate(payload)

    async def instance_history(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        node_id: str,
        call_path: Sequence[str] = (),
        limit: int = 20,
    ) -> InstanceHistory:
        payload = await self._transport.request_json(
            operation="get instance history",
            method="GET",
            path=self._path(workspace_id, project_id, "/instance-history"),
            params={
                "node_id": node_id,
                "call_path": list(call_path),
                "limit": limit,
            },
        )
        return InstanceHistory.model_validate(payload)


def _call_arguments(arguments: Sequence[ToolCallArgument]) -> list[object]:
    return [
        argument.model_dump(mode="json", exclude_none=True) for argument in arguments
    ]
