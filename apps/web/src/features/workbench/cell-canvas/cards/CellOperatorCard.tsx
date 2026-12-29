"use client";

import {
  AddInputButton,
  PythonEditor,
  PythonSummary,
} from "../../authoring/python-editor/PythonEditor";
import { ADD_PYTHON_INPUT } from "../../authoring/python-editor/python-input";
import { targetPortId } from "../cell-adapter-shared";
import { AreaStepPreview } from "./AreaStepPreview";
import type { CardPreviewMode } from "../cell-card-geometry";
import { t } from "@/lib/i18n";
import { isComposingKeyEvent } from "@/lib/keyboard";
import * as React from "react";
import {
  TiffWindowContext,
  CropErrorsContext,
} from "../../authoring/tiff-window-context";
import * as stylex from "@stylexjs/stylex";
import {
  Braces,
  Crop,
  Cable,
  ChevronDown,
  ChevronUp,
  Cpu,
  FileText,
  Image as ImageIcon,
  Info,
  Map as MapIcon,
  Maximize2,
  MoreHorizontal,
  Play,
  Plus,
  ScanText,
  Sparkles,
  Square,
  Table2,
  Trash2,
  Undo2,
  Unlink,
  Workflow,
  X,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import type { FieldOptionsSource } from "../../config-ui/field-option-cache";
import { ConfigDraftTrackerContext } from "@/features/workbench/config-ui/CommitOnBlur";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";

import {
  CellResizeGrip,
  useCellCardState,
  useCellInteractionStore,
} from "../CellCanvasContext";
import {
  computeOperatorCardLayout,
  plugRowOffset,
} from "../cell-card-geometry";
import type {
  CellExecutionAppendixOutput,
  CellFieldOptionsLister,
  CellResizeEdge,
  OperatorCardSurfaceData,
  ServicePortPrompt,
} from "../cell-contracts";
import {
  cardPlateCornerRadius,
  cardPlateFill,
  type CellCorners,
  type CellGlassMaterial,
  type CellWellStyle,
} from "../cell-glass-stage";
import {
  CARD_HEADER_HEIGHT,
  CARD_PLATE_BOTTOM_INSET,
  CARD_PLATE_INSET_X,
  CARD_HEADER_TOP,
  CARD_PLATE_TOP,
  CELL_SIZE,
  punchedPortCardCentre,
  type CellCardKind,
  type CellCardModel,
  type CellPort,
  type WorldPoint,
  cellPortKey,
  isPortActive,
  isPortConnected,
  PUNCH_OUTER_RADIUS,
} from "../cell-model";
import {
  initialOperatorEditorState,
  operatorEditorReducer,
  type OperatorConfigLodMode,
} from "../operator-lod";
import type { OperatorLodStore } from "../use-operator-lod";
import { ConnectorFitting, type PipeFamily } from "../pipe-visuals";
import { PUNCHED_LABEL_INSET, PunchedPortSocket } from "../punched-port";

import { CellConfigBand, type CellConfigBandProps } from "./CellConfigFields";
import { CellConfigSummary } from "./CellConfigSummary";
import { CellExecutionAppendix } from "./CellExecutionAppendix";
import { CellOperatorRunHeader } from "./CellOperatorRunHeader";
import { fieldOptionCacheScope } from "./dynamic-field-options";
import { CellCredentialsDialog } from "./CellCredentialsDialog";

/**
 * The operator card, and the card shell every real card on the cell canvas is
 * built from.
 *
 * The outer box covers the card's cells exactly. Row zero holds the floating
 * title above the plate. Each stem and ring sits at (rowOffset + 0.5) *
 * CELL_SIZE, where the router and the glass stage place its well. Body rows
 * use the same lattice, so content never pushes a port off its row.
 */

export type CellResizeHandler = (
  cardId: string,
  edge: CellResizeEdge,
  event: React.PointerEvent<HTMLDivElement>,
) => void;

/** The props every real card takes, whatever it shows. */
export interface CellCardBaseProps {
  card: CellCardModel;
  /** Applied only to the dragged or settling card; undefined at rest. */
  visualOffset?: WorldPoint;
  /**
   * The camera is too far out to read the card (`zoom-lod.ts`): its interior
   * takes no pointer or wheel, and its hover chrome is gone.
   */
  passive?: boolean;
  material?: CellGlassMaterial;
  corners?: CellCorners;
  /**
   * `punched` puts each port in a hole through the plate and moves the labels
   * in past it; the other styles keep the port in the gutter cell.
   */
  well?: CellWellStyle;
  /** The pipe family a punched port's stub is drawn in. */
  pipe?: PipeFamily;
  /** How solid the plate is, 0.2 to 1; undefined keeps it solid. */
  cardFill?: number;
  /** Overrides the interaction store, for a card rendered on its own. */
  selected?: boolean;
  dragging?: boolean;
  hovered?: boolean;
  /** Port ids on this card that have a pipe; the glass stage draws their well. */
  connectedPortIds?: ReadonlySet<string>;
  /** `${cardId}:${portId}` of the port a connection drag is over. */
  activePortKey?: string | null;
  onCardPointerDown?: (
    cardId: string,
    event: React.PointerEvent<HTMLDivElement>,
  ) => void;
  onPortPointerDown?: (
    cardId: string,
    port: CellPort,
    event: React.PointerEvent<HTMLButtonElement>,
  ) => void;
  onResizeStart?: CellResizeHandler;
  onResizeMove?: CellResizeHandler;
  onResizeEnd?: CellResizeHandler;
  /** Adds "Remove" to the card's "⋯" menu. */
  onRemove?: (cardId: string) => void;
  /** Adds "Connect…" to the menu: wiring by name, for a thumb or a far card. */
  onConnectPorts?: (cardId: string) => void;
  /**
   * Opens the card in the focus view: a header button, a header double-click
   * and a "Focus" menu item.
   */
  onFocusCard?: (cardId: string) => void;
  /** A click on the title tab of a card that was already selected. */
  onTitleClick?: (cardId: string) => void;
  /** The swap search stands in for the title tab, which hides under it. */
  titleHidden?: boolean;
  /**
   * The copy drawn in the focus view: its header actions always show, and it
   * has no drag or resize grip, which belong to the canvas copy. Its ports
   * are drawn but wire nothing.
   */
  focused?: boolean;
}

/** One action in a card's "⋯" menu, after what the card is. */
export interface CellCardMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface CellCardState {
  selected: boolean;
  dragging: boolean;
  hovered: boolean;
}

/** The plate's own border, inside its border box. */
const PLATE_BORDER = 1;
/** The hit target around a port's ring; stays clear of adjacent 25px port rows. */
const PORT_HIT_SIZE = 24;
/** The open ring's drawing box, in flow units. */
const RING_BOX = 20;
/** Outer radius of the glass stage's recessed well: a stem stops at it. */
const WELL_OUTER_RADIUS = 11;
/** The Opus ring's outer radius: an open port's stem stops at it. */
const RING_OUTER_RADIUS = 5;

const MONO_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const HAIRLINE = "var(--cell-hairline-opacity, 1)";
// StyleX evaluates these at build time, so they are plain strings, not calls.
export const REST_SHADOW =
  "0 1px 2px light-dark(color-mix(in srgb, black 10%, transparent), color-mix(in srgb, black 45%, transparent)), 0 8px 20px -6px light-dark(color-mix(in srgb, black 18%, transparent), color-mix(in srgb, black 55%, transparent)), 0 22px 44px -14px light-dark(color-mix(in srgb, black 16%, transparent), color-mix(in srgb, black 50%, transparent))";
export const LIQUID_SPECULAR = `inset 0 1px 0 light-dark(color-mix(in srgb, white calc(95% * ${HAIRLINE}), transparent), color-mix(in srgb, white calc(24% * ${HAIRLINE}), transparent)), inset 0 -1px 0 color-mix(in srgb, white calc(10% * ${HAIRLINE}), transparent)`;
const SELECTION_HALO = `0 0 0 3px color-mix(in srgb, ${tokens.colorAccent} 8%, transparent)`;
export const LIQUID_BORDER = `light-dark(color-mix(in srgb, white calc(85% * ${HAIRLINE}), transparent), color-mix(in srgb, white calc(14% * ${HAIRLINE}), transparent))`;

const NO_CONNECTED_PORTS: ReadonlySet<string> = new Set();
const NO_MENU_ITEMS: readonly CellCardMenuItem[] = [];

const s = stylex.create({
  root: {
    position: "absolute",
    top: 0,
    left: 0,
    boxSizing: "border-box",
    color: tokens.colorText,
    pointerEvents: "none",
    willChange: "transform",
  },
  header: {
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: "4px",
    pointerEvents: "auto",
    userSelect: "none",
    touchAction: "none",
  },
  // Other card kinds keep the title tab. Operators use an icon and bare
  // text with the same hit target and spacing in both selection states.
  title: {
    flexShrink: 1,
    minWidth: 0,
    marginRight: "auto",
    boxSizing: "border-box",
    height: "18px",
    paddingInline: "10px",
    borderRadius: tokens.radiusMd,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorText,
    fontSize: "12px",
    fontWeight: 500,
    lineHeight: "20px",
    opacity: 0.65,
    transitionProperty: "background-color, color, opacity",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  operatorTitle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    paddingInline: "3px",
    opacity: 1,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    fontWeight: 540,
    lineHeight: "18px",
  },
  operatorTitleActive: {
    color: tokens.colorTextEmphasis,
  },
  operatorIcon: { flexShrink: 0, display: "inline-flex" },
  // An artifact's title names its type and is short: it keeps its whole
  // width, and the file name beside it gives way instead.
  titleFixed: {
    flexShrink: 0,
    maxWidth: "100%",
  },
  titleSelected: {
    opacity: 1,
    backgroundColor: tokens.colorAccent,
    color: tokens.colorChrome,
  },
  // A selected node's title opens the swap list on a click.
  titleSwappable: { cursor: "pointer" },
  titleHidden: { visibility: "hidden" },
  titleInput: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: "48px",
    maxWidth: "100%",
    boxSizing: "border-box",
    height: "18px",
    margin: 0,
    paddingInline: "8px",
    borderRadius: tokens.radiusMd,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorAccentBorder,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 500,
    lineHeight: "16px",
    outline: "none",
  },
  // At rest only the title floats above the plate. Selected and at rest, or
  // while the "⋯" menu is open, the header's actions (run, status, sizes,
  // counts, then the "⋯") fade in together beside the title.
  headerActions: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    animationName: "grafy-node-detail-in",
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)",
    animationFillMode: "both",
  },
  menuSlot: {
    flexShrink: 0,
    width: "20px",
    height: "20px",
    display: "inline-grid",
    placeItems: "center",
  },
  menuReveal: {
    display: "inline-grid",
    placeItems: "center",
  },
  menuTriggerOpen: {
    color: tokens.colorText,
    backgroundColor: tokens.colorHover,
  },
  menuInfo: {
    display: "grid",
    gap: "2px",
    padding: "6px 8px 8px",
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
    color: tokens.colorMuted,
    overflowWrap: "anywhere",
  },
  menuInfoTitle: {
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 560,
  },
  plate: {
    position: "relative",
    boxSizing: "border-box",
    overflow: "hidden",
    borderWidth: `${PLATE_BORDER}px`,
    borderStyle: "solid",
    pointerEvents: "auto",
    touchAction: "none",
    userSelect: "none",
  },
  plateFrost: {
    backgroundColor: tokens.colorChrome,
    borderColor: `color-mix(in srgb, ${tokens.colorBorder} calc(${HAIRLINE} * 100%), transparent)`,
  },
  // In the focus view nothing drags, so a finger scrolls the pane.
  focusedTouch: { touchAction: "pan-y" },
  // Cards are solid: a pipe under one is hidden, never seen through it.
  plateLiquid: {
    backgroundColor: tokens.colorSurface,
    borderColor: LIQUID_BORDER,
  },
  // Selected or held, the plate takes a very light accent edge and a soft 3px
  // gutter. A held card keeps its resting shadow as the drop ghost moves.
  plateActive: {
    borderColor: `color-mix(in srgb, ${tokens.colorAccent} 20%, transparent)`,
  },
  frostShadow: { boxShadow: REST_SHADOW },
  liquidShadow: { boxShadow: `${LIQUID_SPECULAR}, ${REST_SHADOW}` },
  frostShadowActive: { boxShadow: `${SELECTION_HALO}, ${REST_SHADOW}` },
  liquidShadowActive: {
    boxShadow: `${LIQUID_SPECULAR}, ${SELECTION_HALO}, ${REST_SHADOW}`,
  },
  // A punched plate is masked, and a mask clips its own drop shadow and
  // selection halo with it. They live on this transparent sibling behind the
  // plate instead: an outer shadow never paints under its own box, so the
  // holes stay clear of it.
  plateShadow: {
    position: "absolute",
    pointerEvents: "none",
  },
  plateOuterShadow: { boxShadow: REST_SHADOW },
  plateOuterShadowActive: { boxShadow: `${SELECTION_HALO}, ${REST_SHADOW}` },
  // The masked plate keeps only the inset speculars of the liquid material.
  plateLiquidSpecular: { boxShadow: LIQUID_SPECULAR },
  // An artifact's plate under punched wells: the fill and the preview sit on
  // this layer, which the shell cuts the holes out of, so the canvas shows
  // through them. The plate itself keeps its border and its drop shadow.
  plateInterior: {
    position: "absolute",
    inset: 0,
    borderRadius: "inherit",
    overflow: "hidden",
  },
  strip: {
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "10px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: `color-mix(in srgb, ${tokens.colorDivider} calc(${HAIRLINE} * 100%), transparent)`,
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "10px",
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  stem: {
    position: "absolute",
    height: "1px",
    opacity: 0.45,
    pointerEvents: "none",
  },
  port: {
    position: "absolute",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: `${PORT_HIT_SIZE}px`,
    height: `${PORT_HIT_SIZE}px`,
    padding: 0,
    borderWidth: 0,
    borderRadius: "9999px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)":
        "color-mix(in srgb, var(--cell-port) 22%, transparent)",
    },
    cursor: "crosshair",
    pointerEvents: "auto",
    touchAction: "none",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccent}`,
    },
  },
  // A punched port answers the pointer with its ring, not a tinted disc.
  portPunched: {
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": "transparent",
    },
  },
  portHot: {
    backgroundColor: {
      default: "color-mix(in srgb, var(--cell-port) 30%, transparent)",
      ":hover:not(:disabled)":
        "color-mix(in srgb, var(--cell-port) 30%, transparent)",
    },
  },
  ring: {
    display: "block",
    flexShrink: 0,
    overflow: "visible",
    pointerEvents: "none",
  },

  // Shared small marks, used by every card's header, strip and rows.
  ellipsis: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  grow: { flexGrow: 1, flexBasis: 0 },
  chip: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "16px",
    paddingInline: "6px",
    borderRadius: "9999px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    fontSize: "9px",
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  dot: {
    flexShrink: 0,
    width: "6px",
    height: "6px",
    borderRadius: "9999px",
  },
  dotIdle: { backgroundColor: tokens.colorSubtle },
  dotDone: { backgroundColor: tokens.colorSuccess },
  dotWorking: { backgroundColor: tokens.colorInfo },
  dotError: { backgroundColor: tokens.colorDanger },
  status: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    whiteSpace: "nowrap",
  },
  headerRaised: {
    position: "relative",
    zIndex: 4,
  },
  headerLiveSlot: {
    flexShrink: 0,
    minWidth: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "4px",
  },
  errorMark: {
    flexShrink: 0,
    width: "8px",
    height: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorDanger,
    boxShadow: `0 0 0 3px ${tokens.colorDangerHover}`,
  },
  // Operator body.
  band: {
    position: "absolute",
    left: 0,
    right: 0,
    boxSizing: "border-box",
  },
  passiveBand: { pointerEvents: "none" },
  portRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    pointerEvents: "none",
  },
  portSlot: { minWidth: 0, display: "flex" },
  sharedSlot: { maxWidth: "calc(60% - 4px)" },
  portInfo: { flexShrink: 0, alignSelf: "center" },
  portSlotInput: {
    alignItems: "center",
    gap: "4px",
  },
  portSlotInputDrop: { pointerEvents: "auto" },
  portSlotOutput: { justifyContent: "flex-end", marginInlineStart: "auto" },
  /** Where a config port's value comes from, beside its tab. */
  configPortSource: {
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  portAffordanceRow: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "4px",
    pointerEvents: "auto",
  },
  // Share each row by the labels' natural widths. Two lines fit inside a
  // single cell, so a long name never changes the socket's centre.
  portTab: {
    boxSizing: "border-box",
    minWidth: 0,
    maxWidth: "100%",
    maxHeight: "24px",
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    paddingInlineStart: "10px",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    pointerEvents: "auto",
  },
  portTabOutput: {
    paddingInlineStart: 0,
    paddingInlineEnd: "10px",
    textAlign: "right",
  },
  portTabPunched: {
    paddingInline: "2px",
  },
  portLabel: {
    display: "block",
    maxHeight: "24px",
    minWidth: 0,
    overflow: "hidden",
  },
  portName: {
    minWidth: 0,
    maxWidth: "100%",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    overflowWrap: "anywhere",
    whiteSpace: "normal",
    lineHeight: "12px",
  },
  portTabMuted: { color: tokens.colorSubtle },
  portCaption: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorSubtle,
    fontSize: "10px",
    lineHeight: "11px",
    fontWeight: 400,
  },
  pickEngine: {
    paddingInline: "2px",
    gap: "3px",
    maxWidth: "100%",
    minWidth: 0,
    flexShrink: 1,
    textAlign: "left",
    pointerEvents: "auto",
  },
  engineInset: { marginInlineStart: "7px" },
  engineChevron: { flexShrink: 0, color: tokens.colorMuted },
  emptyEngine: {
    minWidth: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    pointerEvents: "auto",
    textDecoration: {
      default: "none",
      ":hover:not(:disabled)": "underline",
    },
  },
  portMeta: { flexShrink: 0, color: tokens.colorSubtle, fontWeight: 400 },
  plugRow: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingRight: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  plugLabelWithMeta: { maxWidth: "40%", flexShrink: 0 },
  plugMeta: {
    minWidth: 0,
    color: tokens.colorSubtle,
    fontSize: "10px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  plugActions: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  plugStatus: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  plugIndex: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "9.5px",
    fontWeight: 400,
  },
  indexBadge: {
    flexShrink: 0,
    minWidth: "22px",
    height: "16px",
    paddingInline: "4px",
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "9px",
  },
  addRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    paddingInline: "10px",
  },
});

/** Shared marks for the other card files' headers, strips and rows. */
export const cellCardMarks = {
  ellipsis: s.ellipsis,
  grow: s.grow,
  chip: s.chip,
  dot: s.dot,
  status: s.status,
  indexBadge: s.indexBadge,
  band: s.band,
  // A sequence's spread draws real card plates and headers from these.
  header: s.header,
  title: s.title,
  titleFixed: s.titleFixed,
  titleSelected: s.titleSelected,
  headerActions: s.headerActions,
  menuSlot: s.menuSlot,
  menuReveal: s.menuReveal,
  plate: s.plate,
  plateFrost: s.plateFrost,
  plateLiquid: s.plateLiquid,
  plateActive: s.plateActive,
  frostShadow: s.frostShadow,
  liquidShadow: s.liquidShadow,
  frostShadowActive: s.frostShadowActive,
  liquidShadowActive: s.liquidShadowActive,
};

/** StyleX classes plus per-card geometry, which changes with every card. */
export function styled(
  inline: React.CSSProperties,
  ...styles: stylex.StyleXStyles[]
): { className?: string; style: React.CSSProperties } {
  const props = stylex.props(...styles);
  return { className: props.className, style: { ...props.style, ...inline } };
}

/**
 * Top of cell row `rowOffset`, in the plate's content box: rows inside the
 * plate are placed from its padding edge, below the plate's top and border.
 */
export function plateRowTop(rowOffset: number): number {
  return rowOffset * CELL_SIZE - (CARD_PLATE_TOP + PLATE_BORDER);
}

/** The plate's content height, inside both borders. */
export function plateContentHeight(card: CellCardModel): number {
  return (
    card.heightCells * CELL_SIZE -
    CARD_PLATE_TOP -
    CARD_PLATE_BOTTOM_INSET -
    PLATE_BORDER * 2
  );
}

/** Keeps a band inside the plate when the card is shorter than its bands. */
export function clippedBandHeight(
  card: CellCardModel,
  top: number,
  height: number,
): number {
  return Math.max(0, Math.min(height, plateContentHeight(card) - top));
}

/** A pointer press on a control stays on the control, never starting a card drag. */
export function stopCardDrag(event: React.PointerEvent): void {
  event.stopPropagation();
}

/**
 * A mouse press on a region of controls stays there; a finger goes on to the
 * plate, which leaves each control its own press and pans from the gaps.
 */
function stopMouseCardDrag(event: React.PointerEvent): void {
  if (event.pointerType === "touch") return;
  event.stopPropagation();
}

/** The store's state for this card, under any state the caller pins. */
export function useResolvedCardState(
  cardId: string,
  overrides: { selected?: boolean; dragging?: boolean; hovered?: boolean },
): CellCardState {
  const stored = useCellCardState(cardId);
  return {
    selected: overrides.selected ?? stored.selected,
    dragging: overrides.dragging ?? stored.dragging,
    hovered: overrides.hovered ?? stored.hovered,
  };
}

export function statusDotStyle(
  status: "idle" | "done" | "working" | "error" | undefined,
): stylex.StyleXStyles {
  switch (status) {
    case "done":
      return s.dotDone;
    case "working":
      return s.dotWorking;
    case "error":
      return s.dotError;
    default:
      return s.dotIdle;
  }
}

export interface CellCardTitleEditor {
  value: string;
  placeholder: string;
  ariaLabel: string;
  maxLength?: number;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

export interface CellCardShellProps extends CellCardBaseProps {
  kind: CellCardKind;
  state: CellCardState;
  /** Defaults to `card.ports`; the operator adds its instance plugs. */
  ports?: readonly CellPort[];
  /** Override whether the title pill refuses to shrink; defaults to `kind === "artifact"`. */
  titleFixed?: boolean;
  /** Double-clicking the title pill itself (does not trigger header focus). */
  onTitleDoubleClick?: (cardId: string) => void;
  /** Inline title editor rendered in place of the title pill while renaming. */
  titleEditor?: CellCardTitleEditor | null;
  /** Marks after the title in the floating header, shown while selected. */
  headerExtra?: React.ReactNode;
  /** Quiet facts after the title in the floating header, always shown. */
  headerMeta?: React.ReactNode;
  /**
   * Run status that stays in the header while the node is running, queued,
   * or failed, including while the card is not selected.
   */
  headerLive?: React.ReactNode;
  /** A small type mark for an operator, inside its title hit target. */
  titleIcon?: React.ReactElement;
  /** Painted under the plate inside the card box, e.g. a sequence's card backs. */
  behindPlate?: React.ReactNode;
  /** The plate's 23px top strip, under the plate's top edge. */
  strip?: React.ReactNode;
  resizable: boolean;
  /** Floats over the card, e.g. a `CellCardToolbar`. */
  toolbar?: React.ReactNode;
  /** Actions in the "⋯" menu, before "Remove". */
  menuItems?: readonly CellCardMenuItem[];
  /** The menu's line under the card's name; defaults to its subtitle. */
  menuDetail?: React.ReactNode;
  /** Inline plate paint, e.g. an annotation's tint. */
  plateStyle?: React.CSSProperties;
  /** Plate styles applied after the shell's own, e.g. a lift's transition. */
  plateXstyle?: stylex.StyleXStyles;
  /** Extra `data-*` attributes on the outer box. */
  rootData?: Record<`data-${string}`, string>;
  children?: React.ReactNode;
}

/** The outer box, header, plate, ports and resize grip of a real card. */
export function CellCardShell({
  card,
  kind,
  state,
  ports = card.ports,
  visualOffset,
  material = "frost",
  corners = "rounded",
  well = "recessed",
  pipe = "glass",
  cardFill,
  connectedPortIds = NO_CONNECTED_PORTS,
  activePortKey,
  onCardPointerDown,
  onPortPointerDown,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  onRemove,
  onConnectPorts,
  onFocusCard,
  onTitleClick,
  onTitleDoubleClick,
  titleEditor = null,
  titleFixed,
  titleHidden = false,
  focused = false,
  passive = false,
  headerExtra,
  headerMeta,
  headerLive,
  titleIcon,
  behindPlate,
  strip,
  resizable,
  toolbar,
  menuItems = NO_MENU_ITEMS,
  menuDetail = card.subtitle,
  plateStyle,
  plateXstyle,
  rootData,
  children,
}: CellCardShellProps) {
  const store = useCellInteractionStore();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const { selected, dragging } = state;
  const width = card.widthCells * CELL_SIZE;
  const height = card.heightCells * CELL_SIZE;
  const x = card.col * CELL_SIZE + (visualOffset?.x ?? 0);
  const y = card.row * CELL_SIZE + (visualOffset?.y ?? 0);
  const active = selected || dragging;
  // Over an artifact's preview a punched port is a real hole through the
  // card.
  const seeThrough = well === "punched" && kind === "artifact";
  // Every other punched plate is masked as a whole: the fill, the border and
  // everything on the plate are cut, so the canvas and the pipe under the
  // card show through the hole.
  const plateHoled = well === "punched" && !seeThrough;
  const plateFill = cardPlateFill(material, cardFill);
  const showHeaderActions =
    focused || (selected && !dragging && !passive) || menuOpen;
  const focusCard = !focused && onFocusCard ? onFocusCard : undefined;
  const grab =
    focused || card.originSource ? "auto" : dragging ? "grabbing" : "grab";
  const items: CellCardMenuItem[] = [];
  if (focusCard) {
    items.push({
      id: "focus",
      label: "Focus",
      icon: <Maximize2 size={13} />,
      onSelect: () => focusCard(card.id),
    });
  }
  items.push(...menuItems);
  if (onConnectPorts && card.ports.length > 0) {
    items.push({
      id: "connect",
      label: "Connect…",
      icon: <Cable size={13} />,
      onSelect: () => onConnectPorts(card.id),
    });
  }
  if (onRemove) {
    items.push({
      id: "remove",
      label: "Remove",
      icon: <Trash2 size={13} />,
      danger: true,
      onSelect: () => onRemove(card.id),
    });
  }
  const handleCardPointerDown = (event: React.PointerEvent<HTMLDivElement>) =>
    onCardPointerDown?.(card.id, event);
  // A press on the title of a card that was already selected, released where
  // it started: a click, not the select that came first or a drag.
  const titlePress = React.useRef<{ x: number; y: number } | null>(null);
  // A far card's title is too small to aim at: a press on it moves the card.
  const titleClick =
    onTitleClick && !focused && !passive
      ? {
          onPointerDown: (event: React.PointerEvent) => {
            titlePress.current =
              selected && !dragging
                ? { x: event.clientX, y: event.clientY }
                : null;
          },
          onClick: (event: React.MouseEvent) => {
            const press = titlePress.current;
            titlePress.current = null;
            if (
              press &&
              Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4
            )
              onTitleClick(card.id);
          },
        }
      : undefined;

  const titleInputRef = React.useRef<HTMLInputElement | null>(null);
  const titleCancelRef = React.useRef(false);
  const titleEditing = titleEditor !== null;
  React.useEffect(() => {
    if (!titleEditing) {
      titleCancelRef.current = false;
      return;
    }
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [titleEditing]);
  const keepTitleFixed = titleFixed ?? kind === "artifact";

  return (
    <div
      data-cell-card="true"
      data-card-id={card.id}
      data-card-kind={kind}
      data-material={material}
      data-well={well}
      data-selected={selected ? "true" : "false"}
      data-dragging={dragging ? "true" : "false"}
      data-focused={focused ? "true" : undefined}
      data-passive={passive ? "true" : undefined}
      {...rootData}
      onPointerEnter={() => store?.setHoveredCard(card.id)}
      onPointerLeave={() => store?.setHoveredCard(null)}
      {...styled(
        {
          width,
          height,
          transform: `translate3d(${x}px, ${y}px, 0)`,
          zIndex: dragging ? 20 : selected ? 10 : 1,
        },
        s.root,
      )}
    >
      <div
        data-card-header="true"
        onPointerDown={handleCardPointerDown}
        onDoubleClick={focusCard ? () => focusCard(card.id) : undefined}
        {...styled(
          {
            marginTop: CARD_HEADER_TOP,
            height: CARD_HEADER_HEIGHT,
            marginBottom: CARD_PLATE_TOP - CARD_HEADER_TOP - CARD_HEADER_HEIGHT,
            paddingInline: CARD_PLATE_INSET_X,
            cursor: grab,
          },
          s.header,
          headerLive ? s.headerRaised : null,
          focused && s.focusedTouch,
        )}
      >
        {titleEditor ? (
          <input
            ref={titleInputRef}
            type="text"
            data-card-title-input="true"
            aria-label={titleEditor.ariaLabel}
            value={titleEditor.value}
            placeholder={titleEditor.placeholder}
            maxLength={titleEditor.maxLength}
            onPointerDown={stopCardDrag}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onChange={(event) => titleEditor.onChange(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (isComposingKeyEvent(event.nativeEvent)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                titleCancelRef.current = true;
                titleEditor.onCommit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                titleCancelRef.current = true;
                titleEditor.onCancel();
              }
            }}
            onBlur={() => {
              if (titleCancelRef.current) {
                titleCancelRef.current = false;
                return;
              }
              // The feedback picker's focus grab is not a person leaving the
              // title: keep the draft uncommitted so it can be the target.
              if (isFeedbackFrozen()) return;
              titleEditor.onCommit();
            }}
            {...stylex.props(s.titleInput)}
          />
        ) : (
          <span
            data-card-title={active ? "selected" : "rest"}
            title={card.title}
            {...titleClick}
            onDoubleClick={
              onTitleDoubleClick
                ? (event) => {
                    event.stopPropagation();
                    onTitleDoubleClick(card.id);
                  }
                : undefined
            }
            {...stylex.props(
              s.title,
              keepTitleFixed && s.titleFixed,
              titleIcon && s.operatorTitle,
              active && (titleIcon ? s.operatorTitleActive : s.titleSelected),
              onTitleClick && !focused && selected && s.titleSwappable,
              titleHidden && s.titleHidden,
            )}
          >
            {titleIcon ? (
              <>
                <span {...stylex.props(s.operatorIcon, zoomInk.mark)}>
                  {titleIcon}
                </span>
                <span {...stylex.props(s.ellipsis, zoomInk.title)}>
                  {card.title}
                </span>
              </>
            ) : (
              <span {...stylex.props(zoomInk.title)}>{card.title}</span>
            )}
          </span>
        )}
        {headerMeta}
        {headerLive ? (
          <span
            data-card-header-live="true"
            {...stylex.props(s.headerLiveSlot)}
          >
            {headerLive}
          </span>
        ) : null}
        {showHeaderActions ? (
          <span
            data-card-header-actions="true"
            {...stylex.props(s.headerActions)}
          >
            {headerExtra}
            {focusCard ? (
              <span
                data-card-focus="true"
                onPointerDown={stopCardDrag}
                {...stylex.props(s.menuSlot)}
              >
                <IconButton
                  label={`Focus ${card.title}`}
                  size="2xs"
                  variant="ghost"
                  onClick={() => focusCard(card.id)}
                >
                  <Maximize2 size={12} />
                </IconButton>
              </span>
            ) : null}
            <span data-card-menu-slot="true" {...stylex.props(s.menuSlot)}>
              <span
                data-card-menu="true"
                onPointerDown={stopCardDrag}
                {...stylex.props(s.menuReveal)}
              >
                <CellCardMenu
                  title={card.title}
                  detail={menuDetail}
                  items={items}
                  open={menuOpen}
                  onOpenChange={setMenuOpen}
                />
              </span>
            </span>
          </span>
        ) : null}
      </div>
      {behindPlate}
      {plateHoled ? (
        <div
          data-plate-shadow="true"
          {...styled(
            {
              top: CARD_PLATE_TOP,
              left: CARD_PLATE_INSET_X,
              width: width - CARD_PLATE_INSET_X * 2,
              height: height - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET,
              borderRadius: cardPlateCornerRadius(corners, well),
            },
            s.plateShadow,
            active ? s.plateOuterShadowActive : s.plateOuterShadow,
          )}
        />
      ) : null}
      <article
        onPointerDown={handleCardPointerDown}
        {...styled(
          {
            height: height - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET,
            marginInline: CARD_PLATE_INSET_X,
            borderRadius: cardPlateCornerRadius(corners, well),
            cursor: grab,
            backgroundColor: seeThrough ? "transparent" : plateFill,
            ...(plateHoled
              ? punchedHoleMask(card, ports, {
                  x: CARD_PLATE_INSET_X,
                  y: CARD_PLATE_TOP,
                })
              : null),
            ...plateStyle,
          },
          s.plate,
          material === "liquid" ? s.plateLiquid : s.plateFrost,
          active && s.plateActive,
          plateHoled
            ? material === "liquid"
              ? s.plateLiquidSpecular
              : null
            : material === "liquid"
              ? active
                ? s.liquidShadowActive
                : s.liquidShadow
              : active
                ? s.frostShadowActive
                : s.frostShadow,
          focused && s.focusedTouch,
          plateXstyle,
        )}
      >
        {strip != null ? (
          <div
            data-card-strip="true"
            {...styled(
              // Plate border + this strip end at 62, where row 2's port centre
              // sits half a cell lower.
              { height: CARD_HEADER_HEIGHT - PLATE_BORDER },
              s.strip,
            )}
          >
            {strip}
          </div>
        ) : null}
        {seeThrough ? (
          <div
            data-plate-interior="punched"
            {...styled(
              {
                backgroundColor: plateFill,
                ...punchedHoleMask(card, ports, {
                  x: CARD_PLATE_INSET_X + PLATE_BORDER,
                  y: CARD_PLATE_TOP + PLATE_BORDER,
                }),
              },
              s.plateInterior,
            )}
          >
            {children}
          </div>
        ) : (
          children
        )}
      </article>
      {ports.map((port) => (
        <CellCardPort
          key={cellPortKey(port.direction, port.id)}
          card={card}
          port={port}
          width={width}
          connected={isPortConnected(connectedPortIds, port)}
          hot={isPortActive(activePortKey, card.id, port)}
          punched={well === "punched"}
          painted={focused}
          material={material}
          pipe={pipe}
          onPortPointerDown={onPortPointerDown}
        />
      ))}
      {!passive || focused ? toolbar : null}
      {resizable && !focused ? (
        <CellResizeGrip
          cardId={card.id}
          edge="se"
          visible={selected && !dragging && !passive}
          onResizeStart={onResizeStart}
          onResizeMove={onResizeMove}
          onResizeEnd={onResizeEnd}
        />
      ) : null}
    </div>
  );
}

/**
 * A mask that cuts each punched port's hole out of a layer whose top-left
 * corner sits at `origin` in the card's box: one clear disc the well's lip
 * wide per port, intersected, everything else kept.
 */
export function punchedHoleMask(
  card: Pick<CellCardModel, "widthCells" | "heightCells">,
  ports: readonly Pick<CellPort, "id" | "direction" | "rowOffset">[],
  origin: { x: number; y: number },
  /**
   * Maps a hole's centre in the card's box to the layer's own box, for a
   * layer drawn under a transform; its `scale` widens the disc to match.
   */
  place?: {
    centre: (centre: { x: number; y: number }) => { x: number; y: number };
    scale: number;
  },
): React.CSSProperties {
  if (ports.length === 0) return {};
  const scale = place?.scale ?? 1;
  const layers = ports.map((port) => {
    const cardCentre = punchedPortCardCentre(card, port);
    const centre = place ? place.centre(cardCentre) : cardCentre;
    return `radial-gradient(circle at ${centre.x - origin.x}px ${centre.y - origin.y}px, transparent ${(PUNCH_OUTER_RADIUS - 0.25) / scale}px, black ${(PUNCH_OUTER_RADIUS + 0.25) / scale}px)`;
  });
  const image = layers.join(", ");
  return {
    maskImage: image,
    WebkitMaskImage: image,
    maskComposite: "intersect",
    WebkitMaskComposite: "source-in",
  };
}

/**
 * The card's one "⋯": what the card is, then what can be done with it, the
 * way the workbench node's menu reads.
 */
export function CellCardMenu({
  title,
  detail,
  items,
  open,
  onOpenChange,
}: {
  title: string;
  detail?: React.ReactNode;
  items: readonly CellCardMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        render={
          <IconButton
            label={`Actions for ${title}`}
            size="2xs"
            variant="ghost"
            xstyle={open ? s.menuTriggerOpen : null}
          />
        }
      >
        <MoreHorizontal size={13} />
      </MenuTrigger>
      <MenuContent side="bottom" align="end" sideOffset={6}>
        <MenuGroup>
          <MenuGroupLabel xstyle={s.menuInfo}>
            <span {...stylex.props(s.menuInfoTitle)}>{title}</span>
            {detail ? <span>{detail}</span> : null}
          </MenuGroupLabel>
          {items.length ? <MenuSeparator /> : null}
          {items.map((item) => (
            <MenuItem
              key={item.id}
              icon={item.icon}
              danger={item.danger}
              disabled={item.disabled}
              onClick={item.onSelect}
            >
              {item.label}
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}

/**
 * A port's stem and hit target. A connected port's ring and well are the glass
 * stage's; an open port draws its own Opus ring. A punched port has no stem:
 * it sits in a hole through the plate, which this draws whether a pipe runs
 * into it or not.
 */
function CellCardPort({
  card,
  port,
  width,
  connected,
  hot,
  punched,
  painted,
  material,
  pipe,
  onPortPointerDown,
}: {
  card: CellCardModel;
  port: CellPort;
  width: number;
  connected: boolean;
  hot: boolean;
  punched: boolean;
  /** No glass stage lies beneath this card: the socket paints its own pipe. */
  painted: boolean;
  material: CellGlassMaterial;
  pipe: PipeFamily;
  onPortPointerDown: CellCardBaseProps["onPortPointerDown"];
}) {
  const [hovered, setHovered] = React.useState(false);
  const input = port.direction === "input";
  const centre = punched
    ? punchedPortCardCentre(card, port)
    : {
        x: input ? -CELL_SIZE / 2 : width + CELL_SIZE / 2,
        y: (port.rowOffset + 0.5) * CELL_SIZE,
      };
  const isService = port.kind === "service";
  const portColor = port.mutedCaption
    ? tokens.colorSubtle
    : isService
      ? tokens.colorAccent
      : artifactTypeColor(port.artifactTypeId, tokens.colorMuted);
  const sequence = port.shape === "many";
  const dropInputAttrs =
    port.direction === "input" && !isService
      ? port.plug
        ? {
            "data-input-node-id": card.id,
            "data-input-plug-port": port.plug.port,
            "data-input-plug-id": port.plug.id,
          }
        : {
            "data-input-node-id": card.id,
            "data-input-port-name": port.portName ?? port.id,
            "data-add-python-input":
              port.id === ADD_PYTHON_INPUT ? "true" : undefined,
          }
      : undefined;
  // The stem runs from the plate's outer edge to the well's or ring's rim.
  const stemLength =
    CELL_SIZE / 2 +
    CARD_PLATE_INSET_X -
    (connected ? WELL_OUTER_RADIUS : RING_OUTER_RADIUS);
  const stemLeft =
    port.direction === "input"
      ? CARD_PLATE_INSET_X - stemLength
      : width - CARD_PLATE_INSET_X;
  return (
    <>
      {punched ? null : (
        <span
          aria-hidden="true"
          data-port-stem={port.id}
          {...styled(
            {
              left: stemLeft,
              top: centre.y - 0.5,
              width: stemLength,
              backgroundColor: portColor,
            },
            s.stem,
          )}
        />
      )}
      <button
        type="button"
        disabled={!!card.originSource}
        data-port-id={port.id}
        data-port-direction={port.direction}
        data-port-well={punched ? "punched" : undefined}
        data-port-kind={port.kind ?? "artifact"}
        data-port-muted={port.mutedCaption ? "true" : undefined}
        data-port-config-field={port.configField}
        title={port.mutedCaption}
        data-port-connected={connected ? "true" : "false"}
        data-port-card-id={card.id}
        data-port-hot={hot ? "true" : "false"}
        {...dropInputAttrs}
        aria-label={`${card.title} ${port.direction} ${port.name} (${
          isService
            ? `service ${port.serviceContractLabel ?? port.artifactTypeId}`
            : `${sequence ? "list" : "single"} ${port.artifactTypeId}`
        })${port.mutedCaption ? ` · ${port.mutedCaption}` : ""}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          onPortPointerDown?.(card.id, port, event);
        }}
        onPointerEnter={punched ? () => setHovered(true) : undefined}
        onPointerLeave={punched ? () => setHovered(false) : undefined}
        {...styled(
          {
            left: centre.x - PORT_HIT_SIZE / 2,
            top: centre.y - PORT_HIT_SIZE / 2,
            "--cell-port": portColor,
          } as React.CSSProperties,
          s.port,
          punched ? s.portPunched : hot && s.portHot,
        )}
      >
        {punched ? (
          <PunchedPortSocket
            side={input ? "left" : "right"}
            color={portColor}
            sequence={sequence}
            connected={connected}
            hot={hot}
            hovered={hovered}
            painted={painted}
            material={material}
            pipe={pipe}
          />
        ) : connected ? null : (
          <svg
            aria-hidden="true"
            data-port-ring={sequence ? "list" : "single"}
            width={RING_BOX}
            height={RING_BOX}
            viewBox={`${-RING_BOX / 2} ${-RING_BOX / 2} ${RING_BOX} ${RING_BOX}`}
            {...stylex.props(s.ring)}
          >
            <ConnectorFitting
              centre={{ x: 0, y: 0 }}
              color={portColor}
              sequence={sequence}
              design="opus"
            />
          </svg>
        )}
      </button>
    </>
  );
}

