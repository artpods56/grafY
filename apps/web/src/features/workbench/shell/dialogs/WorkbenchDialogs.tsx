"use client";

import * as React from "react";

import { FeedbackControl } from "@/features/workspaces/FeedbackControl";
import type { HelpMenuExtraItem } from "@/features/workspaces/HelpMenu";
import { t } from "@/lib/i18n";
import type {
  CollaborativeHead,
  Credential,
  LibraryFolder,
  NodeRegistry,
  NodeSpec,
  WorkspaceCapability,
} from "@/lib/api";

import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import type { ProjectRoomPresenceStore } from "../../collaboration";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { CommandId } from "../commands/registry";
import { ShortcutsDialog } from "../commands/ShortcutsDialog";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { AddSheet } from "../compact/AddSheet";
import { MoreSheet } from "../compact/MoreSheet";
import { ProjectSheet } from "../compact/ProjectSheet";
import type { WorkbenchToastManager } from "../notices/NoticeHost";
import { noticeKey, noticeToast } from "../notices/notice-model";
import { GraphMenuDialogs } from "../project-bar/GraphMenu";
import type { ProjectBarProps } from "../project-bar/ProjectBar";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import { VersionHistoryDialog } from "../project-bar/VersionHistoryDialog";
import type { ProjectViewNavigation } from "../project-views";
import type { StageChromeStore } from "../stage/stage-chrome-store";
import { useStageChromeSelector } from "../stage/useStageChromeStore";
import { RunLaunchDialogs } from "../run/RunLaunchDialogs";
import type { useRunLaunch } from "../run/useRunLaunch";
import type { RunPreflight } from "../run/run-preflight";
import type { ShellUiStore } from "../session/shell-ui-store";
import { WorkbenchDialogHost } from "../WorkbenchChrome";
import type { useCanvasController } from "../canvas-host/useCanvasController";
import { AddFilesDialog } from "./AddFilesDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { CopyLinkDialog } from "./CopyLinkDialog";
import { DialogBoundary } from "./DialogBoundary";
import { entriesFromFileList, type FileSource } from "./dropped-files";
import { AddGisLayerDialog } from "./gis-layer/AddGisLayerDialog";
import type { GisLayerDialog } from "./gis-layer/use-gis-layer-dialog";
import { UseInStepDialog } from "./UseInStepDialog";
import type { useFilesDialogs } from "./use-files-dialogs";

type WorkbenchShellUiStore = ShellUiStore<
  ContextualDiscoverySession,
  CanvasMenuRequest
>;
type CanvasController = ReturnType<typeof useCanvasController>;

const NO_FOLDERS: readonly LibraryFolder[] = [];

