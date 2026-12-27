"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Drawer } from "@base-ui/react/drawer";
import { ChevronsDown, ChevronsUp, ChevronsLeft } from "lucide-react";

import { ErrorBoundary } from "@/components/error-boundary";
import { IconButton } from "@/components/ui/button";
import { Sheet, type SheetSnapPoint } from "@/components/ui/sheet";
import { useResizeGesture } from "@/hooks/use-resize-gesture";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  CANVAS_FIT_SNAP_ATTR,
  fitClearanceProps,
} from "../canvas-host/canvas-dom-contract";
import {
  dockedPanelWidth,
  PANEL_MIN_WIDTH,
  PANEL_MAX_WIDTH,
} from "../layout/frame-layout";
import { isCanvasKey, KeyBoundary } from "../layout/KeyBoundary";
import { PanelHeaderSlotContext } from "./panel-header";
import { PanelMessage } from "./PanelMessage";
import type { PanelContext } from "./panel-module";
import { PanelSheetContext } from "./panel-sheet";
import {
  beginSidePanelResize,
  endSidePanelResize,
  previewSidePanelWidth,
  SIDE_PANEL_ELEMENT_ID,
  SIDE_PANEL_MOTION_MS,
  type WorkbenchPanelState,
} from "./panel-state";
import { PANEL_MODULES } from "./panel-views";

const RESIZE_STEP = 16;

const s = stylex.create({
  /* Docked (wide): out from behind the activity bar and over the canvas
   * edge, on colorSurface with a hairline and a shadow at its end. The canvas
   * stays whole beneath it, so only the panel moves. */
  dock: {
    position: "fixed",
    zIndex: layers.dockedPanel,
    top: "var(--grafy-project-bar-height, 48px)",
    bottom: "var(--grafy-bottom-bar-height, 0px)",
    insetInlineStart: "var(--grafy-rail-width, 0px)",
    width: "var(--grafy-side-panel-expanded-width, 360px)",
    display: "flex",
    flexDirection: "column",
    overflow: "visible",
    backgroundColor: tokens.colorSurface,
    backgroundImage: `linear-gradient(145deg, ${tokens.colorSurface}, ${tokens.colorBg} 36%, ${tokens.colorSurfaceSunken})`,
    borderStartEndRadius: "18px",
    borderEndEndRadius: "18px",
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: tokens.colorDivider,
    color: tokens.colorText,
    // Parked behind the activity bar until it slides out, and hidden once it
    // is back there.
    transform: "translateX(-100%)",
    visibility: "hidden",
    transitionProperty: "transform, visibility",
    transitionDuration:
      "var(--grafy-side-panel-duration, 0ms), var(--grafy-side-panel-duration, 0ms)",
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease), linear",
  },
  dockOpen: {
    transform: "none",
    visibility: "visible",
    boxShadow: tokens.shadowNodeRaised,
  },
  /* Docked and overlaid: one top row. The open view portals its own row
   * (tabs, actions) into the slot; Hide closes the row. */
  header: {
    flexShrink: 0,
    height: "40px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInlineEnd: "6px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  headerSlot: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInlineStart: tokens.space3,
  },
  snapButton: { minWidth: "44px", minHeight: "44px" },
  sheetSlot: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
  },
  sheetColumn: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    // At a short landscape snap, scroll the whole panel rather than
    // squeezing its list to zero between the search and footer.
    minHeight: "228px",
  },
  body: {
    borderEndEndRadius: "inherit",
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  resizer: {
    position: "absolute",
    insetBlock: 0,
    // Keep the entire hit area outside the panel's scrollbar gutter.
    insetInlineStart: "100%",
    width: { default: "12px", "@media (pointer: coarse)": "24px" },
    borderStyle: "none",
    backgroundColor: "transparent",
    cursor: "col-resize",
    outlineWidth: 0,
    touchAction: "none",
    backgroundImage: `linear-gradient(${tokens.colorAccent}, ${tokens.colorAccent})`,
    backgroundPosition: "left",
    backgroundRepeat: "no-repeat",
    backgroundSize: {
      default: "0px 100%",
      ":focus-visible": "3px 100%",
      ":active": "3px 100%",
    },
    "@media (hover: hover) and (pointer: fine)": {
      ":hover:not(:active)": {
        backgroundSize: "3px 100%",
        transition: "background-size 120ms ease 120ms",
      },
    },
  },
  /* Overlay (medium): the same panel over the canvas edge, no scrim, the
   * canvas stays usable around it. */
  overlayViewport: {
    position: "fixed",
    inset: 0,
    zIndex: layers.overlayPanel,
    pointerEvents: "none",
  },
  overlayPopup: {
    position: "absolute",
    top: "var(--grafy-project-bar-height, 48px)",
    bottom: "var(--grafy-bottom-bar-height, 0px)",
    insetInlineStart: "var(--grafy-rail-width, 0px)",
    width: "320px",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    pointerEvents: "auto",
    backgroundColor: tokens.colorSurface,
    backgroundImage: `linear-gradient(145deg, ${tokens.colorSurface}, ${tokens.colorBg} 36%, ${tokens.colorSurfaceSunken})`,
    borderStartEndRadius: "18px",
    borderEndEndRadius: "18px",
    borderInlineEndWidth: 1,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: tokens.colorDivider,
    color: tokens.colorText,
    boxShadow: tokens.shadowNodeRaised,
    transform: {
      default: "translateX(var(--drawer-swipe-movement-x, 0px))",
      ":is([data-starting-style], [data-ending-style])": "translateX(-100%)",
    },
    transitionProperty: "transform",
    transitionDuration: {
      default: "var(--grafy-side-panel-duration, 0ms)",
      ":is([data-swiping])": "0ms",
    },
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
  },
});