// --- Operator card ---------------------------------------------------------

export interface CellOperatorCardProps extends CellCardBaseProps {
  surface: OperatorCardSurfaceData;
  previewMode?: CardPreviewMode;
  configMode?: OperatorConfigLodMode;
  configLodStore?: OperatorLodStore;
  onRun?: (cardId: string) => void;
  onAddPlug?: (cardId: string, portName: string) => void;
  onRemovePlug?: (cardId: string, portName: string, plugId: string) => void;
  onReorderPlug?: (
    cardId: string,
    portName: string,
    plugId: string,
    toIndex: number,
  ) => boolean | void;
  /** A field's new value: a primitive, or a whole object or list. */
  onConfigChange?: (cardId: string, fieldId: string, value: unknown) => void;
  /** Opens or closes a config section: a group, the advanced fold, an object. */
  onToggleConfigSection?: (
    cardId: string,
    sectionKey: string,
    open: boolean,
  ) => void;
  onToggleAppendix?: (cardId: string) => void;
  /** Opens a preview of one output port in the Stage. */
  onOutputPortClick?: (
    cardId: string,
    output: CellExecutionAppendixOutput,
  ) => void;
  /** Places the result on the canvas without opening a preview. */
  onPlaceOutputPort?: (
    cardId: string,
    output: CellExecutionAppendixOutput,
  ) => void;
  openServicePortId?: string;
  /** Opens the engine picker for an empty required service input. */
  onPickServiceEngine?: (cardId: string, portName: string) => void;
  /**
   * Moves a setting up into the input-port band (`config.<field>`), where a
   * wire or a Library value can fill it.
   */
  onPromoteConfigField?: (cardId: string, fieldId: string) => void;
  /**
   * Returns a setting from the input-port band to its inline editor, dropping
   * the edge or the Library value that fills it, if any.
   */
  onUnbindConfigField?: (cardId: string, fieldId: string) => void;
  /**
   * The choices one of this card's fields could hold, read from the saved node.
   * Unset where the node has no family to ask, and its fields stay plain text.
   */
  onListFieldOptions?: CellFieldOptionsLister;
}

