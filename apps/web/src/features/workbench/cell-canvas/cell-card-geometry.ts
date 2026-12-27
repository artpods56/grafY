import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  AnnotationColorValue,
  CellConfigFieldSpec,
  CellInstancePlugGroup,
  OperatorCardSurfaceData,
} from "./cell-contracts";
import { placeShelves, type ShelfPlacement } from "./cell-config-plan";
import {
  CARD_PLATE_BOTTOM_INSET,
  CARD_PLATE_INSET_X,
  CARD_PLATE_TOP,
  CELL_SIZE,
  FIRST_PORT_ROW,
  PORT_ROW_PITCH,
  cardWorldRect,
  type CellCardModel,
} from "./cell-model";

/**
 * Where each part of a real card sits on the cell lattice, worked out from
 * the card's data alone: no part of a card is measured in the DOM. A card's
 * rows are whole cells, so a band that grows pushes the bands below it down by
 * whole cells and never moves a port above it.
 */

/** A run of whole cell rows inside a card, counted from the card's top row. */
export interface CellBand {
  startRow: number;
  heightCells: number;
}

export const PYTHON_EDITOR_CELLS = 7;
export const AREA_BAND_MIN_CELLS = 12;
export const AREA_FOOT_CELLS = 2;
export interface OperatorCardLayoutPlan {
  areaBand: CellBand | null;
  totalHeightCells: number;
  /** Rows 0 and 1 hold the floating header and the plate's rounded top. */
  headerRow: 0;
  portBand: CellBand;
  plugBand: CellBand | null;
  pythonBand: CellBand | null;
  configBand: CellBand | null;
  appendixBand: CellBand | null;
  /** Port centre, in flow units below the card's top edge, by port or plug id. */
  portYOffsets: Record<string, number>;
}

/** The empty cell row between two bands, and under the last one. */
const BAND_GAP_CELLS = 1;
/** An expanded appendix is never shorter than its header and two lines, except single-output cards which take three cells. */
const APPENDIX_MIN_CELLS = 4;
const APPENDIX_SINGLE_OUTPUT_MIN_CELLS = 3;
/** A collapsed appendix is its 24px header with the plate's bottom inset under it. */
const APPENDIX_COLLAPSED_CELLS = 2;

/** The row of plug `index` in its group, one port pitch below the one before. */
export function plugRowOffset(
  group: Pick<CellInstancePlugGroup, "startRowOffset">,
  index: number,
): number {
  return group.startRowOffset + index * PORT_ROW_PITCH;
}

export function fieldDenseRows(field: CellConfigFieldSpec): number {
  const fallback = field.kind === "multiline" ? 3 : 1;
  return Math.max(1, field.denseRows ?? fallback);
}

/**
 * Where each config field sits on the band's two-column shelves, in dense
 * rows from the band's top. A cell is one dense 25px row, so rows are cells.
 */
export function configShelfPlacements(fields: readonly CellConfigFieldSpec[]): {
  placements: ShelfPlacement[];
  totalRows: number;
} {
  return placeShelves(
    fields.map((field) => ({
      span: field.span === 1 ? 1 : 2,
      rows: fieldDenseRows(field),
    })),
  );
}

/**
 * Cell rows the config shelves take. Shelves are two columns wide: a
 * `span: 1` field takes one column and shares its shelf with the next field
 * when that one is `span: 1` too, the shelf as tall as the taller of the two;
 * a `span: 2` field (the default) takes a whole shelf.
 */
export function countConfigShelfCells(
  fields: readonly CellConfigFieldSpec[],
): number {
  if (fields.length === 0) return 0;
  return Math.max(1, configShelfPlacements(fields).totalRows);
}

function portCentreY(rowOffset: number): number {
  return (rowOffset + 0.5) * CELL_SIZE;
}

/**
 * Bands of an operator card, top to bottom: header (rows 0 and 1, over the
 * plate's rounded top), regular ports, instance plugs, config shelves,
 * execution appendix. Ports and plugs sit {@link PORT_ROW_PITCH} rows apart
 * and one empty row separates each band from the next; the last band but an
 * appendix gets one empty row under it, so the plate's bottom inset never
 * clips a control. The card is never shorter than its bands, two cells, or
 * the height the model already gives it.
 */
