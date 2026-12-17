"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import type { SelectionLinksContextValue } from "../../artifacts/selection-links/SelectionLinksContext";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import { entriesFromFileList, type FileSource } from "../dialogs/dropped-files";
import { CanvasCleanupPopover } from "../CanvasCleanupPopover";
import { EmptyCanvasStarter } from "../EmptyCanvasStarter";
import { EmptyProjectPanel } from "../layout/EmptyProjectPanel";
import { layoutStyles } from "../layout/layout.styles";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import {
  selectCanvasUpload,
  selectLibraryOpen,
  type ShellUiStore,
} from "../session/shell-ui-store";
import { useShellUiSelector } from "../session/useShellUiStore";
import type { StageChromeStore } from "../stage/stage-chrome-store";
import type { SavedPresentationView } from "../stage/stage-views-adapter";
import { CanvasDock } from "../toolbar/CanvasDock";
import { DEFAULT_CELL_CLEANUP_PARAMS } from "../workbench-cell-canvas";
import { CanvasPresenceCorner } from "../WorkbenchChrome";
import { workbenchStyles as s } from "../Workbench.styles";
import { CanvasHost } from "./CanvasHost";
import { CanvasZoomControls } from "./CanvasZoomControls";
import type {
  CanvasDiscoveryOverlay,
  CanvasHostCanvasProps,
  useCanvasController,
} from "./useCanvasController";

type WorkbenchShellUiStore = ShellUiStore<
  ContextualDiscoverySession,
  CanvasMenuRequest
>;
type CanvasCleanupController = ReturnType<
  typeof useCanvasController
>["cleanup"];

interface CanvasUploadSlotProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly showStarter: boolean;
  readonly onFiles: (entries: FileSource) => void;
  readonly onChooseFromLibrary: () => void;
  readonly onAddStep: () => void;
}

/** Subscribes solely to `canvasUpload` so upload progress ticks never re-render CanvasHost. */
const CanvasUploadSlot = React.memo(function CanvasUploadSlot({
  shellUiStore,
  showStarter,
  onFiles,
  onChooseFromLibrary,
  onAddStep,
}: CanvasUploadSlotProps) {
  const canvasUpload = useShellUiSelector(shellUiStore, selectCanvasUpload);
  if (showStarter) {
    return (
      <div {...stylex.props(s.emptyCanvas)}>
        <EmptyCanvasStarter
          status={canvasUpload}
          onFiles={(files) => onFiles(entriesFromFileList(files))}
          onChooseFromLibrary={onChooseFromLibrary}
          onAddStep={onAddStep}
        />
      </div>
    );
  }
  if (canvasUpload) {
    return (
      <div {...stylex.props(s.emptyCanvas)} role="status">
        {canvasUpload}
      </div>
    );
  }
  return null;
});

interface CanvasDockSlotProps {
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly commands: WorkbenchCommands;
  readonly handTool: boolean;
  readonly cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly cleanupPanelOpen: boolean;
  readonly devTools: boolean;
  readonly cleanup: CanvasCleanupController;
  readonly setCleanupPanelOpen: (open: boolean) => void;
  readonly selectedForegroundCount: number;
  readonly canCleanUpCanvas: boolean;
}

/** Subscribes solely to `libraryOpen` so toggling the node library never re-renders CanvasHost. */
const CanvasDockSlot = React.memo(function CanvasDockSlot({
  shellUiStore,
  commands,
  handTool,
  cleanupWrapRef,
  cleanupPanelOpen,
  devTools,
  cleanup,
  setCleanupPanelOpen,
  selectedForegroundCount,
  canCleanUpCanvas,
}: CanvasDockSlotProps) {
  const libraryOpen = useShellUiSelector(shellUiStore, selectLibraryOpen);
  return (
    <CanvasDock
      commands={commands}
      handTool={handTool}
      pickerOpen={libraryOpen}
      cleanupWrapRef={cleanupWrapRef}
      cleanupPopover={
        cleanupPanelOpen && devTools ? (
          <CanvasCleanupPopover
            params={cleanup.params}
            onChange={cleanup.setParams}
            onReset={() => cleanup.setParams(DEFAULT_CELL_CLEANUP_PARAMS)}
            onApply={(scope) => cleanup.run(scope)}
            onUndo={cleanup.undo}
            onRevertInitial={cleanup.revertToInitial}
            onClose={() => setCleanupPanelOpen(false)}
            selectedCount={selectedForegroundCount}
            canApply={canCleanUpCanvas}
            undoCount={cleanup.undoCount}
          />
        ) : null
      }
    />
  );
});

