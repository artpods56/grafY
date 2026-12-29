"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import {
  BookmarkPlus,
  Crop,
  CopyPlus,
  Download,
  FileText,
  GripVertical,
  Hand,
  Layers,
  Link,
  Link2,
  Pencil,
  Plus,
  RotateCw,
  ScanSearch,
  Type,
  Ungroup,
  Workflow,
} from "lucide-react";
import useSWR, { useSWRConfig } from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { COLLECTION_PORT } from "@/features/workbench/authoring/collection-spec";
import { type ArtifactRef } from "@/lib/api";
import type { ThumbnailEdge } from "@/lib/api/contract";
import { isComposingKeyEvent } from "@/lib/keyboard";
import {
  artifactInlineContentUrl,
  createArtifact,
  createdArtifactToRef,
} from "@/lib/api/artifacts";
import {
  ErrorBoundary,
  ErrorBoundaryNotice,
} from "@/components/error-boundary";
import { getImageInfo, imagePath, imageThumbnailUrl } from "@/lib/api/images";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";
import { isGeoJsonFileArtifact } from "../../artifacts/artifact-card";
import { GeoMapArtifactRenderer } from "../../artifacts/geo-map-artifact-renderer";
import {
  retryMapFrame,
  useMapFrame,
  useMapFrameRequest,
  useMapRejected,
} from "../../artifacts/geo-map/use-map-frame";
import { SafeMarkdown } from "../../artifacts/safe-markdown";
import { PlateShine, remainingShineMs } from "../../artifacts/plate-shine";
import {
  loadPicture,
  pictureKey,
} from "../../artifacts/preview-queue/load-picture";
import { usePreviewLoad } from "../../artifacts/preview-queue/use-preview-load";
import {
  PreviewFailure,
  PreviewSkeleton,
} from "../../artifacts/preview-skeleton";
import { TiffWindowContext } from "../../authoring/tiff-window-context";
import { t } from "@/lib/i18n";
import { useVirtualRaster } from "../../artifacts/virtual-raster";
import { numberLabel } from "../../artifacts/tiff-window";
import { VirtualRasterCard } from "../../artifacts/VirtualRasterCard";
import { TiffArtifactView } from "../../artifacts/TiffArtifactView";
import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
  formatCardText,
} from "../../artifacts/artifact-renderers/card-text";
import {
  isInlineJsonArtifact,
  isInlineScalarArtifact,
} from "../../artifacts/artifact-renderers/inline-scalar-edit-session";
import { formatTextHead } from "../../artifacts/artifact-renderers/text-head";
import { CardTextBody } from "../../artifacts/artifact-renderers/card-text-body";
import { isInlineEditableTableArtifact } from "../../artifacts/artifact-renderers/inline-table-edit-session";
import {
  INITIAL_INLINE_TEXT_EDIT_SESSION,
  inlineTextBase,
  inlineTextPayloadField,
  isInlineEditableTextArtifact,
  isInlineTextDirty,
  reduceInlineTextEditSession,
} from "../../artifacts/artifact-renderers/inline-text-edit-session";
import { useReportDraft } from "../../config-ui/CommitOnBlur";
import { EvalArtifactRenderer } from "../../artifacts/artifact-renderers/eval/eval-artifact-renderer";
import { HtmlPageFill } from "../../artifacts/artifact-renderers/html-page-fill";
import { useHtmlPage } from "../../artifacts/artifact-renderers/html-page";
import {
  ImageCardPreview,
  type FocusedImagePage,
} from "../../artifacts/artifact-renderers/image-card-preview";
import {
  TiffTextArtifact,
  useTiffTextOverlay,
} from "../../artifacts/artifact-renderers/tiff-text-renderer";
import {
  platePreviewLoad,
  tiffPageInfoKey,
  tiffTextPicture,
} from "./plate-preview-load";
import { previewPriority, QueuedPlatePreview } from "./QueuedPlatePreview";
import {
  type PageRect,
  tiffTextCardPictureRect,
} from "./tiff-text-card-preview";
import { TiffWindowPreview } from "./TiffWindowPreview";
import { TiffTextRegionOutlines } from "./TiffTextRegionOutlines";
import type { ArtifactCardInteractionContext } from "../../artifacts/artifact-interactions";
import { resolvePresentationMetadataByKind } from "../../artifacts/presentation/metadata";
import {
  useSelectionLinksContext,
  type SelectionLinkMenuItem,
} from "../../artifacts/selection-links/SelectionLinksContext";

import type {
  ArtifactCardSurfaceData,
  ArtifactPreviewKind,
  CollectionCardSurfaceData,
  InlineArtifactEditingProps,
} from "../cell-contracts";
import {
  cardPlateCornerRadius,
  type CellStackStyle,
} from "../cell-glass-stage";
import {
  ARTIFACT_CARD_OUTPUT_PORT_ID,
  CARD_PLATE_BOTTOM_INSET,
  CARD_PLATE_INSET_X,
  CARD_PLATE_TOP,
  CELL_SIZE,
  FIRST_PORT_ROW,
  PORT_ROW_PITCH,
  collectionRowOffset,
  punchedPortCardCentre,
} from "../cell-model";
import { schemaInlineFits, type CardPreviewMode } from "../cell-card-geometry";
import { InlineSchemaArtifact } from "./InlineSchemaArtifact";
import { shouldAnimateMotion } from "../cell-transitions";
import {
  initialPlateReplacement,
  plateTargetId,
  reducePlateReplacement,
} from "./plate-replacement-model";
import { PUNCHED_LABEL_INSET } from "../punched-port";
import {
  CellCardShell,
  PlugActions,
  usePlugMoveStatus,
  type CellOperatorCardProps,
  cellCardMarks as m,
  plateRowTop,
  punchedHoleMask,
  stopCardDrag,
  styled,
  useResolvedCardState,
  type CellCardBaseProps,
  type CellCardMenuItem,
} from "./CellOperatorCard";
import { useCollectionDrag } from "./use-collection-drag";
import { InlineJsonArtifact } from "./InlineJsonArtifact";
import { InlineScalarArtifact } from "./InlineScalarArtifact";
import { InlineTableArtifact } from "./InlineTableArtifact";

/**
 * Artifact and collection cards on the cell canvas. Both are whole-cell
 * boxes with the shared card shell: their ports sit on the card's own edges,
 * in the glass stage's wells, with no rail floating outside the card. With
 * punched wells the shell drills each port through the plate instead: an
 * artifact card's input and output share the first row with operator ports
 * and flush docked joins. Visual media previews bleed under the holes,
 * structured/text previews keep per-port side gutters clear of them, and
 * a collection's rows start past its holes.
 */

/**
 * Visual media previews bleed to the plate's edges under punched holes;
 * structured and reading previews keep per-port side gutters clear of them.
 */
export function isFullBleedArtifactPreview(kind: ArtifactPreviewKind): boolean {
  return resolvePresentationMetadataByKind(kind).cardLayout.isFullBleed;
}

const MONO_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";
const HAIRLINE = "var(--cell-hairline-opacity, 1)";
const RULE = `color-mix(in srgb, ${tokens.colorDivider} calc(${HAIRLINE} * 100%), transparent)`;

/**
 * Card backs a sequence fans under its plate, pinned through the output's
 * corner hole like a swatch deck. Each turns counter-clockwise about the hole
 * by `maxDegrees`, or less on a wide card, so its far corner never swings more
 * than `swing` px out from under the plate.
 */
const STACK_BACKS = [
  { maxDegrees: 1.8, swing: 6 },
  { maxDegrees: 3.6, swing: 12 },
] as const;

/**
 * Card backs a `deck` stack lays straight under its plate: each steps down
 * and narrows a little about the plate's bottom centre, so its lower edge
 * shows below the plate and its sides tuck in.
 */
const DECK_BACKS = [
  { dropY: 6, scale: 0.96 },
  { dropY: 12, scale: 0.92 },
] as const;

/** How many backs a stack draws at most. */
export const STACK_BACK_COUNT = STACK_BACKS.length;

/** How long a back that is no longer needed folds back under the plate. */
export const STACK_BACK_EXIT_MS = 180;

/** How long a stack that took a card settles. */
const STACK_REBOUND_MS = 260;

/** How long the band of light takes to wipe a producer's new artifact in. */
function plateRevealMs(widthCells: number) {
  return Math.min(640, Math.max(450, widthCells * 32));
}

/** The plate shine's own curve, so the reveal reads as its last pass. */
const SHINE_EASE = "cubic-bezier(0.45, 0, 0.25, 1)";

const MOTION_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

const stackBackIn = stylex.keyframes({
  from: { transform: "none" },
});

const stackBackOut = stylex.keyframes({
  to: { transform: "none", opacity: 0 },
});

const stackRebound = stylex.keyframes({
  "0%": { transform: "none" },
  "35%": { transform: "translateY(1.5px) scale(0.992)" },
  "70%": { transform: "translateY(-0.5px) scale(1.002)" },
  "100%": { transform: "none" },
});

// The reveal moves a soft edge across the plate. Masks and the band share one
// 300%-wide gradient whose edge sits at its middle: from 90% to 10% that edge
// travels from just before the plate's left side to just past its right side.
const plateRevealMask = stylex.keyframes({
  from: { maskPosition: "90% 0" },
  to: { maskPosition: "10% 0" },
});
const plateRevealBand = stylex.keyframes({
  from: { backgroundPosition: "90% 0" },
  to: { backgroundPosition: "10% 0" },
});

interface StackBackGeometry {
  plateWidth: number;
  plateHeight: number;
  /** The output's corner hole, in the plate's own box. */
  pin: { x: number; y: number };
}

function stackBackGeometry(
  card: Pick<CellArtifactCardProps["card"], "widthCells" | "heightCells">,
): StackBackGeometry {
  const plateWidth = card.widthCells * CELL_SIZE - CARD_PLATE_INSET_X * 2;
  const plateHeight =
    card.heightCells * CELL_SIZE - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET;
  const hole = punchedPortCardCentre(card, STACK_OUTPUT_PORT);
  return {
    plateWidth,
    plateHeight,
    pin: { x: hole.x - CARD_PLATE_INSET_X, y: hole.y - CARD_PLATE_TOP },
  };
}

/** Even a stack awaiting its first output fans about the same upper socket. */
const STACK_OUTPUT_PORT = {
  id: ARTIFACT_CARD_OUTPUT_PORT_ID,
  direction: "output",
  rowOffset: FIRST_PORT_ROW,
} as const;

/**
 * Where a card back lies at continuous depth `depth` in `[0, STACK_BACK_COUNT]`
 * (0 flush behind the top plate, 1 = back #1, 2 = back #2).
 */
export function stackDepthTransform(
  card: Pick<CellArtifactCardProps["card"], "widthCells" | "heightCells">,
  stackStyle: CellStackStyle,
  depth: number,
): { transform: string; transformOrigin: string } {
  const d = Math.max(0, Math.min(STACK_BACK_COUNT, depth));
  const geometry = stackBackGeometry(card);
  if (stackStyle === "deck") {
    const { dropY, scale } = DECK_BACKS[0];
    const y = Number((dropY * d).toFixed(2));
    const k = Number((1 - (1 - scale) * d).toFixed(4));
    return {
      transform: `translate3d(0px, ${y}px, 0) scale(${k})`,
      transformOrigin: "center bottom",
    };
  }
  const unitDegrees = fanUnitDegrees(geometry.plateWidth);
  return {
    transform: `rotate(${-Number((unitDegrees * d).toFixed(2))}deg)`,
    transformOrigin: `${geometry.pin.x}px ${geometry.pin.y}px`,
  };
}

/** Degrees one fan step turns, capped so a wide plate never swings past `swing`. */
function fanUnitDegrees(plateWidth: number): number {
  const { maxDegrees, swing } = STACK_BACKS[0];
  return Math.min(maxDegrees, (Math.atan(swing / plateWidth) * 180) / Math.PI);
}

/**
 * Where the `slot`th back (0 nearest the plate) lies under a plate of this
 * card's size, `progress` of the way out from rest (0) to its place (1): its
 * transform and the origin it turns or scales about, in the plate's box.
 */