export function computeOperatorCardLayout(
  card: CellCardModel,
  surface: OperatorCardSurfaceData,
): OperatorCardLayoutPlan {
  const groups = surface.instancePlugGroups ?? [];
  const plugPortNames = groups.map((group) => group.portName);

  let lastRegularRow: number | null = null;
  for (const port of card.ports) {
    const isPlug = plugPortNames.some(
      (name) => port.name === name || port.id.startsWith(`${name}:`),
    );
    if (isPlug) continue;
    lastRegularRow = Math.max(lastRegularRow ?? 0, port.rowOffset);
  }
  const portBand: CellBand = {
    startRow: FIRST_PORT_ROW,
    heightCells:
      lastRegularRow === null
        ? 0
        : Math.max(0, lastRegularRow + 1 - FIRST_PORT_ROW),
  };

  let plugBand: CellBand | null = null;
  if (groups.length > 0) {
    const plugStart = Math.min(...groups.map((group) => group.startRowOffset));
    const plugEnd = Math.max(
      ...groups.map((group) => {
        const rows = group.plugs.length + (group.canAdd ? 1 : 0);
        return rows > 0
          ? plugRowOffset(group, rows - 1) + 1
          : group.startRowOffset;
      }),
    );
    plugBand = {
      startRow: plugStart,
      heightCells: Math.max(0, plugEnd - plugStart),
    };
  }

  const bandEnds = [portBand, plugBand]
    .filter((band): band is CellBand => band !== null && band.heightCells > 0)
    .map((band) => band.startRow + band.heightCells + BAND_GAP_CELLS);
  const afterPortsAndPlugsRow = Math.max(FIRST_PORT_ROW, ...bandEnds);

  const areaBand = surface.areaPreview
    ? {
        startRow: afterPortsAndPlugsRow,
        heightCells: surface.areaPreview.bandCells,
      }
    : null;
  const afterAreaRow = afterPortsAndPlugsRow + (areaBand?.heightCells ?? 0);
  const pythonBand = surface.python
    ? { startRow: afterAreaRow, heightCells: PYTHON_EDITOR_CELLS }
    : null;
  const afterPythonRow = afterAreaRow + (pythonBand?.heightCells ?? 0);
  const configCells = countConfigShelfCells(surface.configFields ?? []);
  const configBand: CellBand | null =
    configCells > 0
      ? { startRow: afterPythonRow, heightCells: configCells }
      : null;
  const afterConfigRow = configBand
    ? configBand.startRow + configBand.heightCells
    : afterPythonRow;

  const appendix = surface.appendix;
  const appendixMinCells =
    appendix != null &&
    appendix.kind !== "error" &&
    (appendix.outputs?.length ?? 0) === 1
      ? APPENDIX_SINGLE_OUTPUT_MIN_CELLS
      : APPENDIX_MIN_CELLS;
  const appendixBand: CellBand | null =
    appendix != null
      ? {
          startRow: afterConfigRow,
          heightCells: appendix.collapsed
            ? APPENDIX_COLLAPSED_CELLS
            : Math.max(appendixMinCells, appendix.heightCells),
        }
      : null;
  const computedEndRow = appendixBand
    ? appendixBand.startRow + appendixBand.heightCells
    : configBand || pythonBand
      ? afterConfigRow + BAND_GAP_CELLS
      : afterPythonRow;

  const portYOffsets: Record<string, number> = {};
  for (const port of card.ports) {
    portYOffsets[port.id] = portCentreY(port.rowOffset);
  }
  for (const group of groups) {
    group.plugs.forEach((plug, index) => {
      if (portYOffsets[plug.plugId] !== undefined) return;
      portYOffsets[plug.plugId] = portCentreY(plugRowOffset(group, index));
    });
  }

  return {
    totalHeightCells: Math.max(2, computedEndRow, card.heightCells),
    headerRow: 0,
    portBand,
    plugBand,
    areaBand,
    pythonBand,
    configBand,
    appendixBand,
    portYOffsets,
  };
}

/**
 * The hue an annotation colour mixes from: a theme token for a palette colour,
 * or the author's own hex, which is data and not a styling literal.
 */
function annotationHue(color: AnnotationColorValue): string {
  switch (color) {
    case "slate":
      return tokens.colorSubtle;
    case "blue":
      return tokens.colorInfo;
    case "emerald":
      return tokens.colorSuccess;
    case "amber":
      return tokens.colorWarning;
    case "violet":
      return `color-mix(in oklab, ${tokens.colorInfo} 55%, ${tokens.colorDanger})`;
    case "rose":
      return tokens.colorDanger;
    default:
      return color;
  }
}

/**
 * Border, translucent fill and text colours of an annotation, as CSS values.
 * The fill stays see-through so a frame tints the glass under the cards
 * instead of covering it; dark mode takes a stronger tint to read on the
 * darker sheet.
 */
export function annotationColorVars(color: AnnotationColorValue): {
  border: string;
  fill: string;
  text: string;
} {
  const hue = annotationHue(color);
  return {
    border: `light-dark(color-mix(in oklab, ${hue} 45%, transparent), color-mix(in oklab, ${hue} 55%, transparent))`,
    fill: `light-dark(color-mix(in oklab, ${hue} 9%, transparent), color-mix(in oklab, ${hue} 14%, transparent))`,
    text: `light-dark(color-mix(in oklab, ${hue} 70%, ${tokens.colorText}), color-mix(in oklab, ${hue} 55%, ${tokens.colorText}))`,
  };
}