export interface WorkbenchDialogsProps extends ProjectViewNavigation {
  readonly stageChrome: StageChromeStore;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly workspaceCapabilities: readonly WorkspaceCapability[];
  readonly projectId: string | null;
  readonly openGraphId: string | null;
  readonly projectName: string;
  readonly canRenameProject: boolean;
  readonly onRenameProject: (name: string) => void;
  readonly registry: NodeRegistry | undefined;
  readonly projectHead: CollaborativeHead | null;
  readonly presenceStore: ProjectRoomPresenceStore;
  readonly activeRunCount: number;
  readonly running: boolean;
  readonly canEditProject: boolean;
  readonly canManageSecrets: boolean;
  readonly canManagePacks: boolean;
  readonly localAuthoringEnabled: boolean;
  readonly localAuthoringBlockedMessage: string;
  readonly compact: boolean;
  readonly holding: boolean;
  readonly commands: WorkbenchCommands;
  readonly graphMenu: GraphMenuModel;
  readonly copyViewLink: (() => void) | null;
  readonly exportProject: (() => void) | null;
  readonly projectActions: ProjectBarProps["projectActions"];
  readonly onSaveDraft?: (() => void) | null;
  readonly canSaveDraft?: boolean;
  readonly projectActionDialogs: React.ReactNode;
  readonly projectCrumb: ProjectBarProps["crumb"];
  readonly onNavigateAway: (href: string) => void;
  readonly onOpenSettings: () => void;
  readonly onOpenPacksSettings: () => void;
  readonly onOpenReports: (() => void) | undefined;
  readonly onOpenFilesPanel: () => void;
  readonly helpExtraItems: readonly HelpMenuExtraItem[];
  readonly account: {
    readonly name: string;
    readonly email: string | null;
    readonly onLogout: () => void;
  };
  readonly addSheetOpen: boolean;
  readonly onAddSheetOpenChange: (open: boolean) => void;
  readonly moreSheetIds: readonly CommandId[] | null;
  readonly onCloseMoreSheet: () => void;
  readonly projectSheetOpen: boolean;
  readonly onProjectSheetOpenChange: (open: boolean) => void;
  readonly shortcutsOpen: boolean;
  readonly onShortcutsOpenChange: (open: boolean) => void;
  readonly versionHistoryOpen: boolean;
  readonly onVersionHistoryOpenChange: (open: boolean) => void;
  readonly manualCopyHref: string | null;
  readonly onCloseManualCopy: () => void;
  readonly leaveRequest: unknown;
  readonly onResolveLeave: (leave: boolean) => void;
  readonly runLaunch: ReturnType<typeof useRunLaunch>;
  readonly preflight: RunPreflight;
  readonly credentials: readonly Credential[];
  readonly refreshCredentialRows: () => Promise<unknown>;
  readonly selectCredential: (
    nodeId: string,
    secretName: string,
    binding: { readonly mode: "credential"; readonly credential_id: string },
  ) => Promise<unknown>;
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly fileDropAtRef: React.RefObject<{ x: number; y: number } | null>;
  readonly folderInputRef: React.RefObject<HTMLInputElement | null>;
  readonly fileDialogs: ReturnType<typeof useFilesDialogs>;
  readonly gisLayerDialog: GisLayerDialog;
  readonly addGisLayer: CanvasController["addGisLayer"];
  readonly libraryFolders: readonly LibraryFolder[] | undefined;
  readonly addFilesFrom: (
    source: FileSource,
    point?: { x: number; y: number } | null,
  ) => void;
  readonly uploadFilesOntoCanvas: CanvasController["uploadFilesOntoCanvas"];
  readonly putFilesInStep: CanvasController["putFilesInStep"];
  readonly addCatalogNode: (spec: NodeSpec) => void;
  readonly runWorkflow: (
    scope: "selected" | "all",
    nodeIds?: readonly string[],
  ) => void;
  readonly showToast: (toast: {
    title: string;
    description?: string;
    type: string;
  }) => void;
  readonly toastManager: WorkbenchToastManager;
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly artifactEditor: CanvasController["artifactEditor"];
  readonly schemaBuilderConversion: CanvasController["schemaBuilderConversion"];
  readonly selectionLinks: React.ComponentProps<
    typeof WorkbenchDialogHost
  >["selectionLinks"];
  readonly livePreview: CanvasController["livePreview"];
  readonly placeFolderDropGroups: CanvasController["placeFolderDropGroups"];
  readonly updateEdge: CanvasController["updateEdge"];
  readonly addWorkflowEdge: CanvasController["addWorkflowEdge"];
}

/**
 * Floating sheets, dialogs, hidden file inputs, and `WorkbenchDialogHost`
 * rendered as siblings of the canvas region inside `WorkbenchLayout`.
 */