// Read the family from the authored operator id. Renaming a card does not
// change its icon, and unknown plug-ins keep the generic operator mark.
const iconProps = {
  size: 13,
  "aria-hidden": true,
  "data-card-operator-icon": "true",
  ...stylex.props(s.operatorIcon),
};

function operatorIcon(surface: OperatorCardSurfaceData) {
  if (surface.areaPreview) return <Crop {...iconProps} />;
  if (surface.isEngine) return <Cpu {...iconProps} />;
  switch (surface.operatorId?.split(".", 1)[0]) {
    case "ocr":
      return <ScanText {...iconProps} />;
    case "table":
      return <Table2 {...iconProps} />;
    case "image":
      return <ImageIcon {...iconProps} />;
    case "gis":
    case "map_toponyms":
      return <MapIcon {...iconProps} />;
    case "text":
      return <FileText {...iconProps} />;
    case "schema":
    case "extract":
      return <Braces {...iconProps} />;
    case "llm":
      return <Sparkles {...iconProps} />;
    default:
      return <Workflow {...iconProps} />;
  }
}

const STATUS_TEXT = {
  idle: undefined,
  done: "Done",
  working: "Working",
  error: "Error",
} as const;

function CellPortTab({ port, punched }: { port: CellPort; punched: boolean }) {
  const output = port.direction === "output";
  const muted = Boolean(port.mutedCaption);
  const detail =
    port.mutedCaption ??
    port.helperTitle ??
    port.serviceContractLabel ??
    (port.shape === "many" ? "List" : undefined);
  return (
    <span
      data-port-tab={port.id}
      data-port-kind={port.kind ?? "artifact"}
      data-port-muted={muted ? "true" : undefined}
      title={
        detail && detail !== port.name ? `${port.name} · ${detail}` : port.name
      }
      {...stylex.props(
        s.portTab,
        output && s.portTabOutput,
        punched && s.portTabPunched,
        muted && s.portTabMuted,
      )}
    >
      <span {...stylex.props(s.portLabel)}>
        <span data-port-name={port.id} {...stylex.props(s.portName)}>
          {port.name}
        </span>
        {port.helperCaption ? (
          <span
            data-port-helper={port.helperCaption}
            {...stylex.props(s.portCaption)}
          >
            {port.helperCaption}
          </span>
        ) : null}
      </span>
      {port.mutedCaption ? (
        <Info
          aria-hidden="true"
          data-port-caption={port.mutedCaption}
          size={11}
          {...stylex.props(s.portInfo)}
        />
      ) : null}
      {!output && port.required ? (
        <span data-port-required={port.id} {...stylex.props(s.portMeta)}>
          *
        </span>
      ) : null}
    </span>
  );
}

