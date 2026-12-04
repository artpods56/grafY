"use client";

import type * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Circle,
  Copy,
  FilePlus2,
  History,
  LayoutGrid,
  Plus,
  Square,
  Trash2,
  Type,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";

import type { AnnotationKind } from "../../authoring/annotations";
import { fitClearanceProps } from "../canvas-host/canvas-dom-contract";
import {
  CanvasCleanupPopover,
  type CanvasCleanupPopoverProps,
} from "../CanvasCleanupPopover";
import { toolbarStyles as s } from "./toolbar.styles";

// Firefox uses autocomplete to control restored dynamic button state, but
// React's button typings omit that browser-specific attribute.
const firefoxDynamicButtonProps: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  autoComplete: "off";
} = { autoComplete: "off" };

export function deleteSelectionTitle(
  nodeCount: number,
  pipeCount: number,
): string {
  const parts: string[] = [];
  if (nodeCount) parts.push(`${nodeCount} node${nodeCount === 1 ? "" : "s"}`);
  if (pipeCount) parts.push(`${pipeCount} pipe${pipeCount === 1 ? "" : "s"}`);
  if (parts.length === 0) return "Select nodes or pipes to delete";
  return `Delete the selected ${parts.join(" and ")}`;
}

export function duplicateSelectionTitle(count: number): string {
  return count
    ? `Duplicate ${count} selected node${count === 1 ? "" : "s"}`
    : "Select one or more nodes to duplicate";
}

export interface ToolDockProps {
  /** Whether the node catalog has loaded. */
  registryReady: boolean;
  /** Whether this person may edit the open Graph now. */
  authoringEnabled: boolean;
  /** Whether the canvas has mounted its handle. */
  canvasReady: boolean;
  /** The saved Project's id, or null for an unsaved draft. */
  projectId: string | null;

  libraryOpen: boolean;
  onAddNode: () => void;
  onCreateArtifact: () => void;

  shapesMenuOpen: boolean;
  onToggleShapesMenu: () => void;
  onAddAnnotation: (kind: AnnotationKind) => void;

  /** Opens the Runs drawer; the button is where focus returns. */
  onOpenRuns: (button: HTMLElement) => void;

  cleanupWrapRef: React.Ref<HTMLDivElement>;
  cleanupPanelOpen: boolean;
  canCleanUpCanvas: boolean;
  foregroundCardCount: number;
  onToggleCleanupPanel: () => void;
  cleanup: Omit<CanvasCleanupPopoverProps, "canApply">;

  /** Selected nodes and artifact cards together. */
  duplicateCount: number;
  onDuplicate: () => void;
  selectedNodeCount: number;
  selectedPipeCount: number;
  onDelete: () => void;
}

