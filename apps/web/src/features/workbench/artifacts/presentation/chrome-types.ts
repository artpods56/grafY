import type * as React from "react";
import type { LucideIcon } from "lucide-react";

/**
 * Where an artifact presentation is drawn. A `card` sits on the canvas and keeps
 * its own floating controls; a `pane` sits in a `PaneShell` and hands its controls
 * to the pane's chrome instead.
 */
export type PresentationSurface = "card" | "pane";

/** The zoom cluster at the right end of the viewport bar. */
export interface ViewportZoomModel {
  /** The scale as a percentage (100 = 1:1); shown rounded. */
  percent?: number | null;
  /** Shown instead of `percent` when the scale is not a percentage (a map's `z 12`). */
  label?: string;
  canZoomOut: boolean;
  canZoomIn: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  canFit?: boolean;
  onFit: () => void;
}

/** Previous / next through pages, frames, or entries, at the left of the viewport bar. */
export interface ViewportPaginationModel {
  /** Where the person is, e.g. `3 / 12`. */
  label: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  /** Something that belongs with paging: a page-number field, a jump menu. */
  extra?: React.ReactNode;
}

/** One tool in the rail: a shape tool, an eraser, a bulk action. */
export interface PaneToolItem {
  id: string;
  label: string;
  /** The key that picks it, shown in the tooltip, e.g. `P`. */
  shortcut?: string;
  icon: LucideIcon;
  /** The tool that is armed. */
  active?: boolean;
  disabled?: boolean;
  tone?: "default" | "danger";
  onSelect: () => void;
}

/** Tools that belong together; the rail draws a hairline between groups. */
export interface PaneToolGroup {
  onEscape?: () => void;
  id: string;
  items: readonly PaneToolItem[];
}

/**
 * An action for the pane's `⋯` menu: something done now and then, such as
 * adding a step that reads the pane's table. Everyday reading tools belong in
 * `headerTools` instead.
 */
export interface PaneMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: React.ReactNode;
  /** What the action does or where it leads, shown as the item's tooltip. */
  readonly description?: string;
  readonly disabled?: boolean;
  /**
   * A setting rather than an action: the item draws a check while on, and
   * `onSelect` flips it. Leave it out for a plain action.
   */
  readonly checked?: boolean;
  readonly onSelect: () => void;
}

/** The drawer on the right of the workspace: the thing in hand, read and edited. */
export interface PaneInspectorModel {
  title: string;
  onClose: () => void;
  headerAction?: React.ReactNode;
  body: React.ReactNode;
}

/** The bar under the workspace: paging, status, zoom. */
export interface PaneViewportBarModel {
  onEscape?: () => void;
  zoom?: ViewportZoomModel;
  pagination?: ViewportPaginationModel;
  /** One line about the view: the pointer's coordinates, a selection count. */
  statusText?: string;
  /** Controls drawn just before the zoom cluster. */
  trailing?: React.ReactNode;
}

/** The pane owns placement and button order. The editor owns the draft. */
export type PaneEditorActions =
  | {
      kind: "start";
      label: string;
      disabled?: boolean;
      onEdit: () => void;
    }
  | {
      kind: "editing";
      saving: boolean;
      onDone: () => void;
      onCancel: () => void;
    }
  | {
      kind: "always-open";
      saving: boolean;
      dirty: boolean;
      canSave: boolean;
      onSave: () => void;
      onDiscard: () => void;
    };

/**
 * What a presentation publishes into its `PaneShell`. Every slot is optional, and
 * an absent slot draws no wrapper at all.
 */
export interface PaneChromeSlots {
  /** Controls in the header, between the title and the pane's own actions. */
  headerTools?: React.ReactNode;
  /** After reading and live tools, immediately before the pane actions. */
  editorActions?: PaneEditorActions;
  /** Rare actions, listed first in the header's `⋯` menu above Split and Close. */
  menuItems?: readonly PaneMenuItem[];
  /** A strip under the header: a notice, a reading bar, a mode hint. */
  subHeader?: React.ReactNode;
  /**
   * The pane width, in px, from which `subHeader` moves up into the header after
   * the title instead of taking a row of its own. Without it the strip always
   * keeps its row. `usePaneSubHeaderPlacement` tells the strip where it is.
   */
  subHeaderFoldWidth?: number;
  /** Grouped interaction tools after the pane title and its vertical divider. */
  toolRail?: readonly PaneToolGroup[];
  inspector?: PaneInspectorModel | null;
  viewportBar?: PaneViewportBarModel | null;
}