function InputPortContents({
  cardId,
  port,
  punched,
  connected,
  prompt,
  onPick,
  pickerOpen,
}: {
  cardId: string;
  port: CellPort;
  punched: boolean;
  connected: boolean;
  prompt: ServicePortPrompt | undefined;
  onPick?: CellOperatorCardProps["onPickServiceEngine"];
  pickerOpen: boolean;
}) {
  if (!prompt || connected || port.direction !== "input") {
    return <CellPortTab port={port} punched={punched} />;
  }
  const required = port.required ? (
    <span data-port-required={port.id} {...stylex.props(s.portMeta)}>
      *
    </span>
  ) : null;

  if (prompt.mode === "empty") {
    const props = {
      "data-service-port-empty": port.id,
      title: prompt.title,
      ...stylex.props(s.portName, s.emptyEngine),
    };
    return (
      <span
        {...stylex.props(s.portAffordanceRow, !punched && s.engineInset)}
        onPointerDown={stopCardDrag}
      >
        {required}
        {prompt.settingsHref ? (
          <a {...props} href={prompt.settingsHref}>
            {prompt.label}
          </a>
        ) : (
          <span {...props}>{prompt.label}</span>
        )}
      </span>
    );
  }
  if (!onPick) return <CellPortTab port={port} punched={punched} />;
  return (
    <Button
      size="xs"
      variant={pickerOpen ? "soft" : "ghost"}
      data-pick-engine={port.id}
      aria-label={prompt.label}
      aria-haspopup="dialog"
      aria-expanded={pickerOpen}
      title={prompt.label}
      xstyle={[s.pickEngine, !punched && s.engineInset]}
      onPointerDown={stopCardDrag}
      onClick={() => onPick(cardId, port.id)}
    >
      <span data-port-name={port.id} {...stylex.props(s.portName)}>
        {port.name}
      </span>
      {required}
      <ChevronDown
        size={11}
        aria-hidden="true"
        {...stylex.props(s.engineChevron)}
      />
    </Button>
  );
}