export interface CanvasWorkspaceProps {
  readonly canvasSectionRef: React.RefObject<HTMLElement | null>;
  readonly stageOpen: boolean;
  readonly compact: boolean;
  readonly holding: boolean;
  readonly devTools: boolean;
  readonly projectHasNoGraph: boolean;
  readonly canSubmitRoomCommands: boolean;
  readonly onAddProjectGraph: () => void;
  readonly canvasProps: CanvasHostCanvasProps | null;
  readonly handTool: boolean;
  readonly selectionLinks: SelectionLinksContextValue;
  readonly discovery: CanvasDiscoveryOverlay | null;
  readonly pipeInspector: React.ComponentProps<
    typeof CanvasHost
  >["pipeInspector"];
  readonly showStarter: boolean;
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly stageChrome: StageChromeStore;
  readonly openGraphId: string | null;
  readonly graphMenu: GraphMenuModel;
  readonly presenceCards: readonly CellCardModel[];
  readonly savedViews: readonly SavedPresentationView[];
  readonly commands: WorkbenchCommands;
  readonly cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly cleanupPanelOpen: boolean;
  readonly setCleanupPanelOpen: (open: boolean) => void;
  readonly cleanup: CanvasCleanupController;
  readonly selectedForegroundCount: number;
  readonly canCleanUpCanvas: boolean;
  readonly viewportZoom: number;
  readonly canvasReady: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetZoom: () => void;
  readonly onFitView: () => void;
  readonly onAddFiles: (entries: FileSource) => void;
  readonly onChooseFromLibrary: () => void;
  readonly onAddStep: () => void;
  readonly onPointerDownCapture: React.PointerEventHandler<HTMLElement>;
  readonly onContextMenu: React.MouseEventHandler<HTMLElement>;
  readonly onKeyDown: React.KeyboardEventHandler<HTMLElement>;
  readonly onPointerMove: React.PointerEventHandler<HTMLElement>;
  readonly onPointerLeave: React.PointerEventHandler<HTMLElement>;
}

/**
 * The Workbench canvas region (`<section aria-label="Canvas">`): stays mounted,
 * hidden, and inert under Stage (never `display: none`), keeps menus and dialogs
 * outside `CellCanvas` as `WorkbenchLayout` siblings, and scopes upload-status
 * and library-open subscriptions to their own child slots.
 */
export function CanvasWorkspace({
  canvasSectionRef,
  stageOpen,
  compact,
  holding,
  devTools,
  projectHasNoGraph,
  canSubmitRoomCommands,
  onAddProjectGraph,
  canvasProps,
  handTool,
  selectionLinks,
  discovery,
  pipeInspector,
  showStarter,
  shellUiStore,
  stageChrome,
  openGraphId,
  graphMenu,
  presenceCards,
  savedViews,
  commands,
  cleanupWrapRef,
  cleanupPanelOpen,
  setCleanupPanelOpen,
  cleanup,
  selectedForegroundCount,
  canCleanUpCanvas,
  viewportZoom,
  canvasReady,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFitView,
  onAddFiles,
  onChooseFromLibrary,
  onAddStep,
  onPointerDownCapture,
  onContextMenu,
  onKeyDown,
  onPointerMove,
  onPointerLeave,
}: CanvasWorkspaceProps) {
  const resolvedCanvas = React.useMemo(
    () =>
      canvasProps
        ? {
            ...canvasProps,
            ...(stageOpen ? { editable: false } : null),
            // The phone frame has no dock to show or leave the tool.
            handTool: handTool && !compact,
          }
        : null,
    [canvasProps, compact, handTool, stageOpen],
  );

  return (
    <section
      ref={canvasSectionRef}
      // Under Review the canvas keeps its box, hidden and inert (§8.2).
      inert={stageOpen}
      {...stylex.props(
        layoutStyles.canvas,
        stageOpen && layoutStyles.canvasHidden,
      )}
      aria-label={t("canvas.region")}
      onPointerDownCapture={onPointerDownCapture}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      {projectHasNoGraph ? (
        <EmptyProjectPanel
          canAdd={canSubmitRoomCommands}
          onAddGraph={onAddProjectGraph}
        />
      ) : null}
      <CanvasHost
        canvas={resolvedCanvas}
        selectionLinks={selectionLinks}
        discovery={discovery}
        pipeInspector={pipeInspector}
      >
        <CanvasUploadSlot
          shellUiStore={shellUiStore}
          showStarter={showStarter}
          onFiles={onAddFiles}
          onChooseFromLibrary={onChooseFromLibrary}
          onAddStep={onAddStep}
        />
        {compact ? null : (
          <CanvasDockSlot
            shellUiStore={shellUiStore}
            commands={commands}
            handTool={handTool}
            cleanupWrapRef={cleanupWrapRef}
            cleanupPanelOpen={cleanupPanelOpen}
            devTools={devTools}
            cleanup={cleanup}
            setCleanupPanelOpen={setCleanupPanelOpen}
            selectedForegroundCount={selectedForegroundCount}
            canCleanUpCanvas={canCleanUpCanvas}
          />
        )}
        <CanvasZoomControls
          zoom={viewportZoom}
          disabled={!canvasReady}
          compact={compact}
          raised={compact && holding}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onResetZoom={onResetZoom}
          onFitView={onFitView}
        />
        <CanvasPresenceCorner
          stageChrome={stageChrome}
          openGraphId={openGraphId}
          graphMenu={graphMenu}
          presenceCards={presenceCards}
          savedViews={savedViews}
          compact={compact}
        />
      </CanvasHost>
    </section>
  );
}
