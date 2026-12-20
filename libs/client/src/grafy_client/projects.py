from collections.abc import Mapping, Sequence
from typing import Literal
from uuid import UUID, uuid4

from grafy_core.domain.collaboration import (
    AddGraphCommand,
    InGraphCommand,
    ProjectCommand,
    RenameGraphCommand,
    ReplaceDocumentCommand,
    ReplacePresentationCommand,
)
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_core.domain.graph_documents import GraphDocument
from pydantic import SecretStr

from grafy_client.models import (
    CredentialVerification,
    ImportedProject,
    NodeSecretDetail,
    Project,
    ProjectCheckpoint,
    ProjectCheckpointSummary,
    ProjectExport,
    ProjectFolder,
    ProjectHead,
    ProjectNodeSecrets,
    ProjectOrganization,
    ProjectSummary,
    SubmittedCommands,
    UserProjectState,
    array_items,
    object_fields,
)
from grafy_client.transport import HttpTransport


def _command_payload(command: ProjectCommand) -> dict[str, object]:
    # An omitted list preserves saved Views. Sending the default [] deletes them.
    if isinstance(command, InGraphCommand) and isinstance(
        command.command, ReplacePresentationCommand
    ):
        if "views" not in command.command.presentation.model_fields_set:
            return command.model_dump(
                mode="json", exclude={"command": {"presentation": {"views"}}}
            )
    return command.model_dump(mode="json")