/**
 * A setting in the input-port band: the standard tab, then what fills it, if
 * anything, and the one control that returns it to its inline editor. With a
 * source that control drops the edge or the Library value too, and the typed
 * value the node kept applies again.
 */
function ConfigPortContents({
  port,
  punched,
  onReturnInline,
}: {
  port: CellPort;
  punched: boolean;
  onReturnInline?: () => void;
}) {
  const source = port.configSource;
  return (
    <span {...stylex.props(s.portAffordanceRow)} data-config-port-row={port.id}>
      <CellPortTab port={port} punched={punched} />
      {source ? (
        <span
          data-config-port-source={source.kind}
          title={source.title}
          {...stylex.props(s.configPortSource)}
        >
          {source.label}
        </span>
      ) : null}
      {onReturnInline ? (
        <IconButton
          size="2xs"
          variant="ghost"
          label={
            source
              ? `Disconnect ${port.name} and type it again`
              : `Type ${port.name} on the card again`
          }
          title={
            source
              ? `Disconnect, and type ${port.name} again`
              : `Back to typing ${port.name} on the card`
          }
          data-config-port-return={port.configField}
          onPointerDown={stopCardDrag}
          onClick={onReturnInline}
        >
          {source ? <Unlink size={10} /> : <Undo2 size={10} />}
        </IconButton>
      ) : null}
    </span>
  );
}

