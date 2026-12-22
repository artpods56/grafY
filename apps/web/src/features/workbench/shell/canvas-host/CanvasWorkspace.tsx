"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Focus, Play } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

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
import { CanvasPreviewProgress } from "./CanvasPreviewProgress";
import { CanvasZoomControls } from "./CanvasZoomControls";
import type { GraphLoadState } from "./graph-load-model";
import { GraphLoadOverlay } from "./GraphLoadOverlay";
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

const scopeBannerStyles = stylex.create({
  banner: {
    position: "absolute",
    top: "10px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: layers.canvasChrome,
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    maxWidth: "calc(100% - 24px)",
    paddingBlock: "4px",
    paddingInline: "10px 6px",
    whiteSpace: "nowrap",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: tokens.shadowNode,
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
  },
  label: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
    fontWeight: 500,
  },
  sep: {
    color: tokens.colorSubtle,
  },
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
  /** Whether the open Graph's document is on the canvas. */
  readonly graphLoad: GraphLoadState;
  readonly onReload: () => void;
  readonly showStarter: boolean;
  /** A Graph with no cards, for someone who cannot add any. */
  readonly showReadOnlyEmpty: boolean;
  readonly shellUiStore: WorkbenchShellUiStore;
  readonly stageChrome: StageChromeStore;
  readonly openGraphId: string | null;
  readonly graphMenu: GraphMenuModel;
  readonly isolatedTitle?: string | null;
  readonly hiddenCount?: number;
  readonly onShowAll?: () => void;
  readonly canRunCallable?: boolean;
  readonly onRunCallable?: () => void;
  readonly presenceCards: readonly CellCardModel[];
  readonly savedViews: readonly SavedPresentationView[];
  readonly commands: WorkbenchCommands;
  readonly cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly cleanupPanelOpen: boolean;
  readonly setCleanupPanelOpen: (open: boolean) => void;
  readonly cleanup: CanvasCleanupController;
  readonly selectedForegroundCount: number;
  readonly canCleanUpCanvas: boolean;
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
  graphLoad,
  onReload,
  showStarter,
  showReadOnlyEmpty,
  shellUiStore,
  stageChrome,
  openGraphId,
  graphMenu,
  isolatedTitle = null,
  hiddenCount = 0,
  onShowAll,
  canRunCallable = false,
  onRunCallable,
  presenceCards,
  savedViews,
  commands,
  cleanupWrapRef,
  cleanupPanelOpen,
  setCleanupPanelOpen,
  cleanup,
  selectedForegroundCount,
  canCleanUpCanvas,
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

  const mainGraph = graphMenu.graphs[0] ?? null;
  const openGraph = graphMenu.openGraph;
  const inCallable = Boolean(
    openGraph !== null && mainGraph !== null && openGraph.id !== mainGraph.id,
  );
  const callerName = graphMenu.backLabel ?? t("graph.canvas");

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
        {graphLoad === "ready" ? null : (
          <GraphLoadOverlay state={graphLoad} onReload={onReload} />
        )}
        {showReadOnlyEmpty ? (
          <div role="status" {...stylex.props(s.emptyCanvas)}>
            {t("canvas.readOnlyEmpty")}
          </div>
        ) : null}
        <CanvasUploadSlot
          shellUiStore={shellUiStore}
          showStarter={showStarter}
          onFiles={onAddFiles}
          onChooseFromLibrary={onChooseFromLibrary}
          onAddStep={onAddStep}
        />
        {inCallable && openGraph ? (
          <div
            data-canvas-scope-banner="callable"
            {...stylex.props(scopeBannerStyles.banner)}
          >
            <Button
              size="xs"
              variant="ghost"
              disabled={!graphMenu.canSwitch}
              xstyle={compact ? phoneTouch.on : undefined}
              onClick={() => {
                if (graphMenu.backLabel !== null) graphMenu.back();
                else if (mainGraph) graphMenu.switchTo(mainGraph.id);
              }}
            >
              {callerName}
            </Button>
            <span aria-hidden="true" {...stylex.props(scopeBannerStyles.sep)}>
              ›
            </span>
            <span {...stylex.props(scopeBannerStyles.label)}>
              {openGraph.name}
            </span>
            {onRunCallable ? (
              <Button
                size="xs"
                variant="secondary"
                disabled={!canRunCallable}
                xstyle={compact ? phoneTouch.on : undefined}
                onClick={onRunCallable}
              >
                <Play size={11} aria-hidden="true" />
                {t("run.button.plain")}
              </Button>
            ) : null}
          </div>
        ) : isolatedTitle && onShowAll ? (
          <div
            data-canvas-scope-banner="isolated"
            {...stylex.props(scopeBannerStyles.banner)}
          >
            <Focus size={13} aria-hidden="true" />
            <span {...stylex.props(scopeBannerStyles.label)}>
              {t("steps.graph.isolatedBanner", { name: isolatedTitle })}
            </span>
            <Button
              size="xs"
              variant="ghost"
              xstyle={compact ? phoneTouch.on : undefined}
              onClick={onShowAll}
            >
              {t("steps.graph.showAll")}
            </Button>
          </div>
        ) : hiddenCount > 0 && onShowAll ? (
          <div
            data-canvas-scope-banner="hidden"
            {...stylex.props(scopeBannerStyles.banner)}
          >
            <span {...stylex.props(scopeBannerStyles.label)}>
              {t("steps.graph.hiddenBanner", { count: hiddenCount })}
            </span>
            <Button
              size="xs"
              variant="ghost"
              xstyle={compact ? phoneTouch.on : undefined}
              onClick={onShowAll}
            >
              {t("steps.graph.showAll")}
            </Button>
          </div>
        ) : null}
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
        <CanvasPreviewProgress compact={compact} raised={compact && holding} />
        <CanvasZoomControls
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
