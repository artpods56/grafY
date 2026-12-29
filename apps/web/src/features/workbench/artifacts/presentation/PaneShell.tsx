"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { GripVertical, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneChromeSlots, PaneEditorActions } from "./chrome-types";
import {
  PaneChromeProvider,
  PaneSubHeaderPlacementContext,
  samePaneChromeSlots,
} from "./pane-chrome-context";
import { PaneInspectorDrawer } from "./PaneInspectorDrawer";
import { PaneToolRail } from "./PaneToolRail";
import { PaneViewportBar } from "./PaneViewportBar";
import {
  paneWindowControls,
  type PaneWindowControlActions,
} from "./pane-window-controls";

export const s = stylex.create({
  pane: {
    display: "grid",
    gridTemplateRows: "36px auto minmax(0, 1fr) auto",
    gridTemplateColumns: "minmax(0, 1fr)",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: tokens.colorSurface,
  },
  // Each part names its row, so an absent sub-header leaves row 2 empty (an
  // `auto` row with nothing in it is 0px) instead of pulling the body up into it.
  head: {
    containerType: "inline-size",
    gridRow: 1,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
    transitionProperty: "box-shadow",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  /**
   * The pane that keys and toolbar commands go to, once there is more than one: a
   * 2px rule of the ink accent along the top edge. It is drawn as an inset shadow
   * so the header keeps its 36px and the title does not move when focus does.
   */
  headActive: {
    boxShadow: `inset 0 2px 0 0 ${tokens.colorAccent}`,
    color: tokens.colorText,
  },
  /** With the sub-header folded in, the strip takes the stretch, not the title. */
  leadingFolded: {
    flex: "0 1 auto",
    minWidth: 64,
  },
  /**
   * The sub-header strip drawn inside the header row. It never shrinks below
   * its content: the pane is only this wide once it fits, and the title is what
   * ellipsizes to make the last px of room.
   */
  fold: {
    display: "flex",
    alignItems: "center",
    flex: "1 0 auto",
    minWidth: 0,
    height: "100%",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  /** The empty stretch of a draggable header says it can be picked up. */
  headDraggable: { cursor: "grab" },
  grip: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 14,
    height: 20,
    marginInlineEnd: -4,
    borderRadius: tokens.radiusSm,
    color: {
      default: tokens.colorSubtle,
      ":hover": tokens.colorText,
    },
    cursor: { default: "grab", ":active": "grabbing" },
    touchAction: "none",
  },
  leading: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  editorHead: { containerName: "pane-editor" },
  // Give the title the space left after tools. In narrow splits the viewer
  // tools can scroll, while editing and window controls stay reachable.
  editorLeading: { flex: "1 1 0%" },
  // Give the title the remaining space up to its natural width. Tools
  // follow it immediately and the title ellipsizes before controls shrink.
  leadingWithRail: {
    flex: "1 1 0%",
    maxWidth: "max-content",
  },
  tightHead: {
    paddingInline: 0,
    gap: 1,
  },
  editorTools: {
    flexShrink: 1,
    minWidth: 0,
    height: "100%",
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  editorDecoration: {
    display: { default: "block", "@container (max-width: 339px)": "none" },
  },
  meta: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  tools: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
    marginLeft: "auto",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  /** With no tools, the actions take the right edge themselves. */
  actionsAlone: {
    marginLeft: "auto",
  },
  rule: {
    flexShrink: 0,
    width: 1,
    height: 16,
    backgroundColor: tokens.colorDivider,
  },
  subHeader: {
    gridRow: 2,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    paddingBlock: 6,
    paddingInline: tokens.space3,
    backgroundColor: tokens.colorSurfaceMuted,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorText,
  },
  workspace: {
    gridRow: 3,
    // The anchor for the inspector drawer, which slides over the body rather
    // than taking a column beside it.
    position: "relative",
    display: "flex",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
  viewportRow: {
    gridRow: 4,
    minWidth: 0,
  },
  body: {
    position: "relative",
    flex: "1 1 0%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
});

/** `useLayoutEffect` in the browser, so a fold lands before paint; `useEffect` on the server. */
const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

/**
 * The pane's border-box width, followed while `enabled`; `null` before the first
 * measure and while disabled. A pane's width is set by its split, not by what its
 * header holds, so folding the sub-header in or out never feeds back into it.
 */
function usePaneWidth(
  ref: React.RefObject<HTMLElement | null>,
  enabled: boolean,
): number | null {
  const [width, setWidth] = React.useState<number | null>(null);
  useIsomorphicLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) {
      setWidth(null);
      return;
    }
    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return width;
}

/** The keys a workbench `window` listener deletes or toggles with. */
const DESTRUCTIVE_KEYS = new Set(["Backspace", "Delete"]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Keeps keys pressed in the pane's chrome away from the body's tool shortcuts and
 * the workbench's window listeners: anything typed into a field (so `p` in the
 * inspector never arms the polygon tool), and ⌫ / Delete from any control there
 * (so Delete on a header button never removes the selected region).
 */
function isolateChromeKeys(event: React.KeyboardEvent<HTMLElement>) {
  if (!event.currentTarget.contains(event.target as Node)) return;
  if (isEditableTarget(event.target) || DESTRUCTIVE_KEYS.has(event.key)) {
    event.stopPropagation();
  }
}

function EditorActions({ actions }: { actions: PaneEditorActions }) {
  if (actions.kind === "start") {
    return (
      <Button
        size="xs"
        variant="secondary"
        aria-label={actions.label}
        disabled={actions.disabled}
        onClick={actions.onEdit}
      >
        <Pencil
          size={13}
          aria-hidden="true"
          {...stylex.props(s.editorDecoration)}
        />
        {actions.label}
      </Button>
    );
  }
  const alwaysOpen = actions.kind === "always-open";
  const confirmLabel = alwaysOpen
    ? t("stage.editor.save")
    : t("stage.editor.done");
  return (
    <>
      <Button
        size="xs"
        variant="secondary"
        disabled={actions.saving || (alwaysOpen && !actions.dirty)}
        onClick={alwaysOpen ? actions.onDiscard : actions.onCancel}
      >
        {alwaysOpen ? t("stage.editor.discard") : t("stage.editor.cancel")}
      </Button>
      <Button
        size="xs"
        variant="primary"
        disabled={actions.saving || (alwaysOpen && !actions.canSave)}
        onClick={alwaysOpen ? actions.onSave : actions.onDone}
      >
        {actions.saving ? t("stage.editor.saving") : confirmLabel}
      </Button>
    </>
  );
}

export interface PaneShellProps {
  /** The title cluster: an icon, the artifact's name, a picker. */
  headerLeading: React.ReactNode;
  /** A quiet note after the title: a version, a type, a count. */
  headerMeta?: React.ReactNode;
  /** The pane's own controls at the right end, before the window controls. */
  headerActions?: React.ReactNode;
  /** The pane fills the Stage. The maximize control then reads Restore. */
  maximized?: boolean;
  /** Opens a pane to the right. */
  onSplitRight?: () => void;
  /** Opens a pane below. */
  onSplitDown?: () => void;
  /** The Stage is full: Split stays drawn but disabled, with `splitDisabledReason` as its tooltip. */
  splitDisabled?: boolean;
  splitDisabledReason?: string;
  /**
   * A press on the header that may start dragging this pane to another place
   * in the Stage. With it the header draws a grip before the title.
   */
  onHeaderDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
  /** Maximizes this pane, or restores the split when it already fills the Stage. */
  onToggleMaximize?: () => void;
  /** Closes this pane. The last pane closes the Stage. */
  onClose?: () => void;
  /** The pane keys go to. Draw it only when two or more panes are open. */
  active?: boolean;
  /** A press or focus anywhere in the pane. */
  onActivate?: () => void;
  ariaLabel: string;
  paneId?: string;
  /**
   * Slots for the first paint, before the body publishes its own. Server markup
   * and static tests see only these, since effects do not run there.
   */
  initialSlots?: PaneChromeSlots;
  /**
   * Extra `data-*` markers on the region. The key is the attribute suffix
   * (`review-pane` → `data-review-pane`). An empty string still sets it.
   */
  markers?: Record<string, string | undefined>;
  children: React.ReactNode;
}

function markerAttributes(
  markers: Record<string, string | undefined> | undefined,
): Record<string, string> {
  if (!markers) return {};
  const attributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(markers)) {
    if (value !== undefined) attributes[`data-${key}`] = value;
  }
  return attributes;
}

/**
 * One workbench pane: a 36px header with the title and tools, an optional
 * sub-header, the workspace (body and inspector) and an optional viewport bar. The body publishes
 * the middle slots through `usePaneChrome`; the frame draws a slot only when it is
 * there, so a plain preview is a header over its content and nothing else.
 */
export function PaneShell({
  headerLeading,
  headerMeta,
  headerActions,
  maximized = false,
  onSplitRight,
  onSplitDown,
  splitDisabled,
  splitDisabledReason,
  onHeaderDragStart,
  onToggleMaximize,
  onClose,
  active = false,
  onActivate,
  ariaLabel,
  paneId,
  initialSlots,
  markers,
  children,
}: PaneShellProps) {
  const [slots, setSlotsState] = React.useState<PaneChromeSlots>(
    () => initialSlots ?? {},
  );
  const setSlots = React.useCallback((next: PaneChromeSlots) => {
    setSlotsState((current) =>
      samePaneChromeSlots(current, next) ? current : next,
    );
  }, []);

  const {
    headerTools,
    editorActions,
    menuItems,
    subHeader,
    subHeaderFoldWidth,
    toolRail,
    inspector,
    viewportBar,
  } = slots;
  const paneRef = React.useRef<HTMLElement>(null);
  const canFold = subHeader != null && subHeaderFoldWidth != null;
  const hasRail = Boolean(toolRail?.length);
  const paneWidth = usePaneWidth(paneRef, canFold || hasRail);
  // A full region toolbar shares the row with Cancel and Done. Map and
  // area tools are shorter and have no editor actions at the end.
  const measured = paneWidth !== null && paneWidth > 0;
  const compactTools = measured && paneWidth < (editorActions ? 660 : 380);
  const tight = hasRail && editorActions != null && measured && paneWidth < 320;
  const folded =
    canFold && paneWidth !== null && paneWidth >= subHeaderFoldWidth;
  const windowActions = paneWindowControls(
    {
      maximized,
      onSplitRight,
      onSplitDown,
      splitDisabled,
      splitDisabledReason,
      onToggleMaximize,
      onClose,
    } satisfies PaneWindowControlActions,
    menuItems,
  );
  const actions =
    headerActions != null || windowActions != null ? (
      <>
        {headerActions}
        {windowActions}
      </>
    ) : null;
  const hasTools = headerTools != null || editorActions != null;
  const hasActions = actions != null;

  return (
    <section
      ref={paneRef}
      role="region"
      aria-label={ariaLabel}
      data-pane-id={paneId}
      data-pane-active={active ? "true" : undefined}
      {...markerAttributes(markers)}
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
      {...stylex.props(s.pane)}
    >
      <header
        onKeyDown={isolateChromeKeys}
        onPointerDown={onHeaderDragStart}
        {...stylex.props(
          s.head,
          (editorActions || hasRail) && s.editorHead,
          tight && s.tightHead,
          active && s.headActive,
          onHeaderDragStart !== undefined && s.headDraggable,
        )}
      >
        {!tight && (
          <div
            {...stylex.props(
              s.leading,
              editorActions && s.editorLeading,
              hasRail && s.leadingWithRail,
              folded && s.leadingFolded,
            )}
          >
            {onHeaderDragStart ? (
              <span
                data-pane-drag-handle=""
                aria-hidden="true"
                title={t("stage.dragPane")}
                {...stylex.props(s.grip)}
              >
                <GripVertical size={12} />
              </span>
            ) : null}
            {headerLeading}
            {headerMeta != null ? (
              <span {...stylex.props(s.meta)}>{headerMeta}</span>
            ) : null}
          </div>
        )}
        {toolRail?.length ? (
          <>
            {!tight && (
              <span
                role="separator"
                aria-orientation="vertical"
                {...stylex.props(s.rule)}
              />
            )}
            <PaneToolRail groups={toolRail} compact={compactTools} />
          </>
        ) : null}
        {folded ? (
          <div data-pane-slot="header-fold" {...stylex.props(s.fold)}>
            <PaneSubHeaderPlacementContext.Provider value="header">
              {subHeader}
            </PaneSubHeaderPlacementContext.Provider>
          </div>
        ) : null}
        {folded && (hasTools || hasActions) ? (
          <span aria-hidden="true" {...stylex.props(s.rule)} />
        ) : null}
        {headerTools != null ? (
          <div
            data-pane-slot="header-tools"
            {...stylex.props(
              s.tools,
              (editorActions || hasRail) && s.editorTools,
            )}
          >
            {headerTools}
          </div>
        ) : null}
        {editorActions ? (
          <div
            data-pane-slot="editor-actions"
            {...stylex.props(s.actions, headerTools == null && s.actionsAlone)}
          >
            <EditorActions actions={editorActions} />
          </div>
        ) : null}
        {hasTools && hasActions ? (
          <span
            aria-hidden="true"
            {...stylex.props(s.rule, editorActions && s.editorDecoration)}
          />
        ) : null}
        {hasActions ? (
          <div {...stylex.props(s.actions, !hasTools && s.actionsAlone)}>
            {actions}
          </div>
        ) : null}
      </header>
      {subHeader != null && !folded ? (
        <div
          data-pane-slot="sub-header"
          onKeyDown={isolateChromeKeys}
          {...stylex.props(s.subHeader)}
        >
          <PaneSubHeaderPlacementContext.Provider value="row">
            {subHeader}
          </PaneSubHeaderPlacementContext.Provider>
        </div>
      ) : null}
      <div {...stylex.props(s.workspace)}>
        <div data-pane-slot="body" {...stylex.props(s.body)}>
          <PaneChromeProvider setSlots={setSlots}>
            {children}
          </PaneChromeProvider>
        </div>
        {inspector != null ? (
          <PaneInspectorDrawer
            inspector={inspector}
            onKeyDown={isolateChromeKeys}
          />
        ) : null}
      </div>
      {viewportBar != null ? (
        <div {...stylex.props(s.viewportRow)}>
          <PaneViewportBar bar={viewportBar} />
        </div>
      ) : null}
    </section>
  );
}
