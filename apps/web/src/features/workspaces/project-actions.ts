import { createUuid } from "@/features/workbench/authoring/uuid";
import { type Project } from "@/lib/api";
import {
  archiveProject,
  assignProjectFolder,
  copyProject,
  deleteProject,
  exportProject,
  getCollaborativeHead,
  starProject,
  submitProjectCommand,
} from "@/lib/api/projects";

/**
 * The Project actions behind the Projects row menu (W4) and the open
 * Project's menu (F2). Each one reads the live head itself where the server
 * asks for it, so a caller never holds a stale epoch or sequence.
 */

/** The fields of a Project an action needs: a row of the Projects page or the open Project. */
export interface ProjectRef {
  readonly id: string;
  readonly name: string;
}

/** A safe download name for a portable Project file: `{name}.grafy.json`. */
export function projectFileName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .trim();
  return `${cleaned || "project"}.grafy.json`;
}

/** Hand a JSON value to the browser as a download. */
function downloadJson(value: unknown, fileName: string): void {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Fetch a Project's portable file, or one retained version of it (Version
 * history › Download this version), and save it.
 */
export async function downloadProjectFile(
  workspaceId: string,
  projectId: string,
  fallbackName: string,
  revision?: number,
): Promise<void> {
  const exported = await exportProject(
    workspaceId,
    projectId,
    revision === undefined ? undefined : { revision },
  );
  const name = exported.name || fallbackName;
  downloadJson(
    exported,
    projectFileName(revision === undefined ? name : `${name} v${revision}`),
  );
}

/** Rename a Project through the same durable command journal as the room. */
export async function renameProjectRemote(
  workspaceId: string,
  project: ProjectRef,
  name: string,
): Promise<void> {
  const head = await getCollaborativeHead(workspaceId, project.id);
  await submitProjectCommand(workspaceId, project.id, {
    command_id: createUuid(),
    room_epoch: head.room_epoch,
    observed_sequence: head.collaboration_sequence,
    commands: [{ kind: "rename_project", name, expected_name: head.name }],
  });
}

/** Delete the Project at the live head observed after confirmation. */
export async function deleteProjectRemote(
  workspaceId: string,
  project: ProjectRef,
): Promise<void> {
  const head = await getCollaborativeHead(workspaceId, project.id);
  await deleteProject(workspaceId, project.id, {
    expectedRoomEpoch: head.room_epoch,
    expectedSequence: head.collaboration_sequence,
  });
}

/** "{name} copy", within the server's 160-character cap. */
export function copyName(name: string): string {
  const suffix = " copy";
  return `${Array.from(name)
    .slice(0, 160 - suffix.length)
    .join("")}${suffix}`;
}

/**
 * Copy the Project's exact head into `targetWorkspaceId`: Duplicate when it is
 * the Project's own Workspace (files kept, B3), Copy to another workspace
 * otherwise. The copy is named "{name} copy" in the same Workspace and keeps
 * its name elsewhere.
 */
export async function copyProjectRemote(
  sourceWorkspaceId: string,
  project: ProjectRef,
  targetWorkspaceId: string,
): Promise<Project> {
  const head = await getCollaborativeHead(sourceWorkspaceId, project.id);
  const sameWorkspace = sourceWorkspaceId === targetWorkspaceId;
  return copyProject(targetWorkspaceId, {
    source_workspace_id: sourceWorkspaceId,
    source_project_id: project.id,
    project_id: createUuid(),
    command_id: createUuid(),
    expected_room_epoch: head.room_epoch,
    expected_sequence: head.collaboration_sequence,
    name: sameWorkspace ? copyName(head.name || project.name) : null,
  });
}

export async function setProjectStarred(
  workspaceId: string,
  projectId: string,
  starred: boolean,
): Promise<void> {
  await starProject(workspaceId, projectId, starred);
}

export async function setProjectArchived(
  workspaceId: string,
  projectId: string,
  archived: boolean,
): Promise<void> {
  await archiveProject(workspaceId, projectId, archived);
}

export async function moveProjectToFolder(
  workspaceId: string,
  projectId: string,
  folderId: string | null,
): Promise<void> {
  await assignProjectFolder(workspaceId, projectId, folderId);
}

/** What a row menu item needs from the Workspace's capabilities (W4). */
export interface ProjectActionPermissions {
  readonly canEdit: boolean;
  readonly canDuplicate: boolean;
  readonly canDelete: boolean;
}

export function projectActionPermissions(
  capabilities: readonly string[],
): ProjectActionPermissions {
  const has = (capability: string) => capabilities.includes(capability);
  return {
    canEdit: has("edit_project"),
    canDuplicate:
      has("create_project") && has("checkpoint_project") && has("view_project"),
    canDelete: has("delete_project"),
  };
}

/** The Workspaces a Project can be copied to: every other one that may create and checkpoint. */
export function copyTargets<
  W extends { readonly id: string; readonly capabilities: readonly string[] },
>(workspaces: readonly W[], sourceWorkspaceId: string): W[] {
  return workspaces.filter(
    (workspace) =>
      workspace.id !== sourceWorkspaceId &&
      workspace.capabilities.includes("create_project") &&
      workspace.capabilities.includes("checkpoint_project"),
  );
}
