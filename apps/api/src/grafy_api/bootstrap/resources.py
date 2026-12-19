"""Concrete lifespan resources, health probe and ordered shutdown."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from fastapi import FastAPI
from grafy_core.plugins import PluginRegistry
from grafy_core.providers.clients import aclose_provider_clients
from sqlalchemy import text

from grafy_api.features.runs.service import RunService
from grafy_api.shared.app_state import RequestResources, require_resources

if TYPE_CHECKING:
    from grafy_core.application.collaboration import CollaborationService
    from grafy_core.application.output_checks import OutputCheckService
    from grafy_core.application.projects import ProjectService
    from grafy_persistence.database import Database

    from grafy_api.bootstrap.workbench import WorkbenchComponents
    from grafy_api.features.agents.conversations import AgentConversationService
    from grafy_api.features.agents.keys import AgentKeyService
    from grafy_api.features.agents.model_resolution import AgentModelResolver
    from grafy_api.features.agents.service import AgentService
    from grafy_api.features.credentials.service import CredentialService
    from grafy_api.features.feedback.service import FeedbackService
    from grafy_api.features.node_fields.service import NodeFieldOptionsService
    from grafy_api.features.node_secrets.service import NodeSecretService
    from grafy_api.realtime.checkpointing import ProjectAutoCheckpointer
    from grafy_api.realtime.hub import ProjectRoomHub
    from grafy_api.realtime.preview_stream import NodePreviewHub


@dataclass(slots=True)
class AppResources(RequestResources[RunService]):
    """Application resources constructed during API lifespan and torn down once."""

    database: Database
    workbench: WorkbenchComponents
    projects: ProjectService
    runs: RunService
    collaboration: CollaborationService
    # Review's Checked marks on step outputs.
    output_checks: OutputCheckService
    node_secrets: NodeSecretService
    node_field_options: NodeFieldOptionsService
    credentials: CredentialService
    # Reports people send about the app; read and triaged only by operators.
    feedback: FeedbackService
    # Agent history, its write-only key, and the model its next turn will dial. The
    # send/cancel routes and the room frames own everything above these three.
    agent_keys: AgentKeyService
    agent_conversations: AgentConversationService
    agent_models: AgentModelResolver
    # The turn runtime is the one Agent owner that holds tasks and open model clients, so
    # it is the one with something to stop, and it is what startup recovery marks interrupted.
    agent_turns: AgentService
    project_room_hub: ProjectRoomHub
    node_preview_hub: NodePreviewHub
    auto_checkpointer: ProjectAutoCheckpointer

    @property
    def plugin_registry(self) -> PluginRegistry:
        return self.workbench.plugin_registry

    async def check_database(self) -> None:
        async with self.database.engine.connect() as connection:
            await connection.execute(text("SELECT 1"))

    async def cleanup(self) -> None:
        # Turns first, while the room still exists: a turn's last act is to publish the
        # text it finished with, and a hub that has already shut down cannot carry it.
        await self.agent_turns.close()
        await self.node_preview_hub.shutdown()
        await self.project_room_hub.shutdown()
        await self.auto_checkpointer.shutdown()
        await self.runs.close()
        await self.workbench.wms.close()
        await self.workbench.artifact_images.close()
        # The OCR providers dial through pooled clients the family owns, so their
        # connections outlive one Run and are the last thing to close.
        await aclose_provider_clients()


def get_resources(app: FastAPI) -> AppResources:
    """Inspect concrete resources in composition and full-app tests."""
    return require_resources(app, AppResources)
