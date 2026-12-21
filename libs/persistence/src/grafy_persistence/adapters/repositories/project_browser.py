"""Project listings and artifact references scoped by Workspace access."""

from typing import cast
from uuid import UUID

from grafy_core.domain.identity import WorkspaceKind, WorkspaceRole
from grafy_core.domain.projects import (
    ProjectBrowserCreator,
    ProjectBrowserDraft,
    ProjectBrowserFolder,
    ProjectBrowserItem,
    ProjectBrowserLocation,
)
from grafy_core.kernel.project import ProjectDocument
from sqlalchemy import String, and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from grafy_persistence import schema


async def list_accessible(
    session: AsyncSession,
    user_id: UUID,
    *,
    workspace_id: UUID | None = None,
    trashed: bool = False,
) -> list[ProjectBrowserItem]:
    projects = schema.projects
    memberships = schema.workspace_memberships
    workspaces = schema.workspaces
    folders = schema.project_folders
    organizations = schema.project_organizations
    states = schema.user_project_states
    heads = schema.project_heads
    active_user = schema.users.alias("active_project_browser_user")
    creator = schema.users.alias("project_creator")
    query = (
        select(
            projects.c.id,
            projects.c.workspace_id.label("project_workspace_id"),
            organizations.c.archived_at,
            organizations.c.updated_at.label("organization_updated_at"),
            heads.c.name.label("head_name"),
            heads.c.document.label("head_document"),
            heads.c.collaboration_sequence,
            heads.c.checkpoint_sequence,
            heads.c.checkpoint_revision,
            heads.c.updated_at.label("head_updated_at"),
            workspaces.c.id.label("workspace_id"),
            workspaces.c.slug.label("workspace_slug"),
            workspaces.c.name.label("workspace_name"),
            workspaces.c.kind.label("workspace_kind"),
            folders.c.id.label("folder_id"),
            folders.c.name.label("folder_name"),
            states.c.starred,
            states.c.last_opened_at,
            creator.c.id.label("creator_id"),
            creator.c.display_name.label("creator_display_name"),
        )
        .select_from(
            projects.join(
                memberships,
                and_(
                    memberships.c.workspace_id == projects.c.workspace_id,
                    memberships.c.user_id == user_id,
                    memberships.c.revoked_at.is_(None),
                    memberships.c.role.in_(
                        (
                            WorkspaceRole.VIEWER.value,
                            WorkspaceRole.EDITOR.value,
                            WorkspaceRole.OWNER.value,
                        )
                    ),
                ),
            )
            .join(
                active_user,
                and_(
                    active_user.c.id == user_id,
                    active_user.c.active.is_(True),
                ),
            )
            .join(workspaces, workspaces.c.id == projects.c.workspace_id)
            .join(
                heads,
                and_(
                    heads.c.workspace_id == projects.c.workspace_id,
                    heads.c.project_id == projects.c.id,
                ),
            )
            .outerjoin(
                organizations,
                and_(
                    organizations.c.workspace_id == projects.c.workspace_id,
                    organizations.c.project_id == projects.c.id,
                ),
            )
            .outerjoin(
                folders,
                and_(
                    folders.c.workspace_id == projects.c.workspace_id,
                    folders.c.id == organizations.c.folder_id,
                ),
            )
            .outerjoin(
                states,
                and_(
                    states.c.workspace_id == projects.c.workspace_id,
                    states.c.project_id == projects.c.id,
                    states.c.user_id == user_id,
                ),
            )
            .outerjoin(creator, creator.c.id == projects.c.created_by_user_id)
        )
        .where(
            projects.c.trashed_at.is_not(None)
            if trashed
            else projects.c.trashed_at.is_(None)
        )
        .order_by(
            heads.c.updated_at.desc(),
            projects.c.id.asc(),
        )
    )
    if workspace_id is not None:
        query = query.where(projects.c.workspace_id == workspace_id)
    rows = (await session.execute(query)).mappings()
    items: list[ProjectBrowserItem] = []
    for row in rows:
        document = cast(ProjectDocument, row["head_document"])
        graph_count = len(document.graphs)
        node_count = sum(len(graph.document.nodes) for graph in document.graphs)
        edge_count = sum(len(graph.document.edges) for graph in document.graphs)
        folder_id = row["folder_id"]
        creator_id = row["creator_id"]
        items.append(
            ProjectBrowserItem(
                id=cast(UUID, row["id"]),
                draft=ProjectBrowserDraft(
                    name=cast(str, row["head_name"]),
                    head_sequence=cast(int, row["collaboration_sequence"]),
                    checkpoint_sequence=cast(int, row["checkpoint_sequence"]),
                    checkpoint_revision=cast(int, row["checkpoint_revision"]),
                    updated_at=row["head_updated_at"],
                    graph_count=graph_count,
                    node_count=node_count,
                    edge_count=edge_count,
                ),
                location=ProjectBrowserLocation(
                    id=cast(UUID, row["workspace_id"]),
                    slug=cast(str, row["workspace_slug"]),
                    name=cast(str, row["workspace_name"]),
                    kind=WorkspaceKind(cast(str, row["workspace_kind"])),
                ),
                folder=(
                    None
                    if folder_id is None
                    else ProjectBrowserFolder(
                        id=folder_id,
                        name=cast(str, row["folder_name"]),
                    )
                ),
                archived_at=row["archived_at"],
                starred=bool(row["starred"]),
                last_opened_at=row["last_opened_at"],
                organization_updated_at=row["organization_updated_at"],
                creator=(
                    None
                    if creator_id is None
                    else ProjectBrowserCreator(
                        id=creator_id,
                        display_name=row["creator_display_name"],
                    )
                ),
            )
        )
    return items


async def titles_referencing_artifact(
    session: AsyncSession,
    workspace_id: UUID,
    artifact_id: UUID,
) -> dict[UUID, str]:
    # A node origin and an artifact card each hold the artifact identity as a
    # lowercase UUID string inside the JSON document, so the identity is matched
    # as text. No other value in a document can collide with a full 36-character
    # identity, and both the live head and every retained checkpoint count: a
    # restored checkpoint must not point at an artifact that has been deleted.
    needle = f"%{artifact_id}%"
    referencing = (
        select(schema.project_heads.c.project_id)
        .where(
            schema.project_heads.c.workspace_id == workspace_id,
            schema.project_heads.c.document.cast(String).like(needle),
        )
        .union(
            select(schema.project_checkpoints.c.project_id).where(
                schema.project_checkpoints.c.workspace_id == workspace_id,
                schema.project_checkpoints.c.document.cast(String).like(needle),
            )
        )
        .subquery("artifact_referencing_projects")
    )
    rows = await session.execute(
        select(schema.projects.c.id, schema.projects.c.name).where(
            schema.projects.c.workspace_id == workspace_id,
            schema.projects.c.id.in_(select(referencing.c.project_id)),
        )
    )
    return {project_id: name for project_id, name in rows}
