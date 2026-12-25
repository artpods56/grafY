// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { SelectionLinksContextValue } from "../../artifacts/selection-links/SelectionLinksContext";
import { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import type { PanelContext } from "../panels/panel-module";
import type { WorkbenchPanelState } from "../panels/panel-state";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import {
  createShellUiStore,
  type ShellUiStore,
} from "../session/shell-ui-store";
import { useCanvasShellUi } from "../session/useCanvasShellUi";
import { createStageChromeStore } from "../stage/stage-chrome-store";
import {
  WorkbenchActivityBar,
  WorkbenchCanvasMenus,
  WorkbenchDialogHost,
  WorkbenchPanelHost,
} from "../WorkbenchChrome";
import { useCardLayerState } from "../workbench-card-layer";
import { CanvasWorkspace } from "./CanvasWorkspace";
import type { useCanvasController } from "./useCanvasController";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let canvasHostRenders = 0;
let activityBarRenders = 0;
let panelHostRenders = 0;
let dialogHostRenders = 0;
let contextMenuRenders = 0;

vi.mock("./CanvasHost", () => ({
  CanvasHost: ({ children }: { children?: React.ReactNode }) => {
    canvasHostRenders += 1;
    return <div data-testid="canvas-host">{children}</div>;
  },
}));

vi.mock("../toolbar/CanvasDock", () => ({
  CanvasDock: ({ pickerOpen }: { pickerOpen: boolean }) => (
    <div data-testid="canvas-dock" data-picker-open={String(pickerOpen)} />
  ),
}));

vi.mock("./CanvasZoomControls", () => ({
  CanvasZoomControls: () => <div data-testid="zoom-controls" />,
}));

vi.mock("../presence/PresenceCorner", () => ({
  PresenceCorner: () => <div data-testid="presence-corner" />,
}));

vi.mock("../EmptyCanvasStarter", () => ({
  EmptyCanvasStarter: ({ status }: { status: string | null }) => (
    <div data-testid="empty-starter" data-status={status ?? ""} />
  ),
}));

vi.mock("../activity-bar/ActivityBar", () => ({
  ActivityBar: ({ badgeState }: { badgeState: { uploading: boolean } }) => {
    activityBarRenders += 1;
    return (
      <div
        data-testid="activity-bar"
        data-uploading={String(badgeState.uploading)}
      />
    );
  },
}));

vi.mock("../panels/PanelHost", () => ({
  PanelHost: ({ context }: { context: PanelContext }) => {
    panelHostRenders += 1;
    return (
      <div
        data-testid="panel-host"
        data-files-uploading={context.files?.uploading ?? ""}
      />
    );
  },
}));

vi.mock("../canvas-menu/CanvasContextMenu", () => ({
  CanvasContextMenu: ({ request }: { request: unknown }) => {
    contextMenuRenders += 1;
    return (
      <div
        data-testid="canvas-context-menu"
        data-open={String(request !== null)}
      />
    );
  },
}));

vi.mock("../canvas-menu/CanvasActionSheet", () => ({
  CanvasActionSheet: ({ request }: { request: unknown }) => (
    <div
      data-testid="canvas-action-sheet"
      data-open={String(request !== null)}
    />
  ),
}));

vi.mock("../dialogs/DialogHost", () => ({
  DialogHost: ({
    libraryOpen,
    pendingConnectionRoute,
  }: {
    libraryOpen: boolean;
    pendingConnectionRoute: unknown;
  }) => {
    dialogHostRenders += 1;
    return (
      <div
        data-testid="dialog-host"
        data-library-open={String(libraryOpen)}
        data-route-open={String(pendingConnectionRoute !== null)}
      />
    );
  },
}));

const mountedRoots = new Map<Root, HTMLElement>();

afterEach(async () => {
  canvasHostRenders = 0;
  activityBarRenders = 0;
  panelHostRenders = 0;
  dialogHostRenders = 0;
  contextMenuRenders = 0;
  for (const [root, container] of mountedRoots) {
    await React.act(async () => root.unmount());
    container.remove();
  }
  mountedRoots.clear();
});

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (next: React.ReactElement) => Promise<void>;
} {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.set(root, container);
  void React.act(() => {
    root.render(element);
  });
  return {
    container,
    rerender: async (next) => {
      await React.act(async () => {
        root.render(next);
      });
    },
  };
}