export function schemaInlineFits(
  card: Pick<CellCardModel, "widthCells" | "heightCells">,
): boolean {
  const width = card.widthCells * CELL_SIZE - CARD_PLATE_INSET_X * 2;
  const height =
    card.heightCells * CELL_SIZE - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET;
  return width >= 200 && height >= 126;
}

/**
 * How far beyond the visible viewport a card still counts as near it, as a
 * share of the viewport's own world size: a settled preview loads one
 * half-screen before its card scrolls in and is kept one half-screen after
 * it leaves, so a pan does not flip previews on and off at the edge.
 */
export const CARD_CULL_MARGIN_RATIO = 0.5;

/**
 * Whether a card's cell rectangle can touch the canvas viewport, grown by
 * the margin above. The canvas pans by translating and scaling the world
 * plane (`screen = viewport offset + world * zoom`), so the visible world
 * rectangle is the container's size divided by the zoom, offset by the pan.
 * A viewport whose size is not known yet culls nothing.
 */
export function cardNearViewport(
  card: Pick<CellCardModel, "col" | "row" | "widthCells" | "heightCells">,
  viewport: { x: number; y: number; zoom: number },
  viewSize: { width: number; height: number },
  marginRatio: number = CARD_CULL_MARGIN_RATIO,
): boolean {
  if (viewSize.width <= 0 || viewSize.height <= 0) return true;
  const rect = cardWorldRect(card);
  const zoom = viewport.zoom;
  const viewWorldWidth = viewSize.width / zoom;
  const viewWorldHeight = viewSize.height / zoom;
  const viewLeft = -viewport.x / zoom - viewWorldWidth * marginRatio;
  const viewTop = -viewport.y / zoom - viewWorldHeight * marginRatio;
  const viewRight = viewLeft + viewWorldWidth * (1 + 2 * marginRatio);
  const viewBottom = viewTop + viewWorldHeight * (1 + 2 * marginRatio);
  return (
    rect.x + rect.width >= viewLeft &&
    rect.y + rect.height >= viewTop &&
    rect.x <= viewRight &&
    rect.y <= viewBottom
  );
}

/**
 * The long side of the picture a card needs at this zoom: the smallest size
 * the thumbnail route renders that still covers the card on this screen. A
 * whole Graph in the frame then loads pictures a fraction of the full size.
 */
export function cardPictureEdge(
  card: Pick<CellCardModel, "widthCells" | "heightCells">,
  zoom: number,
  pixelRatio: number,
): 256 | 512 | 1024 {
  const cells = Math.max(card.widthCells, card.heightCells);
  const pixels = cells * CELL_SIZE * zoom * pixelRatio;
  if (pixels <= 256) return 256;
  return pixels <= 512 ? 512 : 1024;
}

/**
 * How much of an artifact card's preview runs.
 *
 * - `offscreen`: outside the viewport and its margin. The plate keeps the
 *   static picture it already has and fetches nothing new for it.
 * - `settled`: on screen, or about to be, and not being worked on. It draws a
 *   static picture of its real content (a thumbnail, a scan crop with its
 *   regions, a map frame), so zooming and panning only scale pictures. The
 *   wheel always zooms the canvas, and a press selects the card.
 * - `selected`: keeps the static picture until the user activates the viewer.
 * - `live`: mounts the heavy viewer (OpenSeadragon, MapLibre) and takes the
 *   wheel and presses itself.
 */
export type CardPreviewMode = "offscreen" | "settled" | "selected" | "live";

/**
 * The reasons a card mounts its live viewer: a closed list, so a new feature
 * either joins it on purpose or leaves cards settled. A run refreshing the
 * card, a peer dragging it and a marquee of several cards are not on it: a
 * settled plate shows a fresh result as a new picture.
 */
export interface CardPreviewEngagement {
  /** Rendered as a reading-size copy. */
  focused: boolean;
  /** The only card held, by a click rather than a marquee of several. */
  soleSelected: boolean;
  /** Its inline editor is open: unmounting would drop the session. */
  editing: boolean;
  /**
   * A Selection Link needs its viewer: it shows or drives a live selection,
   * or the open link editor reads its fields.
   */
  linked: boolean;
}

/**
 * The preview mode a card is in. Pure, so the whole rule stays testable
 * without a canvas. Before the canvas has measured itself nothing counts
 * as on screen: the canvas measures in a layout effect, before its first
 * paint, and a guess of "everything is visible" would fetch for every card.
 */
export function cardPreviewMode(
  card: Pick<CellCardModel, "col" | "row" | "widthCells" | "heightCells">,
  engagement: CardPreviewEngagement,
  viewport: { x: number; y: number; zoom: number },
  viewSize: { width: number; height: number },
): CardPreviewMode {
  if (engagement.focused || engagement.editing || engagement.linked) {
    return "live";
  }
  if (engagement.soleSelected) return "selected";
  if (viewSize.width <= 0 || viewSize.height <= 0) return "offscreen";
  return cardNearViewport(card, viewport, viewSize) ? "settled" : "offscreen";
}