export function WorkbenchDialogs({
  stageChrome,
  projectViews,
  onOpenProjectView,
  onCopyUseLink,
  workspaceId,
  workspaceName,
  workspaceCapabilities,
  projectId,
  openGraphId,
  projectName,
  canRenameProject,
  onRenameProject,
  registry,
  projectHead,
  presenceStore,
  activeRunCount,
  running,
  canEditProject,
  canManageSecrets,
  canManagePacks,
  localAuthoringEnabled,
  localAuthoringBlockedMessage,
  compact,
  holding,
  commands,
  graphMenu,
  copyViewLink,
  exportProject,
  projectActions,
  onSaveDraft = null,
  canSaveDraft = false,
  projectActionDialogs,
  projectCrumb,
  onNavigateAway,
  onOpenSettings,
  onOpenPacksSettings,
  onOpenReports,
  onOpenFilesPanel,
  helpExtraItems,
  account,
  addSheetOpen,
  onAddSheetOpenChange,
  moreSheetIds,
  onCloseMoreSheet,
  projectSheetOpen,
  onProjectSheetOpenChange,
  shortcutsOpen,
  onShortcutsOpenChange,
  versionHistoryOpen,
  onVersionHistoryOpenChange,
  manualCopyHref,
  onCloseManualCopy,
  leaveRequest,
  onResolveLeave,
  runLaunch,
  preflight,
  credentials,
  refreshCredentialRows,
  selectCredential,
  fileInputRef,
  fileDropAtRef,
  folderInputRef,
  fileDialogs,
  gisLayerDialog,
  addGisLayer,
  libraryFolders,
  addFilesFrom,
  uploadFilesOntoCanvas,
  putFilesInStep,
  addCatalogNode,
  runWorkflow,
  showToast,
  toastManager,
  shellUiStore,
  artifactEditor,
  schemaBuilderConversion,
  selectionLinks,
  livePreview,
  placeFolderDropGroups,
  updateEdge,
  addWorkflowEdge,
}: WorkbenchDialogsProps) {
  const activeViewDirty = useStageChromeSelector(
    stageChrome,
    (state) => compact && projectSheetOpen && state.activeViewDirty,
  );
  const activeSavedViewId = useStageChromeSelector(stageChrome, (state) =>
    compact && projectSheetOpen ? state.activeSavedViewId : null,
  );
  const canUpdateView = useStageChromeSelector(
    stageChrome,
    (state) =>
      compact &&
      projectSheetOpen &&
      state.activeViewDirty &&
      state.canEditViews,
  );
  return (
    <>
      {compact ? (
        <>
          <AddSheet
            open={addSheetOpen}
            onOpenChange={onAddSheetOpenChange}
            commands={commands}
            onChooseFromLibrary={onOpenFilesPanel}
          />
          <MoreSheet
            ids={holding ? moreSheetIds : null}
            onClose={onCloseMoreSheet}
            commands={commands}
          />
          <ProjectSheet
            projectViews={projectViews}
            openInUse={!canEditProject}
            activeViewDirty={activeViewDirty}
            activeSavedViewId={activeSavedViewId}
            onUpdateActiveView={
              canUpdateView ? stageChrome.actions.updateActiveView : null
            }
            onResetActiveView={stageChrome.actions.resetActiveView}
            onOpenProjectView={onOpenProjectView}
            onCopyUseLink={onCopyUseLink}
            open={projectSheetOpen}
            onOpenChange={onProjectSheetOpenChange}
            projectName={projectName}
            canRename={canRenameProject}
            onRename={onRenameProject}
            graphMenu={graphMenu}
            onCopyLink={copyViewLink}
            onExport={exportProject}
            projectActions={projectActions}
            onSaveDraft={onSaveDraft}
            canSaveDraft={canSaveDraft}
            crumb={projectCrumb}
            onNavigate={onNavigateAway}
            presenceStore={projectId === null ? null : presenceStore}
            onOpenSettings={onOpenSettings}
            onShortcuts={() => onShortcutsOpenChange(true)}
            onOpenReports={onOpenReports}
            helpExtraItems={helpExtraItems}
            account={account}
          />
        </>
      ) : null}

      <GraphMenuDialogs menu={graphMenu} />

      <DialogBoundary
        name="shortcuts dialog"
        open={shortcutsOpen}
        onClose={() => onShortcutsOpenChange(false)}
      >
        <ShortcutsDialog
          open={shortcutsOpen}
          onOpenChange={onShortcutsOpenChange}
          projectSaved={projectId !== null}
        />
      </DialogBoundary>
      {projectActionDialogs}
      {projectId !== null ? (
        <DialogBoundary
          name="version history dialog"
          open={versionHistoryOpen}
          onClose={() => onVersionHistoryOpenChange(false)}
        >
          <VersionHistoryDialog
            open={versionHistoryOpen}
            onOpenChange={onVersionHistoryOpenChange}
            workspaceId={workspaceId}
            projectId={projectId}
            projectName={projectName}
            head={projectHead}
            canRestore={
              canEditProject &&
              workspaceCapabilities.includes("checkpoint_project")
            }
            runActive={running || activeRunCount > 0}
            onRestored={(message) =>
              showToast({ title: message, type: "success" })
            }
          />
        </DialogBoundary>
      ) : null}

      <RunLaunchDialogs
        state={runLaunch.state}
        preflight={preflight}
        compact={compact}
        workspaceId={workspaceId}
        workspaceName={workspaceName}
        credentials={credentials}
        canManageSecrets={canManageSecrets}
        onDismiss={runLaunch.dismiss}
        onFixBlocker={runLaunch.fixBlocker}
        onRunReady={runLaunch.runReady}
        onConfirmLargeRun={runLaunch.confirmLargeRun}
        onKeySaved={async (target, saved) => {
          await refreshCredentialRows();
          await selectCredential(target.engineNodeId, target.secretName, {
            mode: "credential",
            credential_id: saved.id,
          });
          showToast({
            title: t("key.saved", { engine: target.engineTitle }),
            type: "success",
          });
        }}
      />

      <DialogBoundary
        name="copy link dialog"
        open={manualCopyHref !== null}
        onClose={onCloseManualCopy}
      >
        <CopyLinkDialog
          href={manualCopyHref}
          workspaceName={workspaceName}
          onClose={onCloseManualCopy}
        />
      </DialogBoundary>
      {/* Separate from `useDecisionLeave`: guards unsaved local draft unload. */}
      <DialogBoundary
        name="leave confirmation"
        open={leaveRequest !== null}
        onClose={() => onResolveLeave(false)}
      >
        <ConfirmDialog
          open={leaveRequest !== null}
          title={t("project.leave.leave")}
          message={t("project.leave.confirm")}
          confirmLabel={t("project.leave.leave")}
          cancelLabel={t("project.leave.stay")}
          onConfirm={() => onResolveLeave(true)}
          onOpenChange={(open) => {
            if (!open) onResolveLeave(false);
          }}
        />
      </DialogBoundary>

      <FeedbackControl workspaceId={workspaceId} />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length === 0) return;
          addFilesFrom(entriesFromFileList(files), fileDropAtRef.current);
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length === 0) return;
          addFilesFrom(entriesFromFileList(files));
        }}
      />

      <DialogBoundary
        name="add files dialog"
        open={fileDialogs.addFiles !== null}
        onClose={fileDialogs.closeAddFiles}
      >
        <AddFilesDialog
          request={fileDialogs.addFiles}
          projectName={projectName}
          folders={libraryFolders ?? NO_FOLDERS}
          onClose={fileDialogs.closeAddFiles}
          onAdd={(choice) => {
            void uploadFilesOntoCanvas(
              choice.files,
              fileDialogs.addFiles?.point ?? null,
              { layout: choice.layout, folder: choice.folder },
            );
          }}
        />
      </DialogBoundary>
      <DialogBoundary
        name="add map layer dialog"
        open={gisLayerDialog.isOpen}
        onClose={gisLayerDialog.close}
      >
        <AddGisLayerDialog
          open={gisLayerDialog.isOpen}
          onOpenChange={(open) => {
            if (!open) gisLayerDialog.close();
          }}
          initialTab={gisLayerDialog.initialTab}
          initialMapTarget={gisLayerDialog.initialMapTarget}
          composeMaps={gisLayerDialog.composeMaps}
          libraryItems={gisLayerDialog.libraryItems}
          uploadFile={gisLayerDialog.uploadFile}
          loadGpkgLayers={gisLayerDialog.loadGpkgLayers}
          onSubmit={(state) => addGisLayer(state, gisLayerDialog.at)}
        />
      </DialogBoundary>
      <DialogBoundary
        name="use in step dialog"
        open={fileDialogs.useInStep !== null}
        onClose={fileDialogs.closeUseInStep}
      >
        <UseInStepDialog
          request={fileDialogs.useInStep}
          context={fileDialogs.useInStepContext}
          onClose={fileDialogs.closeUseInStep}
          onUse={(choice) => {
            const stepId = putFilesInStep(choice);
            if (!stepId) return;
            toastManager.add(
              noticeToast({
                key: noticeKey("authoring", "useInStep", stepId),
                channel: "authoring",
                kind: "info",
                title: t("useIn.done", {
                  step: choice.target.stepTitle,
                  count: choice.added,
                }),
                actions: [
                  {
                    label: t("run.button.plain"),
                    onClick: () => runWorkflow("selected", [stepId]),
                  },
                ],
              }),
            );
          }}
        />
      </DialogBoundary>

      <WorkbenchDialogHost
        shellUiStore={shellUiStore}
        workspaceId={workspaceId}
        projectId={projectId}
        graphId={openGraphId}
        registry={registry ?? null}
        canInsert={localAuthoringEnabled}
        insertDisabledReason={localAuthoringBlockedMessage}
        onManagePacks={canManagePacks ? onOpenPacksSettings : undefined}
        onAddCatalogNode={addCatalogNode}
        artifactEditor={artifactEditor.session}
        onArtifactEditorSaved={artifactEditor.onSaved}
        onCloseArtifactEditor={artifactEditor.close}
        schemaBuilderConversion={schemaBuilderConversion}
        selectionLinks={selectionLinks}
        livePreviewTarget={livePreview.target}
        onCloseLivePreview={livePreview.close}
        onPlaceFolderDropGroups={placeFolderDropGroups}
        onUpdateEdge={updateEdge}
        onAddWorkflowEdge={addWorkflowEdge}
      />
    </>
  );
}
