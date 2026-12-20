"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Sheet, type SheetSnapPoint } from "@/components/ui/sheet";
import { CellCanvas } from "@/features/workbench/cell-canvas/CellCanvas";
import { cellGraphFromAuthoredDocument } from "@/features/workbench/cell-canvas/cell-document-adapter";
import { CanvasActionSheet } from "@/features/workbench/shell/canvas-menu/CanvasActionSheet";
import type { CanvasMenuRequest } from "@/features/workbench/shell/canvas-menu/canvas-menu-target";
import { useCanvasMenuTrigger } from "@/features/workbench/shell/canvas-menu/useCanvasMenuTrigger";
import {
  classifySelection,
  type CommandContext,
} from "@/features/workbench/shell/commands/command-state";
import { buildCommands } from "@/features/workbench/shell/commands/useWorkbenchCommands";
import { CompactTabBar } from "@/features/workbench/shell/compact/CompactTabBar";
import { SelectionActionBar } from "@/features/workbench/shell/compact/SelectionActionBar";
import { PANEL_SHEET_SNAPS } from "@/features/workbench/shell/panels/PanelHost";
import type { PanelView } from "@/features/workbench/shell/panels/panel-views";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  canvasNodesDocument,
  nodeFixtureRegistry,
  readNodeIds,
} from "../../fixtures/graphs/canvas-nodes";

/** An editable Graph holding `held` plain steps: what the bars draw from. */
function spikeContext(held: number): CommandContext {
  return {
    selection: classifySelection(
      Array.from({ length: held }, () => ({
        kind: "step" as const,
        canDuplicate: true,
        hasPorts: true,
        hasOutput: true,
        needsEngine: false,
        downloadable: false,
        inLibrary: false,
      })),
      0,
    ),
    cardCount: 2,
    authoring: true,
    registryReady: true,
    canvasReady: true,
    running: false,
    runSelectedDisabled: false,
    run: {
      canStart: true,
      outOfDate: true,
      ownRunActive: false,
      reasonKey: null,
      selectedNeedsKey: false,
    },
    group: null,
    canTidySelection: held > 1,
    canCleanUpCanvas: true,
    settings: null,
    canEditProject: true,
    selectedIsCall: false,
    callerName: null,
    canSwitchGraph: true,
    devTools: false,
    canvasLab: false,
    projectSaved: true,
    canCopyLink: false,
  };
}

const s = stylex.create({
  frame: {
    position: "fixed",
    inset: 0,
    overflow: "hidden",
    touchAction: "pan-x pan-y",
    backgroundColor: tokens.colorBg,
  },
  bar: {
    position: "absolute",
    top: 0,
    insetInline: 0,
    height:
      "calc(var(--grafy-project-bar-height, 52px) + env(safe-area-inset-top, 0px))",
    paddingTop: "env(safe-area-inset-top, 0px)",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    paddingInline: tokens.space4,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    fontWeight: 600,
  },
  canvas: {
    position: "absolute",
    top: "calc(var(--grafy-project-bar-height, 52px) + env(safe-area-inset-top, 0px))",
    bottom: "var(--grafy-bottom-bar-height, 56px)",
    insetInline: 0,
    userSelect: "none",
  },
  discovery: {
    position: "fixed",
    top: "var(--grafy-mobile-overlay-top, 52px)",
    insetInline: tokens.space4,
    zIndex: 85,
    padding: tokens.space4,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNodeRaised,
  },
  rows: { padding: tokens.space4, margin: 0 },
});

/**
 * The phone gesture check of §14 R2 (slice 07): a non-modal panel sheet over
 * a live `CellCanvas`, the tab bar and the selection action bar, the
 * long-press action sheet, and a stand-in for contextual discovery (z 85)
 * that a wire dropped on the empty canvas opens and any sheet closes first.
 * `tests/sheets.playwright.ts` drives it with the iPhone 15 profile.
 */
export function SheetsSpike() {
  const scene = React.useMemo(
    () =>
      cellGraphFromAuthoredDocument(
        canvasNodesDocument(readNodeIds("text-input,schema-builder")),
        nodeFixtureRegistry,
      ),
    [],
  );
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [panel, setPanel] = React.useState<PanelView | null>(null);
  const [snap, setSnap] = React.useState<SheetSnapPoint | null>(0.5);
  const [menu, setMenu] = React.useState<CanvasMenuRequest | null>(null);
  const [discovery, setDiscovery] = React.useState(false);

  React.useEffect(() => {
    const root = document.documentElement;
    const previous = root.dataset.frame;
    root.dataset.frame = "project";
    return () => {
      if (previous === undefined) delete root.dataset.frame;
      else root.dataset.frame = previous;
    };
  }, []);

  // Every sheet closes discovery first: on a phone it paints above them.
  const openSheet = (open: () => void) => {
    setDiscovery(false);
    open();
  };
  const trigger = useCanvasMenuTrigger((request) => {
    // Match Workbench. A long press targets the card before deriving commands.
    if (request.target.kind === "node") {
      setSelected(new Set([request.target.nodeId]));
    }
    openSheet(() => setMenu(request));
  });
  const commands = buildCommands(spikeContext(selected.size), {
    "canvas.clearSelection": () => setSelected(new Set()),
  });
  const [onlyId] = selected;
  const name =
    selected.size === 1
      ? (scene.graph.cards.find((card) => card.id === onlyId)?.title ?? null)
      : null;

  return (
    <main {...stylex.props(s.frame)}>
      <header {...stylex.props(s.bar)}>Sheets spike</header>
      <section
        aria-label="Canvas"
        {...stylex.props(s.canvas)}
        onPointerDownCapture={trigger.onPointerDownCapture}
        onContextMenu={trigger.onContextMenu}
        onKeyDown={trigger.onKeyDown}
      >
        <CellCanvas
          {...scene}
          editable
          autoFitOnMount
          selectedCardIds={selected}
          onSelectionChange={(selection) => setSelected(selection.cardIds)}
          onCanConnect={() => true}
          onConnectDropEmpty={() => setDiscovery(true)}
        />
      </section>
      {discovery ? (
        <div data-spike-discovery="" {...stylex.props(s.discovery)}>
          Discovery
        </div>
      ) : null}
      {selected.size > 0 ? (
        <SelectionActionBar
          commands={commands}
          name={name}
          onMore={() => openSheet(() => setPanel("steps"))}
        />
      ) : (
        <CompactTabBar
          open={panel !== null}
          view={panel ?? "files"}
          onToggleView={(view) =>
            openSheet(() => {
              setSnap(0.5);
              setPanel((open) => (open === view ? null : view));
            })
          }
          onAdd={() => openSheet(() => setPanel("files"))}
          badgeState={{ running: false }}
        />
      )}
      <Sheet
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
        modal={false}
        title={panel ?? "files"}
        snapPoints={PANEL_SHEET_SNAPS}
        snapPoint={snap}
        onSnapPointChange={setSnap}
        swipeArea="header"
        popupAttributes={{
          "data-canvas-fit-clearance": "true",
          "data-spike-snap": String(snap),
        }}
      >
        <p {...stylex.props(s.rows)}>
          Drag the handle or the header to snap half and full.
        </p>
      </Sheet>
      <CanvasActionSheet
        request={menu}
        commands={commands}
        at={null}
        onClose={() => setMenu(null)}
      />
    </main>
  );
}