const stubSelectionLinks: SelectionLinksContextValue = {
  interactionFor: () => undefined,
  menuItemsFor: () => [],
  lines: [],
  liveCardIds: new Set(),
};

const stubGraphMenu = {
  graphs: [],
  openGraph: null,
  blockedReason: null,
  backLabel: null,
} as unknown as GraphMenuModel;

const stubCommands = {} as unknown as WorkbenchCommands;

const stubCleanup = {
  params: {},
  setParams: vi.fn(),
  run: vi.fn(),
  undo: vi.fn(),
  revertToInitial: vi.fn(),
  undoCount: 0,
  toast: null,
  dismissToast: vi.fn(),
} as unknown as ReturnType<typeof useCanvasController>["cleanup"];

function baseProps(
  shellUiStore: ShellUiStore<ContextualDiscoverySession, CanvasMenuRequest>,
  overrides: Partial<React.ComponentProps<typeof CanvasWorkspace>> = {},
): React.ComponentProps<typeof CanvasWorkspace> {
  return {
    canvasSectionRef: React.createRef<HTMLElement>(),
    stageOpen: false,
    compact: false,
    holding: false,
    devTools: false,
    projectHasNoGraph: false,
    canSubmitRoomCommands: true,
    onAddProjectGraph: vi.fn(),
    canvasProps: null,
    handTool: false,
    selectionLinks: stubSelectionLinks,
    discovery: null,
    pipeInspector: null,
    graphLoad: "ready",
    onReload: vi.fn(),
    showStarter: true,
    showReadOnlyEmpty: false,
    shellUiStore,
    stageChrome: createStageChromeStore(false),
    openGraphId: "g1",
    graphMenu: stubGraphMenu,
    presenceCards: [],
    savedViews: [],
    commands: stubCommands,
    cleanupWrapRef: React.createRef<HTMLDivElement>(),
    cleanupPanelOpen: false,
    setCleanupPanelOpen: vi.fn(),
    cleanup: stubCleanup,
    selectedForegroundCount: 0,
    canCleanUpCanvas: false,
    canvasReady: true,
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onResetZoom: vi.fn(),
    onFitView: vi.fn(),
    onAddFiles: vi.fn(),
    onChooseFromLibrary: vi.fn(),
    onAddStep: vi.fn(),
    onPointerDownCapture: vi.fn(),
    onContextMenu: vi.fn(),
    onKeyDown: vi.fn(),
    onPointerMove: vi.fn(),
    onPointerLeave: vi.fn(),
    ...overrides,
  };
}

describe("the banner of a Graph opened through a call", () => {
  const graphs = [
    { id: "main", name: "Main" },
    { id: "sub", name: "Normalise spelling" },
  ];

  function mountOpen(backLabel: string | null) {
    const back = vi.fn();
    const graphMenu = {
      ...stubGraphMenu,
      graphs,
      openGraph: graphs[1],
      canSwitch: true,
      backLabel,
      back,
    } as unknown as GraphMenuModel;
    const store = createShellUiStore<
      ContextualDiscoverySession,
      CanvasMenuRequest
    >();
    const { container } = mount(
      <CanvasWorkspace {...baseProps(store, { graphMenu })} />,
    );
    return {
      back,
      banner: container.querySelector('[data-canvas-scope-banner="called"]'),
    };
  }

  it("shows the way back to the caller", () => {
    const { back, banner } = mountOpen("Back to Main");

    expect(banner?.textContent).toBe("Back to Main›Normalise spelling");
    void React.act(() => banner?.querySelector("button")?.click());
    expect(back).toHaveBeenCalledOnce();
  });

  it("stays away from a peer Graph opened directly", () => {
    const { banner } = mountOpen(null);

    expect(banner).toBeNull();
  });
});