/** The canvas tools dock at the bottom of the canvas. */
export function ToolDock({
  registryReady,
  authoringEnabled,
  canvasReady,
  projectId,
  libraryOpen,
  onAddNode,
  onCreateArtifact,
  shapesMenuOpen,
  onToggleShapesMenu,
  onAddAnnotation,
  onOpenRuns,
  cleanupWrapRef,
  cleanupPanelOpen,
  canCleanUpCanvas,
  foregroundCardCount,
  onToggleCleanupPanel,
  cleanup,
  duplicateCount,
  onDuplicate,
  selectedNodeCount,
  selectedPipeCount,
  onDelete,
}: ToolDockProps) {
  return (
    <aside
      aria-label="Canvas actions"
      {...fitClearanceProps}
      {...stylex.props(s.toolDock)}
    >
      <IconButton
        size="lg"
        variant="ghost"
        label="Add node"
        title="Add node"
        aria-pressed={libraryOpen}
        disabled={!registryReady || !authoringEnabled}
        xstyle={[s.dockTouch, s.dockButton, libraryOpen && s.dockButtonActive]}
        {...firefoxDynamicButtonProps}
        onClick={onAddNode}
      >
        <Plus size={14} />
      </IconButton>
      <IconButton
        size="lg"
        variant="ghost"
        label="Create artifact"
        title="Create artifact"
        disabled={!authoringEnabled}
        xstyle={[s.dockTouch, s.dockButton]}
        {...firefoxDynamicButtonProps}
        onClick={onCreateArtifact}
      >
        <FilePlus2 size={14} />
      </IconButton>
      <div {...stylex.props(s.shapesMenuWrap)}>
        <IconButton
          size="lg"
          variant="ghost"
          label="Add shape or text"
          title="Add documentation shapes"
          aria-pressed={shapesMenuOpen}
          disabled={!authoringEnabled}
          aria-expanded={shapesMenuOpen}
          aria-haspopup="menu"
          xstyle={[
            s.dockTouch,
            s.dockButton,
            shapesMenuOpen && s.dockButtonActive,
          ]}
          onClick={onToggleShapesMenu}
        >
          <Type size={14} />
        </IconButton>
        {shapesMenuOpen ? (
          <div role="menu" {...stylex.props(s.shapesMenu)}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="menuitem"
              xstyle={s.railMenuButton}
              onClick={() => onAddAnnotation("text")}
            >
              <Type size={14} />
              Text
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="menuitem"
              xstyle={s.railMenuButton}
              onClick={() => onAddAnnotation("rectangle")}
            >
              <Square size={14} />
              Square
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              role="menuitem"
              xstyle={s.railMenuButton}
              onClick={() => onAddAnnotation("ellipse")}
            >
              <Circle size={14} />
              Circle
            </Button>
          </div>
        ) : null}
      </div>
      <span aria-hidden="true" {...stylex.props(s.railDivider)} />
      <IconButton
        size="lg"
        variant="ghost"
        label="Runs"
        title={
          projectId
            ? "Browse this Project's Runs"
            : "Save the Project to browse its Runs"
        }
        disabled={!projectId}
        xstyle={[s.dockTouch, s.dockButton]}
        onClick={(event) => onOpenRuns(event.currentTarget)}
      >
        <History size={14} />
      </IconButton>
      <span aria-hidden="true" {...stylex.props(s.railDivider)} />
      <div ref={cleanupWrapRef} {...stylex.props(s.shapesMenuWrap)}>
        <IconButton
          size="lg"
          variant="ghost"
          label="Clean up canvas"
          title={
            foregroundCardCount
              ? "Configure and run canvas cleanup"
              : "Add cards to clean up the canvas"
          }
          aria-pressed={cleanupPanelOpen}
          aria-expanded={cleanupPanelOpen}
          aria-haspopup="dialog"
          disabled={!canCleanUpCanvas}
          xstyle={[
            s.dockTouch,
            s.dockButton,
            cleanupPanelOpen && s.dockButtonActive,
          ]}
          onClick={onToggleCleanupPanel}
        >
          <LayoutGrid size={14} />
        </IconButton>
        {cleanupPanelOpen && canCleanUpCanvas ? (
          <CanvasCleanupPopover {...cleanup} canApply={canCleanUpCanvas} />
        ) : null}
      </div>
      <IconButton
        size="lg"
        variant="ghost"
        label="Duplicate"
        title={duplicateSelectionTitle(duplicateCount)}
        disabled={!duplicateCount || !authoringEnabled}
        xstyle={[s.dockTouch, s.dockButton, s.dockSelectionAction]}
        onClick={onDuplicate}
      >
        <Copy size={14} />
      </IconButton>
      <IconButton
        size="lg"
        variant="danger"
        label="Delete"
        title={deleteSelectionTitle(selectedNodeCount, selectedPipeCount)}
        disabled={
          !canvasReady ||
          (!selectedNodeCount && !selectedPipeCount) ||
          !authoringEnabled
        }
        xstyle={[s.dockTouch, s.dockDangerButton, s.dockSelectionAction]}
        onClick={onDelete}
      >
        <Trash2 size={14} />
      </IconButton>
    </aside>
  );
}
