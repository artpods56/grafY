from collections.abc import Callable, Mapping
from typing import Protocol, cast
from uuid import UUID

from grafy_core.artifact_contracts import HTML_PAGE, HtmlPage, HtmlPageSource
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactTypeKey,
)
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.runtime.artifact_values import EncodedArtifact, encode_inline_payload

from grafy_api.features.agents.toolbox import (
    ArgumentArtifacts,
    JsonType,
)


class StoreArgument(Protocol):
    async def __call__(
        self,
        uow: UnitOfWorkPort,
        workspace_id: UUID,
        key: ArtifactTypeKey,
        encoded: EncodedArtifact,
        *,
        written_by: str,
    ) -> ArtifactRef: ...


class ContentAddressedArguments(ArgumentArtifacts):
    """Model-written values as inline artifacts, one artifact per distinct content."""

    def __init__(
        self,
        *,
        registry: PluginRegistry,
        store_argument: StoreArgument,
        unit_of_work_factory: Callable[[], UnitOfWorkPort],
    ) -> None:
        self._store_argument = store_argument
        self._uow_factory = unit_of_work_factory
        self._json_types: dict[ArtifactTypeKey, JsonType] = {}
        for spec in registry.artifact_types:
            if spec.materialized_json_type not in ("string", "integer"):
                continue
            properties = spec.payload_schema.get("properties")
            if not isinstance(properties, dict) or properties.keys() != {"value"}:
                continue
            self._json_types[spec.key] = (
                "string" if spec.materialized_json_type == "string" else "integer"
            )

    def json_type(self, key: ArtifactTypeKey) -> JsonType | None:
        return self._json_types.get(key)

    async def ref_for(
        self,
        *,
        workspace_id: UUID,
        key: ArtifactTypeKey,
        value: str | int,
    ) -> ArtifactRef:
        payload: dict[str, object] = {"value": value}
        async with self._uow_factory() as uow:
            ref = await self._store_argument(
                uow,
                workspace_id,
                key,
                encode_inline_payload(payload),
                written_by="agent_tool_call",
            )
            await uow.commit()
        return ref

    async def page_for(
        self,
        *,
        workspace_id: UUID,
        html: str,
        sources: Mapping[str, ArtifactRef],
    ) -> ArtifactRef:
        page = HtmlPage(
            html=html,
            sources={
                name: HtmlPageSource(
                    artifact_id=ref.artifact_id,
                    artifact_type=ref.artifact_type,
                    schema_version=ref.schema_version,
                )
                for name, ref in sources.items()
            },
        )
        key = HTML_PAGE.key
        payload = cast(dict[str, object], page.model_dump(mode="json"))
        async with self._uow_factory() as uow:
            ref = await self._store_argument(
                uow,
                workspace_id,
                key,
                encode_inline_payload(payload),
                written_by="agent_tool_call",
            )
            await uow.commit()
        return ref

    async def get_artifact(
        self, *, workspace_id: UUID, artifact_id: UUID
    ) -> ArtifactObject | None:
        async with self._uow_factory() as uow:
            return await uow.artifacts.get(workspace_id, artifact_id)