const OPEN_POPUP =
  '[aria-expanded="true"]:not([data-config-section]):not([data-config-disclosure]), [data-popup-open]';
const EDITOR_CONTROL =
  'input:not([type="hidden"]), textarea, select, button, a[href], [contenteditable="true"], [tabindex]';
// Focus and draft tracking should not rerender every control on the card.
const FullConfigBand = React.memo(CellConfigBand);
const NOOP_SUBSCRIBE = () => () => {};

function focusConfigEditor(container: HTMLElement) {
  const form = container.querySelector<HTMLElement>("[data-config-band]");
  if (!form) return;
  for (const control of form.querySelectorAll<HTMLElement>(EDITOR_CONTROL)) {
    if (
      control.tabIndex < 0 ||
      control.matches(':disabled, [aria-disabled="true"]')
    ) {
      continue;
    }
    control.focus({ preventScroll: true });
    if (document.activeElement === control) return;
  }
  // Even a read-only band with no enabled controls can be inspected.
  form.tabIndex = -1;
  form.focus({ preventScroll: true });
}

function OperatorConfig({
  lodStore,
  configMode: explicitMode,
  passive = false,
  hovered = false,
  dragging = false,
  cardTitle,
  python,
  pythonStyle,
  ...band
}: CellConfigBandProps & {
  python?: OperatorCardSurfaceData["python"];
  pythonStyle?: React.CSSProperties;
  lodStore?: OperatorLodStore;
  configMode?: OperatorConfigLodMode;
  passive?: boolean;
  hovered?: boolean;
  dragging?: boolean;
  cardId: string;
  cardTitle: string;
}) {
  const subscribe = React.useCallback(
    (listener: () => void) =>
      lodStore && explicitMode === undefined
        ? lodStore.subscribeCard(band.cardId, listener)
        : NOOP_SUBSCRIBE(),
    [lodStore, explicitMode, band.cardId],
  );
  const readMode = React.useCallback(
    () =>
      explicitMode ?? (lodStore ? lodStore.getCardMode(band.cardId) : "full"),
    [explicitMode, lodStore, band.cardId],
  );
  const configMode = React.useSyncExternalStore(subscribe, readMode, readMode);

  React.useEffect(() => {
    if (!lodStore || !hovered || passive || dragging) return;
    lodStore.setHoveredCard(band.cardId);
    return () => lodStore.clearHoveredCard(band.cardId);
  }, [lodStore, hovered, passive, dragging, band.cardId]);

  const container = React.useRef<HTMLDivElement>(null);
  const [editor, dispatch] = React.useReducer(
    operatorEditorReducer,
    configMode,
    initialOperatorEditorState,
  );
  // Forward draft state to an outer tracker (the shell's autosave hold), so a
  // text field being edited on this card holds the draft autosave too.
  const outerDraftTracker = React.useContext(ConfigDraftTrackerContext);
  const outerDraftTrackerRef = React.useRef(outerDraftTracker);
  React.useLayoutEffect(() => {
    outerDraftTrackerRef.current = outerDraftTracker;
  });
  const forwardDraftIdsRef = React.useRef(new Set<string>());
  const reportDraft = React.useCallback((id: string, dirty: boolean) => {
    dispatch({ type: "draft", id, dirty });
    const tracker = outerDraftTrackerRef.current;
    if (!tracker) return;
    if (dirty) {
      forwardDraftIdsRef.current.add(id);
      tracker(id, true);
    } else {
      if (forwardDraftIdsRef.current.delete(id)) tracker(id, false);
    }
  }, []);
  // Release every forwarded draft key on unmount: the outer tracker must not
  // keep a hold this card owned.
  React.useEffect(
    () => () => {
      const tracker = outerDraftTrackerRef.current;
      if (!tracker) return;
      for (const id of forwardDraftIdsRef.current) tracker(id, false);
      forwardDraftIdsRef.current.clear();
    },
    [],
  );

  if (configMode === "full" && editor.phase === "summary") {
    dispatch({ type: "restore" });
  }

  React.useLayoutEffect(() => {
    const element = container.current;
    if (!element || editor.phase === "summary") return;
    if (editor.phase === "request-edit") return focusConfigEditor(element);
    if (
      configMode === "full" ||
      editor.focusWithin ||
      editor.dirtyDrafts.size
    ) {
      return;
    }

    // A portal can hold focus outside the card. Only observe its trigger
    // while an open popup actually prevents a requested collapse.
    const collapseIfClosed = () => {
      if (element.querySelector(OPEN_POPUP)) return false;
      dispatch({ type: "collapse" });
      return true;
    };
    if (collapseIfClosed()) return;
    const observer = new MutationObserver(collapseIfClosed);
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributeFilter: ["aria-expanded", "data-popup-open"],
    });
    return () => observer.disconnect();
  }, [configMode, editor]);

  const showFullConfig = editor.phase !== "summary";
  const passiveFull =
    showFullConfig &&
    passive &&
    !editor.focusWithin &&
    editor.dirtyDrafts.size === 0;
  const fullClassName = React.useMemo(
    () =>
      passiveFull
        ? [band.className, stylex.props(s.passiveBand).className]
            .filter(Boolean)
            .join(" ")
        : band.className,
    [band.className, passiveFull],
  );
  const handleWarm = React.useCallback(() => {
    if (passive) return;
    if (lodStore) lodStore.warmCard(band.cardId);
  }, [passive, lodStore, band.cardId]);

  return (
    <div
      ref={container}
      style={{ display: "contents" }}
      data-config-lod={showFullConfig ? "full" : "summary"}
      onFocusCapture={() => {
        // A blur into a React portal and its focus can share one render.
        if (showFullConfig) dispatch({ type: "focus", within: true });
      }}
      onBlurCapture={(event) => {
        if (
          showFullConfig &&
          (!(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget))
        ) {
          dispatch({ type: "focus", within: false });
        }
      }}
    >
      {showFullConfig ? (
        <ConfigDraftTrackerContext value={reportDraft}>
          {python && (
            <div className={fullClassName} style={pythonStyle}>
              <PythonEditor nodeId={band.cardId} source={python} />
            </div>
          )}
          {band.fields.length > 0 && (
            <FullConfigBand {...band} className={fullClassName} />
          )}
        </ConfigDraftTrackerContext>
      ) : (
        <>
          {python && (
            <div
              className={band.className}
              style={pythonStyle}
              onPointerEnter={handleWarm}
              onPointerDown={() => {
                if (!passive) dispatch({ type: "request-edit" });
              }}
            >
              <PythonSummary source={python} />
            </div>
          )}
          {band.fields.length > 0 && (
            <CellConfigSummary
              fields={band.fields}
              cardTitle={cardTitle}
              cardId={band.cardId}
              className={band.className}
              style={band.style}
              onWarm={!passive && lodStore ? handleWarm : undefined}
              onRequestEdit={() => dispatch({ type: "request-edit" })}
            />
          )}
        </>
      )}
    </div>
  );
}