class ProjectClient:
    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def _path(self, workspace_id: UUID, suffix: str = "") -> str:
        return f"/v1/workspaces/{workspace_id}/projects{suffix}"

    async def create(
        self,
        workspace_id: UUID,
        *,
        name: str,
        graph_id: str = "main",
        graph_name: str = "Main",
    ) -> Project:
        payload = await self._transport.request_json(
            operation="create project",
            method="POST",
            path=self._path(workspace_id),
            json_payload={
                "name": name,
                "graph_id": graph_id,
                "graph_name": graph_name,
            },
        )
        return Project.model_validate(payload)

    async def list(self, workspace_id: UUID) -> list[ProjectSummary]:
        payload = await self._transport.request_json(
            operation="list projects",
            method="GET",
            path=self._path(workspace_id),
        )
        return [
            ProjectSummary.model_validate(item)
            for item in array_items(object_fields(payload)["projects"])
        ]

    async def get(self, workspace_id: UUID, project_id: UUID) -> Project:
        payload = await self._transport.request_json(
            operation="get project",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}"),
        )
        return Project.model_validate(payload)

    async def head(self, workspace_id: UUID, project_id: UUID) -> ProjectHead:
        payload = await self._transport.request_json(
            operation="get project head",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}/head"),
        )
        return ProjectHead.model_validate(payload)

    async def export_project(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        revision: int | None = None,
    ) -> ProjectExport:
        """Export a whole Project (or a specific checkpoint revision) as portable JSON."""
        params = {"revision": revision} if revision is not None else None
        payload = await self._transport.request_json(
            operation="export project",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}/export"),
            params=params,
        )
        return ProjectExport.model_validate(payload)

    async def import_project(
        self,
        workspace_id: UUID,
        export_payload: ProjectExport | Mapping[str, object],
        *,
        name: str | None = None,
        project_id: UUID | None = None,
        command_id: UUID | None = None,
    ) -> ImportedProject:
        """Import a portable Project JSON envelope into ``workspace_id``."""
        body: dict[str, object] = (
            export_payload.model_dump(mode="json")
            if isinstance(export_payload, ProjectExport)
            else dict(export_payload)
        )
        if name is not None:
            body["name"] = name
        if project_id is not None:
            body["project_id"] = str(project_id)
        if command_id is not None:
            body["command_id"] = str(command_id)
        payload = await self._transport.request_json(
            operation="import project",
            method="POST",
            path=self._path(workspace_id, "/import"),
            json_payload=body,
        )
        return ImportedProject.model_validate(payload)

    async def submit_commands(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        head: ProjectHead,
        commands: Sequence[ProjectCommand],
        command_id: UUID | None = None,
    ) -> SubmittedCommands:
        """Apply a batch against ``head``; it is accepted or rejected as a whole."""
        if not commands:
            raise ValueError("A command batch must not be empty")
        payload = await self._transport.request_json(
            operation="submit project commands",
            method="POST",
            path=self._path(workspace_id, f"/{project_id}/commands"),
            json_payload={
                "command_id": str(command_id or uuid4()),
                "room_epoch": str(head.room_epoch),
                "observed_sequence": head.collaboration_sequence,
                "commands": [_command_payload(command) for command in commands],
            },
        )
        return SubmittedCommands.model_validate(payload)

    async def apply(
        self,
        workspace_id: UUID,
        project_id: UUID,
        commands: Sequence[ProjectCommand],
        *,
        checkpoint: bool = False,
        command_id: UUID | None = None,
    ) -> SubmittedCommands:
        """Apply a batch against the live head, then optionally checkpoint it.

        The head is read immediately before the batch, so a concurrent edit between
        the two requests surfaces as a 409 rather than overwriting it. With
        ``checkpoint`` the returned head is the checkpointed one.
        """
        head = await self.head(workspace_id, project_id)
        submitted = await self.submit_commands(
            workspace_id,
            project_id,
            head=head,
            commands=commands,
            command_id=command_id,
        )
        if not checkpoint:
            return submitted
        checkpointed = await self.checkpoint(
            workspace_id, project_id, head=submitted.head
        )
        return submitted.model_copy(update={"head": checkpointed})

    async def upsert_graph(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str,
        document: GraphDocument,
        name: str | None = None,
        checkpoint: bool = True,
    ) -> ProjectHead:
        """Make ``graph_id`` hold exactly ``document``, adding the Graph if absent.

        One validated batch: ``add_graph`` for a new Graph, otherwise
        ``replace_document`` (and ``rename_graph`` when ``name`` differs). An
        unchanged Graph sends no batch. The previous document stays reachable
        through the checkpoint history.
        """
        head = await self.head(workspace_id, project_id)
        existing = next(
            (graph for graph in head.document.graphs if graph.id == graph_id), None
        )
        commands: list[ProjectCommand] = []
        if existing is None:
            commands.append(
                AddGraphCommand(
                    graph_id=graph_id, name=name or graph_id, document=document
                )
            )
        else:
            if existing.document != document:
                commands.append(
                    InGraphCommand(
                        graph_id=graph_id,
                        command=ReplaceDocumentCommand(document=document),
                    )
                )
            if name is not None and name != existing.name:
                commands.append(
                    RenameGraphCommand(
                        graph_id=graph_id, name=name, expected_name=existing.name
                    )
                )
        if commands:
            head = (
                await self.submit_commands(
                    workspace_id, project_id, head=head, commands=commands
                )
            ).head
        if checkpoint and head.collaboration_sequence != head.checkpoint_sequence:
            head = await self.checkpoint(workspace_id, project_id, head=head)
        return head

    async def checkpoint(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        head: ProjectHead,
    ) -> ProjectHead:
        payload = await self._transport.request_json(
            operation="checkpoint project",
            method="POST",
            path=self._path(workspace_id, f"/{project_id}/checkpoints"),
            json_payload={
                "expected_room_epoch": str(head.room_epoch),
                "expected_sequence": head.collaboration_sequence,
            },
        )
        return ProjectHead.model_validate(object_fields(payload)["head"])

    async def list_folders(self, workspace_id: UUID) -> list[ProjectFolder]:
        payload = await self._transport.request_json(
            operation="list project folders",
            method="GET",
            path=f"/v1/workspaces/{workspace_id}/project-folders",
        )
        return [
            ProjectFolder.model_validate(item)
            for item in array_items(object_fields(payload)["folders"])
        ]

    async def create_folder(
        self,
        workspace_id: UUID,
        *,
        name: str,
    ) -> ProjectFolder:
        payload = await self._transport.request_json(
            operation="create project folder",
            method="POST",
            path=f"/v1/workspaces/{workspace_id}/project-folders",
            json_payload={"name": name},
        )
        return ProjectFolder.model_validate(payload)

    async def rename_folder(
        self,
        workspace_id: UUID,
        folder_id: UUID,
        *,
        name: str,
    ) -> ProjectFolder:
        payload = await self._transport.request_json(
            operation="rename project folder",
            method="PATCH",
            path=f"/v1/workspaces/{workspace_id}/project-folders/{folder_id}",
            json_payload={"name": name},
        )
        return ProjectFolder.model_validate(payload)

    async def delete_folder(self, workspace_id: UUID, folder_id: UUID) -> None:
        _ = await self._transport.send(
            operation="delete project folder",
            method="DELETE",
            path=f"/v1/workspaces/{workspace_id}/project-folders/{folder_id}",
        )

    async def assign_folder(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        folder_id: UUID | None,
    ) -> ProjectOrganization:
        payload = await self._transport.request_json(
            operation="assign project folder",
            method="PUT",
            path=self._path(workspace_id, f"/{project_id}/folder"),
            json_payload={
                "folder_id": str(folder_id) if folder_id is not None else None,
            },
        )
        return ProjectOrganization.model_validate(payload)

    async def archive(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        payload = await self._transport.request_json(
            operation="archive project",
            method="PUT",
            path=self._path(workspace_id, f"/{project_id}/archive"),
        )
        return ProjectOrganization.model_validate(payload)

    async def unarchive(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectOrganization:
        payload = await self._transport.request_json(
            operation="unarchive project",
            method="DELETE",
            path=self._path(workspace_id, f"/{project_id}/archive"),
        )
        return ProjectOrganization.model_validate(payload)

    async def star(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> UserProjectState:
        payload = await self._transport.request_json(
            operation="star project",
            method="PUT",
            path=self._path(workspace_id, f"/{project_id}/star"),
        )
        return UserProjectState.model_validate(payload)

    async def unstar(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> UserProjectState:
        payload = await self._transport.request_json(
            operation="unstar project",
            method="DELETE",
            path=self._path(workspace_id, f"/{project_id}/star"),
        )
        return UserProjectState.model_validate(payload)

    async def copy(
        self,
        workspace_id: UUID,
        source_project_id: UUID,
        *,
        head: ProjectHead,
        source_workspace_id: UUID | None = None,
        name: str | None = None,
        project_id: UUID | None = None,
        command_id: UUID | None = None,
    ) -> Project:
        body: dict[str, object] = {
            "source_workspace_id": str(source_workspace_id or workspace_id),
            "source_project_id": str(source_project_id),
            "project_id": str(project_id or uuid4()),
            "expected_room_epoch": str(head.room_epoch),
            "expected_sequence": head.collaboration_sequence,
            "command_id": str(command_id or uuid4()),
        }
        if name is not None:
            body["name"] = name
        payload = await self._transport.request_json(
            operation="copy project",
            method="POST",
            path=self._path(workspace_id, "/copies"),
            json_payload=body,
        )
        return Project.model_validate(payload)

    async def list_checkpoints(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectCheckpointSummary]:
        payload = await self._transport.request_json(
            operation="list project checkpoints",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}/checkpoints"),
        )
        return [
            ProjectCheckpointSummary.model_validate(item)
            for item in array_items(object_fields(payload)["checkpoints"])
        ]

    async def get_checkpoint(
        self,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
    ) -> ProjectCheckpoint:
        payload = await self._transport.request_json(
            operation="get project checkpoint",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}/checkpoints/{revision}"),
        )
        return ProjectCheckpoint.model_validate(payload)

    async def restore_checkpoint(
        self,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
        *,
        head: ProjectHead,
    ) -> ProjectHead:
        payload = await self._transport.request_json(
            operation="restore project checkpoint",
            method="POST",
            path=self._path(
                workspace_id, f"/{project_id}/checkpoints/{revision}/restore"
            ),
            json_payload={
                "expected_room_epoch": str(head.room_epoch),
                "expected_sequence": head.collaboration_sequence,
            },
        )
        return ProjectHead.model_validate(object_fields(payload)["head"])

    async def secret_status(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str = "main",
    ) -> ProjectNodeSecrets:
        payload = await self._transport.request_json(
            operation="get node secret status",
            method="GET",
            path=self._path(workspace_id, f"/{project_id}/node-secrets"),
            params={"graph_id": graph_id},
        )
        return ProjectNodeSecrets.model_validate(payload)

    async def set_secret_shared_binding(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str,
        node_id: str,
        secret_name: str,
        mode: SharedCredentialBindingMode | Literal["none"],
        head: ProjectHead,
        credential_id: UUID | None = None,
    ) -> NodeSecretDetail:
        payload = await self._transport.request_json(
            operation="set node secret shared binding",
            method="PUT",
            path=self._path(
                workspace_id,
                f"/{project_id}/graphs/{graph_id}/nodes/{node_id}/secrets/"
                f"{secret_name}/shared-binding",
            ),
            json_payload={
                "mode": str(mode),
                "credential_id": (
                    str(credential_id) if credential_id is not None else None
                ),
                "expected_head_sequence": head.collaboration_sequence,
            },
        )
        return NodeSecretDetail.model_validate(payload)

    async def verify_secret(
        self,
        workspace_id: UUID,
        project_id: UUID,
        *,
        graph_id: str,
        node_id: str,
        secret_name: str,
        value: SecretStr | None = None,
    ) -> CredentialVerification:
        json_payload: dict[str, object] | None = None
        sensitive_values: tuple[str, ...] = ()
        if value is not None:
            secret = value.get_secret_value()
            if secret == "":
                raise ValueError("Node secret value must not be empty")
            json_payload = {"value": secret}
            sensitive_values = (secret,)
        payload = await self._transport.request_json(
            operation="verify node secret",
            method="POST",
            path=self._path(
                workspace_id,
                f"/{project_id}/graphs/{graph_id}/nodes/{node_id}/secrets/"
                f"{secret_name}/verify",
            ),
            json_payload=json_payload,
            sensitive_values=sensitive_values,
        )
        return CredentialVerification.model_validate(payload)