describe("CanvasWorkspace & production chrome render isolation", () => {
  it("keeps the canvas mounted and toggles inert without unmounting when stageOpen flips", async () => {
    const store = createShellUiStore<
      ContextualDiscoverySession,
      CanvasMenuRequest
    >();
    const onContextMenu = vi.fn();
    const props = baseProps(store, { stageOpen: false, onContextMenu });
    const { container, rerender } = mount(<CanvasWorkspace {...props} />);

    const section = container.querySelector("section");
    expect(section).not.toBeNull();
    expect(section?.hasAttribute("inert")).toBe(false);

    section?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    expect(onContextMenu).toHaveBeenCalledTimes(1);

    await rerender(<CanvasWorkspace {...props} stageOpen={true} />);
    const sameSection = container.querySelector("section");
    expect(sameSection).toBe(section);
    expect(sameSection?.hasAttribute("inert")).toBe(true);
    expect(sameSection?.style.display).not.toBe("none");

    await rerender(<CanvasWorkspace {...props} stageOpen={false} />);
    expect(container.querySelector("section")).toBe(section);
    expect(section?.hasAttribute("inert")).toBe(false);
  });

  it("isolates WorkbenchBody and CanvasHost across real chrome wrappers and right-clicking an already-selected card", async () => {
    const store = createShellUiStore<
      ContextualDiscoverySession,
      CanvasMenuRequest
    >();
    let ownerRenders = 0;
    let rightClickSelectedCard!: () => void;
    let selectCard!: (id: string) => void;
    let setPanelState!: React.Dispatch<
      React.SetStateAction<WorkbenchPanelState>
    >;

    const wsProps = baseProps(store);
    const screenToCanvasPoint = (p: { x: number; y: number }) => p;
    const noop = () => {};
    const panelContext = {
      files: { uploading: null },
    } as unknown as PanelContext;
    const dialogSelectionLinks = {} as unknown as React.ComponentProps<
      typeof WorkbenchDialogHost
    >["selectionLinks"];

    function OwnerHarness() {
      ownerRenders += 1;
      useCanvasShellUi(store);

      const localAuthoringEnabledRef = React.useRef(true);
      const localAuthoringBlockedMessageRef = React.useRef("");
      const roomCommandSyncRef = React.useRef({
        submitLocal: () => undefined,
      });
      const [, setCardLayer] = useCardLayerState({
        nodes: [
          {
            id: "card-1",
            position: { x: 0, y: 0 },
            data: {} as ArtifactCardCanvasState["nodes"][number]["data"],
          },
        ],
        edges: [],
        bindings: [],
        annotations: [],
        views: [],
      });
      const authoring = useWorkbenchAuthoringReducer({
        localAuthoringEnabledRef,
        localAuthoringBlockedMessageRef,
        nodeRegistry: null,
        roomCommandSyncRef,
        setCardLayer,
        setRunError: noop,
        onBatchApplied: store.actions.onAuthoringBatchApplied,
      });
      const canvasSelection = useCanvasSelection({
        setSelectedAgentIds: authoring.setSelectedAgentIds,
        setCardLayer,
        setSelectedEdgeIdSet: authoring.setSelectedEdgeIdSet,
        setSelectedNodeIdSet: authoring.setSelectedNodeIdSet,
      });
      const [panel, setPanel] = React.useState<WorkbenchPanelState>(
        () =>
          ({
            open: false,
            view: "steps",
            docked: true,
            width: 360,
            tier: "wide",
          }) as unknown as WorkbenchPanelState,
      );
      setPanelState = setPanel;

      selectCard = (id: string) => {
        canvasSelection.selectOnly({ nodeIds: [id] });
      };
      rightClickSelectedCard = () => {
        // Mirrors Workbench.tsx openCanvasMenu on a right-clicked single node
        canvasSelection.selectOnly({ nodeIds: ["n1"] });
        store.actions.openContextMenu({
          point: { x: 120, y: 240 },
          target: { kind: "node", nodeId: "n1" },
          touch: false,
          returnFocus: null,
        });
      };

      return (
        <>
          <WorkbenchActivityBar
            shellUiStore={store}
            open={panel.open}
            view={panel.view}
            onToggleView={noop}
            running={false}
            attention={0}
            onShortcuts={noop}
            onOpenReports={undefined}
            helpExtraItems={[]}
            onOpenSettings={noop}
            invitationCount={0}
            account={{
              name: "Dev",
              email: null,
              initials: "DE",
              onLogout: noop,
            }}
          />
          <WorkbenchPanelHost
            shellUiStore={store}
            panel={panel}
            context={panelContext}
          />
          <CanvasWorkspace {...wsProps} />
          <WorkbenchCanvasMenus
            shellUiStore={store}
            commands={stubCommands}
            registry={null}
            activeGraphId="g1"
            screenToCanvasPoint={screenToCanvasPoint}
            onAddNode={noop}
          />
          <WorkbenchDialogHost
            shellUiStore={store}
            workspaceId="w1"
            projectId="p1"
            graphId="g1"
            registry={null}
            canInsert={true}
            insertDisabledReason={undefined}
            onManagePacks={undefined}
            onAddCatalogNode={noop}
            artifactEditor={null}
            onArtifactEditorSaved={noop}
            onCloseArtifactEditor={noop}
            selectionLinks={dialogSelectionLinks}
            livePreviewTarget={null}
            onCloseLivePreview={noop}
            onPlaceFolderDropGroups={noop}
            onUpdateEdge={noop}
            onAddWorkflowEdge={noop}
          />
        </>
      );
    }

    const { container } = mount(<OwnerHarness />);

    // Select n1 first (legitimate selection change -> renders owner once)
    await React.act(async () => selectCard("n1"));

    const base = {
      owner: ownerRenders,
      canvasHost: canvasHostRenders,
      activity: activityBarRenders,
      panel: panelHostRenders,
      dialog: dialogHostRenders,
      menu: contextMenuRenders,
    };

    // 1. Right-click ALREADY-SELECTED node n1, dismiss, repeat -> 0 owner & 0 CanvasHost renders!
    await React.act(async () => rightClickSelectedCard());
    expect(
      container
        .querySelector('[data-testid="canvas-context-menu"]')
        ?.getAttribute("data-open"),
    ).toBe("true");
    await React.act(async () => store.actions.closeContextMenu());
    await React.act(async () => rightClickSelectedCard());
    await React.act(async () => store.actions.closeContextMenu());
    expect(ownerRenders).toBe(base.owner);
    expect(canvasHostRenders).toBe(base.canvasHost);
    expect(dialogHostRenders).toBe(base.dialog);
    expect(contextMenuRenders).toBe(base.menu + 4);

    // 2. Toggle node library with insertAt=null -> 0 owner & 0 CanvasHost renders
    await React.act(async () => store.actions.setLibraryOpen(true, null));
    expect(
      container
        .querySelector('[data-testid="canvas-dock"]')
        ?.getAttribute("data-picker-open"),
    ).toBe("true");
    expect(
      container
        .querySelector('[data-testid="dialog-host"]')
        ?.getAttribute("data-library-open"),
    ).toBe("true");
    await React.act(async () => store.actions.setLibraryOpen(false));
    expect(ownerRenders).toBe(base.owner);
    expect(canvasHostRenders).toBe(base.canvasHost);
    expect(dialogHostRenders).toBe(base.dialog + 2);

    // 3. Upload ticks while Files panel is closed:
    //    0 owner, 0 CanvasHost, 0 PanelHost, only 2 ActivityBar renders (false->true->false)
    await React.act(async () =>
      store.actions.setCanvasUpload("Uploading 1/3..."),
    );
    await React.act(async () =>
      store.actions.setCanvasUpload("Uploading 2/3..."),
    );
    expect(
      container
        .querySelector('[data-testid="empty-starter"]')
        ?.getAttribute("data-status"),
    ).toBe("Uploading 2/3...");
    expect(panelHostRenders).toBe(base.panel);
    expect(activityBarRenders).toBe(base.activity + 1);

    // Opening Files panel mid-upload picks up the live progress string immediately
    await React.act(async () => {
      setPanelState((prev) => ({ ...prev, open: true, view: "files" }));
    });
    expect(
      container
        .querySelector('[data-testid="panel-host"]')
        ?.getAttribute("data-files-uploading"),
    ).toBe("Uploading 2/3...");

    const ownerAfterOpenFiles = ownerRenders;
    const hostAfterOpenFiles = canvasHostRenders;
    await React.act(async () => store.actions.setCanvasUpload(null));
    expect(ownerRenders).toBe(ownerAfterOpenFiles);
    expect(canvasHostRenders).toBe(hostAfterOpenFiles);
    expect(
      container
        .querySelector('[data-testid="activity-bar"]')
        ?.getAttribute("data-uploading"),
    ).toBe("false");

    // 4. Pending connection route open/close -> 0 owner & 0 CanvasHost renders
    await React.act(async () => {
      store.actions.setPendingConnectionRoute({
        connection: {
          source: "n1",
          target: "n2",
          sourcePort: "out",
          targetPort: "in",
        },
        candidates: [],
      } as unknown as Parameters<
        typeof store.actions.setPendingConnectionRoute
      >[0]);
    });
    await React.act(async () => store.actions.setPendingConnectionRoute(null));
    expect(ownerRenders).toBe(ownerAfterOpenFiles);
    expect(canvasHostRenders).toBe(hostAfterOpenFiles);
  });
});
