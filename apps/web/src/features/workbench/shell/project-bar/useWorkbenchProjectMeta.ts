"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { useProjectActions } from "@/features/workspaces/project-action-dialogs";
import {
  downloadProjectFile,
  projectActionPermissions,
} from "@/features/workspaces/project-actions";
import type { SettingsSectionId } from "@/features/workspaces/settings-overlay/settings-sections";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import {
  useMyProjects,
  useProjectSummaryRefresh,
  useWorkspaceProjects,
} from "@/hooks/use-api";
import { markProjectOpened } from "@/lib/api/projects";

import {
  toRoomRenameProjectCommand,
  type RoomProjectCommand,
} from "../../collaboration";
import { workbenchProjectPath, workspaceProjectsPath } from "../../routes";
import type { ProjectBarProps } from "./ProjectBar";

export interface UseWorkbenchProjectMetaInput {
  readonly workspaceId: string;
  readonly workspaceSlug: string;
  readonly projectId: string | null;
  readonly graphName: string;
  readonly savedProjectName: string;
  readonly setGraphName: (name: string) => void;
  readonly localAuthoringEnabled: boolean;
  readonly canEditProject: boolean;
  readonly canSubmitRoomCommands: boolean;
  readonly submitRoomBatch: (
    commands: readonly RoomProjectCommand[],
  ) => Promise<unknown>;
  readonly refreshSavedGraphs: () => void;
  readonly setRunError: (error: string | null) => void;
  readonly showToast: (toast: {
    title: string;
    description?: string;
    type: string;
    data?: object;
  }) => void;
  readonly navigateAway: (href: string) => void;
  readonly openSettingsSection: (section: SettingsSectionId) => void;
}

/**
 * Owns Project-level chrome metadata and actions for the open Workbench:
 * display/rename, recent projects, last-opened tracking, file export,
 * Project-menu dialogs (star/archive/move/delete), and version-history open
 * state.
 */
export function useWorkbenchProjectMeta({
  workspaceId,
  workspaceSlug,
  projectId,
  graphName,
  savedProjectName,
  setGraphName,
  localAuthoringEnabled,
  canEditProject,
  canSubmitRoomCommands,
  submitRoomBatch,
  refreshSavedGraphs,
  setRunError,
  showToast,
  navigateAway,
  openSettingsSection,
}: UseWorkbenchProjectMetaInput) {
  const router = useRouter();
  const { workspace, workspaces } = useWorkspaceContext();
  const [versionHistoryOpen, setVersionHistoryOpen] = React.useState(false);

  // A saved Project's name lives on the room head; the draft's is the canvas
  // document's, which the first save gives the new Project.
  const projectName =
    projectId === null ? graphName : savedProjectName || graphName;
  const canRenameProject =
    projectId === null
      ? localAuthoringEnabled
      : canEditProject && canSubmitRoomCommands;

  const renameProject = (name: string) => {
    if (projectId === null) {
      setGraphName(name);
      return;
    }
    if (!canSubmitRoomCommands) return;
    // F1: the room's own command, so every open tab sees the new name.
    void submitRoomBatch([
      toRoomRenameProjectCommand(name, savedProjectName),
    ]).then(
      () => refreshSavedGraphs(),
      (error: unknown) =>
        setRunError(
          error instanceof Error
            ? error.message
            : "The project could not be renamed.",
        ),
    );
  };

  const { data: workspaceProjects } = useWorkspaceProjects(workspace.id);
  const recentProjects = React.useMemo(
    () =>
      [...(workspaceProjects?.projects ?? [])]
        .filter((project) => project.id !== projectId)
        .sort(
          (left, right) =>
            Date.parse(right.updated_at) - Date.parse(left.updated_at),
        )
        .slice(0, 8)
        .map((project) => ({
          id: project.id,
          name: project.name,
          href: workbenchProjectPath(workspaceSlug, project.id),
        })),
    [projectId, workspaceProjects, workspaceSlug],
  );

  // Projects sorts by when each was last opened.
  React.useEffect(() => {
    if (projectId === null) return;
    markProjectOpened(workspaceId, projectId).catch(() => undefined);
  }, [projectId, workspaceId]);

  const projectCrumb: ProjectBarProps["crumb"] = {
    workspace,
    workspaces,
    recent: recentProjects,
    projectsHref: workspaceProjectsPath,
    onOpenTeams: () => openSettingsSection("teams"),
  };

  const exportProject =
    projectId === null
      ? null
      : () => {
          void downloadProjectFile(workspaceId, projectId, projectName).catch(
            (error: unknown) =>
              setRunError(
                error instanceof Error
                  ? error.message
                  : "The project could not be exported.",
              ),
          );
        };

  // The rest of the Project menu (F2): the same actions and dialogs as a
  // Projects row. Deleting the open Project replaces this page with the list
  // (R7), so Back does not land on a Project that is gone.
  const { data: myProjects } = useMyProjects(projectId !== null);
  const refreshProjectLists = useProjectSummaryRefresh();
  const openProjectEntry =
    projectId === null
      ? null
      : (myProjects?.projects.find((entry) => entry.id === projectId) ?? null);
  const { act: actOnProject, dialogs: projectActionDialogs } =
    useProjectActions({
      workspace,
      workspaces,
      onChanged: () => refreshProjectLists(workspace.id),
      notify: (notice) =>
        showToast({
          title: notice.message,
          type: notice.tone === "error" ? "error" : "success",
          ...(notice.action
            ? {
                data: {
                  channel: null,
                  kind: "success",
                  tone: "success",
                  actions: [
                    {
                      label: notice.action.label,
                      onClick: notice.action.onSelect,
                    },
                  ],
                },
              }
            : {}),
        }),
      onOpen: (slug, id) => navigateAway(workbenchProjectPath(slug, id)),
      openProjectId: projectId,
      onDeleted: () => router.replace(workspaceProjectsPath(workspaceSlug)),
      onRename: renameProject,
    });

  const projectActions: ProjectBarProps["projectActions"] =
    projectId === null
      ? null
      : {
          act: (action: Parameters<typeof actOnProject>[0]) =>
            actOnProject(action, {
              id: projectId,
              name: projectName,
              starred: openProjectEntry?.starred ?? false,
              archived: openProjectEntry?.archived ?? false,
              folderId: openProjectEntry?.folder?.id ?? null,
            }),
          actOn: (action: Parameters<typeof actOnProject>[0], id: string) => {
            const entry = myProjects?.projects.find(
              (candidate) => candidate.id === id,
            );
            const summary = workspaceProjects?.projects.find(
              (candidate) => candidate.id === id,
            );
            actOnProject(action, {
              id,
              name: entry?.name ?? summary?.name ?? "",
              starred: entry?.starred ?? false,
              archived: entry?.archived ?? false,
              folderId: entry?.folder?.id ?? null,
            });
          },
          archivedOf: (id: string) =>
            myProjects?.projects.find((candidate) => candidate.id === id)
              ?.archived ?? false,
          permissions: projectActionPermissions(workspace.capabilities),
          archived: openProjectEntry?.archived ?? false,
          onVersionHistory: () => setVersionHistoryOpen(true),
        };

  return {
    workspace,
    workspaces,
    projectName,
    canRenameProject,
    renameProject,
    projectCrumb,
    exportProject,
    projectActions,
    projectActionDialogs,
    versionHistoryOpen,
    setVersionHistoryOpen,
  };
}