/**
 * The one panel host of the Project frame (§4 F6). Docked beside the activity
 * bar on the wide tier (resizable 240–420), an overlay over the canvas edge on
 * the medium tier, and a non-modal bottom sheet on compact (snaps half and
 * full, swiped by its handle band and header only, a fit obstacle so Fit and
 * Show on canvas keep clear of it). The activity bar already names the view,
 * so the top row is the view's own (`PanelHeader`, portalled in) with Hide at
 * its end. Its body is the open view's module, inside
 * a `KeyBoundary`, so a key pressed in a panel never deletes a card.
 */
export function PanelHost({
  panel,
  context,
}: {
  panel: WorkbenchPanelState;
  context: PanelContext;
}) {
  const view = PANEL_MODULES[panel.view];
  const title = t(view.titleKey);
  const Body = view.Body;
  const close = () => panel.setOpen(false);
  // Only the open panel needs its body. The Workspace rail also uses the
  // titles and icons on pages that never mount the Workbench.
  const body = (
    <div {...stylex.props(s.body)}>
      <ErrorBoundary boundary={`${panel.view} panel`} resetKeys={[panel.view]}>
        <React.Suspense
          fallback={
            <PanelMessage>
              <span role="status">{t("panel.opening", { title })}</span>
            </PanelMessage>
          }
        >
          <Body {...context} />
        </React.Suspense>
      </ErrorBoundary>
    </div>
  );

  if (panel.tier === "compact") {
    return (
      <CompactPanelSheet panel={panel} title={title}>
        <KeyBoundary onEscape={close}>{body}</KeyBoundary>
      </CompactPanelSheet>
    );
  }

  const contents = (
    <PanelHeaderFrame onHide={close}>
      <KeyBoundary onEscape={panel.docked ? undefined : close}>
        {body}
      </KeyBoundary>
    </PanelHeaderFrame>
  );

  if (!panel.docked) {
    // Base UI keeps the popup mounted through its exit transition.
    return (
      <Drawer.Root
        open={panel.open}
        modal={false}
        disablePointerDismissal
        swipeDirection="left"
        onOpenChange={(next) => panel.setOpen(next)}
      >
        <Drawer.Portal>
          <Drawer.Viewport {...stylex.props(s.overlayViewport)}>
            <Drawer.Popup
              id={SIDE_PANEL_ELEMENT_ID}
              aria-label={title}
              data-panel-view={panel.view}
              {...stylex.props(s.overlayPopup)}
            >
              {contents}
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  return (
    <DockedPanel open={panel.open} title={title} view={panel.view}>
      {contents}
      <PanelResizer
        onCollapse={() => {
          document
            .querySelector<HTMLElement>(`[data-activity-item="${panel.view}"]`)
            ?.focus();
          close();
        }}
        width={panel.width}
        onPreview={previewSidePanelWidth}
        onCommit={panel.setWidth}
      />
    </DockedPanel>
  );
}

/**
 * The top row over the body. Its slot is handed to the body through context
 * once it mounts, so the view's `PanelHeader` portals into it.
 */
function PanelHeaderFrame({
  onHide,
  children,
}: {
  onHide: () => void;
  children: React.ReactNode;
}) {
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  return (
    <>
      <header {...stylex.props(s.header)} data-cell-canvas-chrome="true">
        <div ref={setSlot} {...stylex.props(s.headerSlot)} />
        <IconButton
          label={t("panel.hide")}
          size="md"
          tooltip="kit"
          onClick={onHide}
        >
          <ChevronsLeft size={16} />
        </IconButton>
      </header>
      <PanelHeaderSlotContext.Provider value={slot}>
        {children}
      </PanelHeaderSlotContext.Provider>
    </>
  );
}

/** The compact sheet's rests: half and all of the area between the bars. */
export const PANEL_SHEET_SNAPS: readonly SheetSnapPoint[] = [0.5, 1];

/**
 * The compact panel: a non-modal sheet that opens at half each time, so the
 * canvas above stays live; the same tab closes it and another swaps its view.
 */
function CompactPanelSheet({
  panel,
  title,
  children,
}: {
  panel: WorkbenchPanelState;
  title: string;
  children: React.ReactNode;
}) {
  const [snap, setSnap] = React.useState<SheetSnapPoint | null>(0.5);
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [wasOpen, setWasOpen] = React.useState(panel.open);
  if (panel.open !== wasOpen) {
    setWasOpen(panel.open);
    if (panel.open) setSnap(0.5);
  }
  const controls = React.useMemo(
    () => ({ lowerToHalf: () => setSnap(0.5) }),
    [],
  );
  return (
    <Sheet
      open={panel.open}
      onOpenChange={(next) => panel.setOpen(next)}
      modal={false}
      title={title}
      hideTitle
      header={
        <div data-base-ui-swipe-ignore="" {...stylex.props(s.sheetSlot)}>
          <div ref={setSlot} {...stylex.props(s.sheetSlot)} />
          <IconButton
            label={snap === 1 ? t("panel.reduce") : t("panel.expand")}
            aria-expanded={snap === 1}
            size="lg"
            xstyle={s.snapButton}
            onClick={() => setSnap(snap === 1 ? 0.5 : 1)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              event.stopPropagation();
              setSnap(event.key === "ArrowUp" ? 1 : 0.5);
            }}
          >
            {snap === 1 ? <ChevronsDown size={16} /> : <ChevronsUp size={16} />}
          </IconButton>
        </div>
      }
      closeLabel={t("panel.hide")}
      id={SIDE_PANEL_ELEMENT_ID}
      snapPoints={PANEL_SHEET_SNAPS}
      snapPoint={snap}
      onSnapPointChange={setSnap}
      swipeArea="header"
      popupAttributes={{
        ...fitClearanceProps,
        [CANVAS_FIT_SNAP_ATTR]: String(snap ?? 0.5),
        "data-panel-view": panel.view,
      }}
    >
      <PanelSheetContext.Provider value={controls}>
        <PanelHeaderSlotContext.Provider value={slot}>
          <div {...stylex.props(s.sheetColumn)}>{children}</div>
        </PanelHeaderSlotContext.Provider>
      </PanelSheetContext.Provider>
    </Sheet>
  );
}

/**
 * True while `open`, and for as long as the closing motion runs after it — the
 * time the panel's contents stay mounted so they slide out rather than vanish.
 */
function useStaysForExit(open: boolean): boolean {
  const [exiting, setExiting] = React.useState(false);
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setExiting(!open);
  }

  React.useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(
      () => setExiting(false),
      SIDE_PANEL_MOTION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [exiting]);

  return open || exiting;
}