export function usePlugMoveStatus() {
  const ref = React.useRef<HTMLSpanElement>(null);
  const announce = React.useCallback((message: string) => {
    if (ref.current) ref.current.textContent = message;
  }, []);
  const status = (
    <span ref={ref} aria-live="polite" {...stylex.props(s.plugStatus)} />
  );
  return { status, announce };
}

/** Positions here are visible rows. Each card resolves them to its own port. */
export function PlugActions({
  moveRef,
  label,
  index,
  count,
  onMove,
  onRemove,
  announce,
}: {
  moveRef?: React.Ref<(to: number) => void>;
  label: string;
  index: number;
  count: number;
  onMove?: (to: number) => boolean | void;
  onRemove?: () => void;
  announce: (message: string) => void;
}) {
  const up = React.useRef<HTMLButtonElement>(null);
  const down = React.useRef<HTMLButtonElement>(null);
  const pending = React.useRef<{
    to: number;
    label: string;
    direction: -1 | 1;
  } | null>(null);

  // The keyed row follows the plug. Wait for its new position before focusing.
  React.useLayoutEffect(() => {
    const move = pending.current;
    if (!move) return;
    pending.current = null;
    if (move.to !== index) return;
    const preferred = move.direction < 0 ? up.current : down.current;
    const opposite = move.direction < 0 ? down.current : up.current;
    (preferred?.disabled ? opposite : preferred)?.focus({
      preventScroll: true,
    });
    announce(`Moved ${move.label} to position ${index + 1} of ${count}`);
  }, [index, count, announce]);

  function moveTo(to: number) {
    if (!onMove || to < 0 || to >= count || to === index) return;
    pending.current = { to, label, direction: to < index ? -1 : 1 };
    if (onMove(to) === false) {
      pending.current = null;
    }
  }

  React.useImperativeHandle(moveRef, () => moveTo);

  return (
    <span
      {...stylex.props(s.plugActions)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (!event.altKey || !onMove || isComposingKeyEvent(event.nativeEvent))
          return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        moveTo(index + (event.key === "ArrowUp" ? -1 : 1));
      }}
    >
      {onMove && count > 1 ? (
        <>
          <IconButton
            ref={up}
            size="2xs"
            variant="ghost"
            label={`Move ${label} up`}
            title="Move up (Alt+↑)"
            disabled={index === 0}
            onPointerDown={stopCardDrag}
            onClick={() => moveTo(index - 1)}
          >
            <ChevronUp size={11} />
          </IconButton>
          <IconButton
            ref={down}
            size="2xs"
            variant="ghost"
            label={`Move ${label} down`}
            title="Move down (Alt+↓)"
            disabled={index === count - 1}
            onPointerDown={stopCardDrag}
            onClick={() => moveTo(index + 1)}
          >
            <ChevronDown size={11} />
          </IconButton>
        </>
      ) : null}
      {onRemove ? (
        <IconButton
          size="2xs"
          variant="ghost"
          label={`Remove ${label}`}
          onPointerDown={stopCardDrag}
          onClick={onRemove}
        >
          <X size={11} />
        </IconButton>
      ) : null}
    </span>
  );
}

