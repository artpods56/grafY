// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SelectionLinksContextValue } from "../../artifacts/selection-links/SelectionLinksContext";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import {
  createShellUiStore,
  selectCanvasMenu,
  selectCanvasUpload,
  selectLibraryOpen,
  selectPendingConnectionRoute,
  type ShellUiStore,
} from "../session/shell-ui-store";
import { useCanvasShellUi } from "../session/useCanvasShellUi";
import { useShellUiSelector } from "../session/useShellUiStore";
import { createStageChromeStore } from "../stage/stage-chrome-store";
import { CanvasWorkspace } from "./CanvasWorkspace";
import type { useCanvasController } from "./useCanvasController";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("./CanvasHost", () => ({
  CanvasHost: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="canvas-host">{children}</div>
  ),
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

const mountedRoots = new Map<Root, HTMLElement>();

afterEach(async () => {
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
};

const stubGraphMenu = {
  graphs: [],
  openGraph: null,
  blockedReason: null,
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
    showStarter: true,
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
    viewportZoom: 1,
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

describe("CanvasWorkspace & shell-ui-store render isolation", () => {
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

  it("isolates useCanvasShellUi owner from context menu, library toggle, upload ticks, and connection route dialogs", async () => {
    const store = createShellUiStore<
      ContextualDiscoverySession,
      CanvasMenuRequest
    >();
    let ownerRenders = 0;
    let menuRenders = 0;
    let dialogRenders = 0;
    let uploadBadgeRenders = 0;

    const MenuSubscriber = React.memo(function MenuSubscriber() {
      menuRenders += 1;
      const menu = useShellUiSelector(store, selectCanvasMenu);
      return <div data-menu-open={String(menu !== null)} />;
    });

    const DialogSubscriber = React.memo(function DialogSubscriber() {
      dialogRenders += 1;
      const libraryOpen = useShellUiSelector(store, selectLibraryOpen);
      const route = useShellUiSelector(store, selectPendingConnectionRoute);
      return (
        <div
          data-library-open={String(libraryOpen)}
          data-route-open={String(route !== null)}
        />
      );
    });

    const selectUploadingBool = (state: ReturnType<typeof store.getState>) =>
      state.canvasUpload !== null;
    const UploadBadgeSubscriber = React.memo(function UploadBadgeSubscriber() {
      uploadBadgeRenders += 1;
      const uploading = useShellUiSelector(store, selectUploadingBool);
      return <div data-uploading={String(uploading)} />;
    });

    const wsProps = baseProps(store);

    function OwnerHarness() {
      ownerRenders += 1;
      // Same subscription footprint as WorkbenchBody
      useCanvasShellUi(store);
      return (
        <>
          <CanvasWorkspace {...wsProps} />
          <MenuSubscriber />
          <DialogSubscriber />
          <UploadBadgeSubscriber />
        </>
      );
    }

    const { container } = mount(<OwnerHarness />);
    const base = {
      owner: ownerRenders,
      menu: menuRenders,
      dialog: dialogRenders,
      badge: uploadBadgeRenders,
    };

    // 1. Open and close context menu -> 0 owner renders, 0 dialog renders
    await React.act(async () => {
      store.actions.openContextMenu({
        point: { x: 120, y: 240 },
        target: { kind: "pane" },
        touch: false,
        returnFocus: null,
      });
    });
    await React.act(async () => {
      store.actions.closeContextMenu();
    });
    expect(ownerRenders).toBe(base.owner);
    expect(dialogRenders).toBe(base.dialog);
    expect(menuRenders).toBe(base.menu + 2);

    // 2. Toggle node library with insertAt=null -> 0 owner renders, CanvasDockSlot & DialogSubscriber update
    await React.act(async () => {
      store.actions.setLibraryOpen(true, null);
    });
    expect(
      container
        .querySelector('[data-testid="canvas-dock"]')
        ?.getAttribute("data-picker-open"),
    ).toBe("true");
    await React.act(async () => {
      store.actions.setLibraryOpen(false);
    });
    expect(ownerRenders).toBe(base.owner);
    expect(dialogRenders).toBe(base.dialog + 2);
    expect(
      container
        .querySelector('[data-testid="canvas-dock"]')
        ?.getAttribute("data-picker-open"),
    ).toBe("false");

    // 3. Upload progress ticks ("1/3" -> "2/3" -> "3/3" -> null) -> 0 owner renders,
    //    CanvasUploadSlot updates live text, boolean upload badge updates only twice (false->true->false)
    await React.act(async () => {
      store.actions.setCanvasUpload("Uploading 1/3...");
    });
    await React.act(async () => {
      store.actions.setCanvasUpload("Uploading 2/3...");
    });
    await React.act(async () => {
      store.actions.setCanvasUpload("Uploading 3/3...");
    });
    expect(
      container
        .querySelector('[data-testid="empty-starter"]')
        ?.getAttribute("data-status"),
    ).toBe("Uploading 3/3...");
    expect(selectCanvasUpload(store.getState())).toBe("Uploading 3/3...");
    await React.act(async () => {
      store.actions.setCanvasUpload(null);
    });
    expect(ownerRenders).toBe(base.owner);
    expect(uploadBadgeRenders).toBe(base.badge + 2);

    // 4. Connection route ambiguity prompt -> 0 owner renders
    await React.act(async () => {
      store.actions.setPendingConnectionRoute({
        connection: {
          source: "n1",
          target: "n2",
          sourceHandle: "out",
          targetHandle: "in",
        },
        candidates: [],
      } as unknown as Parameters<
        typeof store.actions.setPendingConnectionRoute
      >[0]);
    });
    await React.act(async () => {
      store.actions.setPendingConnectionRoute(null);
    });
    expect(ownerRenders).toBe(base.owner);
    expect(dialogRenders).toBe(base.dialog + 4);
  });
});