/**
 * The docked column. Its box is always there, parked behind the activity bar
 * while closed, so opening moves it in the same frame the canvas edge moves;
 * only its contents mount and unmount (closed means unmounted, L3).
 */
function DockedPanel({
  open,
  title,
  view,
  children,
}: {
  open: boolean;
  title: string;
  view: string;
  children: React.ReactNode;
}) {
  const hasContents = useStaysForExit(open);
  const panelRef = React.useRef<HTMLElement>(null);

  // Closing from inside the panel hands focus to its activity-bar item rather
  // than dropping it on the document.
  React.useEffect(() => {
    if (open) return;
    if (!panelRef.current?.contains(document.activeElement)) return;
    document
      .querySelector<HTMLElement>(`[data-activity-item="${view}"]`)
      ?.focus();
  }, [open, view]);

  return (
    <aside
      ref={panelRef}
      id={SIDE_PANEL_ELEMENT_ID}
      aria-label={title}
      inert={!open}
      data-state={open ? "open" : "closed"}
      data-panel-view={view}
      onKeyDown={(event) => {
        // The header and resize handle also own their keys. Leave portalled
        // menus outside the dock and modified shell shortcuts alone.
        if (
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        if (
          isCanvasKey(event.key) ||
          (!event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            event.key.length === 1)
        )
          event.stopPropagation();
      }}
      {...stylex.props(s.dock, open ? s.dockOpen : null)}
    >
      {hasContents ? children : null}
    </aside>
  );
}

function clampToViewport(width: number): number {
  return dockedPanelWidth(width, window.innerWidth);
}

function subscribeViewport(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

function PanelResizer({
  width,
  onPreview,
  onCommit,
  onCollapse,
}: {
  width: number;
  onPreview: (width: number) => void;
  onCommit: (width: number) => void;
  onCollapse: () => void;
}) {
  const start = useResizeGesture();
  const maximum = React.useSyncExternalStore(
    subscribeViewport,
    () => clampToViewport(PANEL_MAX_WIDTH),
    () => PANEL_MAX_WIDTH,
  );
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("panel.resize")}
      aria-controls={SIDE_PANEL_ELEMENT_ID}
      aria-valuemin={PANEL_MIN_WIDTH}
      aria-valuemax={maximum}
      aria-valuenow={width}
      aria-valuetext={t("panel.pixels", { width })}
      tabIndex={0}
      {...stylex.props(s.resizer)}
      onPointerDown={(event) =>
        start(event, () => {
          beginSidePanelResize();
          const widthAt = (x: number) =>
            clampToViewport(
              Math.max(PANEL_MIN_WIDTH, width + x - event.clientX),
            );
          return {
            preview: (e) => onPreview(widthAt(e.clientX)),
            finish(release) {
              endSidePanelResize();
              const next = release
                ? widthAt(release.clientX)
                : clampToViewport(width);
              onPreview(next);
              if (release) onCommit(next);
            },
          };
        })
      }
      onDoubleClick={() => onCommit(dockedPanelWidth(null, window.innerWidth))}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        switch (event.key) {
          case "ArrowLeft":
            onCommit(clampToViewport(width - RESIZE_STEP));
            break;
          case "ArrowRight":
            onCommit(clampToViewport(width + RESIZE_STEP));
            break;
          case "Home":
            onCommit(PANEL_MIN_WIDTH);
            break;
          case "End":
            onCommit(maximum);
            break;
          case "Enter":
            onCollapse();
            break;
          default:
            return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