function CellOperatorCardImpl(props: CellOperatorCardProps) {
  const {
    card,
    surface,
    connectedPortIds = NO_CONNECTED_PORTS,
    onRun,
    onAddPlug,
    onRemovePlug,
    onReorderPlug,
    onConfigChange,
    onToggleConfigSection,
    onToggleAppendix,
    onOutputPortClick,
    onPlaceOutputPort,
    openServicePortId,
    onPickServiceEngine,
    onListFieldOptions,
    onPromoteConfigField,
    onUnbindConfigField,
  } = props;
  const state = useResolvedCardState(card.id, props);
  const punched = props.well === "punched";
  // Punched, every row's content starts past the hole in the plate.
  const punchedInset = punched ? PUNCHED_LABEL_INSET : undefined;
  const editArea = React.useContext(TiffWindowContext)?.edit.get(card.id);
  const cropChecks = React.useContext(CropErrorsContext);
  const cropError = cropChecks?.errors.get(card.id);
  const layout = computeOperatorCardLayout(card, surface);
  const groups = surface.instancePlugGroups ?? [];
  const plugMove = usePlugMoveStatus();
  const canReorder = !props.passive && !!onReorderPlug;
  const configFields = React.useMemo(() => {
    const raw = surface.configFields ?? [];
    if (!cropError) return raw;
    return raw.map((field) =>
      field.id === "strategy" ? { ...field, issue: cropError } : field,
    );
  }, [surface.configFields, cropError]);
  const configBandStyle = React.useMemo(() => {
    const configBand = layout.configBand;
    if (!configBand) return undefined;
    const top = plateRowTop(configBand.startRow);
    return {
      top,
      height: clippedBandHeight(card, top, configBand.heightCells * CELL_SIZE),
    };
  }, [card, layout.configBand]);
  const handlePromoteConfigField = React.useMemo(
    () =>
      onPromoteConfigField
        ? (fieldId: string) => onPromoteConfigField(card.id, fieldId)
        : undefined,
    [onPromoteConfigField, card.id],
  );
  const handleConfigChange = React.useMemo(
    () =>
      onConfigChange
        ? (fieldId: string, value: unknown) =>
            onConfigChange(card.id, fieldId, value)
        : undefined,
    [onConfigChange, card.id],
  );
  const handleToggleConfigSection = React.useMemo(
    () =>
      onToggleConfigSection
        ? (key: string, open: boolean) =>
            onToggleConfigSection(card.id, key, open)
        : undefined,
    [onToggleConfigSection, card.id],
  );
  const secretInputs = surface.secretInputs ?? [];
  const fieldOptionsScope = fieldOptionCacheScope(card.id, secretInputs);
  // Preferences can change without a binding change or a new Graph head.
  const refreshFieldOptions = secretInputs.some(
    ({ vault }) =>
      vault === undefined || vault.status.shared_binding_mode === "credential",
  );
  const fieldOptions: FieldOptionsSource | undefined = React.useMemo(
    () =>
      onListFieldOptions
        ? {
            scope: fieldOptionsScope,
            refreshOnOpen: refreshFieldOptions,
            list: (fieldName, includeAll) =>
              onListFieldOptions(card.id, fieldName, includeAll),
          }
        : undefined,
    [card.id, fieldOptionsScope, refreshFieldOptions, onListFieldOptions],
  );
  const appendix = surface.appendix ?? null;

  // Every instance plug is an input port on its own row: one the model already
  // lists keeps its entry, and a plug it does not list gets one here.
  const ports: CellPort[] = [...card.ports];
  const listedPortIds = new Set(
    card.ports
      .filter((port) => port.direction === "input")
      .map((port) => port.id),
  );
  const plugIds = new Set<string>();
  const connected = new Set(connectedPortIds);
  for (const group of groups) {
    group.plugs.forEach((plug, index) => {
      const compositeId = targetPortId(group.portName, plug.plugId);
      plugIds.add(compositeId);
      if (plug.connected) {
        connected.add(cellPortKey("input", compositeId));
      }
      if (listedPortIds.has(compositeId)) {
        return;
      }
      ports.push({
        id: compositeId,
        plug: { port: group.portName, id: plug.plugId },
        name: plug.label,
        direction: "input",
        rowOffset: plugRowOffset(group, index),
        artifactTypeId: group.artifactTypeId,
        shape: group.shape,
      });
    });
  }

  // The plug rows label their own ports; the rest pair up by row.
  const portRows = new Map<number, { input?: CellPort; output?: CellPort }>();
  for (const port of card.ports) {
    if (port.direction === "input" && (port.plug || plugIds.has(port.id)))
      continue;
    const row = portRows.get(port.rowOffset) ?? {};
    row[port.direction] = port;
    portRows.set(port.rowOffset, row);
  }

  const working = card.status === "working";
  const failed = card.status === "error";
  const showChrome = state.selected && !state.dragging;
  const statusText = surface.statusLabel ?? STATUS_TEXT[card.status ?? "idle"];
  const statusAriaWord =
    card.status === "done"
      ? "done"
      : working
        ? "working"
        : failed
          ? "failed"
          : (statusText ?? "").toLowerCase();
  // Always shown, not only while selected: a card that still needs a key
  // says so at rest.
  const headerMeta =
    secretInputs.length > 0 ? (
      <span
        data-card-credentials="true"
        onPointerDown={stopCardDrag}
        {...stylex.props(zoomInk.micro)}
      >
        <CellCredentialsDialog
          cardId={card.id}
          cardTitle={card.title}
          inputs={secretInputs}
        />
      </span>
    ) : null;
  const queued = surface.statusLabel === "Queued";
  const headerLive =
    working && surface.areaPreview ? (
      <span role="status" {...stylex.props(s.status)}>
        {statusText}
      </span>
    ) : working ? (
      <CellOperatorRunHeader
        nodeId={card.id}
        title={card.title}
        queued={queued}
        progress={surface.progress ?? null}
        cancelling={surface.cancelling === true}
        canCancel={surface.canCancel === true}
        onCancel={surface.onCancelRun}
      />
    ) : failed && !showChrome ? (
      <span
        role="status"
        aria-label={`${card.title} failed`}
        data-card-run-error="true"
        title={`${card.title} failed`}
        {...stylex.props(s.errorMark)}
      />
    ) : null;
  const cancelMenuItems: readonly CellCardMenuItem[] =
    working && (surface.canCancel || surface.cancelling)
      ? [
          {
            id: "cancel-run",
            label: "Cancel run",
            icon: <Square size={12} fill="currentColor" />,
            danger: true,
            disabled: surface.cancelling === true || surface.canCancel !== true,
            onSelect: () => {
              surface.onCancelRun?.();
            },
          },
        ]
      : NO_MENU_ITEMS;
  const headerExtra = (
    <>
      {statusText && !working ? (
        <span
          role="status"
          aria-label={`${card.title} ${statusAriaWord}`}
          data-card-status={card.status ?? "idle"}
          {...stylex.props(s.status)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(s.dot, statusDotStyle(card.status))}
          />
          <span {...stylex.props(zoomInk.micro)}>{statusText}</span>
        </span>
      ) : null}
      {onRun && !working && !(props.passive && surface.areaPreview) ? (
        <IconButton
          size="2xs"
          variant="ghost"
          label={`Run ${card.title}`}
          disabled={surface.runDisabled || !!cropError}
          title={
            cropError ??
            (surface.runDisabled && surface.runDisabledReason
              ? surface.runDisabledReason
              : undefined)
          }
          onPointerDown={stopCardDrag}
          onClick={() => onRun(card.id)}
        >
          <Play size={11} />
        </IconButton>
      ) : null}
    </>
  );

  const bandStyle = (startRow: number, heightCells: number) => {
    const top = plateRowTop(startRow);
    return {
      top,
      height: clippedBandHeight(card, top, heightCells * CELL_SIZE),
    };
  };

  return (
    <CellCardShell
      {...props}
      kind="operator"
      state={state}
      ports={ports}
      connectedPortIds={connected}
      headerExtra={surface.areaPreview ? undefined : headerExtra}
      headerMeta={
        <>
          {surface.areaPreview && headerExtra}
          {headerMeta}
        </>
      }
      headerLive={
        cropError ? (
          <span role="alert" title={cropError} {...stylex.props(s.status)}>
            {cropError === t("preflight.tiffReadFailed") ? (
              <Button
                size="xs"
                variant="secondary"
                onPointerDown={stopCardDrag}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={() => cropChecks?.retry()}
              >
                Retry TIFF dimensions
              </Button>
            ) : cropError === t("preflight.checkingTiff") ? (
              cropError
            ) : (
              "Single crop limit exceeded"
            )}
          </span>
        ) : (
          headerLive
        )
      }
      titleIcon={operatorIcon(surface)}
      menuItems={
        editArea
          ? [
              {
                id: "edit-area",
                label: editArea.label,
                icon: <Crop size={13} />,
                onSelect: () => editArea.open(),
              },
              ...cancelMenuItems,
            ]
          : cancelMenuItems
      }
      resizable={card.resizable === true}
    >
      {[...portRows].map(([rowOffset, { input, output }]) => (
        <div
          key={`port-row:${rowOffset}`}
          data-port-row={rowOffset}
          {...styled(
            {
              top: plateRowTop(rowOffset),
              height: CELL_SIZE,
              paddingInline: punchedInset,
            },
            s.band,
            s.portRow,
            zoomInk.micro,
          )}
        >
          {input ? (
            <span
              data-add-python-input={
                input.id === ADD_PYTHON_INPUT ? "true" : undefined
              }
              data-input-node-id={
                input.kind !== "service" ? card.id : undefined
              }
              data-input-port-name={
                input.kind !== "service"
                  ? (input.portName ?? input.id)
                  : undefined
              }
              {...stylex.props(
                s.portSlot,
                s.portSlotInput,
                output && s.sharedSlot,
                input.kind !== "service" && s.portSlotInputDrop,
              )}
            >
              {input.id === ADD_PYTHON_INPUT ? (
                <AddInputButton nodeId={card.id} />
              ) : input.configField ? (
                <ConfigPortContents
                  port={input}
                  punched={punched}
                  onReturnInline={
                    onUnbindConfigField
                      ? () => onUnbindConfigField(card.id, input.configField!)
                      : undefined
                  }
                />
              ) : (
                <InputPortContents
                  cardId={card.id}
                  port={input}
                  punched={punched}
                  connected={isPortConnected(connected, input)}
                  prompt={surface.servicePortPrompts?.[input.id]}
                  onPick={onPickServiceEngine}
                  pickerOpen={openServicePortId === input.id}
                />
              )}
            </span>
          ) : null}
          {output ? (
            <span
              {...stylex.props(
                s.portSlot,
                s.portSlotOutput,
                input && s.sharedSlot,
              )}
            >
              <CellPortTab port={output} punched={punched} />
            </span>
          ) : null}
        </div>
      ))}

      {canReorder &&
      groups.some((group) => group.canAdd && group.plugs.length > 1)
        ? plugMove.status
        : null}
      {groups.map((group) => (
        <React.Fragment key={`plugs:${group.portName}`}>
          {group.plugs.map((plug, index) => {
            return (
              <div
                key={plug.plugId}
                data-instance-plug-row={plug.plugId}
                data-plug-port={group.portName}
                data-input-node-id={card.id}
                data-input-plug-port={group.portName}
                data-input-plug-id={plug.plugId}
                {...styled(
                  {
                    top: plateRowTop(plugRowOffset(group, index)),
                    height: CELL_SIZE,
                    paddingLeft: punchedInset,
                  },
                  s.band,
                  s.plugRow,
                  zoomInk.micro,
                )}
              >
                <span
                  title={group.title}
                  {...stylex.props(
                    s.portTab,
                    punched && s.portTabPunched,
                    !!plug.connectionMeta && s.plugLabelWithMeta,
                  )}
                >
                  {group.canAdd ? (
                    <span {...stylex.props(s.plugIndex)}>#{index + 1}</span>
                  ) : null}
                  <span {...stylex.props(s.portName)}>{plug.label}</span>
                </span>
                <span {...stylex.props(s.grow)} />
                {plug.connectionMeta ? (
                  <span
                    title={plug.connectionMetaTitle ?? plug.connectionMeta}
                    {...stylex.props(s.plugMeta)}
                  >
                    {plug.connectionMeta}
                  </span>
                ) : null}
                {!props.passive &&
                group.canAdd &&
                (onRemovePlug || (onReorderPlug && group.plugs.length > 1)) ? (
                  <PlugActions
                    label={plug.label}
                    index={index}
                    count={group.plugs.length}
                    announce={plugMove.announce}
                    onRemove={
                      onRemovePlug &&
                      (() => onRemovePlug(card.id, group.portName, plug.plugId))
                    }
                    onMove={
                      onReorderPlug &&
                      ((to) =>
                        onReorderPlug(card.id, group.portName, plug.plugId, to))
                    }
                  />
                ) : null}
              </div>
            );
          })}
          {group.canAdd ? (
            <div
              data-instance-plug-add={group.portName}
              {...styled(
                {
                  top: plateRowTop(plugRowOffset(group, group.plugs.length)),
                  height: CELL_SIZE,
                  paddingLeft: punchedInset,
                },
                s.band,
                s.addRow,
                zoomInk.micro,
              )}
            >
              <Button
                size="xs"
                variant="dashed"
                disabled={props.passive || !onAddPlug}
                onPointerDown={stopCardDrag}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={() => onAddPlug?.(card.id, group.portName)}
              >
                <Plus size={12} />
                Add {group.title}
              </Button>
              {group.orderHint ? (
                <span title={group.orderHint} {...stylex.props(s.plugMeta)}>
                  {group.orderHint}
                </span>
              ) : null}
            </div>
          ) : null}
        </React.Fragment>
      ))}

      {layout.areaBand && surface.areaPreview && (
        <div
          {...stylex.props(s.band)}
          style={bandStyle(
            layout.areaBand.startRow,
            layout.areaBand.heightCells,
          )}
        >
          <AreaStepPreview
            area={surface.areaPreview}
            edit={editArea}
            offscreen={props.previewMode === "offscreen"}
            width={card.widthCells * CELL_SIZE}
            onRun={onRun}
            disabled={surface.runDisabled}
            reason={surface.runDisabledReason}
            stopCardDrag={stopCardDrag}
          />
        </div>
      )}
      {surface.python || (configBandStyle && configFields.length > 0) ? (
        <OperatorConfig
          python={surface.python}
          pythonStyle={
            layout.pythonBand
              ? bandStyle(
                  layout.pythonBand.startRow,
                  layout.pythonBand.heightCells,
                )
              : undefined
          }
          cardTitle={card.title}
          lodStore={props.configLodStore}
          configMode={
            props.focused || openServicePortId !== undefined
              ? "full"
              : props.configMode
          }
          passive={props.passive}
          hovered={state.hovered}
          dragging={state.dragging}
          fields={configFields}
          sections={surface.configSections}
          connectedPorts={surface.connectedInputPorts}
          fieldOptions={fieldOptions}
          operatorId={surface.operatorId}
          tableColumnSources={surface.tableColumnSources}
          tableColumnScope={surface.tableColumnScope}
          schemaBuilder={surface.schemaBuilder}
          onAutoFillColumns={surface.onAutoFillColumns}
          cardId={card.id}
          onPromote={handlePromoteConfigField}
          style={configBandStyle ?? {}}
          className={stylex.props(s.band).className}
          onPointerDown={stopMouseCardDrag}
          onChange={handleConfigChange}
          onToggleSection={handleToggleConfigSection}
        />
      ) : null}

      {layout.appendixBand && appendix ? (
        <CellExecutionAppendix
          cardId={card.id}
          appendix={appendix}
          bandLayoutStyle={bandStyle(
            layout.appendixBand.startRow,
            layout.appendixBand.heightCells,
          )}
          onToggleAppendix={onToggleAppendix}
          onOutputPortClick={onOutputPortClick}
          onPlaceOutputPort={onPlaceOutputPort}
        />
      ) : null}
    </CellCardShell>
  );
}

export const CellOperatorCard = React.memo(CellOperatorCardImpl);