export function stackBackTransform(
  card: Pick<CellArtifactCardProps["card"], "widthCells" | "heightCells">,
  stackStyle: CellStackStyle,
  slot: number,
  progress = 1,
): { transform: string; transformOrigin: string } {
  const t = Math.max(0, Math.min(1, progress));
  const targetDepth = slot <= 0 ? 1 : 2;
  return stackDepthTransform(card, stackStyle, targetDepth * t);
}

// StyleX evaluates these at build time, so they are plain strings, not calls.
const IMAGE_HAIRLINE =
  "inset 0 0 0 1px light-dark(color-mix(in srgb, black 9%, transparent), color-mix(in srgb, white 10%, transparent))";
const STACK_BACK_SHADOW =
  "0 1px 2px light-dark(color-mix(in srgb, black 10%, transparent), color-mix(in srgb, black 45%, transparent))";

const s = stylex.create({
  stripLabel: {
    flexShrink: 0,
    color: tokens.colorMuted,
    fontWeight: 500,
  },
  // The file name takes what the type's title leaves, flush right against
  // the "⋯", and is the one that ellipsizes.
  headerMeta: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    overflow: "hidden",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "flex-end",
    textAlign: "right",
    gap: "5px",
    paddingInline: "2px 4px",
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "10px",
    whiteSpace: "nowrap",
  },
  // A detached card's one quiet word ahead of the file name: a shade darker
  // than the name and never the one that ellipsizes.
  snapshotMark: {
    flexShrink: 0,
    color: tokens.colorMuted,
    fontWeight: 500,
  },
  // Every kind fills the plate (with side gutters for punched text/data cards):
  // no strip sits above it.
  preview: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
  },
  viewerToggle: {
    position: "absolute",
    top: 8,
    zIndex: 5,
    borderRadius: 6,
    backgroundColor: tokens.colorSurfaceRaised,
    boxShadow: IMAGE_HAIRLINE,
  },
  // Non-interactive faces (spread side stacks, transition clones) never capture pointers.
  previewStatic: {
    pointerEvents: "none",
  },
  // A frame drawn over the picture, inside the plate's border, so a white
  // scan on a white plate still has an edge in both themes.
  imageFrame: {
    position: "absolute",
    inset: 0,
    borderRadius: "inherit",
    boxShadow: IMAGE_HAIRLINE,
    pointerEvents: "none",
  },
  stackBack: {
    position: "absolute",
    boxSizing: "border-box",
    overflow: "hidden",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceRaised,
    boxShadow: STACK_BACK_SHADOW,
    pointerEvents: "none",
  },
  stackPeek: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    opacity: 0.55,
    pointerEvents: "none",
    userSelect: "none",
  },
  // A sequence's count sits in the header's right slot as quiet monospace
  // typography matching a single card's file name — bare at rest, softly
  // highlighted on hover when clickable.
  // A back that came in with a new item swings out from under the plate.
  stackBackEnter: {
    animationName: stackBackIn,
    animationDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: MOTION_EASE,
  },
  // A back the stack no longer needs folds back under the plate and fades.
  stackBackExit: {
    animationName: stackBackOut,
    animationDuration: {
      default: `${STACK_BACK_EXIT_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: MOTION_EASE,
    animationFillMode: "forwards",
  },
  // The plate lifts and lowers smoothly when a dragged card hovers over it.
  plateMotion: {
    transitionProperty: "transform",
    transitionDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: MOTION_EASE,
  },
  plateRebound: {
    animationName: stackRebound,
    animationDuration: {
      default: `${STACK_REBOUND_MS}ms`,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: MOTION_EASE,
  },
  // Content about to be replaced steps back while the shine crosses it.
  stale: {
    opacity: 0.5,
    transitionProperty: "opacity",
    transitionDuration: "240ms",
    transitionTimingFunction: MOTION_EASE,
  },
  // A producer's new artifact is revealed behind the edge, left to right, and
  // the one it replaces is wiped away ahead of it. A mask reads only alpha,
  // so its black paints nothing.
  revealIncoming: {
    maskImage: "linear-gradient(100deg, black 48%, transparent 52%)",
    maskSize: "300% 100%",
    maskRepeat: "no-repeat",
    animationName: plateRevealMask,
    animationTimingFunction: SHINE_EASE,
    animationFillMode: "both",
  },
  revealOutgoing: {
    maskImage: "linear-gradient(100deg, transparent 48%, black 52%)",
    maskSize: "300% 100%",
    maskRepeat: "no-repeat",
    animationName: plateRevealMask,
    animationTimingFunction: SHINE_EASE,
    animationFillMode: "both",
  },
  // The shine's band riding the edge, wide enough to cover where the old and
  // the new content overlap, a little brighter than its idle passes.
  revealBand: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    backgroundImage: `linear-gradient(100deg, transparent 45%, color-mix(in srgb, ${tokens.colorAccent} 14%, transparent) 50%, transparent 55%)`,
    backgroundSize: "300% 100%",
    backgroundRepeat: "no-repeat",
    animationName: plateRevealBand,
    animationTimingFunction: SHINE_EASE,
    animationFillMode: "both",
  },
  stackCount: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    height: "18px",
    margin: 0,
    paddingInline: "5px",
    boxSizing: "border-box",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "10px",
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: "nowrap",
  },
  // The count lays the sequence open, so it takes the pointer as a bare button.
  stackCountButton: {
    cursor: {
      default: "pointer",
      ":disabled": "not-allowed",
    },
    opacity: {
      default: 1,
      ":disabled": 0.48,
    },
    color: {
      default: tokens.colorSubtle,
      ":hover:not(:disabled)": tokens.colorText,
    },
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    transitionProperty: "background-color, color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  stackCountExpanded: {
    color: tokens.colorText,
    backgroundColor: tokens.colorAccentSoft,
  },
  checker: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.colorSurfaceSunken,
    backgroundImage: `repeating-conic-gradient(${tokens.colorSurfaceRaised} 0% 25%, transparent 0% 50%)`,
    backgroundSize: "14px 14px",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    tableLayout: "fixed",
    fontFamily: MONO_FONT,
    fontSize: "9.5px",
    lineHeight: 1.4,
    color: tokens.colorText,
  },
  th: {
    position: "sticky",
    top: 0,
    paddingBlock: "3px",
    paddingInline: "6px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: `color-mix(in srgb, ${tokens.colorMuted} calc(var(--cell-micro-text-opacity, 1) * 100%), transparent)`,
    fontWeight: 600,
    textAlign: "left",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: RULE,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  td: {
    paddingBlock: "2px",
    paddingInline: "6px",
    color: `color-mix(in srgb, ${tokens.colorText} calc(var(--cell-micro-text-opacity, 1) * 100%), transparent)`,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: RULE,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  cellDivider: {
    borderLeftWidth: "1px",
    borderLeftStyle: "solid",
    borderLeftColor: RULE,
  },
  reading: {
    boxSizing: "border-box",
    height: "100%",
    paddingBlock: "8px",
    paddingInline: "10px",
    color: tokens.colorText,
    fontSize: "10.5px",
    lineHeight: 1.5,
    overflowWrap: "anywhere",
  },
  readingLine: { margin: 0, minHeight: "1em" },
  readingHeading: { fontWeight: 600, fontSize: "11.5px" },
  readingBullet: { paddingLeft: "10px" },
  inlineTextShell: {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    paddingBlock: "8px",
    paddingInline: "10px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  inlineTextArea: {
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: MONO_FONT,
    fontSize: "10px",
    lineHeight: 1.5,
    resize: "none",
    outline: "none",
    overflow: "auto",
  },
  inlineTextHeader: {
    display: "contents",
  },
  inlineTextStatus: {
    fontSize: "9.5px",
    color: tokens.colorSubtle,
  },
  inlineTextError: {
    color: tokens.colorDanger,
    fontSize: "9.5px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  inlineTextActions: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    flexShrink: 0,
  },
  inlineTextButton: {
    height: "18px",
    paddingInline: "6px",
    borderRadius: tokens.radiusSm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: {
      default: tokens.colorSurfaceRaised,
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: "9.5px",
    fontWeight: 500,
    lineHeight: 1,
    cursor: {
      default: "pointer",
      ":disabled": "not-allowed",
    },
    opacity: {
      default: 1,
      ":disabled": 0.5,
    },
  },
  inlineTextButtonPrimary: {
    borderColor: tokens.colorAccentBorder,
    backgroundColor: {
      default: tokens.colorAccent,
      ":hover:not(:disabled)": tokens.colorAccent,
    },
    color: tokens.colorChrome,
  },
  inlineMarkdownTrigger: {
    cursor: "text",
  },
  fileBody: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    paddingInline: "16px",
  },
  fileIcon: {
    flexShrink: 0,
    width: "34px",
    height: "40px",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: tokens.radiusSm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
  },
  fileText: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  fileName: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorText,
  },
  fileMeta: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    fontFamily: MONO_FONT,
    fontSize: "9.5px",
    color: tokens.colorSubtle,
  },
  previewError: {
    boxSizing: "border-box",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    paddingInline: "12px",
    textAlign: "center",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
  },
  map: {
    backgroundColor: "transparent",
  },
  mapArt: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
  },
  mapFrame: {
    objectFit: "cover",
  },
  memberRow: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "10px 6px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: RULE,
    fontSize: tokens.fontSizeXs,
  },
  memberHandle: {
    height: "100%",
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    flexGrow: 1,
    flexBasis: 0,
  },
  draggableMember: {
    cursor: "grab",
    userSelect: "none",
    ":active": { cursor: "grabbing" },
  },
  memberGrip: { flexShrink: 0, color: tokens.colorSubtle },
  draggingMember: { opacity: 0.45 },
  insertAbove: { boxShadow: `inset 0 2px 0 ${tokens.colorAccent}` },
  insertBelow: { boxShadow: `inset 0 -2px 0 ${tokens.colorAccent}` },
  memberText: {
    lineHeight: 1,
    minWidth: 0,
    flexGrow: 1,
    flexBasis: 0,
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  memberLabel: { color: tokens.colorText },
  memberType: { color: tokens.colorSubtle, fontSize: "9.5px" },
  memberMeta: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontFamily: MONO_FONT,
    fontSize: "9.5px",
  },
  spareRow: {
    display: "flex",
    alignItems: "center",
    paddingBlock: "8px",
    paddingInline: "10px",
  },
  spareSlot: {
    flexGrow: 1,
    height: "100%",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    borderWidth: "1px",
    borderStyle: "dashed",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    color: tokens.colorSubtle,
    fontSize: "10px",
  },
});

function TypeDot({ artifactTypeId }: { artifactTypeId: string }) {
  return (
    <span
      aria-hidden="true"
      {...styled(
        {
          backgroundColor: artifactTypeColor(artifactTypeId, tokens.colorMuted),
        },
        m.dot,
      )}
    />
  );
}

// --- Artifact card ---------------------------------------------------------

export interface CellArtifactCardProps
  extends CellCardBaseProps, InlineArtifactEditingProps {
  surface: ArtifactCardSurfaceData;
  onInspect?: (cardId: string) => void;
  onDownload?: (cardId: string, format: string | null) => void;
  onSaveToLibrary?: (cardId: string) => void;
  /** Opens the editor for a standalone authorable artifact. */
  onEdit?: (
    cardId: string,
    options?: { dialog?: boolean; focused?: boolean },
  ) => void;
  onConvertToSchemaBuilder?: (cardId: string) => void;
  /** Opens duplicate-and-edit for a producer-linked authorable artifact. */
  onDuplicateAndEdit?: (cardId: string) => void;
  /** Sets or clears the card's user-friendly title (`null` restores the type label). */
  onRename?: (cardId: string, title: string | null) => void;
  /** Lays a sequence open in place, from its count or its menu. */
  onExpandSequence?: (cardId: string) => void;
  /** Adds "Ungroup" to a sequence's menu: each item onto its own card. */
  onUngroup?: (cardId: string) => void;
  /** The sequence is laid open over this card. */
  sequenceExpanded?: boolean;
  /**
   * False when the card is boxed in too tightly to spread its items: the
   * count and the menu item stay, disabled, and say why. Defaults to true.
   */
  canExpandSequence?: boolean;
  /** How the stack draws its backs; defaults to `fan`. */
  stackStyle?: CellStackStyle;
  /** A dragged card would join this one if released now: its plate lifts. */
  mergeHover?: boolean;
  /** This card is held over another it would join: it readies to tuck under. */
  merging?: boolean;
  /** Reports an image's natural pixel dimensions once decoded, for auto-fit sizing. */
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
  /** Opens a scan in the Stage. TIFF previews show the button when this is set. */
  onRequestOpenInStage?: (cardId: string) => void;
  /**
   * How much of the preview runs (see `CardPreviewMode`): only a `live` card
   * mounts its heavy viewer (an interactive map, a tile-served scan); a
   * settled or offscreen one draws its static picture. Selected cards can activate their viewer explicitly.
   */
  previewMode?: CardPreviewMode;
  /** The card itself is in the frame, not only near it. Defaults to true. */
  previewInView?: boolean;
  /** Long side of the picture this card needs at the current zoom. */
  previewEdge?: ThumbnailEdge;
}

const BOXED_IN_HINT = "Move card into open space to spread";

export function useWindowSizeLabel(
  workspaceId: string | undefined,
  artifact: ArtifactRef | undefined,
) {
  const { data } = useVirtualRaster(
    workspaceId ?? "",
    workspaceId && artifact?.artifact_type === "image.virtual_raster"
      ? artifact.artifact_id
      : undefined,
  );
  const area = data?.window;
  if (!area) return null;
  const size = t("area.size", {
    width: numberLabel(area.width),
    height: numberLabel(area.height),
  });
  return area.page > 0
    ? t("area.pagedSize", { size, page: area.page + 1 })
    : size;
}

function CellArtifactCardImpl(props: CellArtifactCardProps) {
  const {
    card,
    surface,
    onInspect,
    onEdit,
    onDuplicateAndEdit,
    onRename,
    onExpandSequence,
    onUngroup,
  } = props;
  const [renaming, setRenaming] = React.useState(false);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [textEditHeader, setTextEditHeader] =
    React.useState<HTMLSpanElement | null>(null);
  const startRename = React.useCallback(() => {
    if (!onRename) return;
    setRenameDraft(surface.customTitle ?? "");
    setRenaming(true);
  }, [onRename, surface.customTitle]);
  const commitRename = React.useCallback(() => {
    setRenaming(false);
    if (!onRename) return;
    const trimmed = renameDraft.trim();
    const nextTitle = trimmed.length > 0 ? trimmed : null;
    const currentTitle = surface.customTitle ?? null;
    if (nextTitle !== currentTitle) {
      onRename(card.id, nextTitle);
    }
  }, [card.id, onRename, renameDraft, surface.customTitle]);
  const cancelRename = React.useCallback(() => {
    setRenaming(false);
  }, []);
  const sequenceExpanded = props.sequenceExpanded ?? false;
  const canExpandSequence = props.canExpandSequence ?? true;
  const state = useResolvedCardState(card.id, props);
  const selectionLinks = useSelectionLinksContext();
  const textPreview =
    surface.previewKind === "text" || surface.previewKind === "markdown";
  const stackable = resolvePresentationMetadataByKind(surface.previewKind)
    .cardLayout.isStackable;
  const itemCount = surface.itemCount ?? 1;
  const sequence = itemCount > 1;
  const spreadCount = sequence ? itemCount : (surface.stackItems?.length ?? 1);
  const spreadable = spreadCount > 1;
  const pageStack = !sequence && spreadable;
  const stacked = stackable && spreadable;
  const stackStyle = props.stackStyle ?? "fan";
  const rebounding = useStackRebound(itemCount);
  // The producer this card follows is working, or its new artifact is still
  // loading: the plate shines over what it shows until the new one is revealed.
  const previewMode = props.previewMode ?? "live";
  const inView = props.previewInView ?? true;
  const plate = usePlateReplacement(surface, card, {
    mode: previewMode,
    inView,
    edge: props.previewEdge,
  });
  // The title names the type; the header's right side names the file, or
  // failing that its one measure. A sequence (or multi-page document) says its
  // count there instead, so the picture itself stays clean.
  const measure = surface.dimensionsLabel ?? surface.byteSizeLabel;
  const windowSize = useWindowSizeLabel(
    surface.workspaceId,
    props.previewMode !== "offscreen" && !sequence
      ? surface.artifact
      : undefined,
  );
  const headerLabel = windowSize ?? surface.filename ?? measure ?? null;
  // A card that holds its own artifact, follows no output, and is not in the
  // Library is a Project snapshot: it stays on this canvas until someone
  // saves it. Authorable cards are the author's own values, not snapshots.
  const snapshotMark =
    surface.producerLinked !== true &&
    surface.authorable !== true &&
    surface.artifact != null &&
    surface.inLibrary === false ? (
      <span
        data-artifact-snapshot="true"
        title="Project snapshot: kept on this canvas, not saved to Library"
        {...stylex.props(s.snapshotMark)}
      >
        Snapshot
      </span>
    ) : null;
  const artifactItems = artifactMenuItems({
    cardId: card.id,
    surface,
    sequence,
    spreadable,
    pageStack,
    canExpandSequence,
    authoringAction: artifactCardAuthoringAction({
      authorable: surface.authorable === true,
      producerLinked: surface.producerLinked === true,
      itemCount,
      hasArtifact: surface.artifact != null,
    }),
    onInspect,
    onDownload: props.onDownload,
    onSaveToLibrary: props.onSaveToLibrary,
    onEdit: onEdit ? (id) => onEdit(id, { focused: props.focused }) : undefined,
    onConvertToSchemaBuilder: props.onConvertToSchemaBuilder,
    convertingDisabled: props.inlineEditingCardId === card.id,
    onDuplicateAndEdit,
    onRename: onRename ? startRename : undefined,
    onExpandSequence,
    onUngroup,
  });
  const areas = React.useContext(TiffWindowContext);
  const editArea = areas?.edit.get(card.id);
  const scan = surface.artifact;
  const areaItems: CellCardMenuItem[] = [];
  if (editArea)
    areaItems.push({
      id: "edit-area",
      label: editArea.label,
      icon: <Crop size={13} />,
      onSelect: () => editArea.open(),
    });
  if (areas?.select && !sequence && scan && surface.previewKind === "tiff") {
    areaItems.push({
      id: "select-area",
      label: t("area.select"),
      icon: <Crop size={13} />,
      onSelect: () => areas.select?.(scan, card.id),
    });
  }
  const linkItems: CellCardMenuItem[] = (
    selectionLinks?.menuItemsFor(card.id) ?? []
  ).map((item: SelectionLinkMenuItem): CellCardMenuItem => ({
    id: item.id,
    label: item.label,
    onSelect: item.onSelect,
    icon:
      item.id === "selection-link-new" ? (
        <Link2 size={13} />
      ) : (
        <Link size={13} />
      ),
  }));

  let headerMeta: React.ReactNode = null;
  if (spreadable) {
    headerMeta = (
      <span
        data-card-meta="true"
        {...stylex.props(s.headerMeta, zoomInk.micro)}
      >
        {snapshotMark}
        <StackCount
          cardId={card.id}
          itemCount={spreadCount}
          unit={pageStack ? "page" : "item"}
          expanded={sequenceExpanded}
          canExpand={canExpandSequence}
          onExpand={onExpandSequence}
        />
      </span>
    );
  } else if (headerLabel) {
    headerMeta = (
      <span
        data-card-meta="true"
        title={headerLabel}
        {...stylex.props(s.headerMeta, zoomInk.micro)}
      >
        {snapshotMark}
        <span {...stylex.props(m.ellipsis)}>{headerLabel}</span>
      </span>
    );
  } else if (snapshotMark) {
    headerMeta = (
      <span
        data-card-meta="true"
        {...stylex.props(s.headerMeta, zoomInk.micro)}
      >
        {snapshotMark}
      </span>
    );
  }

  return (
    <CellCardShell
      {...props}
      kind="artifact"
      state={state}
      resizable={card.resizable ?? true}
      titleFixed={!surface.customTitle && !textPreview}
      onTitleClick={onRename ? startRename : props.onTitleClick}
      onTitleDoubleClick={onRename ? startRename : undefined}
      titleEditor={
        renaming && onRename
          ? {
              value: renameDraft,
              placeholder: surface.typeLabel,
              ariaLabel: `Rename ${surface.typeLabel}`,
              maxLength: 160,
              onChange: setRenameDraft,
              onCommit: commitRename,
              onCancel: cancelRename,
            }
          : null
      }
      headerMeta={
        <>
          {headerMeta}
          {textPreview ? (
            <span
              ref={setTextEditHeader}
              {...stylex.props(s.inlineTextHeader)}
            />
          ) : null}
        </>
      }
      plateStyle={plateLift(card, stackStyle, props.mergeHover, props.merging)}
      plateXstyle={[s.plateMotion, rebounding && s.plateRebound]}
      rootData={{
        "data-artifact-type": surface.artifactTypeId,
        "data-stack-style": stackStyle,
        "data-merge-hover": props.mergeHover ? "true" : "false",
        "data-merging": props.merging ? "true" : "false",
        "data-stack-rebound": rebounding ? "true" : "false",
      }}
      behindPlate={
        // Drawn for every picture, so a back that leaves can fold away. A
        // reading-size copy steps through the items instead; its backs would
        // fill the pane and show through the glass around a fitted picture.
        stackable && !props.focused ? (
          <ArtifactStackBacks
            card={card}
            corners={props.corners ?? "rounded"}
            punched={props.well === "punched"}
            peeks={surface.stackImageUrls ?? []}
            peekMode={previewMode}
            backs={stacked ? Math.min(STACK_BACKS.length, spreadCount - 1) : 0}
            stackStyle={stackStyle}
          />
        ) : null
      }
      menuDetail={surface.typeLabel}
      menuItems={
        linkItems.length + areaItems.length > 0
          ? [...areaItems, ...(artifactItems ?? []), ...linkItems]
          : artifactItems
      }
    >
      <ArtifactPlatePreview
        card={card}
        surface={plate.surface}
        selected={state.selected}
        focused={props.focused}
        interactive={!props.passive || props.focused || renaming}
        previewMode={previewMode}
        inView={inView}
        previewEdge={props.previewEdge}
        punched={props.well === "punched"}
        shineRef={plate.shineRef}
        shining={plate.shining}
        reveal={plate.reveal}
        interaction={
          (surface.itemCount ?? 1) <= 1
            ? selectionLinks?.interactionFor(card.id)
            : undefined
        }
        onRequestDialogEdit={
          onEdit ? () => onEdit(card.id, { dialog: true }) : undefined
        }
        onConvertToSchemaBuilder={
          props.onConvertToSchemaBuilder
            ? () => props.onConvertToSchemaBuilder?.(card.id)
            : undefined
        }
        onImageLoad={props.onImageLoad}
        inlineEditingCardId={props.inlineEditingCardId}
        onSetInlineEditingCardId={props.onSetInlineEditingCardId}
        onInlineArtifactSaved={props.onInlineArtifactSaved}
        onRequestOpenInStage={
          !onInspect && props.onRequestOpenInStage
            ? () => props.onRequestOpenInStage?.(card.id)
            : undefined
        }
        textEditHeader={textEditHeader}
      />
    </CellCardShell>
  );
}

/**
 * The plate's pose while a drag hovers: lifted as a target (opened about its
 * pin in a fan, raised off a deck), or drawn in to tuck under as the card
 * being dropped.
 */
function plateLift(
  card: CellArtifactCardProps["card"],
  stackStyle: CellStackStyle,
  mergeHover: boolean | undefined,
  merging: boolean | undefined,
): React.CSSProperties | undefined {
  const { pin } = stackBackGeometry(card);
  const pinOrigin = `${pin.x}px ${pin.y}px`;
  if (mergeHover) {
    return stackStyle === "deck"
      ? { transform: "translateY(-5px) scale(1.01)" }
      : {
          transform: "rotate(1.4deg) translateY(-2px)",
          transformOrigin: pinOrigin,
        };
  }
  if (merging) {
    return stackStyle === "deck"
      ? { transform: "scale(0.95)" }
      : {
          transform: "rotate(-1.6deg) scale(0.95)",
          transformOrigin: pinOrigin,
        };
  }
  return undefined;
}

/** True for a moment after the stack grows, while its plate settles. */
function useStackRebound(itemCount: number): boolean {
  const [seen, setSeen] = React.useState(itemCount);
  const [rebounding, setRebounding] = React.useState(false);
  if (itemCount !== seen) {
    setSeen(itemCount);
    setRebounding(itemCount > seen && shouldAnimateMotion());
  }
  React.useEffect(() => {
    if (!rebounding) return;
    const timer = window.setTimeout(
      () => setRebounding(false),
      STACK_REBOUND_MS,
    );
    return () => window.clearTimeout(timer);
  }, [rebounding]);
  return rebounding;
}

interface PlateReplacement {
  shineRef: React.RefObject<HTMLSpanElement | null>;
  /** What the plate draws now: the old artifact while the new one loads. */
  surface: ArtifactCardSurfaceData;
  shining: boolean;
  reveal: PlateReveal | null;
}

interface PlateReveal {
  /** What the plate showed before, when it is cheap to draw once more. */
  outgoing: ArtifactCardSurfaceData | null;
}

/**
 * Moves a producer-linked card from the artifact it shows to the one its
 * producer lands (`plate-replacement-model.ts`): holds the old content under
 * the shine while the new content loads through the preview queue, however
 * long that takes, then wipes the new one in.
 */
function usePlateReplacement(
  surface: ArtifactCardSurfaceData,
  card: Pick<CellArtifactCardProps["card"], "id" | "widthCells">,
  {
    mode,
    inView,
    edge = 1024,
  }: { mode: CardPreviewMode; inView: boolean; edge?: ThumbnailEdge },
): PlateReplacement {
  const id =
    surface.producerLinked === true
      ? (surface.artifact?.artifact_id ?? null)
      : null;
  const swr = useSWRConfig();
  const painted = React.useRef(surface);
  const shineRef = React.useRef<HTMLSpanElement>(null);
  const [state, dispatch] = useEffectReducer(
    reducePlateReplacement<ArtifactCardSurfaceData>,
    () => initialPlateReplacement<ArtifactCardSurfaceData>(id),
    (effect, send) => {
      window.setTimeout(
        () => send({ type: "revealed", id: effect.id }),
        plateRevealMs(card.widthCells),
      );
    },
  );
  const pendingId =
    state.phase === "loading" && state.pendingId === id ? id : null;
  // A map or a file has nothing to load here: it is revealed as it is.
  const load =
    pendingId === null
      ? null
      : platePreviewLoad(surface, mode === "live" ? 1024 : edge, swr);
  const phase = usePreviewLoad(
    load === null || mode === "offscreen"
      ? null
      : {
          key: load.key,
          run: load.run,
          lane: load.lane,
          ready: load.cached,
          priority: mode === "live" || mode === "selected" ? "user" : "fresh",
          countedCardId: inView ? card.id : null,
        },
  );
  const loaded =
    pendingId !== null &&
    (load === null || phase === "ready" || phase === "failed");
  React.useEffect(() => {
    if (!loaded || pendingId === null) return;
    const delay = remainingShineMs(shineRef.current);
    if (!delay) {
      dispatch({ type: "loaded", id: pendingId });
      return;
    }
    const timer = window.setTimeout(
      () => dispatch({ type: "loaded", id: pendingId }),
      delay,
    );
    return () => window.clearTimeout(timer);
  }, [dispatch, loaded, pendingId]);
  const target = plateTargetId(state);
  React.useLayoutEffect(() => {
    if (id !== target) {
      dispatch({
        type: "landed",
        id,
        previous: painted.current,
        motion: shouldAnimateMotion(),
      });
      return;
    }
    if (state.phase !== "loading") painted.current = surface;
  });
  // The render that first sees a new artifact precedes the hold by a layout
  // effect; it keeps shining so the old content does not flicker bright.
  const landing = id !== null && target !== null && id !== target;
  return {
    shineRef,
    surface: state.phase === "loading" ? state.held : surface,
    shining:
      surface.producerWorking === true || state.phase === "loading" || landing,
    reveal:
      state.phase === "revealing"
        ? {
            outgoing: CHEAP_REDRAW_PREVIEWS.has(state.outgoing.previewKind)
              ? state.outgoing
              : null,
          }
        : null,
  };
}

/**
 * Kinds whose old content can be drawn once more for the wipe from what is
 * already loaded. A map or a scan would start loading again, so its old
 * content leaves with the reveal instead.
 */
const CHEAP_REDRAW_PREVIEWS: ReadonlySet<
  ArtifactCardSurfaceData["previewKind"]
> = new Set(["text", "markdown", "table", "image"]);

/**
 * A sequence's count in the header: the button that lays it open, disabled
 * with the reason when the card has no room to, or a quiet label when the
 * canvas offers no spread at all.
 */
function StackCount({
  cardId,
  itemCount,
  unit = "item",
  expanded,
  canExpand,
  onExpand,
}: {
  cardId: string;
  itemCount: number;
  unit?: "item" | "page";
  expanded: boolean;
  canExpand: boolean;
  onExpand?: (cardId: string) => void;
}) {
  const plural = unit === "page" ? "pages" : "items";
  if (!onExpand) {
    return (
      <span
        data-artifact-stack-count={itemCount}
        data-sequence-expanded={expanded ? "true" : "false"}
        aria-label={`${itemCount} ${plural}`}
        {...stylex.props(s.stackCount)}
      >
        {itemCount} {plural}
      </span>
    );
  }
  return (
    <button
      type="button"
      data-artifact-stack-count={itemCount}
      data-sequence-expanded={expanded ? "true" : "false"}
      aria-label={`Expand ${unit === "page" ? "pages" : "sequence"} (${itemCount} ${plural})`}
      aria-expanded={expanded}
      disabled={!canExpand}
      title={
        canExpand
          ? unit === "page"
            ? "Spread pages side by side"
            : "Spread to reorder, pull out or remove"
          : BOXED_IN_HINT
      }
      {...stylex.props(
        s.stackCount,
        s.stackCountButton,
        expanded && s.stackCountExpanded,
      )}
      onPointerDown={stopCardDrag}
      onClick={(event) => {
        event.stopPropagation();
        onExpand(cardId);
      }}
    >
      {itemCount} {plural}
    </button>
  );
}

/** Edit vs duplicate-and-edit for a single authorable artifact on a card. */
export function artifactCardAuthoringAction(input: {
  authorable: boolean;
  producerLinked: boolean;
  itemCount: number;
  hasArtifact: boolean;
}): "edit" | "duplicate" | null {
  if (!input.authorable || !input.hasArtifact || input.itemCount !== 1) {
    return null;
  }
  return input.producerLinked ? "duplicate" : "edit";
}

/** What an artifact card's "⋯" menu offers beyond what every card has. */
export function artifactMenuItems({
  cardId,
  surface,
  sequence,
  spreadable = sequence,
  pageStack = false,
  canExpandSequence,
  authoringAction,
  onInspect,
  onDownload,
  onSaveToLibrary,
  onEdit,
  onConvertToSchemaBuilder,
  convertingDisabled,
  onDuplicateAndEdit,
  onRename,
  onExpandSequence,
  onUngroup,
}: {
  cardId: string;
  surface: ArtifactCardSurfaceData;
  sequence: boolean;
  spreadable?: boolean;
  pageStack?: boolean;
  canExpandSequence: boolean;
  authoringAction: "edit" | "duplicate" | null;
  onInspect?: (cardId: string) => void;
  onDownload?: (cardId: string, format: string | null) => void;
  onSaveToLibrary?: (cardId: string) => void;
  onEdit?: (cardId: string) => void;
  onConvertToSchemaBuilder?: (cardId: string) => void;
  convertingDisabled?: boolean;
  onDuplicateAndEdit?: (cardId: string) => void;
  onRename?: () => void;
  onExpandSequence?: (cardId: string) => void;
  onUngroup?: (cardId: string) => void;
}): CellCardMenuItem[] | undefined {
  const items: CellCardMenuItem[] = [];
  if (authoringAction === "edit" && onEdit) {
    items.push({
      id: "edit",
      label: "Edit",
      icon: <Pencil size={13} />,
      onSelect: () => onEdit(cardId),
    });
  }
  if (
    authoringAction === "edit" &&
    surface.artifactTypeId === "json.schema" &&
    onConvertToSchemaBuilder
  ) {
    items.push({
      id: "convert-schema-builder",
      label: "Convert to Schema Builder…",
      icon: <Workflow size={13} />,
      disabled: convertingDisabled,
      onSelect: () => onConvertToSchemaBuilder(cardId),
    });
  }
  if (authoringAction === "duplicate" && onDuplicateAndEdit) {
    items.push({
      id: "duplicate-edit",
      label: "Duplicate & Edit",
      icon: <CopyPlus size={13} />,
      onSelect: () => onDuplicateAndEdit(cardId),
    });
  }
  if (onRename) {
    items.push({
      id: "rename",
      label: "Rename",
      icon: <Type size={13} />,
      onSelect: onRename,
    });
  }
  if (onInspect) {
    items.push({
      id: "inspect",
      label: "Inspect",
      icon: <ScanSearch size={13} />,
      onSelect: () => onInspect(cardId),
    });
  }
  const singleArtifact = surface.artifact && (surface.itemCount ?? 1) === 1;
  if (singleArtifact && surface.workspaceId && onDownload) {
    const formats = surface.downloadFormats;
    if (formats?.length) {
      for (const { format, label } of formats) {
        items.push({
          id: `download-${format}`,
          label: `Download ${label}`,
          icon: <Download size={13} />,
          onSelect: () => onDownload(cardId, format),
        });
      }
    } else {
      items.push({
        id: "download",
        label: "Download",
        icon: <Download size={13} />,
        onSelect: () => onDownload(cardId, null),
      });
    }
  }
  if (singleArtifact && onSaveToLibrary) {
    items.push({
      id: "save-to-library",
      label: surface.inLibrary ? "Saved in Library" : "Save to Library",
      icon: <BookmarkPlus size={13} />,
      disabled: surface.inLibrary,
      onSelect: () => onSaveToLibrary(cardId),
    });
  }
  if (spreadable && onExpandSequence) {
    items.push({
      id: "expand-sequence",
      label: pageStack ? "Expand pages" : "Expand sequence",
      icon: <Layers size={13} />,
      disabled: !canExpandSequence,
      onSelect: () => onExpandSequence(cardId),
    });
  }
  if (sequence && onUngroup) {
    items.push({
      id: "ungroup",
      label: "Ungroup",
      icon: <Ungroup size={13} />,
      onSelect: () => onUngroup(cardId),
    });
  }
  return items.length ? items : undefined;
}

/**
 * The next items of a sequence, as card backs the plate's size under it. In a
 * `fan` they are pinned through the top-right punched hole and turned
 * counter-clockwise about it, so they peek out along the plate's right and
 * lower edges while the corner at the hole stays shared. In a `deck` they lie
 * straight, each a step lower and a little narrower, so their lower edges
 * show. A back shows a sliver of its own picture when one resolved.
 *
 * A back that arrives swings out from rest; one that is no longer needed
 * folds back under the plate before it goes.
 */
export function ArtifactStackBacks({
  card,
  corners,
  punched,
  peeks,
  peekMode = "live",
  backs,
  stackStyle = "fan",
  depthOffset = 0,
  depthScale = 1,
}: {
  card: CellArtifactCardProps["card"];
  corners: NonNullable<CellArtifactCardProps["corners"]>;
  /** Each port's hole goes through every back, in that back's own box. */
  punched: boolean;
  peeks: readonly string[];
  /** How much of the card's preview runs: the peeks load behind its own. */
  peekMode?: CardPreviewMode;
  backs: number;
  stackStyle?: CellStackStyle;
  /** Continuous depth shift during a synced step glide (e.g. `p` or `1 - p`). */
  depthOffset?: number;
  /** Continuous depth scale in `[0, 1]` during a synced resize glide. */
  depthScale?: number;
}) {
  // Backs below `enterFrom` were there when the stack mounted: they do not
  // swing in. One that comes later, or comes back, does.
  const [enterFrom, setEnterFrom] = React.useState(backs);
  if (backs < enterFrom) setEnterFrom(backs);
  const drawn = useLingeringBackCount(backs);

  const springDriven = depthOffset !== 0 || depthScale !== 1;
  const clampedScale = Math.max(0, Math.min(1, depthScale));
  const { plateWidth, plateHeight } = stackBackGeometry(card);
  const ports = card.ports.length > 0 ? card.ports : [STACK_OUTPUT_PORT];
  const radius = cardPlateCornerRadius(
    corners,
    punched ? "punched" : undefined,
  );
  const holeOrigin = { x: CARD_PLATE_INSET_X, y: CARD_PLATE_TOP };
  // The farthest back paints first, so the nearer one covers it.
  const slots = Array.from({ length: drawn }, (_, index) => index).reverse();
  return slots.map((index) => {
    const rawDepth = (index + 1) * clampedScale + depthOffset;
    const pose = springDriven
      ? stackDepthTransform(card, stackStyle, rawDepth)
      : stackBackTransform(card, stackStyle, index);
    const overflowOpacity =
      springDriven && rawDepth > STACK_BACK_COUNT
        ? Number(Math.max(0, 1 - (rawDepth - STACK_BACK_COUNT)).toFixed(3))
        : undefined;
    const exiting = !springDriven && index >= backs;
    const entering = !springDriven && index >= enterFrom;
    return (
      <span
        key={index}
        aria-hidden="true"
        data-artifact-stack-back={index + 1}
        data-stack-back-state={
          exiting ? "exiting" : entering ? "entering" : "rest"
        }
        {...styled(
          {
            top: CARD_PLATE_TOP,
            left: CARD_PLATE_INSET_X,
            width: plateWidth,
            height: plateHeight,
            borderRadius: radius,
            ...pose,
            ...(overflowOpacity !== undefined
              ? { opacity: overflowOpacity }
              : null),
            ...(punched
              ? punchedHoleMask(
                  card,
                  ports,
                  holeOrigin,
                  stackStyle === "deck"
                    ? deckHolePlacement(card, index)
                    : fanHolePlacement(card, index),
                )
              : null),
          },
          s.stackBack,
          exiting ? s.stackBackExit : entering ? s.stackBackEnter : null,
        )}
      >
        {peeks[index] ? (
          <StackPeek key={peeks[index]} url={peeks[index]} mode={peekMode} />
        ) : null}
      </span>
    );
  });
}

/** The sliver of a sequence's next picture, after the cards' own previews. */
function StackPeek({ url, mode }: { url: string; mode: CardPreviewMode }) {
  const [drawn, setDrawn] = React.useState(mode === "live");
  const phase = usePreviewLoad(
    mode === "live" || mode === "offscreen"
      ? null
      : {
          key: pictureKey(url),
          run: (signal) => loadPicture(url, signal),
          lane: "light",
          ready: drawn,
          priority: "detail",
          countedCardId: null,
        },
  );
  if (!drawn && (mode === "live" || phase === "ready")) setDrawn(true);
  if (!drawn) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer
    <img src={url} alt="" draggable={false} {...stylex.props(s.stackPeek)} />
  );
}

/**
 * A fan turns each back counter-clockwise about the output hole. The inverse
 * is a clockwise turn of every hole about that same pin, which leaves the
 * output hole where it is and swings the others into the back's own box.
 */
function fanHolePlacement(card: CellArtifactCardProps["card"], slot: number) {
  const pivot = punchedPortCardCentre(card, STACK_OUTPUT_PORT);
  const depth = slot <= 0 ? 1 : 2;
  const degrees = Number(
    (fanUnitDegrees(stackBackGeometry(card).plateWidth) * depth).toFixed(2),
  );
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    scale: 1,
    centre: (hole: { x: number; y: number }) => {
      const dx = hole.x - pivot.x;
      const dy = hole.y - pivot.y;
      return {
        x: pivot.x + dx * cos - dy * sin,
        y: pivot.y + dx * sin + dy * cos,
      };
    },
  };
}

/**
 * A deck moves and scales its backs, so each hole is cut where the plate's
 * hole lands in the back's own (untransformed) box, wider by the scale.
 */
function deckHolePlacement(card: CellArtifactCardProps["card"], slot: number) {
  const { dropY, scale } = slot <= 0 ? DECK_BACKS[0] : DECK_BACKS[1];
  const { plateWidth, plateHeight } = stackBackGeometry(card);
  // Card-box coordinates of the deck's origin, the plate's bottom centre.
  const originX = CARD_PLATE_INSET_X + plateWidth / 2;
  const originY = CARD_PLATE_TOP + plateHeight;
  return {
    scale,
    centre: (hole: { x: number; y: number }) => ({
      x: originX + (hole.x - originX) / scale,
      y: originY + (hole.y - dropY - originY) / scale,
    }),
  };
}

/**
 * How many backs to draw: `backs`, or for a moment after it drops, the ones
 * that are leaving too, so they can fold away instead of vanishing.
 */
function useLingeringBackCount(backs: number): number {
  const [drawn, setDrawn] = React.useState(backs);
  if (backs > drawn || (backs < drawn && !shouldAnimateMotion())) {
    setDrawn(backs);
  }
  React.useEffect(() => {
    if (drawn <= backs) return;
    const timer = window.setTimeout(() => setDrawn(backs), STACK_BACK_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [backs, drawn]);
  return Math.max(backs, drawn);
}

function FileTile({
  card,
  surface,
}: {
  card: CellArtifactCardProps["card"];
  surface: ArtifactCardSurfaceData;
}) {
  return (
    <div {...stylex.props(s.fileBody)}>
      <span aria-hidden="true" {...stylex.props(s.fileIcon)}>
        <FileText size={18} />
      </span>
      <span {...stylex.props(s.fileText)}>
        <span {...stylex.props(s.fileName, m.ellipsis)}>
          {surface.filename ?? card.title}
        </span>
        <span {...stylex.props(s.fileMeta, m.ellipsis)}>
          {surface.typeLabel}
          {surface.byteSizeLabel ? ` · ${surface.byteSizeLabel}` : ""}
        </span>
      </span>
    </div>
  );
}

/**
 * The settled `tiff-text` plate: a crop of the window the regions were
 * detected in — on the preprocessed raster when the result carries one — or
 * the scan's thumbnail without a window, with the region outlines
 * painted over it. The result is the only place a standalone card learns its
 * `raster`, so it is read here, through the key the live viewer reads, falling
 * back to the wired scan while it loads. An offscreen card reads nothing new.
 */
function StaticTiffTextPreview({
  card,
  surface,
  alt,
  offscreen,
  edge,
  onImageLoad,
}: {
  card: CellArtifactCardProps["card"];
  surface: ArtifactCardSurfaceData;
  alt: string;
  offscreen: boolean;
  edge: ThumbnailEdge;
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
}) {
  const { workspaceId, tiffText } = surface;
  const url = tiffText?.url ?? tiffText?.inputRegionsUrl ?? null;
  const working = tiffText?.producerState === "working";
  const { data, error } = useTiffTextOverlay(url, !offscreen);
  const { overlay, scanId, window, imageUrl } = tiffTextPicture(
    surface,
    data,
    edge,
  );
  const { data: info, error: infoError } = useSWR(
    workspaceId && scanId && window && !imageUrl && !offscreen
      ? tiffPageInfoKey(imagePath(workspaceId, scanId), window.page)
      : null,
    ([, path, page]) => getImageInfo(path, page),
    { revalidateIfStale: false },
  );
  const picture = tiffTextCardPictureRect(window);
  const readingOverlay = url && data === undefined && !error;
  if (!scanId && (readingOverlay || working)) {
    return <PreviewSkeleton kind="image" loading={!offscreen} />;
  }
  if (!workspaceId || !scanId) {
    return <FileTile card={card} surface={surface} />;
  }
  const shine = working && !offscreen ? <PlateShine /> : null;
  const drawOutlines = (picture: PageRect) =>
    overlay && overlay.polygons.length > 0 ? (
      <TiffTextRegionOutlines
        polygons={overlay.polygons}
        picture={picture}
        recognized={
          !!tiffText?.recognized &&
          !(tiffText.url === null && tiffText.inputRegionsUrl)
        }
      />
    ) : null;
  if (window && picture && !imageUrl) {
    if (offscreen) return null;
    if (infoError) return <span>Preview unavailable</span>;
    const path = imagePath(workspaceId, scanId);
    if (!info) return <PreviewSkeleton kind="image" loading />;
    return (
      <>
        <TiffWindowPreview
          key={JSON.stringify([path, window])}
          source={{ path, page: window.page, info, rect: picture }}
          alt={alt}
        >
          {drawOutlines}
        </TiffWindowPreview>
        {shine}
      </>
    );
  }
  return (
    <>
      <ImageCardPreview
        imageUrl={imageUrl}
        contain
        alt={alt}
        dimensionsLabel={surface.dimensionsLabel}
        showDimensions={(surface.itemCount ?? 1) <= 1}
        onImageLoad={onImageLoad}
      />
      {picture && drawOutlines(picture)}
      {shine}
    </>
  );
}

/**
 * The settled map plate: a picture of the map from the page's frame cache,
 * either the live map's last frame or one drawn on a hidden map.
 * A Run's new result keeps the old picture until the new one is drawn.
 * An offscreen card asks for nothing. Only a map being drawn shines.
 */
function StaticMapPreview({
  surface,
  alt,
  width,
  height,
  cardId,
  mode,
  inView,
  interactive,
}: {
  surface: ArtifactCardSurfaceData;
  alt: string;
  width: number;
  height: number;
  cardId: string;
  mode: CardPreviewMode;
  inView: boolean;
  interactive: boolean;
}) {
  const { workspaceId } = surface;
  const artifactId = surface.artifact?.artifact_id ?? null;
  const frame = useMapFrame(artifactId);
  const [firstArtifactId] = React.useState(artifactId);
  const offscreen = mode === "offscreen";
  const phase = useMapFrameRequest(
    !offscreen && workspaceId && artifactId
      ? {
          artifactId,
          workspaceId,
          width,
          height,
          fresh: artifactId !== firstArtifactId,
        }
      : null,
    {
      priority: previewPriority(mode, inView),
      countedCardId: inView ? cardId : null,
    },
  );
  const loading = !offscreen && phase === "loading";
  const [heldFrame, setHeldFrame] = React.useState(frame ?? undefined);
  if (frame && frame !== heldFrame) setHeldFrame(frame);
  const shown = frame ?? heldFrame;
  const failure =
    frame === null ? (
      <PreviewFailure
        over={Boolean(shown)}
        onRetry={
          interactive && artifactId
            ? () => retryMapFrame(artifactId)
            : undefined
        }
      />
    ) : null;
  if (!shown) {
    return failure ?? <PreviewSkeleton kind="map" loading={loading} />;
  }
  return (
    <>
      <img /* eslint-disable-line @next/next/no-img-element -- blob: URL of a frame drawn in this tab */
        src={shown}
        alt={alt}
        draggable={false}
        data-map-frame=""
        {...stylex.props(s.mapArt, s.mapFrame)}
      />
      {loading && frame === undefined ? <PlateShine /> : null}
      {failure}
    </>
  );
}

function GeoJsonFileCardPreview({
  artifactId,
  mode,
  fallback,
  children,
}: {
  artifactId: string;
  mode: CardPreviewMode;
  fallback: React.ReactNode;
  children: React.ReactNode;
}) {
  // Only a refusal turns the card back into text. Any other failure keeps the
  // map plate and its retry.
  const rejected = useMapRejected(artifactId);
  if (rejected) return mode === "offscreen" ? null : fallback;
  return children;
}

function LiveHtmlPage({
  workspaceId,
  artifactId,
  plateHeight,
  selected,
}: {
  workspaceId: string;
  artifactId: string;
  plateHeight: number;
  selected: boolean;
}) {
  const { data, mutate } = useHtmlPage(workspaceId, artifactId);
  if (!data)
    return (
      <PreviewSkeleton kind="document" loading status="Reading this page" />
    );
  return (
    <div
      onPointerDown={selected ? stopCardDrag : undefined}
      style={{ width: "100%", height: "100%" }}
    >
      <HtmlPageFill
        load={data}
        height={plateHeight}
        selected={selected}
        view="html"
        onRetry={() => void mutate()}
      />
    </div>
  );
}

function LiveCardText({
  cardTitle,
  workspaceId,
  artifact,
  plateHeight,
  selected,
  rendered,
  canEditInline = false,
  editing = false,
  onEditingChange,
  onSaveArtifact,
  textEditHeader,
}: {
  cardTitle: string;
  workspaceId: string;
  artifact: ArtifactRef;
  plateHeight: number;
  selected: boolean;
  rendered: boolean;
  canEditInline?: boolean;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onSaveArtifact?: (nextRef: ArtifactRef) => void;
  textEditHeader: HTMLSpanElement | null;
}) {
  const {
    data,
    error: loadError,
    mutate,
  } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, cardTextLimit(artifact)),
    fetchCardText,
    { keepPreviousData: false, revalidateIfStale: false },
  );
  const loadedText = React.useMemo(() => {
    if (!data) return null;
    if (!canEditInline) return formatCardText(data, artifact.artifact_type);
    if (data.truncated) return null;
    // Editing must preserve whitespace even when the words look like JSON.
    return formatTextHead(data, {
      unwrapField: inlineTextPayloadField(artifact.artifact_type),
    });
  }, [artifact.artifact_type, canEditInline, data]);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const skipNextBlurRef = React.useRef(false);
  const [session, dispatch] = useEffectReducer(
    reduceInlineTextEditSession,
    INITIAL_INLINE_TEXT_EDIT_SESSION,
    (effect, send) => {
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifact.artifact_type,
        schema_version: effect.artifact.schema_version,
        payload: effect.payload,
        derived_from_artifact_id: effect.artifact.artifact_id,
      }).then(
        (created) => {
          const nextRef = createdArtifactToRef(created);
          send({ type: "saved", effect, nextArtifactId: nextRef.artifact_id });
          onSaveArtifact?.(nextRef);
        },
        (failure: unknown) =>
          send({
            type: "save_failed",
            effect,
            message:
              failure instanceof Error
                ? failure.message
                : "Could not save text.",
          }),
      );
    },
  );

  React.useEffect(() => {
    if (loadedText !== null) {
      dispatch({ type: "synced", artifactId: artifact.artifact_id });
    }
  }, [artifact.artifact_id, loadedText, dispatch]);

  const baseText = inlineTextBase(session, artifact.artifact_id, loadedText);
  const draft =
    session.kind !== "idle" && session.artifactId === artifact.artifact_id
      ? session
      : null;

  React.useEffect(() => {
    if (!editing || !canEditInline || baseText === null) return;
    dispatch({
      type: "start",
      artifactId: artifact.artifact_id,
      text: baseText,
    });
    const element = textareaRef.current;
    if (element && document.activeElement !== element) {
      element.focus();
      const end = element.value.length;
      element.setSelectionRange(end, end);
    }
  }, [artifact.artifact_id, baseText, canEditInline, dispatch, editing]);

  const displayedText = draft?.draftText ?? baseText;
  const dirty = draft !== null && isInlineTextDirty(draft);
  const saving = session.kind === "saving";
  const error = draft?.kind === "editing" ? draft.error : null;
  const showEditor =
    canEditInline && (editing || draft !== null || (!rendered && selected));
  const [focused, setFocused] = React.useState(false);
  // A removed editor reports no blur.
  if (focused && !showEditor) setFocused(false);
  // Saving the Project while the words are only here would pause editing.
  useReportDraft(focused || saving || draft !== null);

  if (baseText === null && data === undefined && !loadError) {
    return <PreviewSkeleton kind="text" loading status="Loading text…" />;
  }

  if (canEditInline && baseText === null) {
    return (
      <div {...stylex.props(s.inlineTextShell)}>
        {data?.truncated ? (
          <span role="status" {...stylex.props(s.inlineTextError)}>
            Text too long to edit on the card.
          </span>
        ) : (
          <span
            {...stylex.props(s.inlineTextActions)}
            onPointerDown={stopCardDrag}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <span role="alert" {...stylex.props(s.inlineTextError)}>
              Could not load text.
            </span>
            <Button
              size="text"
              variant="plain"
              title="Retry loading text"
              onClick={() => void mutate()}
            >
              Retry
            </Button>
          </span>
        )}
      </div>
    );
  }

  if (showEditor && baseText !== null) {
    const commit = () => {
      if (dirty) {
        dispatch({ type: "save", workspaceId, artifact });
      } else {
        dispatch({ type: "cancel" });
        onEditingChange?.(false);
      }
    };
    const cancel = () => {
      dispatch({ type: "cancel" });
      onEditingChange?.(false);
      const textarea = textareaRef.current;
      if (textarea && document.activeElement === textarea) {
        skipNextBlurRef.current = true;
        textarea.blur();
      }
    };
    const areaProps = stylex.props(s.inlineTextArea);
    return (
      <div
        data-inline-text-editor="true"
        onPointerDown={stopCardDrag}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (isComposingKeyEvent(event.nativeEvent)) return;
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          }
        }}
        onBlur={(event) => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          // The feedback picker's focus grab is not a person leaving the
          // editor: keep the draft uncommitted so it can be the target.
          if (isFeedbackFrozen()) return;
          const next = event.relatedTarget;
          if (
            event.currentTarget.contains(next) ||
            textEditHeader?.contains(next)
          ) {
            return;
          }
          commit();
        }}
        {...stylex.props(s.inlineTextShell)}
      >
        <textarea
          ref={textareaRef}
          aria-label={`Edit ${cardTitle}`}
          value={draft?.draftText ?? baseText}
          readOnly={saving}
          placeholder="Enter text…"
          {...areaProps}
          className={`nodrag nowheel ${areaProps.className ?? ""}`}
          onBlur={() => setFocused(false)}
          onFocus={() => {
            setFocused(true);
            if (!draft) {
              dispatch({
                type: "start",
                artifactId: artifact.artifact_id,
                text: baseText,
              });
            }
          }}
          onChange={(event) =>
            dispatch({
              type: "change",
              artifactId: artifact.artifact_id,
              initialText: baseText,
              text: event.target.value,
            })
          }
        />
        {error ? (
          <span role="alert" title={error} {...stylex.props(s.inlineTextError)}>
            {error}
          </span>
        ) : null}
        {textEditHeader && (dirty || saving || error !== null)
          ? createPortal(
              <>
                <span
                  role={saving ? "status" : undefined}
                  {...stylex.props(m.ellipsis, s.inlineTextStatus)}
                >
                  {saving ? "Saving…" : "Unsaved"}
                </span>
                <span
                  onPointerDown={(event) => event.preventDefault()}
                  {...stylex.props(s.inlineTextActions)}
                >
                  <button
                    type="button"
                    disabled={saving}
                    onClick={cancel}
                    {...stylex.props(s.inlineTextButton)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={saving || !dirty}
                    onClick={commit}
                    {...stylex.props(
                      s.inlineTextButton,
                      s.inlineTextButtonPrimary,
                    )}
                  >
                    {saving ? "Saving…" : "Save"}
                  </button>
                </span>
              </>,
              textEditHeader,
            )
          : null}
      </div>
    );
  }

  if (!displayedText) {
    if (canEditInline && rendered && selected) {
      return (
        <div
          onPointerDown={stopCardDrag}
          onClick={() => onEditingChange?.(true)}
          {...stylex.props(s.inlineTextShell, s.inlineMarkdownTrigger)}
        >
          <ReadingPreview text="" />
        </div>
      );
    }
    return <ReadingPreview text="" />;
  }
  return (
    <div
      onPointerDown={selected ? stopCardDrag : undefined}
      onClick={
        canEditInline && rendered && selected
          ? () => onEditingChange?.(true)
          : undefined
      }
      onDoubleClick={
        canEditInline && rendered
          ? (event) => {
              event.stopPropagation();
              onEditingChange?.(true);
            }
          : undefined
      }
      {...styled(
        {
          width: "100%",
          height: "100%",
          padding: "8px 10px",
          boxSizing: "border-box",
        },
        canEditInline && rendered && selected && s.inlineMarkdownTrigger,
      )}
    >
      <CardTextBody
        height={Math.max(40, plateHeight - 16)}
        rendered={rendered}
        interactive={selected}
      >
        {rendered ? (
          <SafeMarkdown>{displayedText}</SafeMarkdown>
        ) : (
          displayedText
        )}
      </CardTextBody>
    </div>
  );
}

/**
 * The picture a plate paints. The card shows a thumbnail, but the focus view
 * zooms and pans, so it asks for the stored picture of a single artifact.
 * Surfaces without a workspace (sandbox, mock graphs) keep what they were given.
 */
export function plateImageUrl(
  surface: ArtifactCardSurfaceData,
  focused: boolean,
): string | null | undefined {
  const { workspaceId, artifact } = surface;
  if (!focused || !workspaceId || !artifact || (surface.itemCount ?? 1) > 1) {
    return surface.imageUrl;
  }
  if (surface.previewKind === "pdf") {
    return pdfPageUrl(pdfPath(workspaceId, artifact.artifact_id), 0);
  }
  if (surface.previewKind === "image") {
    return artifactInlineContentUrl(workspaceId, artifact.artifact_id);
  }
  return surface.imageUrl;
}

/**
 * Shared artifact plate body for both `CellArtifactCard` and open items in
 * `CellArtifactSequenceSpread`. Every `ArtifactPreviewKind` resolves here so
 * expanded sequence items use the same renderers as single cards.
 */
export function ArtifactPlatePreview({
  card,
  surface,
  selected,
  focused = false,
  punched = false,
  interactive = true,
  shineRef,
  shining = false,
  reveal = null,
  previewMode = "live",
  inView = true,
  previewEdge = 1024,
  interaction,
  onImageLoad,
  inlineEditingCardId,
  onSetInlineEditingCardId,
  onInlineArtifactSaved,
  onRequestDialogEdit,
  onConvertToSchemaBuilder,
  onRequestOpenInStage,
  textEditHeader = null,
}: {
  card: CellArtifactCardProps["card"];
  surface: ArtifactCardSurfaceData;
  selected: boolean;
  /** True on a reading-size copy. The canvas copy leaves this false. */
  focused?: boolean;
  /**
   * Punched text/data cards inset each side that carries a port so content
   * stays clear of the corner holes; visual media stays full-bleed.
   */
  punched?: boolean;
  /**
   * False for non-interactive spread faces (side stacks, under-cards, tuck
   * animations): disables pointer hit-testing and tab stops so the outer
   * control or animation owns every interaction.
   */
  interactive?: boolean;
  /**
   * The content the plate shows is about to be replaced: the producer it
   * follows is running or queued, or its new artifact is still loading.
   */
  shining?: boolean;
  shineRef?: React.RefObject<HTMLSpanElement | null>;
  /** A producer's new artifact is being wiped in over the old one. */
  reveal?: PlateReveal | null;
  /** How much of the preview runs; defaults to live. */
  previewMode?: CardPreviewMode;
  /** In the frame, not only near it: loads first and counts as progress. */
  inView?: boolean;
  /** Long side of the picture the plate needs at this zoom. */
  previewEdge?: ThumbnailEdge;
  interaction?: ArtifactCardInteractionContext;
  onRequestDialogEdit?: () => void;
  onConvertToSchemaBuilder?: () => void;
  onRequestOpenInStage?: () => void;
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
  textEditHeader?: HTMLSpanElement | null;
} & InlineArtifactEditingProps) {
  const geoJsonId =
    surface.previewKind === "text" &&
    surface.workspaceId &&
    surface.previewText == null &&
    surface.artifact &&
    isGeoJsonFileArtifact(surface.artifact)
      ? surface.artifact.artifact_id
      : null;
  const geoJsonFrame = useMapFrame(geoJsonId);
  const geoJsonRejected = useMapRejected(geoJsonId);
  const showingMap =
    surface.previewKind === "map" || (geoJsonId !== null && !geoJsonRejected);
  const canActivate =
    interactive &&
    selected &&
    previewMode === "selected" &&
    (showingMap ||
      surface.previewKind === "tiff" ||
      surface.previewKind === "tiff-text");
  const [activated, setActivated] = React.useState(false);
  if (!canActivate && activated) setActivated(false);
  // Keep the frame request alive if the user activates before we know
  // whether the file can be mapped. A rejection still falls back to text.
  const awaitingFrame = geoJsonId !== null && geoJsonFrame === undefined;
  const mode =
    canActivate && activated && !awaitingFrame ? "live" : previewMode;
  const fullBleed = isFullBleedArtifactPreview(surface.previewKind);
  const hasPunchedOutput =
    punched && card.ports.some((port) => port.direction === "output");
  // A full-bleed viewer has no side gutter to clear the output's hit target.
  const hand = styled(
    { right: 8 + (fullBleed && hasPunchedOutput ? PUNCHED_LABEL_INSET : 0) },
    s.viewerToggle,
  );
  const image = surface.previewKind === "image";
  const plateHeight =
    card.heightCells * CELL_SIZE - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET;
  const revealTiming: React.CSSProperties = reveal
    ? { animationDuration: plateRevealMs(card.widthCells) + "ms" }
    : {};
  // Room for the port labels. The skeleton and the shine fill the whole plate.
  const sideInsets: React.CSSProperties = {};
  if (punched && !fullBleed) {
    if (card.ports.some((port) => port.direction === "input")) {
      sideInsets.left = PUNCHED_LABEL_INSET;
    }
    if (hasPunchedOutput) sideInsets.right = PUNCHED_LABEL_INSET;
  }
  return (
    <>
      {reveal?.outgoing ? (
        <div
          aria-hidden="true"
          data-artifact-outgoing="true"
          inert
          {...styled(
            { ...revealTiming, ...sideInsets },
            s.preview,
            s.previewStatic,
            s.stale,
            s.revealOutgoing,
          )}
        >
          <ArtifactPreview
            card={card}
            surface={reveal.outgoing}
            height={plateHeight}
            selected={false}
            punched={punched}
            interactive={false}
            previewMode={previewMode}
            textEditHeader={null}
          />
        </div>
      ) : null}
      <div
        data-artifact-preview={surface.previewKind}
        data-artifact-reveal={reveal ? "true" : undefined}
        inert={!interactive}
        {...styled(
          revealTiming,
          s.preview,
          showingMap && s.map,
          !interactive && s.previewStatic,
          (surface.outOfDate || (shining && !reveal)) && s.stale,
          reveal && s.revealIncoming,
        )}
      >
        {/* A viewer that throws loses its own plate, not the card: the header,
            menu and ports stay. Showing the static preview instead of the live
            one (a card that went live) is a reason to try the viewer again. */}
        <ErrorBoundary
          boundary="artifact preview"
          resetKeys={[
            surface.artifact?.artifact_id,
            surface.previewKind,
            mode === "live",
            interactive,
          ]}
          fallback={({ error, reset }) => (
            <div onPointerDown={stopCardDrag}>
              <ErrorBoundaryNotice
                boundary="preview"
                error={error}
                reset={reset}
              />
            </div>
          )}
        >
          <QueuedPlatePreview
            cardId={card.id}
            surface={surface}
            mode={mode}
            inView={inView}
            edge={previewEdge}
            interactive={interactive}
            contentInsets={sideInsets}
          >
            {(drawn) => (
              <ArtifactPreview
                card={card}
                surface={drawn.surface}
                height={plateHeight}
                selected={interactive && selected}
                focused={interactive && focused}
                punched={punched}
                interactive={interactive}
                previewMode={mode}
                inView={inView}
                previewEdge={drawn.edge}
                interaction={interaction}
                onImageLoad={
                  onImageLoad &&
                  ((url, size) =>
                    onImageLoad(
                      drawn.imageUrl && url === drawn.surface.imageUrl
                        ? drawn.imageUrl
                        : url,
                      size,
                    ))
                }
                inlineEditingCardId={inlineEditingCardId}
                onSetInlineEditingCardId={onSetInlineEditingCardId}
                onInlineArtifactSaved={onInlineArtifactSaved}
                onRequestDialogEdit={onRequestDialogEdit}
                onConvertToSchemaBuilder={onConvertToSchemaBuilder}
                onRequestOpenInStage={onRequestOpenInStage}
                textEditHeader={textEditHeader}
              />
            )}
          </QueuedPlatePreview>
        </ErrorBoundary>
        {canActivate ? (
          <span
            className={`nodrag nopan ${hand.className}`}
            style={hand.style}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <IconButton
              size="xs"
              label="Pan and zoom"
              title={activated ? "Return to moving the card" : "Pan and zoom"}
              pressed={activated}
              onPointerDown={stopCardDrag}
              onClick={(event) => {
                event.stopPropagation();
                setActivated(!activated);
              }}
            >
              <Hand size={14} />
            </IconButton>
          </span>
        ) : null}
      </div>
      {shining && !reveal && previewMode !== "offscreen" ? (
        <PlateShine ref={shineRef} />
      ) : null}
      {reveal ? (
        <span
          aria-hidden="true"
          data-plate-reveal-band="true"
          style={revealTiming}
          {...stylex.props(s.revealBand)}
        />
      ) : null}
      {(image || surface.previewKind === "pdf") && surface.imageUrl ? (
        <span
          aria-hidden="true"
          data-artifact-image-frame="true"
          {...stylex.props(s.imageFrame)}
        />
      ) : null}
    </>
  );
}

function ArtifactPreview({
  card,
  surface,
  height,
  selected,
  focused = false,
  punched = false,
  interactive = true,
  previewMode = "live",
  inView = true,
  previewEdge = 1024,
  interaction,
  onImageLoad,
  inlineEditingCardId,
  onSetInlineEditingCardId,
  onInlineArtifactSaved,
  onRequestDialogEdit,
  onConvertToSchemaBuilder,
  onRequestOpenInStage,
  textEditHeader,
}: {
  card: CellArtifactCardProps["card"];
  surface: ArtifactCardSurfaceData;
  /** The height the preview has to fill. */
  height: number;
  selected: boolean;
  focused?: boolean;
  punched?: boolean;
  interactive?: boolean;
  previewMode?: CardPreviewMode;
  inView?: boolean;
  previewEdge?: ThumbnailEdge;
  interaction?: ArtifactCardInteractionContext;
  onRequestDialogEdit?: () => void;
  onConvertToSchemaBuilder?: () => void;
  onRequestOpenInStage?: () => void;
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
  textEditHeader: HTMLSpanElement | null;
} & InlineArtifactEditingProps) {
  const focusedPages = React.useMemo<
    readonly FocusedImagePage[] | undefined
  >(() => {
    if (!focused || !surface.stackItems || surface.stackItems.length <= 1) {
      return undefined;
    }
    const pages: FocusedImagePage[] = [];
    for (const item of surface.stackItems) {
      if (item.imageUrl) {
        pages.push({ imageUrl: item.imageUrl, label: item.label });
      }
    }
    return pages.length > 1 ? pages : undefined;
  }, [focused, surface.stackItems]);
  const onEditingChange = React.useCallback(
    (next: boolean) => onSetInlineEditingCardId?.(next ? card.id : null),
    [card.id, onSetInlineEditingCardId],
  );
  const onSaveArtifact = React.useCallback(
    (nextRef: ArtifactRef) => onInlineArtifactSaved?.(card.id, nextRef),
    [card.id, onInlineArtifactSaved],
  );
  const alt = surface.filename ?? card.title;
  const live = interactive && previewMode === "live";
  function renderMapPreview() {
    const { workspaceId, artifact } = surface;
    if (live && workspaceId && artifact) {
      return (
        <div
          data-cell-interactive-viewport="true"
          onPointerDown={stopCardDrag}
          style={{ width: "100%", height: "100%" }}
        >
          <GeoMapArtifactRenderer
            artifact={artifact}
            mode="map"
            autoLoad
            presentation="canvas"
            availableHeight={Math.max(120, height - 2)}
            interaction={interaction}
            keepFrameAs={artifact.artifact_id}
          />
        </div>
      );
    }
    return (
      <StaticMapPreview
        surface={surface}
        alt={alt}
        width={card.widthCells * CELL_SIZE - CARD_PLATE_INSET_X * 2}
        height={height}
        cardId={card.id}
        mode={previewMode}
        inView={inView}
        interactive={interactive}
      />
    );
  }

  switch (surface.previewKind) {
    case "image":
      return (
        <div
          {...stylex.props(s.preview, Boolean(surface.imageUrl) && s.checker)}
        >
          <ImageCardPreview
            imageUrl={plateImageUrl(surface, focused)}
            alt={alt}
            dimensionsLabel={surface.dimensionsLabel}
            showDimensions={(surface.itemCount ?? 1) <= 1}
            focused={focused}
            pages={focusedPages}
            unit="item"
            onImageLoad={onImageLoad}
          />
        </div>
      );
    case "tiff": {
      const { workspaceId, artifact } = surface;
      const onSize =
        workspaceId && artifact
          ? (width: number, height: number) =>
              onImageLoad?.(
                imageThumbnailUrl(
                  imagePath(workspaceId, artifact.artifact_id),
                  0,
                ),
                { width, height },
              )
          : undefined;
      if (workspaceId && artifact?.artifact_type === "image.virtual_raster") {
        if (previewMode === "offscreen") return null;
        return (
          <VirtualRasterCard
            workspaceId={workspaceId}
            artifact={artifact}
            title={alt}
            live={live}
            selected={selected}
            thumbnailUrl={surface.imageUrl}
            onImageLoad={onImageLoad}
            onRequestOpenInStage={onRequestOpenInStage}
          />
        );
      }
      if (live && workspaceId && artifact) {
        return (
          <div
            data-cell-interactive-viewport="true"
            onPointerDown={stopCardDrag}
            style={{ width: "100%", height: "100%" }}
          >
            <TiffArtifactView
              workspaceId={workspaceId}
              artifactId={artifact.artifact_id}
              name={alt}
              onRequestOpenInStage={onRequestOpenInStage}
              onSize={onSize}
            />
          </div>
        );
      }
      const virtual = artifact?.artifact_type === "image.virtual_raster";
      if (virtual && previewMode === "offscreen") return null;
      return (
        <ImageCardPreview
          contain={virtual}
          imageUrl={surface.imageUrl}
          alt={alt}
          dimensionsLabel={surface.dimensionsLabel}
          showDimensions={(surface.itemCount ?? 1) <= 1}
          onImageLoad={onImageLoad}
        />
      );
    }
    case "pdf": {
      if (surface.previewError) {
        return (
          <div role="status" {...stylex.props(s.previewError)}>
            <span>{surface.previewError.message}</span>
            {interactive && surface.previewError.onRetry ? (
              <IconButton
                size="2xs"
                label="Retry document"
                onPointerDown={stopCardDrag}
                onClick={surface.previewError.onRetry}
              >
                <RotateCw size={14} />
              </IconButton>
            ) : null}
          </div>
        );
      }
      if (surface.imageUrl) {
        return (
          <ImageCardPreview
            imageUrl={plateImageUrl(surface, focused)}
            alt={alt}
            dimensionsLabel={surface.dimensionsLabel}
            showDimensions={(surface.itemCount ?? 1) <= 1}
            focused={focused}
            pages={focusedPages}
            unit={(surface.itemCount ?? 1) > 1 ? "item" : "page"}
            onImageLoad={onImageLoad}
          />
        );
      }
      return <FileTile card={card} surface={surface} />;
    }
    case "tiff-text": {
      const { workspaceId, tiffText } = surface;
      const editing = interactive && inlineEditingCardId === card.id;
      // A region edit in progress keeps the viewer mounted even when the
      // card leaves the viewport: tearing it down would drop the session.
      if ((live || editing) && workspaceId && tiffText) {
        const showingInput =
          tiffText.url === null && tiffText.inputRegionsUrl !== undefined;
        let inputNotice: string | undefined;
        let waiting: string;
        if (tiffText.producerState === "failed") {
          inputNotice = "Showing input regions: the last run failed";
          waiting = "The last run failed";
        } else if (tiffText.producerState === "working") {
          inputNotice = "Showing input regions while the text is recognized";
          waiting = tiffText.recognized
            ? "Recognizing text…"
            : "Detecting text…";
        } else {
          inputNotice = "Showing input regions until the text is recognized";
          waiting = tiffText.recognized
            ? "Waiting for recognized text…"
            : "Waiting for text regions…";
        }
        return (
          <TiffTextArtifact
            url={tiffText.url ?? tiffText.inputRegionsUrl ?? null}
            inputNotice={showingInput ? inputNotice : undefined}
            workspaceId={workspaceId}
            height={height}
            recognized={tiffText.recognized}
            origin={tiffText.origin}
            overview={
              !editing &&
              !focused &&
              (!selected || !tiffText.recognized || showingInput)
            }
            placeholder={<p role="status">{waiting}</p>}
            viewportProps={
              interactive
                ? {
                    "data-cell-interactive-viewport": "true",
                    onPointerDown: stopCardDrag,
                  }
                : undefined
            }
            artifactRef={surface.artifact}
            canEdit={Boolean(
              interactive &&
              surface.authorable &&
              !surface.producerLinked &&
              surface.artifact?.schema_version === 1 &&
              (surface.itemCount ?? 1) === 1 &&
              onSetInlineEditingCardId &&
              onInlineArtifactSaved,
            )}
            editing={editing}
            onEditingChange={(next) =>
              onSetInlineEditingCardId?.(next ? card.id : null)
            }
            onSaveArtifact={(nextRef) =>
              onInlineArtifactSaved?.(card.id, nextRef)
            }
            onRequestOpenInStage={onRequestOpenInStage}
          />
        );
      }
      // Settled: a crop of the window the regions were read against,
      // outlines drawn over it, without mounting the tile-served viewer.
      return (
        <StaticTiffTextPreview
          card={card}
          surface={surface}
          alt={alt}
          offscreen={previewMode === "offscreen"}
          edge={previewEdge}
          onImageLoad={onImageLoad}
        />
      );
    }
    case "table": {
      const { workspaceId, artifact } = surface;
      if (workspaceId && artifact) {
        return (
          <InlineTableArtifact
            workspaceId={workspaceId}
            artifact={artifact}
            plateHeight={height}
            selected={selected}
            focused={focused}
            interactive={interactive}
            interaction={interaction}
            canEditInline={Boolean(
              interactive &&
              surface.authorable &&
              !surface.producerLinked &&
              (surface.itemCount ?? 1) === 1 &&
              isInlineEditableTableArtifact(artifact) &&
              onSetInlineEditingCardId &&
              onInlineArtifactSaved,
            )}
            editing={interactive && inlineEditingCardId === card.id}
            onEditingChange={(next) => {
              if (next || inlineEditingCardId === card.id) {
                onSetInlineEditingCardId?.(next ? card.id : null);
              }
            }}
            onSaveArtifact={(nextRef) =>
              onInlineArtifactSaved?.(card.id, nextRef)
            }
          />
        );
      }
      const headers = surface.tableHeaders ?? [];
      const rows = surface.tableRows ?? [];
      return (
        <table {...stylex.props(s.table)}>
          {headers.length ? (
            <thead>
              <tr>
                {headers.map((header, index) => (
                  <th
                    key={index}
                    scope="col"
                    {...stylex.props(s.th, index > 0 && s.cellDivider)}
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((value, index) => (
                  <td
                    key={index}
                    {...stylex.props(s.td, index > 0 && s.cellDivider)}
                  >
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "map":
      return renderMapPreview();
    case "html-page": {
      const { workspaceId, artifact } = surface;
      if (workspaceId && artifact) {
        return (
          <LiveHtmlPage
            workspaceId={workspaceId}
            artifactId={artifact.artifact_id}
            plateHeight={height}
            selected={selected}
          />
        );
      }
      return <FileTile card={card} surface={surface} />;
    }
    case "markdown":
    case "text": {
      const { workspaceId, artifact, previewText } = surface;
      if (
        workspaceId &&
        artifact &&
        previewText == null &&
        surface.artifactTypeId === "json.schema" &&
        artifact.schema_version === 1
      ) {
        const canEdit = Boolean(
          interactive &&
          surface.authorable &&
          !surface.producerLinked &&
          (surface.itemCount ?? 1) === 1 &&
          onInlineArtifactSaved,
        );
        return (
          <InlineSchemaArtifact
            artifact={artifact}
            workspaceId={workspaceId}
            plateHeight={height}
            selected={selected}
            focused={focused}
            hasOutputPort={card.ports.some(
              (port) => port.direction === "output",
            )}
            fits={focused || schemaInlineFits(card)}
            canEdit={canEdit}
            editing={interactive && inlineEditingCardId === card.id}
            onEditingChange={(next) =>
              onSetInlineEditingCardId?.(next ? card.id : null)
            }
            onSaveArtifact={(ref) => onInlineArtifactSaved?.(card.id, ref)}
            onRequestDialogEdit={onRequestDialogEdit}
            onConvertToSchemaBuilder={onConvertToSchemaBuilder}
          />
        );
      }
      if (workspaceId && artifact && previewText == null) {
        const canEditInline = Boolean(
          interactive &&
          surface.authorable &&
          !surface.producerLinked &&
          (surface.itemCount ?? 1) === 1 &&
          onInlineArtifactSaved,
        );
        const editorProps = {
          cardTitle: card.title,
          workspaceId,
          artifact,
          plateHeight: height,
          selected,
          canEditInline,
          editing: interactive && inlineEditingCardId === card.id,
          onEditingChange,
          onSaveArtifact,
        };
        if (isInlineScalarArtifact(artifact)) {
          return (
            <InlineScalarArtifact
              {...editorProps}
              focused={focused}
              numericRange={surface.numericRange ?? null}
              punched={punched}
              producerLinked={surface.producerLinked}
            />
          );
        }
        if (isInlineJsonArtifact(artifact)) {
          return <InlineJsonArtifact {...editorProps} punched={punched} />;
        }
        const text = (
          <LiveCardText
            {...editorProps}
            textEditHeader={textEditHeader}
            rendered={surface.previewKind === "markdown"}
            canEditInline={
              canEditInline && isInlineEditableTextArtifact(artifact)
            }
          />
        );
        if (surface.previewKind === "text" && isGeoJsonFileArtifact(artifact)) {
          return (
            <GeoJsonFileCardPreview
              artifactId={artifact.artifact_id}
              mode={previewMode}
              fallback={text}
            >
              {renderMapPreview()}
            </GeoJsonFileCardPreview>
          );
        }
        return text;
      }
      return <ReadingPreview text={previewText ?? ""} />;
    }
    case "eval-result":
    case "eval-summary":
    case "eval-comparison": {
      const { workspaceId, artifact } = surface;
      if (workspaceId && artifact) {
        return (
          <EvalArtifactRenderer
            workspaceId={workspaceId}
            artifactId={artifact.artifact_id}
            previewKind={surface.previewKind}
            plateHeight={height}
            interactive={interactive && selected}
          />
        );
      }
      return <FileTile card={card} surface={surface} />;
    }
    case "file":
      return <FileTile card={card} surface={surface} />;
    default: {
      const _exhaustive: never = surface.previewKind;
      return _exhaustive;
    }
  }
}

/**
 * Markdown read as plain text: `#` lines set as headings and `-` / `*` lines as
 * bullets. The card shows a glance, not a rendered document.
 */
function ReadingPreview({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div {...stylex.props(s.reading, zoomInk.micro)}>
      {lines.map((line, index) => {
        const heading = /^#{1,6}\s+/.exec(line);
        if (heading) {
          return (
            <p key={index} {...stylex.props(s.readingLine, s.readingHeading)}>
              {line.slice(heading[0].length)}
            </p>
          );
        }
        const bullet = /^\s*[-*]\s+/.exec(line);
        if (bullet) {
          return (
            <p key={index} {...stylex.props(s.readingLine, s.readingBullet)}>
              • {line.slice(bullet[0].length)}
            </p>
          );
        }
        return (
          <p key={index} {...stylex.props(s.readingLine)}>
            {line}
          </p>
        );
      })}
    </div>
  );
}

export const CellArtifactCard = React.memo(CellArtifactCardImpl);

// --- Collection card -------------------------------------------------------

export interface CellCollectionCardProps extends CellCardBaseProps {
  surface: CollectionCardSurfaceData;
  onReorderPlug?: CellOperatorCardProps["onReorderPlug"];
  onRemoveMember?: (cardId: string, memberId: string) => void;
}

function CellCollectionCardImpl(props: CellCollectionCardProps) {
  const { card, surface, onRemoveMember } = props;
  const state = useResolvedCardState(card.id, props);
  const count = surface.members.length;
  const plugMove = usePlugMoveStatus();
  const reorder = !props.passive && count > 1 ? props.onReorderPlug : undefined;
  const drag = useCollectionDrag(surface.members, !!reorder);
  // Each member row matches the port row pitch, starting cleanly under the
  // 23px strip on its port's row. Punched, it runs between the member's hole
  // and the output's, so every row keeps one column.
  const rowBand = (index: number) => ({
    top: plateRowTop(collectionRowOffset(index)),
    height: PORT_ROW_PITCH * CELL_SIZE,
    paddingInline: props.well === "punched" ? PUNCHED_LABEL_INSET : undefined,
  });

  return (
    <CellCardShell
      {...props}
      kind="collection"
      state={state}
      resizable={card.resizable ?? true}
      rootData={{ "data-artifact-type": surface.artifactTypeId }}
      headerExtra={
        <span data-collection-count={count} {...stylex.props(m.chip)}>
          {count === 1 ? "1 item" : `${count} items`}
        </span>
      }
      strip={
        <>
          <TypeDot artifactTypeId={surface.artifactTypeId} />
          <span {...stylex.props(s.stripLabel, m.ellipsis, zoomInk.micro)}>
            {surface.typeLabel}
          </span>
        </>
      }
    >
      {reorder ? plugMove.status : null}
      {surface.members.map((member, index) => {
        const source = drag.active?.id === member.id;
        const target = drag.active?.target;
        const side = target?.index === index ? target.side : undefined;
        return (
          <div
            key={member.id}
            data-collection-member={member.id}
            data-input-node-id={card.id}
            data-input-plug-port={COLLECTION_PORT}
            data-input-plug-id={member.id}
            data-collection-insert={side}
            {...drag.rowProps(index)}
            {...styled(
              rowBand(index),
              m.band,
              s.memberRow,
              source && s.draggingMember,
              side === "above" && s.insertAbove,
              side === "below" && s.insertBelow,
            )}
          >
            <span {...stylex.props(m.indexBadge, zoomInk.micro)}>
              {index + 1}
            </span>
            <TypeDot artifactTypeId={member.artifactTypeId} />
            <span
              {...drag.handleProps(member, index)}
              {...stylex.props(s.memberHandle, !!reorder && s.draggableMember)}
            >
              {reorder ? (
                <span aria-hidden="true" {...stylex.props(s.memberGrip)}>
                  <GripVertical size={13} />
                </span>
              ) : null}
              <span {...stylex.props(s.memberText, zoomInk.micro)}>
                <span {...stylex.props(s.memberLabel, m.ellipsis)}>
                  {member.label}
                </span>
                <span {...stylex.props(s.memberType, m.ellipsis)}>
                  {member.typeLabel}
                </span>
              </span>
            </span>
            {member.meta ? (
              <span {...stylex.props(s.memberMeta, zoomInk.micro)}>
                {member.meta}
              </span>
            ) : null}
            {!props.passive && (reorder || onRemoveMember) ? (
              <PlugActions
                moveRef={source ? drag.moveSource : undefined}
                label={`${member.label} #${index + 1}`}
                index={index}
                count={count}
                announce={plugMove.announce}
                onRemove={
                  onRemoveMember && (() => onRemoveMember(card.id, member.id))
                }
                onMove={
                  reorder &&
                  ((to) => {
                    const neighbour = surface.members[to];
                    if (!neighbour) return false;
                    return reorder(
                      card.id,
                      COLLECTION_PORT,
                      member.id,
                      neighbour.portIndex,
                    );
                  })
                }
              />
            ) : null}
          </div>
        );
      })}
      {surface.showSparePlug ? (
        <div
          data-collection-spare-plug="true"
          data-input-node-id={surface.sparePlugId ? card.id : undefined}
          data-input-plug-port={
            surface.sparePlugId ? COLLECTION_PORT : undefined
          }
          data-input-plug-id={surface.sparePlugId ?? undefined}
          {...styled(rowBand(count), m.band, s.spareRow)}
        >
          <span {...stylex.props(s.spareSlot, zoomInk.micro)}>
            <Plus size={11} aria-hidden="true" />
            Drop / wire item
          </span>
        </div>
      ) : null}
    </CellCardShell>
  );
}

export const CellCollectionCard = React.memo(CellCollectionCardImpl);
